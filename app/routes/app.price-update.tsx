/**
 * Unified price-change wizard.
 *
 *   §1 Title  ·  §2 Method (sale / rules / individual / CSV)  ·
 *   §3 Products  ·  §4 When (now / later / revert)  ·  §5 Advanced
 *
 * Every method funnels through createPriceChangeJob → the normal
 * preview → confirm → queue pipeline. A live storefront preview shows how the
 * change appears to shoppers.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Form, redirect, useActionData, useFetcher, useLoaderData, useNavigation, useSearchParams } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  Stepper,
  Banner,
  BlockStack,
  Button,
  Card,
  DropZone,
  InlineStack,
  Layout,
  Page,
  RadioButton,
  Select,
  Text,
  TextField,
} from "~/components/ui";
import { authenticate } from "~/shopify.server";
import { GET_CATALOGS, GET_COLLECTIONS, GET_PRODUCT_FACETS, GET_SAMPLE_PRODUCTS, GET_SHOP_INFO, GET_VARIANTS_BY_IDS } from "@server/shopify/queries";
import { createPriceChangeJob, JobError } from "@server/core/job-service";
import {
  parsePriceRule,
  parseProductFilter,
  parseTagList,
  ValidationError,
} from "@server/utils/validation";
import { timezoneLabel, zonedTimeToUtc } from "@server/utils/time";
import { checkRateLimit } from "@server/utils/rate-limit";
import { assertFeature } from "@server/shopify/billing";
import { computeNewPriceCents } from "@server/core/pricing";
import type { PriceMethod, PriceRule, PriceTarget } from "@server/types";
import { ProductSelector, DEFAULT_FILTER } from "~/components/ProductSelector";
import { ScheduleFields } from "~/components/ScheduleFields";
import { MethodPicker } from "~/components/MethodPicker";
import { VariantPriceEditor, isRowEdited, type EditorRow } from "~/components/VariantPriceEditor";
import { AdvancedSettings, type AdvancedState } from "~/components/AdvancedSettings";
import { StorefrontPreview, type PreviewSample } from "~/components/StorefrontPreview";

interface LoadedVariant {
  id: string;
  title: string;
  sku: string | null;
  price: string;
  compareAtPrice: string | null;
  productId: string;
  productTitle: string;
  image: string | null;
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const { admin, shop, can } = await authenticate(request, context);

  const [collectionsData, facetsData, info, sampleData] = await Promise.all([
    admin.request<{ collections: { nodes: Array<{ id: string; title: string }> } }>(GET_COLLECTIONS, {
      first: 100,
      query: null,
    }),
    admin.request<{
      productVendors: { edges: Array<{ node: string }> };
      productTypes: { edges: Array<{ node: string }> };
    }>(GET_PRODUCT_FACETS),
    admin
      .request<{ shop: { currencyCode: string } }>(GET_SHOP_INFO)
      .catch(() => ({ shop: { currencyCode: "" } })),
    admin
      .request<{
        products: {
          nodes: Array<{
            title: string;
            featuredImage: { url: string } | null;
            variants: { nodes: Array<{ price: string; compareAtPrice: string | null }> };
          }>;
        };
      }>(GET_SAMPLE_PRODUCTS)
      .catch(() => ({ products: { nodes: [] } })),
  ]);

  // Real products power the storefront preview (fallback handled client-side).
  const sampleProducts = sampleData.products.nodes
    .map((p) => {
      const v = p.variants.nodes[0];
      const price = v ? parseFloat(v.price) : NaN;
      if (!Number.isFinite(price)) return null;
      const cmp = v?.compareAtPrice ? parseFloat(v.compareAtPrice) : null;
      return {
        title: p.title,
        image: p.featuredImage?.url ?? null,
        price,
        compareAt: cmp !== null && Number.isFinite(cmp) ? cmp : null,
      };
    })
    .filter(Boolean) as Array<{ title: string; image: string | null; price: number; compareAt: number | null }>;

  // Market / B2B / POS price-list targets (Unlimited plan only).
  const priceTargets: Array<{ id: string; label: string; currency: string }> = [
    { id: "base", label: "Base prices (all customers)", currency: info.shop.currencyCode },
  ];
  if (can.markets) {
    try {
      const cat = await admin.request<{
        catalogs: {
          nodes: Array<{
            id: string;
            title: string;
            status: string;
            priceList: { id: string; name: string; currency: string } | null;
          }>;
        };
      }>(GET_CATALOGS);
      for (const c of cat.catalogs.nodes) {
        if (c.priceList) {
          priceTargets.push({
            id: c.priceList.id,
            label: `${c.title} · ${c.priceList.currency}`,
            currency: c.priceList.currency,
          });
        }
      }
    } catch {
      /* markets/catalogs unavailable on this store — base prices only */
    }
  }

  return {
    canSchedule: can.scheduling,
    canMarkets: can.markets,
    priceTargets,
    timezoneLabel: timezoneLabel(shop.timezone),
    currency: info.shop.currencyCode,
    sampleProducts,
    collections: collectionsData.collections.nodes,
    vendors: facetsData.productVendors.edges.map((e) => e.node).filter(Boolean),
    productTypes: facetsData.productTypes.edges.map((e) => e.node).filter(Boolean),
  };
}

