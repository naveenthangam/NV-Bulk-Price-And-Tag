/**
 * Cloudflare Queue consumer — all Shopify mutations happen here, never in a
 * request handler. Each message processes one batch (≤ PROCESS_BATCH_SIZE
 * items), saves progress to D1, and the job auto-finalizes when the last
 * batch lands.
 *
 * Retry strategy:
 *  - transient failures (throttle/network/5xx) → msg.retry() with backoff
 *  - permanent failures (uninstalled shop, cancelled job) → ack + mark items
 *  - after max_retries the platform moves the message to the DLQ; items are
 *    marked failed on the final attempt so jobs still finalize.
 */

import type {
  BulkPurpose,
  IngestCursor,
  JobItemRecord,
  JobRecord,
  PriceJobPayload,
  PriceTarget,
  ProductFilter,
  QueueMessage,
  ShopRecord,
} from "../types";
import { createSchedule, countSchedulesOfType } from "../db/schedules";
import {
  BULK_KICKOFF_MAX_ATTEMPTS,
  BULK_POLL_DELAY_SECONDS,
  R2_MULTIPART_MIN_BYTES,
} from "../types";
import { getShopById } from "../db/shops";
import {
  getJob,
  getJobProductIds,
  getPendingItemsByIds,
  markItems,
  markJobStartedIfNeeded,
  mergeBulkState,
  refreshJobProgress,
  updateJobStatus,
  getAllJobItems,
} from "../db/jobs";
import { activateBlock, deactivateBlock } from "../core/discount-block";
import { incrementUsage } from "../db/usage";
import { adminClientForShop, ShopifyGraphQLError, type AdminClient } from "../shopify/graphql";
import {
  ADD_TAGS,
  BULK_UPDATE_VARIANT_PRICES,
  PRICE_LIST_FIXED_PRICES_ADD,
  PRICE_LIST_FIXED_PRICES_DELETE,
  REMOVE_TAGS,
} from "../shopify/queries";
import {
  appendBulkSelectionItems,
  buildScheduledJobItems,
  finalizeBulkSelection,
  JobError,
  runRollbackNow,
} from "../core/job-service";
import { onCampaignJobFinished } from "../core/campaign-service";
import { ensureFreshToken } from "../shopify/oauth";
import {
  buildSearchQuery,
  fetchTargetProducts,
  statusAllowed,
} from "../core/product-selection";
import {
  buildBulkCollectionQuery,
  buildBulkProductsQuery,
  cancelBulkOp,
  getCurrentBulkOp,
  startBulkQuery,
} from "../core/bulk-ops";
import { ingestChunk } from "../core/bulk-ingest";
import { toCsv, productExportKey, jobReportKey } from "../core/csv";
import { createFileRecord } from "../db/files";
import { currentMonth } from "../utils/time";

/** Thrown for conditions that will never succeed — do not retry. */
class PermanentError extends Error {}

const MAX_ATTEMPTS = 5;

export async function handleQueueBatch(
  batch: MessageBatch<QueueMessage>,
  env: Env,
): Promise<void> {
  for (const msg of batch.messages) {
    try {
      await handleMessage(msg.body, env);
      msg.ack();
    } catch (err) {
      if (err instanceof PermanentError || msg.attempts >= MAX_ATTEMPTS) {
        console.error(`Queue message permanently failed:`, err);
        await markMessageFailed(msg.body, env, err);
        msg.ack();
      } else {
        // Exponential-ish backoff: 30s, 60s, 120s, 240s.
        msg.retry({ delaySeconds: Math.min(30 * 2 ** (msg.attempts - 1), 300) });
      }
    }
  }
}

async function handleMessage(message: QueueMessage, env: Env): Promise<void> {
  switch (message.kind) {
    case "process_job_items":
      return processJobItems(env, message.shopId, message.jobId, message.itemIds);
    case "build_job_items":
      return buildItemsForScheduledJob(env, message.shopId, message.jobId);
    case "run_revert":
      return runScheduledRevert(env, message.shopId, message.jobId);
    case "export_products":
      return exportProducts(env, message.shopId, message.jobId);
    case "export_job_report":
      return exportJobReport(env, message.shopId, message.jobId, message.targetJobId);
    case "bulk_kickoff":
      return bulkKickoff(env, message.shopId, message.jobId, message.purpose);
    case "poll_bulk":
      return pollBulk(env, message.shopId, message.jobId, message.purpose);
    case "ingest_bulk":
      return ingestBulk(env, message.shopId, message.jobId, message.purpose, message.cursor);
  }
}

// ── process_job_items ────────────────────────────────────────────────────────

