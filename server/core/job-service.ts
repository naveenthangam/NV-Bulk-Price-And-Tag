/**
 * Job lifecycle service: preview creation → confirmation → queueing,
 * plus scheduling, rollback, retry and cancellation.
 *
 * Heavy mutation work never happens in a request — confirmJob slices the
 * job into PROCESS_BATCH_SIZE batches and pushes them onto the Cloudflare
 * Queue; the consumer in server/queue/consumer.ts does the Shopify calls.
 */

import type {
  AdvancedSettings,
  JobPayload,
  JobRecord,
  PriceJobPayload,
  PriceMethod,
  PriceRule,
  PriceTarget,
  ProductFilter,
  ShopRecord,
  TagJobPayload,
  TagOperation,
} from "../types";
import { MAX_JOB_VARIANTS, SYNC_PREVIEW_CAP, PROCESS_BATCH_SIZE } from "../types";
import {
  createJob,
  countActionableItems,
  dedupeVariantItems,
  getJobForShop,
  getPendingItemIds,
  getAllJobItems,
  insertJobItems,
  mergeBulkState,
  resetFailedItems,
  setJobTotals,
  updateJobStatus,
  type NewJobItem,
} from "../db/jobs";
import { cancelSchedulesForJob, createSchedule } from "../db/schedules";
import { ensureUsageRow } from "../db/usage";
import { adminClientForShop, type AdminClient } from "../shopify/graphql";
import { GET_PRODUCTS_TAGS_BY_IDS } from "../shopify/queries";
import { PLANS, effectivePlan } from "../shopify/billing";
import { buildPriceChange, toCents } from "./pricing";
import { parseImportCsv, buildItemsFromCsv, CsvError } from "./csv";
import { fetchTargetProducts, statusAllowed, type TargetProduct } from "./product-selection";
import { currentMonth } from "../utils/time";
import {
  fetchCatalogPrices,
  isPriceListTarget,
  stampCatalogSnapshot,
  withCatalogPrices,
} from "./price-list";

export class JobError extends Error {}

// ── Item builders ────────────────────────────────────────────────────────────

export function buildPriceItems(rule: PriceRule, products: TargetProduct[]): NewJobItem[] {
  const items: NewJobItem[] = [];
  for (const product of products) {
    for (const variant of product.variants) {
      const change = buildPriceChange(rule, variant);
      items.push({
        productId: product.id,
        productTitle: product.title,
        variantId: variant.id,
        variantTitle: variant.title,
        sku: variant.sku,
        oldPrice: variant.price,
        newPrice: change.newPrice,
        oldCompareAtPrice: variant.compareAtPrice,
        newCompareAtPrice: change.newCompareAtPrice,
        status: change.valid ? "pending" : "skipped",
        warning: change.warning,
        errorMessage: change.error,
      });
    }
  }
  return items;
}

export function computeNewTags(op: TagOperation, oldTags: string[]): string[] {
  switch (op.op) {
    case "add":
      return [...new Set([...oldTags, ...op.tags])];
    case "remove":
    case "clear": {
      const remove = new Set(op.tags.map((t) => t.toLowerCase()));
      return oldTags.filter((t) => !remove.has(t.toLowerCase()));
    }
    case "replace": {
      const from = op.from.toLowerCase();
      return [...new Set(oldTags.map((t) => (t.toLowerCase() === from ? op.to : t)))];
    }
  }
}

export function buildTagItems(op: TagOperation, products: TargetProduct[]): NewJobItem[] {
  return products.map((product) => {
    const newTags = computeNewTags(op, product.tags);
    const unchanged =
      newTags.length === product.tags.length &&
      newTags.every((t, i) => t === product.tags[i]);
    return {
      productId: product.id,
      productTitle: product.title,
      oldTags: product.tags,
      newTags,
      status: unchanged ? "skipped" : "pending",
      errorMessage: unchanged ? "No tag change for this product — skipped" : null,
    } satisfies NewJobItem;
  });
}

// ── Advanced settings: tags applied while the change is active ───────────────

function hasTagOps(a?: AdvancedSettings): boolean {
  return !!(a && ((a.addTags && a.addTags.length) || (a.removeTags && a.removeTags.length)));
}

function applyAdvancedTags(advanced: AdvancedSettings, oldTags: string[]): string[] {
  let tags = oldTags;
  if (advanced.addTags?.length) tags = computeNewTags({ op: "add", tags: advanced.addTags }, tags);
  if (advanced.removeTags?.length)
    tags = computeNewTags({ op: "remove", tags: advanced.removeTags }, tags);
  return tags;
}

/**
 * Build product-level tag items for the §5 "add/remove tags while active"
 * options. They ride along in the same job as the price items, so the
 * scheduled rollback removes the added tags (and restores removed ones).
 */
