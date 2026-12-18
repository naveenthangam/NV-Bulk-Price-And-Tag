/**
 * Reading catalog (market / B2B / POS) price-list prices.
 *
 * A price list holds, per variant, either a FIXED price set on the list or a
 * RELATIVE price Shopify calculates from the base price. Both come back from
 * `priceList.prices` in the list's own currency.
 */
import type { AdminClient } from "../shopify/graphql";
import { GET_PRICE_LIST_PRICES } from "../shopify/queries";
import type { NewJobItem } from "../db/jobs";
import type { PriceTarget } from "../types";
import type { TargetProduct } from "./product-selection";
import { fromCents, toCents } from "./pricing";

/** Shopify returns price-list amounts like "76.0"; store them like variant prices ("76.00"). */
function normalizeAmount(amount: string): string {
  const cents = toCents(amount);
  return cents === null ? amount : fromCents(cents);
}

export type PriceOrigin = "FIXED" | "RELATIVE";

export interface CatalogPrice {
  price: string;
  compareAtPrice: string | null;
  origin: PriceOrigin;
}

/** Variants looked up per request (keeps the search query short). */
const LOOKUP_CHUNK = 40;

function numericId(gid: string): string {
  return gid.slice(gid.lastIndexOf("/") + 1);
}

/** True when the job writes to a catalog price list instead of base prices. */
export function isPriceListTarget(target?: PriceTarget): target is PriceTarget & { priceListId: string } {
  return target?.kind === "pricelist" && !!target.priceListId;
}

/** Current catalog prices for the given variants (missing = not in the catalog). */
export async function fetchCatalogPrices(
  admin: AdminClient,
  priceListId: string,
  variantIds: string[],
): Promise<Map<string, CatalogPrice>> {
  const out = new Map<string, CatalogPrice>();
  const unique = [...new Set(variantIds)];
  for (let i = 0; i < unique.length; i += LOOKUP_CHUNK) {
    const chunk = unique.slice(i, i + LOOKUP_CHUNK);
    const query = chunk.map((id) => `variant_id:${numericId(id)}`).join(" OR ");
    let after: string | null = null;
    // A variant has at most one price per list, but page defensively.
    for (let page = 0; page < 5; page++) {
      const res: {
        priceList: {
          prices: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
            nodes: Array<{
              originType: PriceOrigin;
              variant: { id: string } | null;
              price: { amount: string };
              compareAtPrice: { amount: string } | null;
            }>;
          };
        } | null;
      } = await admin.request(GET_PRICE_LIST_PRICES, {
        id: priceListId,
        first: 250,
        query,
        after,
      });
      const prices = res.priceList?.prices;
      if (!prices) break;
      for (const n of prices.nodes) {
        if (!n.variant) continue;
        out.set(n.variant.id, {
          price: normalizeAmount(n.price.amount),
          compareAtPrice: n.compareAtPrice ? normalizeAmount(n.compareAtPrice.amount) : null,
          origin: n.originType,
        });
      }
      if (!prices.pageInfo.hasNextPage) break;
      after = prices.pageInfo.endCursor;
    }
  }
  return out;
}

/**
 * For rule-based jobs that start from the catalog's own prices: swap each
 * variant's base price for its catalog price so the rule is applied in the
 * catalog's currency. Variants the catalog has no price for are dropped.
 */
export function withCatalogPrices(
  products: TargetProduct[],
  catalog: Map<string, CatalogPrice>,
): TargetProduct[] {
  const out: TargetProduct[] = [];
  for (const p of products) {
    const variants = p.variants
      .filter((v) => catalog.has(v.id))
      .map((v) => {
        const c = catalog.get(v.id)!;
        return { ...v, price: c.price, compareAtPrice: c.compareAtPrice };
      });
    if (variants.length > 0) out.push({ ...p, variants });
  }
  return out;
}

/**
 * Stamp price items with what the catalog held before the change: the old
 * price shown in the preview, and whether a rollback must restore a fixed
 * price or remove ours. Tag items (no variant) are left alone.
 */
export function stampCatalogSnapshot(items: NewJobItem[], catalog: Map<string, CatalogPrice>): void {
  for (const it of items) {
    if (!it.variantId) continue;
    const c = catalog.get(it.variantId);
    if (!c) continue;
    it.oldPrice = c.price;
    it.oldCompareAtPrice = c.compareAtPrice;
    it.priceOrigin = c.origin;
  }
}
