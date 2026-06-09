import type {
  CompareAtMode,
  PriceMode,
  PriceRule,
  ProductFilter,
  ProductStatusFilter,
  Rounding,
  TagOperation,
} from "../types";

/** Throwable validation error rendered as a Polaris banner by the forms. */
export class ValidationError extends Error {}

const PRICE_MODES: PriceMode[] = [
  "keep",
  "percent_increase",
  "percent_decrease",
  "fixed_increase",
  "fixed_decrease",
  "set_exact",
];
const COMPARE_AT_MODES: CompareAtMode[] = [
  "keep",
  "clear",
  "set_to_old_price",
  "set_exact",
  "increase_percent",
  "decrease_percent",
  "increase_fixed",
  "decrease_fixed",
];
/** Compare-at modes that require a numeric value (price, percent, or amount). */
const COMPARE_AT_VALUE_MODES = new Set<CompareAtMode>([
  "set_exact",
  "increase_percent",
  "decrease_percent",
  "increase_fixed",
  "decrease_fixed",
]);
const ROUNDINGS: Rounding[] = ["none", "end_99", "end_95", "nearest_10", "nearest_100"];
const STATUSES: ProductStatusFilter[] = ["active", "draft", "archived"];

export function parsePriceRule(raw: unknown): PriceRule {
  const o = asObject(raw, "price rule");
  const mode = o.mode as PriceMode;
  if (!PRICE_MODES.includes(mode)) throw new ValidationError("Invalid price mode.");

  let value = 0;
  if (mode !== "keep") {
    value = toFiniteNumber(o.value, "Amount");
    if (value < 0) throw new ValidationError("Amount cannot be negative.");
    if (mode === "percent_decrease" && value >= 100)
      throw new ValidationError("A decrease of 100% or more would make prices zero or negative.");
    if ((mode === "percent_increase" || mode === "percent_decrease") && value > 1000)
      throw new ValidationError("Percentage must be 1000 or less.");
    if (mode === "set_exact" && value <= 0)
      throw new ValidationError("Exact price must be greater than zero.");
  }

  const compareAtMode = (o.compareAtMode ?? "keep") as CompareAtMode;
  if (!COMPARE_AT_MODES.includes(compareAtMode))
    throw new ValidationError("Invalid compare-at mode.");

  let compareAtValue: number | undefined;
  if (COMPARE_AT_VALUE_MODES.has(compareAtMode)) {
    compareAtValue = toFiniteNumber(o.compareAtValue, "Compare-at value");
    if (compareAtValue <= 0)
      throw new ValidationError("Compare-at value must be greater than zero.");
    if (
      (compareAtMode === "increase_percent" || compareAtMode === "decrease_percent") &&
      compareAtValue > 1000
    )
      throw new ValidationError("Compare-at percentage must be 1000 or less.");
  }

  const rounding = (o.rounding ?? "none") as Rounding;
  if (!ROUNDINGS.includes(rounding)) throw new ValidationError("Invalid rounding option.");

  if (mode === "keep" && compareAtMode === "keep")
    throw new ValidationError("Choose a price change, a compare-at change, or both.");

  return { mode, value, compareAtMode, compareAtValue, rounding };
}

export function parseProductFilter(raw: unknown): ProductFilter {
  const o = asObject(raw, "product filter");
  const mode = o.mode as ProductFilter["mode"];
  if (!["manual", "collection", "vendor", "product_type", "tag", "all"].includes(mode))
    throw new ValidationError("Invalid product selection mode.");

  const statuses = Array.isArray(o.statuses)
    ? (o.statuses.filter((s) => STATUSES.includes(s as ProductStatusFilter)) as ProductStatusFilter[])
    : [];
  if (statuses.length === 0) throw new ValidationError("Select at least one product status.");

  const filter: ProductFilter = { mode, statuses };

  switch (mode) {
    case "manual": {
      const ids = Array.isArray(o.productIds) ? o.productIds.filter(isProductGid) : [];
      if (ids.length === 0) throw new ValidationError("Select at least one product.");
      if (ids.length > 250) throw new ValidationError("Select at most 250 products manually.");
      filter.productIds = ids as string[];
      break;
    }
    case "collection": {
      if (!isCollectionGid(o.collectionId)) throw new ValidationError("Choose a collection.");
      filter.collectionId = o.collectionId as string;
      break;
    }
    case "vendor":
      filter.vendor = requireShortString(o.vendor, "Vendor");
      break;
    case "product_type":
      filter.productType = requireShortString(o.productType, "Product type");
      break;
    case "tag":
      filter.tag = requireShortString(o.tag, "Tag");
      break;
    case "all":
      break;
  }

  if (typeof o.search === "string" && o.search.trim())
    filter.search = o.search.trim().slice(0, 100);

  return filter;
}

export function parseTagOperation(raw: unknown): TagOperation {
  const o = asObject(raw, "tag operation");
  switch (o.op) {
    case "add":
    case "remove":
    case "clear": {
      const tags = parseTagList(o.tags);
      if (tags.length === 0) throw new ValidationError("Enter at least one tag.");
      return { op: o.op, tags };
    }
    case "replace": {
      const from = requireShortString(o.from, "Tag to replace");
      const to = requireShortString(o.to, "Replacement tag");
      return { op: "replace", from, to };
    }
    default:
      throw new ValidationError("Invalid tag operation.");
  }
}

export function parseTagList(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : [];
  const tags = list
    .map((t) => String(t).trim())
    .filter((t) => t.length > 0 && t.length <= 255);
  // dedupe, preserve order
  return [...new Set(tags)].slice(0, 50);
}

// ── primitives ───────────────────────────────────────────────────────────────

function asObject(raw: unknown, label: string): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new ValidationError(`Malformed ${label}.`);
    }
  }
  if (!raw || typeof raw !== "object") throw new ValidationError(`Malformed ${label}.`);
  return raw as Record<string, unknown>;
}

function toFiniteNumber(v: unknown, label: string): number {
  const n = typeof v === "number" ? v : parseFloat(String(v));
  if (!Number.isFinite(n)) throw new ValidationError(`${label} must be a number.`);
  return n;
}

function requireShortString(v: unknown, label: string): string {
  const s = String(v ?? "").trim();
  if (!s) throw new ValidationError(`${label} is required.`);
  if (s.length > 255) throw new ValidationError(`${label} is too long.`);
  return s;
}

export function isProductGid(v: unknown): boolean {
  return typeof v === "string" && /^gid:\/\/shopify\/Product\/\d+$/.test(v);
}
export function isVariantGid(v: unknown): boolean {
  return typeof v === "string" && /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(v);
}
export function isCollectionGid(v: unknown): boolean {
  return typeof v === "string" && /^gid:\/\/shopify\/Collection\/\d+$/.test(v);
}
