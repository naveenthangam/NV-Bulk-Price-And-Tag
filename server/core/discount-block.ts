/**
 * Discount-code blocking (Phase F).
 *
 * Backed by a single automatic *app* discount per shop whose only job is to
 * REJECT discount codes (via the `discount-code-blocker` Shopify Function) when
 * the cart contains a product covered by an active "block discount codes"
 * price-change job. It applies no price discount.
 *
 * The set of blocked products is stored in that discount's
 * `$app:bpts/blocked_map` JSON metafield as `{ "<jobId>": ["gid…Product/1"] }`.
 * The function flattens every job's list; each blocking job owns its key, so a
 * revert/unblock just removes that key (and we delete the whole discount once
 * no jobs remain).
 *
 * NOTE (Shopify limitation, surfaced in the UI): while active, codes are
 * blocked for the WHOLE cart, not only the affected line.
 */

import type { ShopRecord } from "../types";
import type { AdminClient } from "../shopify/graphql";
import { setBlockDiscountId } from "../db/shops";
import {
  DISCOUNT_AUTOMATIC_APP_CREATE,
  DISCOUNT_AUTOMATIC_DELETE,
  GET_DISCOUNT_BLOCKED_MAP,
  METAFIELDS_SET,
  SHOPIFY_FUNCTIONS,
} from "../shopify/queries";

const MF_NAMESPACE = "$app:bpts";
const MF_KEY = "blocked_map";

type BlockedMap = Record<string, string[]>;

/** Find the deployed discount-code-blocker function's id for this app. */
async function getFunctionId(admin: AdminClient): Promise<string | null> {
  const data = await admin.request<{
    shopifyFunctions: { nodes: Array<{ id: string; title: string; apiType: string }> };
  }>(SHOPIFY_FUNCTIONS);
  const nodes = data.shopifyFunctions?.nodes ?? [];
  const byTitle = nodes.find((n) => /discount[\s-]?code[\s-]?blocker/i.test(n.title));
  const byType = nodes.find((n) => n.apiType === "discounts");
  return (byTitle ?? byType)?.id ?? null;
}

async function readBlockedMap(admin: AdminClient, discountId: string): Promise<BlockedMap> {
  const data = await admin.request<{
    discountNode: { metafield: { value: string } | null } | null;
  }>(GET_DISCOUNT_BLOCKED_MAP, { id: discountId });
  const raw = data.discountNode?.metafield?.value;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as BlockedMap) : {};
  } catch {
    return {};
  }
}

async function writeBlockedMap(
  admin: AdminClient,
  discountId: string,
  map: BlockedMap,
): Promise<void> {
  const data = await admin.request<{
    metafieldsSet: { userErrors: Array<{ message: string }> };
  }>(METAFIELDS_SET, {
    metafields: [
      {
        ownerId: discountId,
        namespace: MF_NAMESPACE,
        key: MF_KEY,
        type: "json",
        value: JSON.stringify(map),
      },
    ],
  });
  const errs = data.metafieldsSet?.userErrors ?? [];
  if (errs.length) throw new Error(`metafieldsSet: ${errs.map((e) => e.message).join("; ")}`);
}

/** Ensure the shop's blocker discount exists; return its node GID. */
async function ensureDiscount(env: Env, shop: ShopRecord, admin: AdminClient): Promise<string> {
  if (shop.block_discount_id) return shop.block_discount_id;

  const functionId = await getFunctionId(admin);
  if (!functionId) {
    throw new Error("Discount-code-blocker function not found — run `shopify app deploy`.");
  }

  const data = await admin.request<{
    discountAutomaticAppCreate: {
      automaticAppDiscount: { discountId: string } | null;
      userErrors: Array<{ field: string[]; message: string }>;
    };
  }>(DISCOUNT_AUTOMATIC_APP_CREATE, {
    automaticAppDiscount: {
      title: "Discount code blocker — Bulk Price & Tag Scheduler",
      functionId,
      startsAt: "2020-01-01T00:00:00Z", // fixed past date → always active
      combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
      discountClasses: ["ORDER"],
      metafields: [
        { namespace: MF_NAMESPACE, key: MF_KEY, type: "json", value: "{}" },
      ],
    },
  });
  const errs = data.discountAutomaticAppCreate?.userErrors ?? [];
  if (errs.length) {
    throw new Error(`discountAutomaticAppCreate: ${errs.map((e) => e.message).join("; ")}`);
  }
  const id = data.discountAutomaticAppCreate?.automaticAppDiscount?.discountId;
  if (!id) throw new Error("discountAutomaticAppCreate returned no discountId");

  await setBlockDiscountId(env.DB, shop.id, id);
  shop.block_discount_id = id; // keep the in-memory record fresh for this call
  return id;
}

/** Start blocking codes for a job's products (idempotent per job). */
export async function activateBlock(
  env: Env,
  shop: ShopRecord,
  admin: AdminClient,
  jobId: number,
  productIds: string[],
): Promise<void> {
  if (productIds.length === 0) return;
  const discountId = await ensureDiscount(env, shop, admin);
  const map = await readBlockedMap(admin, discountId);
  map[String(jobId)] = productIds;
  await writeBlockedMap(admin, discountId, map);
}

/** Stop blocking codes for a job; delete the discount when none remain. */
export async function deactivateBlock(
  env: Env,
  shop: ShopRecord,
  admin: AdminClient,
  jobId: number,
): Promise<void> {
  const discountId = shop.block_discount_id;
  if (!discountId) return;
  const map = await readBlockedMap(admin, discountId);
  if (!(String(jobId) in map)) return;
  delete map[String(jobId)];

  if (Object.keys(map).length === 0) {
    await admin.request(DISCOUNT_AUTOMATIC_DELETE, { id: discountId });
    await setBlockDiscountId(env.DB, shop.id, null);
    shop.block_discount_id = null;
  } else {
    await writeBlockedMap(admin, discountId, map);
  }
}