export function buildAdvancedTagItems(
  advanced: AdvancedSettings,
  products: Array<{ id: string; title: string; tags: string[] }>,
): NewJobItem[] {
  if (!hasTagOps(advanced)) return [];
  const items: NewJobItem[] = [];
  for (const p of products) {
    const newTags = applyAdvancedTags(advanced, p.tags);
    const unchanged =
      newTags.length === p.tags.length && newTags.every((t, i) => t === p.tags[i]);
    if (unchanged) continue;
    items.push({
      productId: p.id,
      productTitle: p.title,
      oldTags: p.tags,
      newTags,
      status: "pending",
    });
  }
  return items;
}

/** Fetch current tags for a bounded set of product GIDs (chunks of 100). */
async function fetchProductTags(
  admin: AdminClient,
  productIds: string[],
): Promise<Array<{ id: string; title: string; tags: string[] }>> {
  const out: Array<{ id: string; title: string; tags: string[] }> = [];
  const ids = [...new Set(productIds)].filter((id) => id && id !== "unknown");
  for (let i = 0; i < ids.length; i += 100) {
    const data = await admin.request<{
      nodes: Array<{ id: string; title: string; tags: string[] } | null>;
    }>(GET_PRODUCTS_TAGS_BY_IDS, { ids: ids.slice(i, i + 100) });
    for (const n of data.nodes) if (n?.id) out.push({ id: n.id, title: n.title, tags: n.tags ?? [] });
  }
  return out;
}

function normalizeAdvanced(a?: AdvancedSettings): AdvancedSettings | undefined {
  if (!a) return undefined;
  const addTags = (a.addTags ?? []).map((t) => t.trim()).filter(Boolean);
  const removeTags = (a.removeTags ?? []).map((t) => t.trim()).filter(Boolean);
  const out: AdvancedSettings = {};
  if (addTags.length) out.addTags = addTags;
  if (removeTags.length) out.removeTags = removeTags;
  if (a.blockDiscounts) out.blockDiscounts = true;
  return Object.keys(out).length ? out : undefined;
}

// ── Individual (explicit per-variant) edits ──────────────────────────────────

export interface IndividualEdit {
  variantId: string;
  productId: string;
  productTitle: string;
  variantTitle: string;
  sku: string | null;
  oldPrice: string;
  oldCompareAt: string | null;
  price: string;
  compareAt: string;
}

/** Turn explicit per-variant edits into price job items (only changed rows). */
export function buildIndividualItems(edits: IndividualEdit[]): NewJobItem[] {
  const items: NewJobItem[] = [];
  for (const e of edits) {
    const priceChanged = e.price.trim() !== "" && e.price.trim() !== e.oldPrice;
    const compareChanged = e.compareAt.trim() !== (e.oldCompareAt ?? "");
    if (!priceChanged && !compareChanged) continue;

    const newPriceStr = e.price.trim() === "" ? e.oldPrice : e.price.trim();
    const priceCents = toCents(newPriceStr);
    if (priceCents === null || priceCents <= 0) continue; // skip invalid

    let newCompareAt: string | null = e.compareAt.trim() === "" ? null : e.compareAt.trim();
    if (newCompareAt !== null) {
      const c = toCents(newCompareAt);
      if (c === null || c <= 0) newCompareAt = e.oldCompareAt; // ignore invalid edit
    }

    const warning =
      newCompareAt !== null && (toCents(newCompareAt) ?? 0) <= priceCents
        ? "Compare-at price is not higher than the price"
        : null;

    items.push({
      productId: e.productId,
      productTitle: e.productTitle,
      variantId: e.variantId,
      variantTitle: e.variantTitle,
      sku: e.sku,
      oldPrice: e.oldPrice,
      newPrice: newPriceStr,
      oldCompareAtPrice: e.oldCompareAt,
      newCompareAtPrice: newCompareAt,
      status: "pending",
      warning,
    });
  }
  return items;
}

// ── Catalog (market / B2B / POS price list) targets ──────────────────────────

/**
 * Build rule-based price items for the job's target. For a catalog target the
 * catalog's current prices are read first: they become the "old" price (and the
 * rollback snapshot), and — when the job starts from the catalog price — the
 * value the rule is applied to, in the catalog's currency.
 */
async function buildPriceItemsForTarget(
  admin: AdminClient,
  rule: PriceRule,
  products: TargetProduct[],
  target?: PriceTarget,
): Promise<NewJobItem[]> {
  if (!isPriceListTarget(target)) return buildPriceItems(rule, products);
  const variantIds = products.flatMap((p) => p.variants.map((v) => v.id));
  const catalog = await fetchCatalogPrices(admin, target.priceListId, variantIds);
  const source = target.basis === "catalog" ? withCatalogPrices(products, catalog) : products;
  const items = buildPriceItems(rule, source);
  stampCatalogSnapshot(items, catalog);
  return items;
}