async function processJobItems(
  env: Env,
  shopId: number,
  jobId: number,
  itemIds: number[],
): Promise<void> {
  const { shop, job } = await loadShopAndJob(env, shopId, jobId);
  if (!job) return; // job deleted — nothing to do
  if (["cancelled", "failed", "completed", "completed_with_errors"].includes(job.status)) {
    return; // job was cancelled/finished while this batch sat in the queue
  }

  await markJobStartedIfNeeded(env.DB, jobId);

  // Only items still pending — makes retried messages idempotent.
  const items = await getPendingItemsByIds(env.DB, jobId, itemIds);
  if (items.length === 0) {
    await finalize(env, jobId);
    return;
  }

  const admin = adminClientForShop(shop, env);
  const priceItems = items.filter((i) => i.variant_id !== null);
  const tagItems = items.filter((i) => i.variant_id === null);

  // Market/B2B/POS jobs write to a catalog's price list instead of base prices.
  const payload = job.payload_json ? (JSON.parse(job.payload_json) as { priceTarget?: PriceTarget }) : {};
  const priceTarget = payload.priceTarget;
  const isRollback = job.type === "rollback";

  let completedCount = 0;
  completedCount += await processPriceItems(env, admin, priceItems, priceTarget, isRollback);
  completedCount += await processTagItems(env, admin, tagItems);

  if (completedCount > 0) {
    await incrementUsage(env.DB, shopId, currentMonth(), completedCount);
  }
  await finalize(env, jobId);
}

/** Group variant-price items by product and call productVariantsBulkUpdate. */
async function processPriceItems(
  env: Env,
  admin: AdminClient,
  items: JobItemRecord[],
  priceTarget?: PriceTarget,
  isRollback = false,
): Promise<number> {
  if (items.length === 0) return 0;
  // Market / B2B / POS target → write fixed prices to the catalog's price list.
  if (priceTarget?.kind === "pricelist" && priceTarget.priceListId) {
    return processPriceListItems(env, admin, items, priceTarget, isRollback);
  }

  let completed = 0;
  const byProduct = new Map<string, JobItemRecord[]>();
  for (const it of items) {
    const list = byProduct.get(it.product_id) ?? [];
    list.push(it);
    byProduct.set(it.product_id, list);
  }

  for (const [productId, group] of byProduct) {
    // Skip items that have no effective price target (defensive).
    const actionable = group.filter((i) => i.new_price !== null || i.new_compare_at_price !== i.old_compare_at_price);

    try {
      const result = await admin.request<{
        productVariantsBulkUpdate: {
          productVariants: Array<{ id: string }> | null;
          userErrors: Array<{ field: string[] | null; message: string }>;
        };
      }>(BULK_UPDATE_VARIANT_PRICES, {
        productId,
        variants: actionable.map((i) => ({
          id: i.variant_id,
          price: i.new_price ?? i.old_price,
          compareAtPrice: i.new_compare_at_price, // null clears compare-at
        })),
      });

      const errors = result.productVariantsBulkUpdate.userErrors;
      if (errors.length === 0) {
        await markItems(env.DB, actionable.map((i) => i.id), "completed");
        completed += actionable.length;
      } else {
        // Map indexed errors (field path like ["variants","2","price"]) back
        // to specific items; anything unmatched fails the whole group.
        const failedIdx = new Set<number>();
        let unmatched = false;
        for (const err of errors) {
          const idxStr = err.field?.find((f) => /^\d+$/.test(f));
          if (idxStr !== undefined) failedIdx.add(parseInt(idxStr, 10));
          else unmatched = true;
        }
        const message = errors.map((e) => e.message).join("; ");
        if (unmatched || failedIdx.size === 0) {
          await markItems(env.DB, actionable.map((i) => i.id), "failed", message);
        } else {
          const failedIds = actionable.filter((_, idx) => failedIdx.has(idx)).map((i) => i.id);
          const okIds = actionable.filter((_, idx) => !failedIdx.has(idx)).map((i) => i.id);
          await markItems(env.DB, failedIds, "failed", message);
          await markItems(env.DB, okIds, "completed");
          completed += okIds.length;
        }
      }
    } catch (err) {
      if (isTransient(err)) throw err; // retry the message (pending items only)
      await markItems(env.DB, actionable.map((i) => i.id), "failed", errMessage(err));
    }
  }
  return completed;
}

/**
 * Market / B2B / POS pricing: set (or, on revert, remove) fixed prices on a
 * catalog's price list. One call handles the whole batch (≤ PROCESS_BATCH_SIZE,
 * well under Shopify's per-call limit). On revert we delete the fixed prices,
 * restoring the catalog's base/relative pricing.
 */
