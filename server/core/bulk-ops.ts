/**
 * Shopify Bulk Operations (read/query) helpers.
 *
 * Bulk queries let us enumerate an entire catalog server-side — Shopify runs
 * the query and produces a JSONL file — instead of paginating thousands of
 * products in a Worker. We only ever run bulk *queries* (reads); writes stay on
 * the queue. Shopify allows one running bulk QUERY per shop at a time.
 *
 * https://shopify.dev/docs/api/usage/bulk-operations/queries
 */

import type { AdminClient } from "../shopify/graphql";
import {
  BULK_OPERATION_CANCEL,
  BULK_OPERATION_RUN_QUERY,
  CURRENT_BULK_OPERATION,
} from "../shopify/queries";
import { STALE_BULK_OP_MS } from "../types";

export interface BulkOpStatus {
  id: string;
  status: "CREATED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED" | "CANCELING";
  errorCode: string | null;
  createdAt: string;
  completedAt: string | null;
  objectCount: number | null;
  fileSize: number | null;
  /** Signed JSONL result URL; null until COMPLETED (and null for empty results). */
  url: string | null;
}

export type StartBulkResult =
  | { ok: true; id: string }
  | { ok: "busy" }
  | { ok: false; message: string };

/**
 * Embed an arbitrary string as a GraphQL string literal inside the inner bulk
 * query document. JSON string escaping is a safe superset for the characters
 * that appear in Shopify search queries and GIDs. NEVER hand-roll the quotes.
 */
export function embedQueryLiteral(value: string): string {
  return JSON.stringify(value);
}

const PRODUCT_SELECTION = /* GraphQL */ `
  id
  title
  status
  tags
  variants { edges { node { id title sku price compareAtPrice } } }
`;

/** Bulk query over the `products` connection (all/vendor/product_type/tag/search). */
export function buildBulkProductsQuery(searchQuery: string): string {
  const arg = searchQuery ? `(query: ${embedQueryLiteral(searchQuery)})` : "";
  return `{ products${arg} { edges { node { ${PRODUCT_SELECTION} } } } }`;
}

/**
 * Bulk query rooted at a collection. The nested products connection has no
 * `query` arg, so product-status filtering happens client-side during ingest
 * (identical to the synchronous fetchByCollection path).
 */
export function buildBulkCollectionQuery(collectionId: string): string {
  return `{ collection(id: ${embedQueryLiteral(collectionId)}) { products { edges { node { ${PRODUCT_SELECTION} } } } } }`;
}

/** Start a bulk query, handling the one-op-per-shop slot. */
export async function startBulkQuery(
  admin: AdminClient,
  innerQuery: string,
): Promise<StartBulkResult> {
  const res = await admin.request<{
    bulkOperationRunQuery: {
      bulkOperation: { id: string; status: string } | null;
      userErrors: Array<{ field: string[] | null; message: string }>;
    };
  }>(BULK_OPERATION_RUN_QUERY, { query: innerQuery });

  const { bulkOperation, userErrors } = res.bulkOperationRunQuery;
  if (bulkOperation?.id) return { ok: true, id: bulkOperation.id };

  const message = userErrors.map((e) => e.message).join("; ");
  if (/in progress|already running/i.test(message)) {
    // Another bulk query holds the slot. Cancel it only if it is stale, then
    // signal the caller to back off and retry.
    const current = await getCurrentBulkOp(admin);
    if (current && (current.status === "RUNNING" || current.status === "CREATED")) {
      const age = Date.now() - Date.parse(current.createdAt);
      if (Number.isFinite(age) && age > STALE_BULK_OP_MS) {
        await cancelBulkOp(admin, current.id);
      }
    }
    return { ok: "busy" };
  }
  return { ok: false, message: message || "bulkOperationRunQuery returned no operation" };
}

export async function getCurrentBulkOp(admin: AdminClient): Promise<BulkOpStatus | null> {
  const res = await admin.request<{ currentBulkOperation: BulkOpStatus | null }>(
    CURRENT_BULK_OPERATION,
  );
  return res.currentBulkOperation;
}

export async function cancelBulkOp(admin: AdminClient, id: string): Promise<void> {
  try {
    await admin.request(BULK_OPERATION_CANCEL, { id });
  } catch {
    // Best-effort — the op may have already finished or been cancelled.
  }
}