/** Explicit-price items (individual / CSV): record the catalog snapshot only. */
async function stampItemsForTarget(
  admin: AdminClient,
  items: NewJobItem[],
  target?: PriceTarget,
): Promise<void> {
  if (!isPriceListTarget(target)) return;
  const variantIds = items.filter((i) => i.variantId).map((i) => i.variantId as string);
  if (variantIds.length === 0) return;
  stampCatalogSnapshot(items, await fetchCatalogPrices(admin, target.priceListId, variantIds));
}

// ── Preview creation (synchronous — merchant confirms before anything runs) ──

export interface PreviewResult {
  jobId: number;
  /** "sync" = preview ready now; "async" = building via a bulk operation */
  mode: "sync" | "async";
  totalItems: number;
  truncated: boolean;
}

/**
 * Manual selections carry explicit product GIDs from the native resource
 * picker (a bounded set) → build synchronously for an instant preview.
 * Every filter-based mode can match an unbounded catalog → enumerate
 * asynchronously via a Shopify bulk operation.
 */
export function isBoundedManualSelection(filter: ProductFilter): boolean {
  return (
    filter.mode === "manual" && Array.isArray(filter.productIds) && filter.productIds.length > 0
  );
}

export interface PriceJobMeta {
  title?: string;
  method?: PriceMethod;
  revertAt?: number;
  revertTimezone?: string;
  advanced?: AdvancedSettings;
  priceTarget?: PriceTarget;
}

export async function createPricePreviewJob(
  env: Env,
  shop: ShopRecord,
  input: { rule: PriceRule; filter: ProductFilter; source?: JobRecord["source"] } & PriceJobMeta,
): Promise<PreviewResult> {
  const meta: PriceJobMeta = {
    title: input.title,
    method: input.method,
    revertAt: input.revertAt,
    revertTimezone: input.revertTimezone,
    advanced: input.advanced,
    priceTarget: input.priceTarget,
  };

  // Try a fast synchronous fetch first so small/medium catalogs preview
  // instantly. Manual picks are already bounded (use the full cap); filter
  // modes probe up to SYNC_PREVIEW_CAP and only fall back to the bulk-operation
  // pipeline (≈12s+ poll latency) when the catalog is genuinely large.
  const manual = isBoundedManualSelection(input.filter);
  const admin = adminClientForShop(shop, env);
  const selection = await fetchTargetProducts(
    admin,
    input.filter,
    manual ? MAX_JOB_VARIANTS : SYNC_PREVIEW_CAP,
  );

  if (!manual && selection.truncated) {
    // Larger than the sync cap → enumerate asynchronously in the queue, which
    // reads `advanced`/`revertAt` from the payload.
    const jobId = await startBulkSelectionJob(env, shop, {
      type: "price_update",
      source: input.source ?? "manual",
      payload: { kind: "price", rule: input.rule, filter: input.filter, ...meta },
      finalizeMode: "preview",
    });
    return { jobId, mode: "async", totalItems: 0, truncated: false };
  }

  if (selection.variantCount === 0) {
    throw new JobError("No variants matched your selection. Adjust the filter and try again.");
  }

  const items = await buildPriceItemsForTarget(admin, input.rule, selection.products, meta.priceTarget);
  if (items.length === 0) {
    throw new JobError(
      "None of the selected products has a price in this catalog. Check that they are included in it.",
    );
  }
  if (meta.advanced) items.push(...buildAdvancedTagItems(meta.advanced, selection.products));
  const actionable = items.filter((i) => i.status !== "skipped").length;

  const payload: JobPayload = {
    kind: "price",
    rule: input.rule,
    filter: input.filter,
    truncated: selection.truncated,
    ...meta,
  };
  const jobId = await createJob(env.DB, {
    shopId: shop.id,
    type: "price_update",
    status: "preview",
    source: input.source ?? "manual",
    payload,
    totalItems: actionable,
  });
  await insertJobItems(env.DB, jobId, items);
  return { jobId, mode: "sync", totalItems: actionable, truncated: selection.truncated };
}