async function processPriceListItems(
  env: Env,
  admin: AdminClient,
  items: JobItemRecord[],
  priceTarget: PriceTarget,
  isRollback: boolean,
): Promise<number> {
  const priceListId = priceTarget.priceListId!;
  const currencyCode = priceTarget.currencyCode || "USD";
  const ids = items.map((i) => i.id);
  const variantIds = items.map((i) => i.variant_id).filter((v): v is string => v !== null);

  try {
    if (isRollback) {
      // Variants that had their own fixed price on this list get it back; the
      // rest lose ours, so Shopify calculates their price from the base again.
      const restore = items.filter((i) => i.price_origin === "FIXED" && i.variant_id && i.new_price);
      const restoreIds = new Set(restore.map((i) => i.id));
      const removeIds = items
        .filter((i) => !restoreIds.has(i.id))
        .map((i) => i.variant_id)
        .filter((v): v is string => v !== null);
      if (restore.length) {
        const prices = restore.map((i) => ({
          variantId: i.variant_id,
          price: { amount: i.new_price, currencyCode },
          ...(i.new_compare_at_price
            ? { compareAtPrice: { amount: i.new_compare_at_price, currencyCode } }
            : {}),
        }));
        const res = await admin.request<{
          priceListFixedPricesAdd: { userErrors: Array<{ message: string }> };
        }>(PRICE_LIST_FIXED_PRICES_ADD, { priceListId, prices });
        const errs = res.priceListFixedPricesAdd.userErrors;
        if (errs.length) throw new PermanentItemError(errs.map((e) => e.message).join("; "));
      }
      if (removeIds.length) {
        const res = await admin.request<{
          priceListFixedPricesDelete: { userErrors: Array<{ message: string }> };
        }>(PRICE_LIST_FIXED_PRICES_DELETE, { priceListId, variantIds: removeIds });
        const errs = res.priceListFixedPricesDelete.userErrors;
        if (errs.length) throw new PermanentItemError(errs.map((e) => e.message).join("; "));
      }
    } else {
      const prices = items.map((i) => ({
        variantId: i.variant_id,
        price: { amount: i.new_price ?? i.old_price, currencyCode },
        ...(i.new_compare_at_price
          ? { compareAtPrice: { amount: i.new_compare_at_price, currencyCode } }
          : {}),
      }));
      const res = await admin.request<{
        priceListFixedPricesAdd: { userErrors: Array<{ message: string }> };
      }>(PRICE_LIST_FIXED_PRICES_ADD, { priceListId, prices });
      const errs = res.priceListFixedPricesAdd.userErrors;
      if (errs.length) throw new PermanentItemError(errs.map((e) => e.message).join("; "));
    }
    await markItems(env.DB, ids, "completed");
    return ids.length;
  } catch (err) {
    if (isTransient(err)) throw err;
    await markItems(env.DB, ids, "failed", errMessage(err));
    return 0;
  }
}

/**
 * Tag items: the stored old→new arrays define an exact diff; we apply it with
 * tagsAdd / tagsRemove so concurrent edits to *other* tags are untouched.
 */
async function processTagItems(
  env: Env,
  admin: AdminClient,
  items: JobItemRecord[],
): Promise<number> {
  let completed = 0;
  for (const item of items) {
    const oldTags: string[] = item.old_tags_json ? JSON.parse(item.old_tags_json) : [];
    const newTags: string[] = item.new_tags_json ? JSON.parse(item.new_tags_json) : [];
    const oldSet = new Set(oldTags);
    const newSet = new Set(newTags);
    const toAdd = newTags.filter((t) => !oldSet.has(t));
    const toRemove = oldTags.filter((t) => !newSet.has(t));

    try {
      if (toAdd.length > 0) {
        const res = await admin.request<{
          tagsAdd: { userErrors: Array<{ message: string }> };
        }>(ADD_TAGS, { id: item.product_id, tags: toAdd });
        if (res.tagsAdd.userErrors.length) {
          throw new PermanentItemError(res.tagsAdd.userErrors.map((e) => e.message).join("; "));
        }
      }
      if (toRemove.length > 0) {
        const res = await admin.request<{
          tagsRemove: { userErrors: Array<{ message: string }> };
        }>(REMOVE_TAGS, { id: item.product_id, tags: toRemove });
        if (res.tagsRemove.userErrors.length) {
          throw new PermanentItemError(res.tagsRemove.userErrors.map((e) => e.message).join("; "));
        }
      }
      await markItems(env.DB, [item.id], "completed");
      completed += 1;
    } catch (err) {
      if (isTransient(err)) throw err;
      await markItems(env.DB, [item.id], "failed", errMessage(err));
    }
  }
  return completed;
}

