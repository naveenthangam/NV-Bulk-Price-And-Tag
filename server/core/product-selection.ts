/**
 * Resolves a ProductFilter into concrete products/variants via the
 * GraphQL Admin API, with cursor pagination and a hard cap.
 */

import type { AdminClient } from "../shopify/graphql";
import {
  GET_COLLECTION_PRODUCTS,
  GET_PRODUCTS_BY_IDS,
  GET_PRODUCTS_WITH_VARIANTS,
  type ProductNode,
  type ProductsPage,
} from "../shopify/queries";
import type { ProductFilter } from "../types";
import { MAX_JOB_VARIANTS } from "../types";

export interface TargetProduct {
  id: string;
  title: string;
  status: string;
  tags: string[];
  variants: Array<{
    id: string;
    title: string;
    sku: string | null;
    price: string;
    compareAtPrice: string | null;
  }>;
}

export interface SelectionResult {
  products: TargetProduct[];
  variantCount: number;
  /** true when the MAX_JOB_VARIANTS cap stopped the fetch early */
  truncated: boolean;
}

/** Escape a value for the Shopify search query syntax. */
function escapeQueryValue(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Build a products(query:) search string from the filter. */
export function buildSearchQuery(filter: ProductFilter): string {
  const parts: string[] = [];

  // Status: all three selected = no constraint needed.
  if (filter.statuses.length > 0 && filter.statuses.length < 3) {
    parts.push(`(${filter.statuses.map((s) => `status:${s}`).join(" OR ")})`);
  }
  if (filter.mode === "vendor" && filter.vendor) {
    parts.push(`vendor:"${escapeQueryValue(filter.vendor)}"`);
  }
  if (filter.mode === "product_type" && filter.productType) {
    parts.push(`product_type:"${escapeQueryValue(filter.productType)}"`);
  }
  if (filter.mode === "tag" && filter.tag) {
    parts.push(`tag:"${escapeQueryValue(filter.tag)}"`);
  }
  if (filter.search) {
    parts.push(`title:*${escapeQueryValue(filter.search)}*`);
  }
  return parts.join(" AND ");
}

const PAGE_SIZE = 50;
const MAX_PAGES = 100; // backstop: 100 pages × 50 products

export async function fetchTargetProducts(
  admin: AdminClient,
  filter: ProductFilter,
  cap: number = MAX_JOB_VARIANTS,
): Promise<SelectionResult> {
  switch (filter.mode) {
    case "manual":
      return fetchByIds(admin, filter, cap);
    case "collection":
      return fetchByCollection(admin, filter, cap);
    default:
      return fetchBySearch(admin, filter, cap);
  }
}

function toTarget(node: ProductNode): TargetProduct {
  return {
    id: node.id,
    title: node.title,
    status: node.status,
    tags: node.tags ?? [],
    variants: node.variants.nodes.map((v) => ({
      id: v.id,
      title: v.title,
      sku: v.sku,
      price: v.price,
      compareAtPrice: v.compareAtPrice,
    })),
  };
}

export function statusAllowed(
  node: { status: string },
  filter: Pick<ProductFilter, "statuses">,
): boolean {
  return filter.statuses.includes(node.status.toLowerCase() as never);
}

async function fetchByIds(
  admin: AdminClient,
  filter: ProductFilter,
  cap: number,
): Promise<SelectionResult> {
  const ids = filter.productIds ?? [];
  const products: TargetProduct[] = [];
  let variantCount = 0;
  let truncated = false;

  for (let i = 0; i < ids.length; i += 20) {
    const chunk = ids.slice(i, i + 20);
    const data = await admin.request<{ nodes: Array<ProductNode | null> }>(GET_PRODUCTS_BY_IDS, {
      ids: chunk,
    });
    for (const node of data.nodes) {
      if (!node || !node.id) continue; // deleted product or wrong type
      if (!statusAllowed(node, filter)) continue;
      const t = toTarget(node);
      if (variantCount + t.variants.length > cap) {
        truncated = true;
        break;
      }
      products.push(t);
      variantCount += t.variants.length;
    }
    if (truncated) break;
  }
  return { products, variantCount, truncated };
}

async function fetchByCollection(
  admin: AdminClient,
  filter: ProductFilter,
  cap: number,
): Promise<SelectionResult> {
  const products: TargetProduct[] = [];
  let variantCount = 0;
  let truncated = false;
  let after: string | null = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    // Explicit annotation (not just the generic) breaks the data→after→data
    // control-flow inference cycle TS flags as TS7022.
    const data: { collection: { id: string; title: string; products: ProductsPage } | null } =
      await admin.request(GET_COLLECTION_PRODUCTS, {
        id: filter.collectionId,
        first: PAGE_SIZE,
        after,
      });
    if (!data.collection) break;

    for (const node of data.collection.products.nodes) {
      if (!statusAllowed(node, filter)) continue;
      // The collection connection has no status filter — applied client-side.
      const t = toTarget(node);
      if (variantCount + t.variants.length > cap) {
        truncated = true;
        break;
      }
      products.push(t);
      variantCount += t.variants.length;
    }
    if (truncated || !data.collection.products.pageInfo.hasNextPage) break;
    after = data.collection.products.pageInfo.endCursor;
  }
  return { products, variantCount, truncated };
}

async function fetchBySearch(
  admin: AdminClient,
  filter: ProductFilter,
  cap: number,
): Promise<SelectionResult> {
  const query = buildSearchQuery(filter);
  const products: TargetProduct[] = [];
  let variantCount = 0;
  let truncated = false;
  let after: string | null = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const data: { products: ProductsPage } = await admin.request(GET_PRODUCTS_WITH_VARIANTS, {
      first: PAGE_SIZE,
      query: query || null,
      after,
    });
    for (const node of data.products.nodes) {
      const t = toTarget(node);
      if (variantCount + t.variants.length > cap) {
        truncated = true;
        break;
      }
      products.push(t);
      variantCount += t.variants.length;
    }
    if (truncated || !data.products.pageInfo.hasNextPage) break;
    after = data.products.pageInfo.endCursor;
  }
  return { products, variantCount, truncated };
}