export async function createTagPreviewJob(
  env: Env,
  shop: ShopRecord,
  input: {
    operation: TagOperation;
    filter: ProductFilter;
    source?: JobRecord["source"];
    title?: string;
  },
): Promise<PreviewResult> {
  const title = input.title?.trim().slice(0, 200) || undefined;

  // Synchronous fast path for small/medium selections; bulk op only above the cap.
  const manual = isBoundedManualSelection(input.filter);
  const admin = adminClientForShop(shop, env);
  const selection = await fetchTargetProducts(
    admin,
    input.filter,
    manual ? MAX_JOB_VARIANTS : SYNC_PREVIEW_CAP,
  );

  if (!manual && selection.truncated) {
    const jobId = await startBulkSelectionJob(env, shop, {
      type: "tag_update",
      source: input.source ?? "manual",
      payload: { kind: "tag", operation: input.operation, filter: input.filter, title },
      finalizeMode: "preview",
    });
    return { jobId, mode: "async", totalItems: 0, truncated: false };
  }

  if (selection.products.length === 0) {
    throw new JobError("No products matched your selection. Adjust the filter and try again.");
  }

  const items = buildTagItems(input.operation, selection.products);
  const actionable = items.filter((i) => i.status !== "skipped").length;
  if (actionable === 0) {
    throw new JobError("The selected products already have the requested tags — nothing to do.");
  }

  const payload: JobPayload = {
    kind: "tag",
    operation: input.operation,
    filter: input.filter,
    truncated: selection.truncated,
    title,
  };
  const jobId = await createJob(env.DB, {
    shopId: shop.id,
    type: "tag_update",
    status: "preview",
    source: input.source ?? "manual",
    payload,
    totalItems: actionable,
  });
  await insertJobItems(env.DB, jobId, items);
  return { jobId, mode: "sync", totalItems: actionable, truncated: selection.truncated };
}

// ── Unified wizard entry point ───────────────────────────────────────────────

export interface PriceChangeInput {
  title: string;
  method: PriceMethod;
  /** sale/rules */
  rule?: PriceRule;
  filter?: ProductFilter;
  /** individual */
  edits?: IndividualEdit[];
  /** csv */
  csvText?: string;
  /** when */
  runMode: "now" | "later";
  runAtUtc?: number;
  timezone?: string;
  /** revert */
  revertAtUtc?: number;
  revertTimezone?: string;
  advanced?: AdvancedSettings;
  /** market/B2B/POS price list, or base prices */
  priceTarget?: PriceTarget;
  source?: JobRecord["source"];
}

export interface PriceChangeResult {
  jobId: number;
  /** "sync" → preview ready; "async" → building; "scheduled" → runs later */
  mode: "sync" | "async" | "scheduled";
}

/**
 * The one entry point the wizard calls. Dispatches by method + when, reusing
 * the existing builders. Every path produces a `price_update` job whose payload
 * carries the wizard metadata (title/method/revertAt/advanced) so the queue
 * consumer can schedule the auto-revert and the jobs UI can label it.
 */
export async function createPriceChangeJob(
  env: Env,
  shop: ShopRecord,
  input: PriceChangeInput,
): Promise<PriceChangeResult> {
  const advanced = normalizeAdvanced(input.advanced);
  const title = input.title?.trim().slice(0, 200) || undefined;

  // Validate the revert time relative to when the change goes live.
  if (input.revertAtUtc !== undefined) {
    const liveAt = input.runMode === "later" ? (input.runAtUtc ?? Date.now()) : Date.now();
    if (input.revertAtUtc <= liveAt + 30_000) {
      throw new JobError("The revert time must be after the change goes live.");
    }
  }

  const meta: PriceJobMeta = {
    title,
    method: input.method,
    revertAt: input.revertAtUtc,
    revertTimezone: input.revertTimezone ?? input.timezone,
    advanced,
    priceTarget: input.priceTarget,
  };

  if (input.runMode === "later") {
    const jobId = await scheduleChange(env, shop, input, meta);
    return { jobId, mode: "scheduled" };
  }

  switch (input.method) {
    case "sale":
    case "rules": {
      if (!input.rule || !input.filter)
        throw new JobError("Choose a price rule and which products to change.");
      const r = await createPricePreviewJob(env, shop, {
        rule: input.rule,
        filter: input.filter,
        source: input.source ?? "manual",
        ...meta,
      });
      return { jobId: r.jobId, mode: r.mode };
    }
    case "individual":
      return { jobId: await createIndividualPreviewJob(env, shop, input, meta), mode: "sync" };
    case "csv":
      return { jobId: await createCsvPreviewJob(env, shop, input, meta), mode: "sync" };
    default:
      throw new JobError("Choose how prices should change.");
  }
}

async function createIndividualPreviewJob(
  env: Env,
  shop: ShopRecord,
  input: PriceChangeInput,
  meta: PriceJobMeta,
): Promise<number> {
  const items = buildIndividualItems(input.edits ?? []);
  if (items.length === 0)
    throw new JobError("No price changes to apply — edit at least one price.");
  await stampItemsForTarget(adminClientForShop(shop, env), items, meta.priceTarget);

  if (meta.advanced && hasTagOps(meta.advanced)) {
    const admin = adminClientForShop(shop, env);
    const productIds = items.filter((i) => i.variantId).map((i) => i.productId);
    items.push(...buildAdvancedTagItems(meta.advanced, await fetchProductTags(admin, productIds)));
  }

  const actionable = items.filter((i) => i.status !== "skipped").length;
  const jobId = await createJob(env.DB, {
    shopId: shop.id,
    type: "price_update",
    status: "preview",
    source: input.source ?? "manual",
    payload: { kind: "price", ...meta },
    totalItems: actionable,
  });
  await insertJobItems(env.DB, jobId, items);
  return jobId;
}