class PermanentItemError extends Error {}

/** Finalize job + campaign bookkeeping when every item is terminal. */
async function finalize(env: Env, jobId: number): Promise<void> {
  const job = await refreshJobProgress(env.DB, jobId);
  if (!job) return;
  const finished = ["completed", "completed_with_errors"].includes(job.status);
  if (!finished) return;

  // Rollback finished → flag the source job as rolled back + lift any block.
  if (job.type === "rollback" && job.payload_json) {
    const payload = JSON.parse(job.payload_json) as { sourceJobId?: number };
    if (payload.sourceJobId) {
      await updateJobStatus(env.DB, payload.sourceJobId, "rolled_back");
      await maybeUnblockDiscounts(env, job.shop_id, payload.sourceJobId);
    }
  }
  if ((job.type === "campaign_apply" || job.type === "campaign_revert") && job.campaign_id) {
    await onCampaignJobFinished(env, job.type, job.campaign_id, job.failed_items > 0);
  }

  // Auto-revert: a price-change job that carried a `revertAt` schedules a
  // rollback of itself at that time (restores prices + removes added tags).
  if (job.type === "price_update" && job.payload_json) {
    const payload = JSON.parse(job.payload_json) as PriceJobPayload;
    if (payload.kind === "price" && payload.revertAt) {
      const already = await countSchedulesOfType(env.DB, job.id, "job_revert");
      if (already === 0) {
        await createSchedule(env.DB, {
          shopId: job.shop_id,
          type: "job_revert",
          runAt: payload.revertAt,
          timezone: payload.revertTimezone ?? "UTC",
          jobId: job.id,
          payload: { sourceJobId: job.id },
        });
      }
    }
    // §5 "block discount codes" → activate the rejection discount for this job.
    if (payload.kind === "price" && payload.advanced?.blockDiscounts) {
      await maybeBlockDiscounts(env, job.shop_id, job.id);
    }
  }
}

/** Best-effort: activate discount-code blocking for a completed job's products. */
async function maybeBlockDiscounts(env: Env, shopId: number, jobId: number): Promise<void> {
  try {
    const shop = await getShopById(env.DB, shopId);
    if (!shop?.access_token) return;
    const fresh = await ensureFreshToken(env, shop);
    const admin = adminClientForShop(fresh, env);
    const productIds = await getJobProductIds(env.DB, jobId);
    await activateBlock(env, fresh, admin, jobId, productIds);
  } catch (err) {
    console.error(`Discount blocking failed for job ${jobId}:`, err);
  }
}

/** Best-effort: lift discount-code blocking when a blocking job is reverted. */
async function maybeUnblockDiscounts(
  env: Env,
  shopId: number,
  sourceJobId: number,
): Promise<void> {
  try {
    const source = await getJob(env.DB, sourceJobId);
    if (!source?.payload_json) return;
    const payload = JSON.parse(source.payload_json) as PriceJobPayload;
    if (!(payload.kind === "price" && payload.advanced?.blockDiscounts)) return;
    const shop = await getShopById(env.DB, shopId);
    if (!shop?.access_token) return;
    const fresh = await ensureFreshToken(env, shop);
    const admin = adminClientForShop(fresh, env);
    await deactivateBlock(env, fresh, admin, sourceJobId);
  } catch (err) {
    console.error(`Discount unblocking failed for source job ${sourceJobId}:`, err);
  }
}

// ── run_revert (auto-revert at its scheduled time) ───────────────────────────

async function runScheduledRevert(env: Env, shopId: number, jobId: number): Promise<void> {
  const { shop, job } = await loadShopAndJob(env, shopId, jobId);
  if (!job) return;
  // The change is still being applied → retry shortly rather than skip the revert.
  if (["queued", "running", "building"].includes(job.status)) {
    throw new Error(`Job ${jobId} is still running; the revert will retry`);
  }
  // Only revert a change that actually applied (and isn't already undone).
  if (!["completed", "completed_with_errors"].includes(job.status)) return;
  await runRollbackNow(env, shop, job.id);
}

// ── build_job_items (scheduled jobs) ─────────────────────────────────────────

