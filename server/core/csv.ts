/**
 * CSV import/export.
 *
 * Import format (header required, column order free):
 *   variant_id,sku,price,compare_at_price
 * Either variant_id (numeric or gid://) or sku must be present per row.
 * compare_at_price: empty = keep, the literal word "clear" = remove.
 *
 * Files live in R2 under shops/{shopId}/...
 */

import type { AdminClient } from "../shopify/graphql";
import { FIND_VARIANTS_BY_SKU, GET_VARIANTS_BY_IDS } from "../shopify/queries";
import type { ShopRecord } from "../types";
import { MAX_CSV_ROWS } from "../types";
import { toCents, fromCents } from "./pricing";
import type { NewJobItem } from "../db/jobs";

// ── Tiny RFC-4180 CSV parser (handles quoted fields, commas, newlines) ──────

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

export function toCsv(rows: Array<Array<string | number | null | undefined>>): string {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const s = cell === null || cell === undefined ? "" : String(cell);
          return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(","),
    )
    .join("\r\n");
}

// ── Import ───────────────────────────────────────────────────────────────────

export interface CsvImportRow {
  line: number;
  variantId: string | null;
  sku: string | null;
  price: string | null; // null = keep current price
  compareAtPrice: string | null | "clear";
}

export class CsvError extends Error {}

export function parseImportCsv(text: string): CsvImportRow[] {
  if (text.length > 2_000_000) throw new CsvError("CSV file is too large (max 2 MB).");
  const rows = parseCsv(text);
  if (rows.length < 2) throw new CsvError("CSV needs a header row and at least one data row.");

  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const col = (name: string) => header.indexOf(name);
  const iVariant = col("variant_id");
  const iSku = col("sku");
  const iPrice = col("price");
  const iCompare = col("compare_at_price");

  if (iPrice === -1) throw new CsvError('CSV must include a "price" column.');
  if (iVariant === -1 && iSku === -1)
    throw new CsvError('CSV must include a "variant_id" or "sku" column.');

  const dataRows = rows.slice(1);
  if (dataRows.length > MAX_CSV_ROWS)
    throw new CsvError(`Too many rows — the limit is ${MAX_CSV_ROWS} per upload.`);

  return dataRows.map((cells, idx) => {
    const rawVariant = iVariant >= 0 ? cells[iVariant]?.trim() : "";
    let variantId: string | null = null;
    if (rawVariant) {
      variantId = /^\d+$/.test(rawVariant)
        ? `gid://shopify/ProductVariant/${rawVariant}`
        : /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(rawVariant)
          ? rawVariant
          : null;
    }
    const sku = iSku >= 0 ? cells[iSku]?.trim() || null : null;
    const rawPrice = cells[iPrice]?.trim() ?? "";
    const rawCompare = iCompare >= 0 ? (cells[iCompare]?.trim() ?? "") : "";

    return {
      line: idx + 2, // 1-based + header
      variantId,
      sku,
      price: rawPrice === "" ? null : rawPrice,
      compareAtPrice:
        rawCompare === "" ? null : rawCompare.toLowerCase() === "clear" ? "clear" : rawCompare,
    };
  });
}

interface ResolvedVariant {
  id: string;
  sku: string | null;
  title: string;
  price: string;
  compareAtPrice: string | null;
  product: { id: string; title: string };
}

/**
 * Resolve CSV rows to live variants (by id, then by SKU) and build price job
 * items. Unresolvable or invalid rows become "skipped" items so the merchant
 * sees them in the preview instead of silently losing them.
 */