async function createCsvPreviewJob(
  env: Env,
  shop: ShopRecord,
  input: PriceChangeInput,
  meta: PriceJobMeta,
): Promise<number> {
  const items = await buildCsvItems(env, shop, input.csvText ?? "", meta.advanced);
  await stampItemsForTarget(adminClientForShop(shop, env), items, meta.priceTarget);
  const actionable = items.filter((i) => i.status !== "skipped").length;
  if (actionable === 0)
    throw new JobError("No valid rows to import — check the file's variant IDs/SKUs and prices.");
  const jobId = await createJob(env.DB, {
    shopId: shop.id,
    type: "price_update",
    status: "preview",
    source: input.source ?? "csv",
    payload: { kind: "price", method: "csv", ...meta },
    totalItems: actionable,
  });
  await insertJobItems(env.DB, jobId, items);
  return jobId;
}

async function buildCsvItems(
  env: Env,
  shop: ShopRecord,
  csvText: string,
  advanced?: AdvancedSettings,
): Promise<NewJobItem[]> {
  const admin = adminClientForShop(shop, env);
  let items: NewJobItem[];
  try {
    items = await buildItemsFromCsv(admin, parseImportCsv(csvText));
  } catch (err) {
    if (err instanceof CsvError) throw new JobError(err.message);
    throw err;
  }
  if (advanced && hasTagOps(advanced)) {
    const productIds = items
      .filter((i) => i.variantId && i.productId !== "unknown")
      .map((i) => i.productId);
    items.push(...buildAdvancedTagItems(advanced, await fetchProductTags(admin, productIds)));
  }
  return items;
}

/** Create a scheduled price-change job (returns its id). */
async function scheduleChange(
  env: Env,
  shop: ShopRecord,
  input: PriceChangeInput,
  meta: PriceJobMeta,
): Promise<number> {
  const runAtUtc = input.runAtUtc;
  if (runAtUtc === undefined) throw new JobError("Choose when the change should run.");
  if (runAtUtc < Date.now() - 60_000) throw new JobError("The scheduled time is in the past.");
  const timezone = input.timezone ?? "UTC";

  // sale/rules → rebuild from a fresh snapshot at run time.
  if (input.method === "sale" || input.method === "rules") {
    if (!input.rule || !input.filter)
      throw new JobError("Choose a price rule and which products to change.");
    const jobId = await createJob(env.DB, {
      shopId: shop.id,
      type: "price_update",
      status: "scheduled",
      source: "schedule",
      payload: { kind: "price", rule: input.rule, filter: input.filter, ...meta },
    });
    await createSchedule(env.DB, { shopId: shop.id, type: "job_run", runAt: runAtUtc, timezone, jobId });
    return jobId;
  }

  // individual/csv → freeze explicit items now, run them at the scheduled time.
  const items =
    input.method === "individual"
      ? buildIndividualItems(input.edits ?? [])
      : await buildCsvItems(env, shop, input.csvText ?? "", meta.advanced);
  if (input.method === "individual" && meta.advanced && hasTagOps(meta.advanced)) {
    const admin = adminClientForShop(shop, env);
    const productIds = items.filter((i) => i.variantId).map((i) => i.productId);
    items.push(...buildAdvancedTagItems(meta.advanced, await fetchProductTags(admin, productIds)));
  }
  await stampItemsForTarget(adminClientForShop(shop, env), items, meta.priceTarget);
  const actionable = items.filter((i) => i.status !== "skipped").length;
  if (actionable === 0) throw new JobError("Nothing to schedule — add at least one price change.");

  const jobId = await createJob(env.DB, {
    shopId: shop.id,
    type: "price_update",
    status: "scheduled",
    source: "schedule",
    payload: { kind: "price", method: input.method, prebuilt: true, ...meta },
    totalItems: actionable,
  });
  await insertJobItems(env.DB, jobId, items);
  await createSchedule(env.DB, { shopId: shop.id, type: "job_run", runAt: runAtUtc, timezone, jobId });
  return jobId;
}

// ── Bulk-operation selection pipeline (consumed by the queue) ────────────────

/**
 * Create a 'building' job and kick off the bulk-operation selection pipeline.
 * Items are enumerated asynchronously in the queue; the job ends in 'preview'
 * (run-now) or 'queued' + enqueued (scheduled), per finalizeMode.
 */