export async function action({ request, context }: ActionFunctionArgs) {
  const auth = await authenticate(request, context);
  const { env, admin, shop, can } = auth;
  const form = await request.formData();
  const intent = form.get("intent");

  // Load fresh prices for variants the merchant picked (individual method).
  if (intent === "load") {
    const ids = JSON.parse(String(form.get("variantIds") ?? "[]")) as string[];
    if (!Array.isArray(ids) || ids.length === 0) return { variants: [] as LoadedVariant[] };
    const out: LoadedVariant[] = [];
    for (let i = 0; i < Math.min(ids.length, 250); i += 50) {
      const chunk = ids.slice(i, i + 50);
      const data = await admin.request<{
        nodes: Array<{
          id: string;
          title: string;
          sku: string | null;
          price: string;
          compareAtPrice: string | null;
          product: { id: string; title: string; featuredImage?: { url: string } | null };
        } | null>;
      }>(GET_VARIANTS_BY_IDS, { ids: chunk });
      for (const n of data.nodes) {
        if (!n?.id) continue;
        out.push({
          id: n.id,
          title: n.title,
          sku: n.sku,
          price: n.price,
          compareAtPrice: n.compareAtPrice,
          productId: n.product.id,
          productTitle: n.product.title,
          image: n.product.featuredImage?.url ?? null,
        });
      }
    }
    return { variants: out };
  }

  // Create the price-change job.
  checkRateLimit(`price-change:${shop.id}`, 10);
  try {
    const method = String(form.get("method") ?? "") as PriceMethod;
    const title = String(form.get("title") ?? "");
    const runMode = form.get("runMode") === "schedule" ? "later" : "now";
    const revertEnabled = form.get("revertEnabled") === "1";

    if ((runMode === "later" || revertEnabled) && !can.scheduling) {
      assertFeature(shop, "scheduling", "Scheduling and auto-revert");
    }

    // Per-method inputs.
    let rule: PriceRule | undefined;
    let filter;
    let edits;
    let csvText;
    if (method === "sale") {
      rule = parsePriceRule({
        mode: form.get("saleType") === "fixed" ? "fixed_decrease" : "percent_decrease",
        value: form.get("saleValue"),
        compareAtMode: form.get("saleShowCompare") === "1" ? "set_to_old_price" : "keep",
        rounding: form.get("saleRounding") ?? "none",
      });
      filter = parseProductFilter(form.get("filter"));
    } else if (method === "rules") {
      rule = parsePriceRule({
        mode: form.get("mode"),
        value: form.get("value"),
        compareAtMode: form.get("compareAtMode"),
        compareAtValue: form.get("compareAtValue"),
        rounding: form.get("rounding"),
      });
      filter = parseProductFilter(form.get("filter"));
    } else if (method === "individual") {
      edits = JSON.parse(String(form.get("edits") ?? "[]"));
    } else if (method === "csv") {
      csvText = String(form.get("csvText") ?? "");
      if (!csvText.trim()) throw new ValidationError("Upload a CSV file first.");
    } else {
      throw new ValidationError("Choose how prices should change.");
    }

    // When. Times are interpreted in the store's timezone (from Shopify).
    const timezone = shop.timezone;
    let runAtUtc: number | undefined;
    if (runMode === "later") {
      runAtUtc = zonedTimeToUtc(String(form.get("runAt") ?? ""), timezone);
    }

    // Revert.
    let revertAtUtc: number | undefined;
    let revertTimezone: string | undefined;
    if (revertEnabled) {
      revertTimezone = timezone;
      revertAtUtc = zonedTimeToUtc(String(form.get("revertAt") ?? ""), revertTimezone);
    }

    // Advanced.
    const advanced = {
      addTags: form.get("addTagsEnabled") === "1" ? parseTagList(form.get("addTags")) : undefined,
      removeTags:
        form.get("removeTagsEnabled") === "1" ? parseTagList(form.get("removeTags")) : undefined,
      blockDiscounts: form.get("blockDiscounts") === "1",
    };

    // Price target (market / B2B / POS price list, or base prices).
    const priceTargetId = String(form.get("priceTargetId") ?? "base");
    let priceTarget: PriceTarget | undefined;
    if (priceTargetId && priceTargetId !== "base") {
      assertFeature(shop, "markets", "Market, B2B & POS pricing");
      const currencyCode = String(form.get("priceTargetCurrency") ?? "");
      const basis = form.get("priceBasis") === "base" ? "base" : "catalog";
      if (basis === "base" && (method === "sale" || method === "rules")) {
        // Base prices are in the store currency; writing them to a list in
        // another currency would put wrong prices live.
        const info = await admin.request<{ shop: { currencyCode: string } }>(GET_SHOP_INFO);
        if (info.shop.currencyCode !== currencyCode) {
          throw new ValidationError(
            `This catalog is priced in ${currencyCode}, but your base prices are in ${info.shop.currencyCode}. Start from the catalog's current prices instead.`,
          );
        }
      }
      priceTarget = {
        kind: "pricelist",
        priceListId: priceTargetId,
        currencyCode,
        label: String(form.get("priceTargetLabel") ?? ""),
        basis,
      };
    }

    const result = await createPriceChangeJob(env, shop, {
      title,
      method,
      rule,
      filter,
      edits,
      csvText,
      runMode,
      runAtUtc,
      timezone,
      revertAtUtc,
      revertTimezone,
      advanced,
      priceTarget,
      source: method === "csv" ? "csv" : "manual",
    });

    if (result.mode === "scheduled") return redirect(`/app/jobs/${result.jobId}`);
    return redirect(`/app/price-preview/${result.jobId}`);
  } catch (err) {
    if (err instanceof ValidationError || err instanceof JobError) return { error: err.message };
    throw err;
  }
}