async function buildItemsForScheduledJob(env: Env, shopId: number, jobId: number): Promise<void> {
  const { shop, job } = await loadShopAndJob(env, shopId, jobId);
  if (!job) return;
  if (job.status === "scheduled") {
    // Delivered at the job's run time by the cron's look-ahead.
    await updateJobStatus(env.DB, jobId, "queued");
    job.status = "queued";
  }
  if (job.status !== "queued") return;
  // Items were not built yet for scheduled jobs (status flow:
  // scheduled → queued[build] → queued → running).
  try {
    await buildScheduledJobItems(env, shop, job);
  } catch (err) {
    if (err instanceof JobError) {
      await updateJobStatus(env.DB, jobId, "failed", {
        errorMessage: err.message,
        completedAt: Date.now(),
      });
      return;
    }
    throw err;
  }
}

// ── exports ──────────────────────────────────────────────────────────────────

async function exportProducts(env: Env, shopId: number, jobId: number): Promise<void> {
  const { shop, job } = await loadShopAndJob(env, shopId, jobId);
  if (!job || job.status === "cancelled") return;
  await markJobStartedIfNeeded(env.DB, jobId);

  const payload = JSON.parse(job.payload_json ?? "{}") as { filter?: ProductFilter };
  const filter: ProductFilter = payload.filter ?? { mode: "all", statuses: ["active", "draft", "archived"] };

  const admin = adminClientForShop(shop, env);
  const selection = await fetchTargetProducts(admin, filter, 20_000);

  const rows: Array<Array<string | number | null>> = [
    ["product_id", "product_title", "variant_id", "variant_title", "sku", "price", "compare_at_price", "status", "tags"],
  ];
  for (const product of selection.products) {
    for (const v of product.variants) {
      rows.push([
        product.id.replace("gid://shopify/Product/", ""),
        product.title,
        v.id.replace("gid://shopify/ProductVariant/", ""),
        v.title,
        v.sku,
        v.price,
        v.compareAtPrice,
        product.status,
        product.tags.join(", "),
      ]);
    }
  }

  const csv = toCsv(rows);
  const key = productExportKey(shop, jobId);
  await env.FILES.put(key, csv, { httpMetadata: { contentType: "text/csv" } });
  await createFileRecord(env.DB, {
    shopId: shop.id,
    jobId,
    r2Key: key,
    fileType: "product_export",
    filename: `products-export-${jobId}.csv`,
    size: csv.length,
  });

  await env.DB.prepare(
    "UPDATE jobs SET total_items = ?, processed_items = ?, status = 'completed', completed_at = ?, error_message = ? WHERE id = ?",
  )
    .bind(
      rows.length - 1,
      rows.length - 1,
      Date.now(),
      selection.truncated ? "Export truncated at 20,000 variants" : null,
      jobId,
    )
    .run();
}

async function exportJobReport(
  env: Env,
  shopId: number,
  jobId: number,
  targetJobId: number,
): Promise<void> {
  const { shop, job } = await loadShopAndJob(env, shopId, jobId);
  if (!job || job.status === "cancelled") return;
  await markJobStartedIfNeeded(env.DB, jobId);

  const items = await getAllJobItems(env.DB, targetJobId);
  const rows: Array<Array<string | number | null>> = [
    ["item_id", "product_id", "variant_id", "product_title", "variant_title", "sku", "old_price", "new_price",
     "old_compare_at", "new_compare_at", "old_tags", "new_tags", "status", "warning", "error"],
  ];
  for (const it of items) {
    rows.push([
      it.id, it.product_id, it.variant_id, it.product_title, it.variant_title, it.sku, it.old_price, it.new_price,
      it.old_compare_at_price, it.new_compare_at_price,
      it.old_tags_json ? (JSON.parse(it.old_tags_json) as string[]).join(", ") : null,
      it.new_tags_json ? (JSON.parse(it.new_tags_json) as string[]).join(", ") : null,
      it.status, it.warning, it.error_message,
    ]);
  }

  const csv = toCsv(rows);
  const key = jobReportKey(shop, jobId, targetJobId);
  await env.FILES.put(key, csv, { httpMetadata: { contentType: "text/csv" } });
  await createFileRecord(env.DB, {
    shopId: shop.id,
    jobId,
    r2Key: key,
    fileType: "job_report",
    filename: `job-${targetJobId}-report.csv`,
    size: csv.length,
  });

  await env.DB.prepare(
    "UPDATE jobs SET total_items = ?, processed_items = ?, status = 'completed', completed_at = ? WHERE id = ?",
  )
    .bind(rows.length - 1, rows.length - 1, Date.now(), jobId)
    .run();
}

// ── bulk operation pipeline (selection enumeration + export) ─────────────────

const TERMINAL_STATUSES = new Set([
  "completed",
  "completed_with_errors",
  "failed",
  "cancelled",
  "rolled_back",
]);