export async function startBulkSelectionJob(
  env: Env,
  shop: ShopRecord,
  input: {
    type: "price_update" | "tag_update";
    source: JobRecord["source"];
    payload: PriceJobPayload | TagJobPayload;
    finalizeMode: "preview" | "apply";
  },
): Promise<number> {
  const payload: JobPayload = {
    ...input.payload,
    bulk: { status: "kicking_off", finalizeMode: input.finalizeMode },
  };
  const jobId = await createJob(env.DB, {
    shopId: shop.id,
    type: input.type,
    status: "building",
    source: input.source,
    payload,
  });
  await env.JOB_QUEUE.send({ kind: "bulk_kickoff", shopId: shop.id, jobId, purpose: "select" });
  return jobId;
}

/** Turn an existing 'scheduled' job into a bulk-driven 'building' job. */
export async function kickoffScheduledBulkSelection(
  env: Env,
  shop: ShopRecord,
  job: JobRecord,
): Promise<void> {
  await mergeBulkState(env.DB, job.id, { status: "kicking_off", finalizeMode: "apply" });
  await updateJobStatus(env.DB, job.id, "building");
  await env.JOB_QUEUE.send({ kind: "bulk_kickoff", shopId: shop.id, jobId: job.id, purpose: "select" });
}

/** Build + insert items for one ingest chunk (status-filtered client-side). */
export async function appendBulkSelectionItems(
  env: Env,
  shop: ShopRecord,
  job: JobRecord,
  products: TargetProduct[],
): Promise<void> {
  const payload = JSON.parse(job.payload_json ?? "{}") as PriceJobPayload | TagJobPayload;
  if (!payload.filter) return;
  const allowed = products.filter((p) => statusAllowed(p, payload.filter!));
  if (allowed.length === 0) return;

  const items =
    payload.kind === "price"
      ? await buildPriceItemsForTarget(
          adminClientForShop(shop, env),
          payload.rule!,
          allowed,
          payload.priceTarget,
        )
      : buildTagItems(payload.operation, allowed);
  if (payload.kind === "price" && payload.advanced) {
    items.push(...buildAdvancedTagItems(payload.advanced, allowed));
  }
  await insertJobItems(env.DB, job.id, items);
}

/** All chunks ingested → set totals, dedupe, flip to preview or apply. */
export async function finalizeBulkSelection(
  env: Env,
  shop: ShopRecord,
  job: JobRecord,
): Promise<void> {
  const payload = JSON.parse(job.payload_json ?? "{}") as
    | (PriceJobPayload & { bulk?: { finalizeMode?: "preview" | "apply" } })
    | (TagJobPayload & { bulk?: { finalizeMode?: "preview" | "apply" } });

  await dedupeVariantItems(env.DB, job.id);
  const actionable = await countActionableItems(env.DB, job.id);

  if (actionable === 0) {
    await updateJobStatus(env.DB, job.id, "completed", {
      completedAt: Date.now(),
      errorMessage:
        payload.kind === "tag"
          ? "No products needed the requested tag change."
          : "No variants matched your selection.",
    });
    return;
  }

  await setJobTotals(env.DB, job.id, actionable);

  const finalizeMode = payload.bulk?.finalizeMode ?? "preview";
  if (finalizeMode === "apply") {
    await assertUsageAllowance(env, shop, actionable);
    await updateJobStatus(env.DB, job.id, "queued");
    await enqueueJobBatches(env, shop.id, job.id);
  } else {
    await updateJobStatus(env.DB, job.id, "preview");
  }
}

// ── Confirmation: usage check + enqueue ──────────────────────────────────────

export async function confirmJob(env: Env, shop: ShopRecord, jobId: number): Promise<void> {
  const job = await getJobForShop(env.DB, shop.id, jobId);
  if (!job) throw new JobError("Job not found.");
  if (job.status !== "preview") throw new JobError(`Job is ${job.status}, not awaiting confirmation.`);

  await assertUsageAllowance(env, shop, job.total_items);

  await updateJobStatus(env.DB, jobId, "queued");
  await enqueueJobBatches(env, shop.id, jobId);
}

/** Throws when the monthly quota can't cover `count` more updates. */
export async function assertUsageAllowance(
  env: Env,
  shop: ShopRecord,
  count: number,
): Promise<void> {
  const usage = await ensureUsageRow(
    env.DB,
    shop.id,
    currentMonth(),
    PLANS[effectivePlan(shop)].monthlyUpdateLimit,
  );
  const remaining = usage.updates_limit - usage.updates_used;
  if (count > remaining) {
    throw new JobError(
      `This job needs ${count} updates but only ${Math.max(remaining, 0)} remain in your ` +
        `monthly quota (${usage.updates_limit}). ` +
        (shop.plan === "free" ? "Upgrade to Pro in Plans for a higher limit." : ""),
    );
  }
}

