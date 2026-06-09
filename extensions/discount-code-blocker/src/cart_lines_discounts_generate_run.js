// @ts-check

/**
 * Pure discount-code rejection function.
 *
 * The app stores, in this discount's `$app:bpts/blocked_map` JSON metafield, a
 * map of `{ "<jobId>": ["gid://shopify/Product/…", …] }` for every active
 * "block discount codes" price-change job. If the cart contains any of those
 * products (or their variants) and a customer enters a discount code, the code
 * is rejected. This function applies NO price discount — its only effect is the
 * rejection (see https://shopify.dev/docs/apps/build/discounts/discount-rejections).
 *
 * @typedef {import("../generated/api").CartInput} RunInput
 * @typedef {import("../generated/api").CartLinesDiscountsGenerateRunResult} CartLinesDiscountsGenerateRunResult
 *
 * @param {RunInput} input
 * @returns {CartLinesDiscountsGenerateRunResult}
 */
export function cartLinesDiscountsGenerateRun(input) {
  const noop = { operations: [] };

  // Flatten the per-job map into one set of blocked product/variant GIDs.
  const map = input?.discount?.metafield?.jsonValue ?? {};
  const blocked = new Set();
  if (map && typeof map === "object") {
    for (const key of Object.keys(map)) {
      const ids = map[key];
      if (Array.isArray(ids)) for (const id of ids) blocked.add(id);
    }
  }
  if (blocked.size === 0) return noop;

  const cartHasBlocked = (input?.cart?.lines ?? []).some((line) => {
    const m = line.merchandise;
    if (!m || m.__typename !== "ProductVariant") return false;
    return blocked.has(m.id) || (m.product && blocked.has(m.product.id));
  });
  if (!cartHasBlocked) return noop;

  const codes = (input?.enteredDiscountCodes ?? [])
    .filter((c) => c.rejectable)
    .map((c) => ({ code: c.code }));
  if (codes.length === 0) return noop;

  return {
    operations: [
      {
        enteredDiscountCodesReject: {
          codes,
          message: "Discount codes can't be used while these items are in your cart.",
        },
      },
    ],
  };
}