interface BulkPayload {
  kind: "price" | "tag" | "export";
  filter?: ProductFilter;
  bulk?: {
    operationId?: string;
    r2Key?: string;
    cursor?: IngestCursor;
    kickoffAttempts?: number;
  };
}

const DEFAULT_EXPORT_FILTER: ProductFilter = {
  mode: "all",
  statuses: ["active", "draft", "archived"],
};

function bulkJsonlKey(shopId: number, jobId: number): string {
  return `shops/${shopId}/bulk/${jobId}.jsonl`;
}

function bulkQueryForFilter(filter: ProductFilter): string {
  if (filter.mode === "collection" && filter.collectionId) {
    return buildBulkCollectionQuery(filter.collectionId);
  }
  return buildBulkProductsQuery(buildSearchQuery(filter));
}

/** Start the bulk query for a 'building' job (selection or export). */
async function bulkKickoff(
  env: Env,
  shopId: number,
  jobId: number,
  purpose: BulkPurpose,
): Promise<void> {
  const { shop, job } = await loadShopAndJob(env, shopId, jobId);
  if (!job || job.status !== "building") return; // cancelled or already advanced

  const payload = JSON.parse(job.payload_json ?? "{}") as BulkPayload;
  const filter = payload.filter ?? (purpose === "export" ? DEFAULT_EXPORT_FILTER : undefined);
  if (!filter) {
    await updateJobStatus(env.DB, jobId, "failed", {
      errorMessage: "Bulk job has no product filter.",
      completedAt: Date.now(),
    });
    return;
  }

  const admin = adminClientForShop(shop, env);
  const res = await startBulkQuery(admin, bulkQueryForFilter(filter));

  if (res.ok === true) {
    await mergeBulkState(env.DB, jobId, {
      status: "running",
      operationId: res.id,
      kickoffAttempts: 0,
    });
    await env.JOB_QUEUE.send(
      { kind: "poll_bulk", shopId, jobId, purpose },
      { delaySeconds: BULK_POLL_DELAY_SECONDS },
    );
  } else if (res.ok === "busy") {
    const attempts = (payload.bulk?.kickoffAttempts ?? 0) + 1;
    if (attempts > BULK_KICKOFF_MAX_ATTEMPTS) {
      await updateJobStatus(env.DB, jobId, "failed", {
        errorMessage: "Another bulk operation is in progress. Please try again shortly.",
        completedAt: Date.now(),
      });
      return;
    }
    await mergeBulkState(env.DB, jobId, { kickoffAttempts: attempts });
    await env.JOB_QUEUE.send({ kind: "bulk_kickoff", shopId, jobId, purpose }, { delaySeconds: 15 });
  } else {
    await updateJobStatus(env.DB, jobId, "failed", {
      errorMessage: `Could not start bulk operation: ${res.message}`,
      completedAt: Date.now(),
    });
  }
}

/** Poll the running bulk op; re-enqueue until COMPLETED, then copy JSONL → R2. */
async function pollBulk(
  env: Env,
  shopId: number,
  jobId: number,
  purpose: BulkPurpose,
): Promise<void> {
  const { shop, job } = await loadShopAndJob(env, shopId, jobId);
  const admin = adminClientForShop(shop, env);

  if (!job || job.status === "cancelled" || TERMINAL_STATUSES.has(job.status)) {
    const op = await getCurrentBulkOp(admin);
    if (op && (op.status === "RUNNING" || op.status === "CREATED")) await cancelBulkOp(admin, op.id);
    return;
  }

  const payload = JSON.parse(job.payload_json ?? "{}") as BulkPayload;
  const op = await getCurrentBulkOp(admin);

  if (!op) {
    await updateJobStatus(env.DB, jobId, "failed", {
      errorMessage: "Bulk operation is no longer available.",
      completedAt: Date.now(),
    });
    return;
  }

  // Another op holds the slot (e.g. a concurrent export) — wait it out.
  if (payload.bulk?.operationId && op.id !== payload.bulk.operationId) {
    await env.JOB_QUEUE.send(
      { kind: "poll_bulk", shopId, jobId, purpose },
      { delaySeconds: BULK_POLL_DELAY_SECONDS },
    );
    return;
  }

  switch (op.status) {
    case "CREATED":
    case "RUNNING":
      await env.JOB_QUEUE.send(
        { kind: "poll_bulk", shopId, jobId, purpose },
        { delaySeconds: BULK_POLL_DELAY_SECONDS },
      );
      return;
    case "COMPLETED": {
      if (!op.url || op.objectCount === 0) {
        await handleEmptyBulkResult(env, shop, job, purpose);
        return;
      }
      const r2Key = bulkJsonlKey(shopId, jobId);
      const already = await env.FILES.head(r2Key);
      if (!already) {
        const resp = await fetch(op.url);
        if (!resp.ok || !resp.body) {
          // Signed URL likely expired — re-run the whole operation.
          await env.JOB_QUEUE.send({ kind: "bulk_kickoff", shopId, jobId, purpose });
          return;
        }
        await env.FILES.put(r2Key, resp.body);
      }
      const cursor: IngestCursor = { byteOffset: 0, productsSeen: 0, variantsSeen: 0 };
      await mergeBulkState(env.DB, jobId, { status: "ingesting", r2Key, cursor });
      await env.JOB_QUEUE.send({ kind: "ingest_bulk", shopId, jobId, purpose, cursor });
      return;
    }
    case "FAILED":
      await updateJobStatus(env.DB, jobId, "failed", {
        errorMessage: `Bulk operation failed${op.errorCode ? ` (${op.errorCode})` : ""}.`,
        completedAt: Date.now(),
      });
      return;
    case "CANCELED":
    case "CANCELING":
      await updateJobStatus(env.DB, jobId, "cancelled", { completedAt: Date.now() });
      return;
  }
}