/** Slice pending items into queue messages of PROCESS_BATCH_SIZE. */
export async function enqueueJobBatches(env: Env, shopId: number, jobId: number): Promise<void> {
  const pendingIds = await getPendingItemIds(env.DB, jobId);
  if (pendingIds.length === 0) {
    await updateJobStatus(env.DB, jobId, "completed", { completedAt: Date.now() });
    return;
  }
  const messages: Array<{ body: { kind: "process_job_items"; shopId: number; jobId: number; itemIds: number[] } }> = [];
  for (let i = 0; i < pendingIds.length; i += PROCESS_BATCH_SIZE) {
    messages.push({
      body: {
        kind: "process_job_items",
        shopId,
        jobId,
        itemIds: pendingIds.slice(i, i + PROCESS_BATCH_SIZE),
      },
    });
  }
  // sendBatch accepts up to 100 messages per call.
  for (let i = 0; i < messages.length; i += 100) {
    await env.JOB_QUEUE.sendBatch(messages.slice(i, i + 100));
  }
}

// ── Scheduling (Pro) ─────────────────────────────────────────────────────────

/**
 * Create a job that runs later. Items are built at run time (fresh price
 * snapshot), so the payload carries the rule + filter, not the items.
 */
export async function scheduleJobForLater(
  env: Env,
  shop: ShopRecord,
  input: {
    payload: JobPayload;
    type: "price_update" | "tag_update";
    runAtUtc: number;
    timezone: string;
  },
): Promise<number> {
  if (input.runAtUtc < Date.now() - 60_000) {
    throw new JobError("The scheduled time is in the past.");
  }
  const jobId = await createJob(env.DB, {
    shopId: shop.id,
    type: input.type,
    status: "scheduled",
    source: "schedule",
    payload: input.payload,
  });
  await createSchedule(env.DB, {
    shopId: shop.id,
    type: "job_run",
    runAt: input.runAtUtc,
    timezone: input.timezone,
    jobId,
  });
  return jobId;
}

// ── Rollback ─────────────────────────────────────────────────────────────────

const ROLLBACKABLE_TYPES = new Set([
  "price_update",
  "tag_update",
  "campaign_apply",
  "csv_import",
]);

/**
 * Build a rollback job that restores the *stored snapshot* (old values from
 * job_items) — never recalculated. The rollback itself goes through the same
 * preview → confirm flow.
 */
export async function createRollbackJob(
  env: Env,
  shop: ShopRecord,
  sourceJobId: number,
): Promise<{ jobId: number; totalItems: number }> {
  const source = await getJobForShop(env.DB, shop.id, sourceJobId);
  if (!source) throw new JobError("Source job not found.");
  if (!ROLLBACKABLE_TYPES.has(source.type))
    throw new JobError(`Jobs of type ${source.type} cannot be rolled back.`);
  if (!["completed", "completed_with_errors"].includes(source.status))
    throw new JobError("Only completed jobs can be rolled back.");

  const completedItems = await getAllJobItems(env.DB, sourceJobId, "completed");
  if (completedItems.length === 0)
    throw new JobError("No successfully updated items to roll back.");

  const items: NewJobItem[] = completedItems.map((it) => ({
    productId: it.product_id,
    productTitle: it.product_title,
    variantId: it.variant_id,
    variantTitle: it.variant_title,
    sku: it.sku,
    // Reverse direction: the snapshot becomes the target.
    oldPrice: it.new_price,
    newPrice: it.old_price,
    oldCompareAtPrice: it.new_compare_at_price,
    newCompareAtPrice: it.old_compare_at_price,
    oldTags: it.new_tags_json ? (JSON.parse(it.new_tags_json) as string[]) : null,
    newTags: it.old_tags_json ? (JSON.parse(it.old_tags_json) as string[]) : null,
    // Price-list jobs: tells the rollback whether to restore a fixed price.
    priceOrigin: it.price_origin ?? null,
    status: "pending",
  }));

  const sourcePayload = source.payload_json
    ? (JSON.parse(source.payload_json) as { priceTarget?: PriceTarget })
    : null;

  const jobId = await createJob(env.DB, {
    shopId: shop.id,
    type: "rollback",
    status: "preview",
    source: "rollback",
    payload: { kind: "rollback", sourceJobId, priceTarget: sourcePayload?.priceTarget },
    totalItems: items.length,
  });
  await insertJobItems(env.DB, jobId, items);
  return { jobId, totalItems: items.length };
}

/**
 * Auto-revert executor (called by the cron for a `job_revert` schedule): build
 * the rollback and run it immediately, without a preview or a usage check —
 * restoring the original prices is a system action, never quota-blocked.
 */