export async function buildItemsFromCsv(
  admin: AdminClient,
  rows: CsvImportRow[],
): Promise<NewJobItem[]> {
  const byId = new Map<string, ResolvedVariant>();
  const bySku = new Map<string, ResolvedVariant>();

  const idRows = rows.filter((r) => r.variantId);
  const skuRows = rows.filter((r) => !r.variantId && r.sku);

  // 1. Resolve explicit variant IDs in chunks of 20.
  const ids = [...new Set(idRows.map((r) => r.variantId as string))];
  for (let i = 0; i < ids.length; i += 20) {
    const data = await admin.request<{ nodes: Array<ResolvedVariant | null> }>(
      GET_VARIANTS_BY_IDS,
      { ids: ids.slice(i, i + 20) },
    );
    for (const node of data.nodes) if (node?.id) byId.set(node.id, node);
  }

  // 2. Resolve SKUs in OR-batched search queries of 10.
  const skus = [...new Set(skuRows.map((r) => r.sku as string))];
  for (let i = 0; i < skus.length; i += 10) {
    const chunk = skus.slice(i, i + 10);
    const query = chunk.map((s) => `sku:"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(" OR ");
    const data = await admin.request<{ productVariants: { nodes: ResolvedVariant[] } }>(
      FIND_VARIANTS_BY_SKU,
      { query, first: 100 },
    );
    for (const node of data.productVariants.nodes) {
      if (node.sku && !bySku.has(node.sku)) bySku.set(node.sku, node);
    }
  }

  return rows.map((row) => {
    const resolved = row.variantId ? byId.get(row.variantId) : row.sku ? bySku.get(row.sku) : null;

    if (!resolved) {
      return {
        productId: "unknown",
        productTitle: `CSV line ${row.line}`,
        variantId: row.variantId,
        sku: row.sku,
        status: "skipped",
        errorMessage: row.variantId
          ? `Variant ${row.variantId} not found`
          : `SKU "${row.sku}" not found`,
      } satisfies NewJobItem;
    }

    // Validate target price.
    let newPrice = resolved.price;
    if (row.price !== null) {
      const cents = toCents(row.price);
      if (cents === null || cents <= 0) {
        return skippedItem(resolved, row, `Invalid price "${row.price}" on line ${row.line}`);
      }
      newPrice = fromCents(cents);
    }

    let newCompareAt: string | null = resolved.compareAtPrice;
    if (row.compareAtPrice === "clear") {
      newCompareAt = null;
    } else if (row.compareAtPrice !== null) {
      const cents = toCents(row.compareAtPrice);
      if (cents === null || cents <= 0) {
        return skippedItem(
          resolved,
          row,
          `Invalid compare_at_price "${row.compareAtPrice}" on line ${row.line}`,
        );
      }
      newCompareAt = fromCents(cents);
    }

    const warn =
      newCompareAt !== null && (toCents(newCompareAt) ?? 0) <= (toCents(newPrice) ?? 0)
        ? "Compare-at price is not higher than the price"
        : null;

    return {
      productId: resolved.product.id,
      productTitle: resolved.product.title,
      variantId: resolved.id,
      variantTitle: resolved.title,
      sku: resolved.sku,
      oldPrice: resolved.price,
      newPrice,
      oldCompareAtPrice: resolved.compareAtPrice,
      newCompareAtPrice: newCompareAt,
      status: "pending",
      warning: warn,
    } satisfies NewJobItem;
  });
}

function skippedItem(resolved: ResolvedVariant, row: CsvImportRow, message: string): NewJobItem {
  return {
    productId: resolved.product.id,
    productTitle: resolved.product.title,
    variantId: resolved.id,
    variantTitle: resolved.title,
    sku: resolved.sku,
    oldPrice: resolved.price,
    oldCompareAtPrice: resolved.compareAtPrice,
    status: "skipped",
    errorMessage: message,
  };
}

// ── Export builders (run inside the queue consumer) ─────────────────────────

export function productExportKey(shop: ShopRecord, jobId: number): string {
  return `shops/${shop.id}/exports/products-${jobId}.csv`;
}

export function jobReportKey(shop: ShopRecord, jobId: number, targetJobId: number): string {
  return `shops/${shop.id}/exports/job-${targetJobId}-report-${jobId}.csv`;
}