async function handleEmptyBulkResult(
  env: Env,
  shop: ShopRecord,
  job: JobRecord,
  purpose: BulkPurpose,
): Promise<void> {
  if (purpose === "export") {
    // Write a header-only CSV so the merchant still gets a (empty) file.
    const csv = toCsv([EXPORT_HEADER]);
    const key = productExportKey(shop, job.id);
    await env.FILES.put(key, csv, { httpMetadata: { contentType: "text/csv" } });
    await createFileRecord(env.DB, {
      shopId: shop.id,
      jobId: job.id,
      r2Key: key,
      fileType: "product_export",
      filename: `products-export-${job.id}.csv`,
      size: csv.length,
    });
    await updateJobStatus(env.DB, job.id, "completed", { completedAt: Date.now() });
  } else {
    await updateJobStatus(env.DB, job.id, "completed", {
      completedAt: Date.now(),
      errorMessage: "No products matched your selection.",
    });
  }
}

/** Ingest one resumable chunk of the JSONL: build items (select) or CSV (export). */
async function ingestBulk(
  env: Env,
  shopId: number,
  jobId: number,
  purpose: BulkPurpose,
  msgCursor: IngestCursor,
): Promise<void> {
  const { shop, job } = await loadShopAndJob(env, shopId, jobId);
  if (!job || job.status === "cancelled" || TERMINAL_STATUSES.has(job.status)) return;

  const payload = JSON.parse(job.payload_json ?? "{}") as BulkPayload;
  const r2Key = payload.bulk?.r2Key;
  if (!r2Key) {
    await updateJobStatus(env.DB, jobId, "failed", {
      errorMessage: "Bulk result file is missing.",
      completedAt: Date.now(),
    });
    return;
  }

  if (purpose === "export") {
    // Export is built in one pass (CSV transform is cheap); selection is the
    // heavy, chunked-across-messages path.
    await exportFromBulkResult(env, shop, job, r2Key, payload.filter ?? DEFAULT_EXPORT_FILTER);
    return;
  }

  // Selection: resume from whichever cursor is furthest (idempotent on retry).
  const persisted = payload.bulk?.cursor ?? { byteOffset: 0, productsSeen: 0, variantsSeen: 0 };
  const start = msgCursor.byteOffset >= persisted.byteOffset ? msgCursor : persisted;

  const { products, cursor, eof } = await ingestChunk(env, r2Key, start);
  await appendBulkSelectionItems(env, shop, job, products);
  await mergeBulkState(env.DB, jobId, { cursor });

  if (eof) {
    const fresh = (await getJob(env.DB, jobId)) ?? job;
    await finalizeBulkSelection(env, shop, fresh);
  } else {
    await env.JOB_QUEUE.send({ kind: "ingest_bulk", shopId, jobId, purpose, cursor });
  }
}

const EXPORT_HEADER = [
  "product_id",
  "product_title",
  "variant_id",
  "variant_title",
  "sku",
  "price",
  "compare_at_price",
  "status",
  "tags",
];

/**
 * Stream the bulk JSONL result (already in R2) into a CSV in R2 via multipart
 * upload, buffering ≤ ~5 MiB in memory at a time. One invocation; bounded
 * memory; no per-item Shopify calls.
 */