export async function runRollbackNow(
  env: Env,
  shop: ShopRecord,
  sourceJobId: number,
): Promise<number> {
  const { jobId } = await createRollbackJob(env, shop, sourceJobId);
  await updateJobStatus(env.DB, jobId, "queued");
  await enqueueJobBatches(env, shop.id, jobId);
  return jobId;
}

// ── Retry / cancel ───────────────────────────────────────────────────────────

export async function retryFailedItems(env: Env, shop: ShopRecord, jobId: number): Promise<number> {
  const job = await getJobForShop(env.DB, shop.id, jobId);
  if (!job) throw new JobError("Job not found.");
  if (!["completed_with_errors", "failed"].includes(job.status))
    throw new JobError("Only jobs with failures can be retried.");

  const reset = await resetFailedItems(env.DB, jobId);
  if (reset === 0) throw new JobError("No failed items to retry.");

  await assertUsageAllowance(env, shop, reset);
  await updateJobStatus(env.DB, jobId, "queued");
  await enqueueJobBatches(env, shop.id, jobId);
  return reset;
}

export async function cancelJob(env: Env, shop: ShopRecord, jobId: number): Promise<void> {
  const job = await getJobForShop(env.DB, shop.id, jobId);
  if (!job) throw new JobError("Job not found.");
  if (!["preview", "building", "scheduled", "queued"].includes(job.status))
    throw new JobError("Only preview, preparing, scheduled or queued jobs can be cancelled.");

  await updateJobStatus(env.DB, jobId, "cancelled", { completedAt: Date.now() });
  await cancelSchedulesForJob(env.DB, jobId);
}

// ── Scheduled-job item building (called from the queue consumer) ─────────────

/**
 * At run time, materialize items for a scheduled job using a *fresh* product
 * snapshot, then enqueue the processing batches. Returns the actionable count.
 */
export async function buildScheduledJobItems(
  env: Env,
  shop: ShopRecord,
  job: JobRecord,
): Promise<number> {
  const payload = JSON.parse(job.payload_json ?? "{}") as JobPayload;

  // Individual / CSV jobs had their items inserted at creation time — just
  // run usage check + enqueue (no re-fetch, the explicit values are frozen).
  if (payload.kind === "price" && payload.prebuilt) {
    const actionable = await countActionableItems(env.DB, job.id);
    if (actionable === 0) {
      await updateJobStatus(env.DB, job.id, "completed", {
        completedAt: Date.now(),
        errorMessage: "Nothing to apply at run time — no changes made.",
      });
      return 0;
    }
    await assertUsageAllowance(env, shop, actionable);
    await setJobTotals(env.DB, job.id, actionable);
    await updateJobStatus(env.DB, job.id, "queued");
    await enqueueJobBatches(env, shop.id, job.id);
    return actionable;
  }

  const admin = adminClientForShop(shop, env);

  // Same approach as the preview: fetch small and medium selections directly so
  // the job starts within seconds. Only a filter that matches more than the
  // sync cap goes through a Shopify bulk operation (which takes a minute or so).
  let selection: Awaited<ReturnType<typeof fetchTargetProducts>> | undefined;
  if ((payload.kind === "price" || payload.kind === "tag") && payload.filter) {
    const manual = isBoundedManualSelection(payload.filter);
    selection = await fetchTargetProducts(
      admin,
      payload.filter,
      manual ? MAX_JOB_VARIANTS : SYNC_PREVIEW_CAP,
    );
    if (!manual && selection.truncated) {
      await kickoffScheduledBulkSelection(env, shop, job);
      return 0;
    }
  }

  let items: NewJobItem[];
  if (payload.kind === "price") {
    if (!selection || !payload.rule) throw new JobError("Scheduled price job is missing its rule or selection.");
    items = await buildPriceItemsForTarget(admin, payload.rule, selection.products, payload.priceTarget);
    if (payload.advanced) items.push(...buildAdvancedTagItems(payload.advanced, selection.products));
  } else if (payload.kind === "tag") {
    if (!selection) throw new JobError("Scheduled tag job is missing its selection.");
    items = buildTagItems(payload.operation, selection.products);
  } else {
    throw new JobError(`Cannot build items for payload kind ${(payload as { kind: string }).kind}`);
  }

  const actionable = items.filter((i) => i.status !== "skipped").length;
  if (actionable === 0) {
    await updateJobStatus(env.DB, job.id, "completed", {
      completedAt: Date.now(),
      errorMessage: "Nothing matched at run time — no changes made.",
    });
    return 0;
  }

  await assertUsageAllowance(env, shop, actionable);
  await insertJobItems(env.DB, job.id, items);
  await setJobTotals(env.DB, job.id, actionable);
  await updateJobStatus(env.DB, job.id, "queued");
  await enqueueJobBatches(env, shop.id, job.id);
  return actionable;
}