// ── client helpers ─────────────────────────────────────────────────────────

function pad(n: number, len = 2): string {
  return String(n).padStart(len, "0");
}
function defaultTitle(): string {
  const d = new Date();
  return `Price change ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function StepHeading({ n, children, muted }: { n: number; children: React.ReactNode; muted?: boolean }) {
  return (
    <div className="bpts-step">
      <span className={`bpts-step__num${muted ? " bpts-step__num--muted" : ""}`}>{n}</span>
      <Text as="h2" variant="headingMd">
        {children}
      </Text>
    </div>
  );
}

const SAMPLE_TITLES = ["Classic Tee", "Canvas Sneakers", "Leather Wallet"];

export default function PriceWizard() {
  const { canSchedule, canMarkets, priceTargets, timezoneLabel, currency, sampleProducts, collections, vendors, productTypes } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();

  // Price target (base prices, or a market/B2B/POS price list — Unlimited plan).
  const [priceTargetId, setPriceTargetId] = useState("base");
  const selectedTarget = priceTargets.find((t) => t.id === priceTargetId) ?? priceTargets[0];
  // Catalog targets: start from the catalog's own price, or from the base price
  // (only when both use the same currency).
  const [priceBasisChoice, setPriceBasisChoice] = useState<"catalog" | "base">("catalog");
  const catalogSelected = priceTargetId !== "base";
  const baseBasisAllowed = !catalogSelected || selectedTarget?.currency === currency;
  const priceBasis = baseBasisAllowed ? priceBasisChoice : "catalog";
  const submitting =
    navigation.state === "submitting" && navigation.formData?.get("intent") === "submit";

  // §1 title
  const [title, setTitle] = useState("");
  useEffect(() => {
    setTitle((t) => t || defaultTitle());
  }, []);

  // §2 method (honor ?method= from folded routes like /app/price-update?method=individual)
  const [searchParams] = useSearchParams();
  const initialMethod = ((m) =>
    m === "sale" || m === "rules" || m === "individual" || m === "csv" ? m : "sale")(
    searchParams.get("method"),
  ) as PriceMethod;
  const [method, setMethod] = useState<PriceMethod>(initialMethod);
  // sale
  const [saleType, setSaleType] = useState<"percent" | "fixed">("percent");
  const [saleValue, setSaleValue] = useState("20");
  const [saleShowCompare, setSaleShowCompare] = useState(true);
  const [saleRounding, setSaleRounding] = useState("none");
  // rules
  const [mode, setMode] = useState("percent_decrease");
  const [value, setValue] = useState("10");
  const [compareAtMode, setCompareAtMode] = useState("keep");
  const [compareAtValue, setCompareAtValue] = useState("");
  const [rounding, setRounding] = useState("none");

  // §3 products
  const [filter, setFilter] = useState(DEFAULT_FILTER);

  // individual rows (loaded via fetcher)
  const loadFetcher = useFetcher<{ variants?: LoadedVariant[] }>();
  const [rows, setRows] = useState<EditorRow[]>([]);
  const loaded = loadFetcher.data?.variants;
  useEffect(() => {
    if (!loaded) return;
    setRows((prev) => {
      const byId = new Map(prev.map((r) => [r.id, r]));
      for (const v of loaded) {
        if (byId.has(v.id)) continue;
        byId.set(v.id, {
          id: v.id,
          title: v.title,
          sku: v.sku,
          productId: v.productId,
          productTitle: v.productTitle,
          image: v.image,
          priceOriginal: v.price,
          compareAtOriginal: v.compareAtPrice,
          price: v.price,
          compareAt: v.compareAtPrice ?? "",
        });
      }
      return [...byId.values()];
    });
  }, [loaded]);

  const pickVariants = useCallback(async () => {
    if (!window.shopify?.resourcePicker) return;
    const picked = await window.shopify.resourcePicker({ type: "product", multiple: true });
    if (!picked) return;
    const variantIds = picked.flatMap((p) => (p.variants ?? []).map((v) => v.id));
    if (variantIds.length === 0) return;
    loadFetcher.submit(
      { intent: "load", variantIds: JSON.stringify(variantIds) },
      { method: "post" },
    );
  }, [loadFetcher]);

  const updateRow = useCallback((id: string, field: "price" | "compareAt", v: string) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: v } : r)));
  }, []);

  // csv
  const [csvText, setCsvText] = useState("");
  const [csvName, setCsvName] = useState("");
  const onCsvDrop = useCallback((_: File[], accepted: File[]) => {
    const file = accepted[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setCsvText(String(reader.result ?? ""));
      setCsvName(file.name);
    };
    reader.readAsText(file);
  }, []);
  const csvRowCount = useMemo(
    () => (csvText ? Math.max(csvText.trim().split(/\r?\n/).length - 1, 0) : 0),
    [csvText],
  );
  // Client-side sanity check so the merchant sees problems before building.
  const csvCheck = useMemo(() => {
    if (!csvText.trim()) return null;
    const lines = csvText.trim().split(/\r?\n/);
    const header = (lines[0] ?? "").split(",").map((h) => h.trim().toLowerCase());
    const idIdx = header.indexOf("variant_id");
    const skuIdx = header.indexOf("sku");
    const priceIdx = header.indexOf("price");
    const missing: string[] = [];
    if (idIdx < 0 && skuIdx < 0) missing.push("variant_id or sku");
    if (priceIdx < 0) missing.push("price");
    const rows = lines.slice(1).filter((l) => l.trim() !== "");
    let invalid = 0;
    if (missing.length === 0) {
      for (const line of rows) {
        const cells = line.split(",");
        const key = (idIdx >= 0 ? cells[idIdx] : cells[skuIdx])?.trim() || (skuIdx >= 0 ? cells[skuIdx]?.trim() : "");
        const price = cells[priceIdx]?.trim() ?? "";
        if (!key || price === "" || !Number.isFinite(parseFloat(price))) invalid++;
      }
    }
    return { rows: rows.length, invalid, missing };
  }, [csvText]);
  const downloadCsvTemplate = useCallback(() => {
    const csv =
      "variant_id,sku,price,compare_at_price\r\n" +
      "1234567890,EXAMPLE-SKU,19.99,29.99\r\n" +
      ",ANOTHER-SKU,9.99,clear\r\n";
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "price-change-template.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, []);

  // §4 when
  const [runMode, setRunMode] = useState<"now" | "schedule">("now");
  const [runAt, setRunAt] = useState("");
  const [revertEnabled, setRevertEnabled] = useState(false);
  const [revertAt, setRevertAt] = useState("");

  // §5 advanced
  const [advanced, setAdvanced] = useState<AdvancedState>({
    addTagsEnabled: false,
    addTags: "",
    removeTagsEnabled: false,
    removeTags: "",
    blockDiscounts: false,
  });
  const patchAdvanced = useCallback(
    (patch: Partial<AdvancedState>) => setAdvanced((a) => ({ ...a, ...patch })),
    [],
  );

  // ── derived: the rule object + serialized edits ─────────────────────────
  const rule: PriceRule = useMemo(() => {
    if (method === "sale") {
      return {
        mode: saleType === "fixed" ? "fixed_decrease" : "percent_decrease",
        value: Number(saleValue) || 0,
        compareAtMode: saleShowCompare ? "set_to_old_price" : "keep",
        rounding: saleRounding as PriceRule["rounding"],
      };
    }
    return {
      mode: mode as PriceRule["mode"],
      value: Number(value) || 0,
      compareAtMode: compareAtMode as PriceRule["compareAtMode"],
      compareAtValue: compareAtValue === "" ? undefined : Number(compareAtValue),
      rounding: rounding as PriceRule["rounding"],
    };
  }, [method, saleType, saleValue, saleShowCompare, saleRounding, mode, value, compareAtMode, compareAtValue, rounding]);

  const editsJson = useMemo(
    () =>
      JSON.stringify(
        rows.map((r) => ({
          variantId: r.id,
          productId: r.productId,
          productTitle: r.productTitle,
          variantTitle: r.title,
          sku: r.sku,
          oldPrice: r.priceOriginal,
          oldCompareAt: r.compareAtOriginal,
          price: r.price,
          compareAt: r.compareAt,
        })),
      ),
    [rows],
  );
  const editedCount = rows.filter(isRowEdited).length;

  // ── storefront preview samples (client-side, instant) ───────────────────
  const samples: PreviewSample[] = useMemo(() => {
    if (method === "sale" || method === "rules") {
      // Prefer real store products; fall back to generic samples.
      const bases =
        sampleProducts.length > 0
          ? sampleProducts.map((p) => ({ title: p.title, image: p.image, base: p.price, compareAt: p.compareAt }))
          : SAMPLE_TITLES.map((title, i) => ({
              title,
              image: null,
              base: [19.99, 49.99, 120.0][i],
              compareAt: null,
            }));
      return bases.map(({ title, image, base, compareAt }) => {
        const newCents = computeNewPriceCents(rule, Math.round(base * 100));
        const newPrice = Math.max(newCents, 0) / 100;
        const cav = rule.compareAtValue ?? 0;
        // "keep" preserves the product's existing compare-at price.
        let oldPrice: number | null = rule.compareAtMode === "keep" ? compareAt : null;
        switch (rule.compareAtMode) {
          case "set_to_old_price":
            oldPrice = base;
            break;
          case "set_exact":
            oldPrice = cav || null;
            break;
          case "increase_percent":
            oldPrice = newPrice * (1 + cav / 100);
            break;
          case "decrease_percent":
            oldPrice = newPrice * (1 - cav / 100);
            break;
          case "increase_fixed":
            oldPrice = newPrice + cav;
            break;
          case "decrease_fixed":
            oldPrice = newPrice - cav;
            break;
        }
        return { title, image, oldPrice, newPrice };
      });
    }
    if (method === "individual") {
      return rows
        .filter(isRowEdited)
        .slice(0, 3)
        .map((r) => {
          const newPrice = Number(r.price) || Number(r.priceOriginal) || 0;
          const compareAt = r.compareAt.trim() !== "" ? Number(r.compareAt) : null;
          return {
            title: r.productTitle,
            image: r.image,
            oldPrice: compareAt && compareAt > newPrice ? compareAt : null,
            newPrice,
          };
        });
    }
    return [];
  }, [method, rule, rows, sampleProducts]);

  // ── submit gating ───────────────────────────────────────────────────────
  const submitLabel = runMode === "schedule" ? "Schedule price change" : "Preview changes";
  const canSubmit =
    title.trim() !== "" &&
    (method === "sale"
      ? Number(saleValue) > 0
      : method === "rules"
        ? mode === "keep" || Number(value) > 0
        : method === "individual"
          ? editedCount > 0
          : method === "csv"
            ? csvText.trim() !== ""
            : false);

  const isPercentRule = mode.startsWith("percent");
  const compareIsPercentAdjust =
    compareAtMode === "increase_percent" || compareAtMode === "decrease_percent";
  const compareIsFixedAdjust =
    compareAtMode === "increase_fixed" || compareAtMode === "decrease_fixed";
  const compareNeedsValue =
    compareAtMode === "set_exact" || compareIsPercentAdjust || compareIsFixedAdjust;
  const showSelector = method === "sale" || method === "rules";

  // ── plain-language summary of the change so far ─────────────────────────
  const amount = (v: string) => `${currency ? `${currency} ` : ""}${v || "0"}`;
  const summaryWhat =
    method === "sale"
      ? `Sale: ${saleType === "percent" ? `${saleValue || "0"}%` : amount(saleValue)} off${
          saleShowCompare ? ", old price shown struck through" : ""
        }`
      : method === "rules"
        ? ({
            percent_decrease: `Decrease prices by ${value || "0"}%`,
            percent_increase: `Increase prices by ${value || "0"}%`,
            fixed_decrease: `Decrease prices by ${amount(value)}`,
            fixed_increase: `Increase prices by ${amount(value)}`,
            set_exact: `Set every price to ${amount(value)}`,
            keep: "Keep prices, change compare-at only",
          }[mode] ?? "Bulk price rule")
        : method === "individual"
          ? rows.length === 0
            ? "Individual prices: no products picked yet"
            : `Individual prices: ${editedCount} of ${rows.length} variants edited`
          : csvName
            ? `CSV upload: ${csvName}`
            : "CSV upload: waiting for a file";
  const statusText = filter.statuses.length === 3 ? "" : `${filter.statuses.join(" and ")} `;
  const titleFilter = filter.search?.trim();
  const summaryWhichBase = !showSelector
    ? "The variants listed in this change"
    : filter.mode === "manual"
      ? `${filter.productIds?.length ?? 0} products picked by hand`
      : filter.mode === "all"
        ? `All ${statusText}products`
        : `${statusText}products ${
            { collection: "in one collection", vendor: "from one vendor", product_type: "of one type", tag: "with one tag" }[
              filter.mode
            ]
          }`.replace(/^./, (c) => c.toUpperCase());
  const summaryWhich =
    showSelector && titleFilter && filter.mode !== "manual"
      ? `${summaryWhichBase}, title containing "${titleFilter}"`
      : summaryWhichBase;
  const when = (v: string) => (v ? v.replace("T", " at ") : "a time you still need to pick");
  const summaryWhen =
    (runMode === "schedule" ? `On ${when(runAt)}` : "Right after you confirm") +
    (revertEnabled ? `, reverting on ${when(revertAt)}` : "");

  return (
    <Page
      title="Create a price change"
      subtitle="Nothing changes in your store until you confirm the preview."
      backAction={{ url: "/app" }}
    >
      <Stepper active={1} />
      <Form method="post">
        <input type="hidden" name="intent" value="submit" />
        <input type="hidden" name="title" value={title} />
        <input type="hidden" name="method" value={method} />
        <input type="hidden" name="filter" value={JSON.stringify(filter)} />
        {/* sale */}
        <input type="hidden" name="saleType" value={saleType} />
        <input type="hidden" name="saleValue" value={saleValue} />
        <input type="hidden" name="saleShowCompare" value={saleShowCompare ? "1" : "0"} />
        <input type="hidden" name="saleRounding" value={saleRounding} />
        {/* rules */}
        <input type="hidden" name="mode" value={mode} />
        <input type="hidden" name="value" value={value} />
        <input type="hidden" name="compareAtMode" value={compareAtMode} />
        <input type="hidden" name="compareAtValue" value={compareAtValue} />
        <input type="hidden" name="rounding" value={rounding} />
        {/* individual / csv */}
        <input type="hidden" name="edits" value={editsJson} />
        <input type="hidden" name="csvText" value={csvText} />
        {/* when (times use the store timezone, resolved server-side) */}
        <input type="hidden" name="runMode" value={runMode} />
        <input type="hidden" name="runAt" value={runAt} />
        {/* revert */}
        <input type="hidden" name="revertEnabled" value={revertEnabled ? "1" : "0"} />
        <input type="hidden" name="revertAt" value={revertAt} />
        {/* advanced */}
        <input type="hidden" name="addTagsEnabled" value={advanced.addTagsEnabled ? "1" : "0"} />
        <input type="hidden" name="addTags" value={advanced.addTags} />
        <input type="hidden" name="removeTagsEnabled" value={advanced.removeTagsEnabled ? "1" : "0"} />
        <input type="hidden" name="removeTags" value={advanced.removeTags} />
        <input type="hidden" name="blockDiscounts" value={advanced.blockDiscounts ? "1" : "0"} />
        {/* price target */}
        <input type="hidden" name="priceTargetId" value={priceTargetId} />
        <input type="hidden" name="priceTargetCurrency" value={selectedTarget?.currency ?? ""} />
        <input type="hidden" name="priceTargetLabel" value={selectedTarget?.label ?? ""} />
        <input type="hidden" name="priceBasis" value={priceBasis} />

        <Layout>
          <Layout.Section>
            <BlockStack gap="400">
              {actionData?.error && (
                <Banner tone="critical" title="Could not create the price change">
                  <p>{actionData.error}</p>
                </Banner>
              )}

              {/* §1 Title */}
              <Card>
                <BlockStack gap="300">
                  <StepHeading n={1}>Name this price change</StepHeading>
                  <TextField
                    label="Job title"
                    labelHidden
                    value={title}
                    onChange={setTitle}
                    autoComplete="off"
                    maxLength={200}
                  />
                </BlockStack>
              </Card>

              {/* §2 Method */}
              <Card>
                <BlockStack gap="400">
                  <StepHeading n={2}>How should prices change?</StepHeading>
                  <MethodPicker value={method} onChange={setMethod} />

                  {canMarkets && priceTargets.length > 1 && (
                    <Select
                      label="Apply prices to"
                      options={priceTargets.map((t) => ({ label: t.label, value: t.id }))}
                      value={priceTargetId}
                      onChange={setPriceTargetId}
                      helpText="Base prices for all customers, or a specific market / B2B / POS price list."
                    />
                  )}

                  {catalogSelected && (method === "sale" || method === "rules") && (
                    baseBasisAllowed ? (
                      <Select
                        label="Start from"
                        options={[
                          { label: `This catalog's current prices (${selectedTarget?.currency})`, value: "catalog" },
                          { label: `Base prices (${currency})`, value: "base" },
                        ]}
                        value={priceBasis}
                        onChange={(v) => setPriceBasisChoice(v as "catalog" | "base")}
                        helpText="The price the change is calculated from. Use base prices to set this catalog relative to your normal prices."
                      />
                    ) : (
                      <Banner tone="info">
                        <p>
                          The change is calculated from this catalog&apos;s current prices in{" "}
                          {selectedTarget?.currency}. Base prices can&apos;t be used here because they are in{" "}
                          {currency}.
                        </p>
                      </Banner>
                    )
                  )}

                  {catalogSelected && (method === "individual" || method === "csv") && (
                    <Banner tone="info">
                      <p>
                        The prices you enter are saved to this catalog in {selectedTarget?.currency}.
                      </p>
                    </Banner>
                  )}

                  {method === "sale" && (
                    <BlockStack gap="300">
                      <InlineStack gap="300">
                        <div style={{ flex: "1 1 0" }}>
                          <Select
                            label="Discount type"
                            options={[
                              { label: "Percentage off", value: "percent" },
                              { label: "Amount off", value: "fixed" },
                            ]}
                            value={saleType}
                            onChange={(v) => setSaleType(v as "percent" | "fixed")}
                          />
                        </div>
                        <div style={{ flex: "1 1 0" }}>
                          <TextField
                            label={saleType === "percent" ? "Percent off" : "Amount off"}
                            type="number"
                            value={saleValue}
                            onChange={setSaleValue}
                            autoComplete="off"
                            min={0}
                            step={0.01}
                            suffix={saleType === "percent" ? "%" : undefined}
                            prefix={saleType === "fixed" ? currency : undefined}
                          />
                        </div>
                      </InlineStack>
                      <Select
                        label="Rounding"
                        options={ROUNDING_OPTIONS}
                        value={saleRounding}
                        onChange={setSaleRounding}
                      />
                      <RadioButton
                        label="Show original price struck-through (compare-at price)"
                        checked={saleShowCompare}
                        id="sale-show-compare"
                        onChange={() => setSaleShowCompare(true)}
                      />
                      <RadioButton
                        label="Just lower the price (no compare-at)"
                        checked={!saleShowCompare}
                        id="sale-no-compare"
                        onChange={() => setSaleShowCompare(false)}
                      />
                    </BlockStack>
                  )}

                  {method === "rules" && (
                    <BlockStack gap="300">
                      <Select
                        label="Change type"
                        options={[
                          { label: "Decrease by percentage", value: "percent_decrease" },
                          { label: "Increase by percentage", value: "percent_increase" },
                          { label: "Decrease by fixed amount", value: "fixed_decrease" },
                          { label: "Increase by fixed amount", value: "fixed_increase" },
                          { label: "Set exact price", value: "set_exact" },
                          { label: "Keep price (only change compare-at)", value: "keep" },
                        ]}
                        value={mode}
                        onChange={setMode}
                      />
                      {mode !== "keep" && (
                        <TextField
                          label={isPercentRule ? "Percentage" : "Amount"}
                          type="number"
                          value={value}
                          onChange={setValue}
                          autoComplete="off"
                          min={0}
                          step={0.01}
                          suffix={isPercentRule ? "%" : undefined}
                          prefix={!isPercentRule ? currency : undefined}
                        />
                      )}
                      <Select
                        label="Compare-at price"
                        options={[
                          { label: "Keep as is", value: "keep" },
                          { label: "Clear compare-at price", value: "clear" },
                          { label: "Set to current price (show as sale)", value: "set_to_old_price" },
                          { label: "Set exact compare-at price", value: "set_exact" },
                          { label: "Increase compare-at by percentage", value: "increase_percent" },
                          { label: "Decrease compare-at by percentage", value: "decrease_percent" },
                          { label: "Increase compare-at by amount", value: "increase_fixed" },
                          { label: "Decrease compare-at by amount", value: "decrease_fixed" },
                        ]}
                        value={compareAtMode}
                        onChange={setCompareAtMode}
                        helpText={
                          compareIsPercentAdjust || compareIsFixedAdjust
                            ? "Applied to the current compare-at price, or the price when there is no compare-at."
                            : undefined
                        }
                      />
                      {compareNeedsValue && (
                        <TextField
                          label={
                            compareIsPercentAdjust
                              ? "Compare-at percentage"
                              : compareAtMode === "set_exact"
                                ? "Compare-at price"
                                : "Compare-at amount"
                          }
                          type="number"
                          value={compareAtValue}
                          onChange={setCompareAtValue}
                          autoComplete="off"
                          min={0}
                          step={0.01}
                          suffix={compareIsPercentAdjust ? "%" : undefined}
                          prefix={compareIsPercentAdjust ? undefined : currency}
                        />
                      )}
                      <Select
                        label="Rounding"
                        options={ROUNDING_OPTIONS}
                        value={rounding}
                        onChange={setRounding}
                      />
                    </BlockStack>
                  )}

                  {method === "individual" && (
                    <VariantPriceEditor
                      rows={rows}
                      currency={currency}
                      loading={loadFetcher.state !== "idle"}
                      onPick={pickVariants}
                      onUpdate={updateRow}
                    />
                  )}

                  {method === "csv" && (
                    <BlockStack gap="300">
                      <DropZone accept=".csv,text/csv" type="file" allowMultiple={false} onDrop={onCsvDrop}>
                        {csvName ? (
                          <div style={{ padding: "1rem" }}>
                            <Text as="p" fontWeight="medium">
                              {csvName}
                            </Text>
                            <Text as="p" tone="subdued" variant="bodySm">
                              {csvRowCount} row{csvRowCount === 1 ? "" : "s"} · drop another file to replace
                            </Text>
                          </div>
                        ) : (
                          <DropZone.FileUpload actionTitle="Upload CSV" actionHint="or drop a .csv file" />
                        )}
                      </DropZone>
                      {csvCheck && csvCheck.missing.length > 0 && (
                        <Banner tone="critical">
                          <p>
                            CSV is missing required column{csvCheck.missing.length > 1 ? "s" : ""}:{" "}
                            <b>{csvCheck.missing.join(", ")}</b>. Fix the header and re-upload.
                          </p>
                        </Banner>
                      )}
                      {csvCheck && csvCheck.missing.length === 0 && csvCheck.invalid > 0 && (
                        <Banner tone="warning">
                          <p>
                            {csvCheck.invalid} of {csvCheck.rows} row
                            {csvCheck.rows === 1 ? "" : "s"} are missing a variant_id/SKU or a valid
                            price and will be skipped.
                          </p>
                        </Banner>
                      )}
                      {csvCheck && csvCheck.missing.length === 0 && csvCheck.invalid === 0 && csvCheck.rows > 0 && (
                        <Banner tone="success">
                          <p>{csvCheck.rows} row{csvCheck.rows === 1 ? "" : "s"} look valid and ready to preview.</p>
                        </Banner>
                      )}
                      <Banner tone="info">
                        <p>
                          Include a <b>variant_id</b> (or <b>sku</b>) column and a <b>price</b> column.
                          Add an optional <b>compare_at_price</b> column — use the word{" "}
                          <code>clear</code> to remove it. Up to 1,000 rows.
                        </p>
                      </Banner>
                      <InlineStack>
                        <Button variant="plain" onClick={downloadCsvTemplate}>
                          Download CSV template
                        </Button>
                      </InlineStack>
                    </BlockStack>
                  )}
                </BlockStack>
              </Card>

              {/* §3 Products */}
              {showSelector && (
                <Card>
                  <BlockStack gap="400">
                    <StepHeading n={3}>Which products should change?</StepHeading>
                    <ProductSelector
                      filter={filter}
                      onChange={setFilter}
                      collections={collections}
                      vendors={vendors}
                      productTypes={productTypes}
                    />
                  </BlockStack>
                </Card>
              )}

              {/* §4 When */}
              <Card>
                <BlockStack gap="400">
                  <StepHeading n={showSelector ? 4 : 3}>When should prices change?</StepHeading>
                  <ScheduleFields
                    canSchedule={canSchedule}
                    timezoneLabel={timezoneLabel}
                    runMode={runMode}
                    onRunModeChange={setRunMode}
                    runAt={runAt}
                    onRunAtChange={setRunAt}
                    revertEnabled={revertEnabled}
                    onRevertEnabledChange={setRevertEnabled}
                    revertAt={revertAt}
                    onRevertAtChange={setRevertAt}
                  />
                </BlockStack>
              </Card>

              {/* §5 Advanced */}
              <Card>
                <BlockStack gap="400">
                  <StepHeading n={showSelector ? 5 : 4} muted>
                    Advanced settings (optional)
                  </StepHeading>
                  <AdvancedSettings state={advanced} onChange={patchAdvanced} />
                </BlockStack>
              </Card>

              <div className="bpts-footer">
                <Button variant="primary" submit size="large" loading={submitting} disabled={!canSubmit}>
                  {submitLabel}
                </Button>
              </div>
            </BlockStack>
          </Layout.Section>

          <Layout.Section variant="oneThird">
            <div className="bpts-aside">
              <Card tone="dark">
                <div className="bpts-summary">
                  <h2>Your change so far</h2>
                  <dl>
                    <div>
                      <dt>What</dt>
                      <dd>{summaryWhat}</dd>
                    </div>
                    <div>
                      <dt>Which products</dt>
                      <dd>{summaryWhich}</dd>
                    </div>
                    <div>
                      <dt>When</dt>
                      <dd>{summaryWhen}</dd>
                    </div>
                  </dl>
                  <p>
                    Next you will see every old and new price. You confirm there before anything
                    changes.
                  </p>
                </div>
              </Card>
              <StorefrontPreview currency={currency} samples={samples} />
            </div>
          </Layout.Section>
        </Layout>
      </Form>
    </Page>
  );
}

const ROUNDING_OPTIONS = [
  { label: "No rounding", value: "none" },
  { label: "End in .99", value: "end_99" },
  { label: "End in .95", value: "end_95" },
  { label: "Nearest 10", value: "nearest_10" },
  { label: "Nearest 100", value: "nearest_100" },
];