async function exportFromBulkResult(
  env: Env,
  shop: ShopRecord,
  job: JobRecord,
  r2Key: string,
  filter: ProductFilter,
): Promise<void> {
  const exportKey = productExportKey(shop, job.id);
  const mpu = await env.FILES.createMultipartUpload(exportKey, {
    httpMetadata: { contentType: "text/csv" },
  });
  const parts: R2UploadedPart[] = [];
  let buffer = toCsv([EXPORT_HEADER]) + "\r\n";
  let rows = 0;

  let cursor: IngestCursor = { byteOffset: 0, productsSeen: 0, variantsSeen: 0 };
  for (;;) {
    const chunk = await ingestChunk(env, r2Key, cursor);
    for (const p of chunk.products) {
      if (!statusAllowed(p, filter)) continue;
      for (const v of p.variants) {
        buffer +=
          toCsv([
            [
              p.id.replace("gid://shopify/Product/", ""),
              p.title,
              v.id.replace("gid://shopify/ProductVariant/", ""),
              v.title,
              v.sku,
              v.price,
              v.compareAtPrice,
              p.status,
              p.tags.join(", "),
            ],
          ]) + "\r\n";
        rows++;
      }
    }
    if (buffer.length >= R2_MULTIPART_MIN_BYTES) {
      parts.push(await mpu.uploadPart(parts.length + 1, buffer));
      buffer = "";
    }
    cursor = chunk.cursor;
    if (chunk.eof) break;
  }

  // Final part (last part may be < 5 MiB; always upload so there's ≥1 part).
  parts.push(await mpu.uploadPart(parts.length + 1, buffer));
  await mpu.complete(parts);

  const size = await env.FILES.head(exportKey).then((h) => h?.size ?? null);
  await createFileRecord(env.DB, {
    shopId: shop.id,
    jobId: job.id,
    r2Key: exportKey,
    fileType: "product_export",
    filename: `products-export-${job.id}.csv`,
    size,
  });
  await env.DB.prepare(
    "UPDATE jobs SET total_items = ?, processed_items = ?, status = 'completed', completed_at = ? WHERE id = ?",
  )
    .bind(rows, rows, Date.now(), job.id)
    .run();
}

// ── shared helpers ───────────────────────────────────────────────────────────

async function loadShopAndJob(
  env: Env,
  shopId: number,
  jobId: number,
): Promise<{ shop: ShopRecord; job: JobRecord | null }> {
  let shop = await getShopById(env.DB, shopId);
  if (!shop) throw new PermanentError(`Shop ${shopId} no longer exists`);
  if (!shop.access_token) throw new PermanentError(`Shop ${shop.shop_domain} is uninstalled`);
  // Background jobs have no session token — refresh the expiring offline token
  // via the stored refresh token when it's near expiry.
  shop = await ensureFreshToken(env, shop);
  const job = await getJob(env.DB, jobId);
  return { shop, job };
}

function isTransient(err: unknown): boolean {
  if (err instanceof ShopifyGraphQLError) {
    if (err.httpStatus === 401 || err.httpStatus === 403) return false; // token dead
    if (err.httpStatus === 429) return true;
    if (err.httpStatus && err.httpStatus >= 500) return true;
    return err.graphQLErrors?.some((e) => e.extensions?.code === "THROTTLED") ?? false;
  }
  // fetch/network errors are transient
  return err instanceof TypeError;
}

function errMessage(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 500);
}

/** Final-attempt cleanup so jobs never hang on a poisoned message. */
async function markMessageFailed(message: QueueMessage, env: Env, err: unknown): Promise<void> {
  try {
    if (message.kind === "process_job_items") {
      const items = await getPendingItemsByIds(env.DB, message.jobId, message.itemIds);
      await markItems(env.DB, items.map((i) => i.id), "failed", errMessage(err));
      await finalize(env, message.jobId);
    } else if (
      message.kind === "build_job_items" ||
      message.kind.startsWith("export") ||
      message.kind === "bulk_kickoff" ||
      message.kind === "poll_bulk" ||
      message.kind === "ingest_bulk"
    ) {
      await updateJobStatus(env.DB, message.jobId, "failed", {
        errorMessage: errMessage(err),
        completedAt: Date.now(),
      });
      // Best-effort: release the shop's bulk-op slot.
      if (message.kind === "poll_bulk" || message.kind === "ingest_bulk") {
        try {
          const shop = await getShopById(env.DB, message.shopId);
          if (shop?.access_token) {
            const admin = adminClientForShop(shop, env);
            const op = await getCurrentBulkOp(admin);
            if (op && (op.status === "RUNNING" || op.status === "CREATED")) {
              await cancelBulkOp(admin, op.id);
            }
          }
        } catch {
          /* ignore */
        }
      }
    }
  } catch (cleanupErr) {
    console.error("Failed to mark message failure:", cleanupErr);
  }
}
