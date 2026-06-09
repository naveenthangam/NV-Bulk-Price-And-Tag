/**
 * Price calculation engine.
 *
 * All math happens in integer cents to avoid IEEE-754 drift
 * (e.g. 19.99 * 1.1). Shopify prices are decimal strings; we parse → compute
 * → format back to a 2-decimal string.
 */

import type { PriceRule, Rounding } from "../types";

export function toCents(price: string | number | null | undefined): number | null {
  if (price === null || price === undefined || price === "") return null;
  const n = typeof price === "number" ? price : parseFloat(price);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

export function fromCents(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function applyRounding(cents: number, rounding: Rounding): number {
  switch (rounding) {
    case "none":
      return cents;
    case "end_99": {
      // Round to the nearest whole unit, then end in .99 (e.g. 12.43 → 11.99,
      // 12.60 → 12.99). Never below 0.99.
      const dollars = Math.round(cents / 100);
      return Math.max(dollars * 100 - 1, 99);
    }
    case "end_95": {
      const dollars = Math.round(cents / 100);
      return Math.max(dollars * 100 - 5, 95);
    }
    case "nearest_10":
      // Nearest multiple of 10 currency units.
      return Math.max(Math.round(cents / 1000) * 1000, 0);
    case "nearest_100":
      return Math.max(Math.round(cents / 10000) * 10000, 0);
  }
}

export function computeNewPriceCents(rule: PriceRule, oldCents: number): number {
  let next: number;
  switch (rule.mode) {
    case "keep":
      return oldCents;
    case "percent_increase":
      next = Math.round(oldCents * (1 + rule.value / 100));
      break;
    case "percent_decrease":
      next = Math.round(oldCents * (1 - rule.value / 100));
      break;
    case "fixed_increase":
      next = oldCents + Math.round(rule.value * 100);
      break;
    case "fixed_decrease":
      next = oldCents - Math.round(rule.value * 100);
      break;
    case "set_exact":
      next = Math.round(rule.value * 100);
      break;
  }
  // Rounding applies to the price itself; "keep" mode skips it above.
  return applyRounding(next, rule.rounding);
}

export interface PriceChange {
  newPrice: string;
  /** null = compare-at cleared */
  newCompareAtPrice: string | null;
  warning: string | null;
  /** invalid changes are stored as skipped items and never sent to Shopify */
  valid: boolean;
  error: string | null;
}

/**
 * Compute the full change for one variant. Guarantees:
 *  - never emits a negative or zero price (marks invalid instead)
 *  - flags compare-at ≤ price as a warning (merchant confirms in preview)
 */
export function buildPriceChange(
  rule: PriceRule,
  variant: { price: string; compareAtPrice: string | null },
): PriceChange {
  const oldCents = toCents(variant.price);
  if (oldCents === null) {
    return {
      newPrice: variant.price,
      newCompareAtPrice: variant.compareAtPrice,
      warning: null,
      valid: false,
      error: "Could not parse current price",
    };
  }

  const newCents = computeNewPriceCents(rule, oldCents);
  if (newCents <= 0) {
    return {
      newPrice: fromCents(Math.max(newCents, 0)),
      newCompareAtPrice: variant.compareAtPrice,
      warning: null,
      valid: false,
      error: "New price would be zero or negative — item skipped",
    };
  }

  // Base for percentage/fixed compare-at adjustments: the current compare-at
  // price, or the new selling price when no compare-at is set.
  const compareBaseCents = toCents(variant.compareAtPrice) ?? newCents;
  const cav = rule.compareAtValue ?? 0;

  let newCompareAt: string | null;
  switch (rule.compareAtMode) {
    case "keep":
      newCompareAt = variant.compareAtPrice;
      break;
    case "clear":
      newCompareAt = null;
      break;
    case "set_to_old_price":
      newCompareAt = fromCents(oldCents);
      break;
    case "set_exact":
      newCompareAt = fromCents(Math.round(cav * 100));
      break;
    case "increase_percent":
      newCompareAt = fromCents(Math.round(compareBaseCents * (1 + cav / 100)));
      break;
    case "decrease_percent":
      newCompareAt = fromCents(Math.max(Math.round(compareBaseCents * (1 - cav / 100)), 0));
      break;
    case "increase_fixed":
      newCompareAt = fromCents(compareBaseCents + Math.round(cav * 100));
      break;
    case "decrease_fixed":
      newCompareAt = fromCents(Math.max(compareBaseCents - Math.round(cav * 100), 0));
      break;
  }

  let warning: string | null = null;
  const compareCents = toCents(newCompareAt);
  if (compareCents !== null && compareCents <= newCents) {
    warning =
      "Compare-at price is not higher than the price — the product will not show as on sale";
  }
  if (rule.mode !== "keep" && newCents === oldCents && rule.compareAtMode === "keep") {
    warning = warning ?? "No effective change for this variant";
  }

  return {
    newPrice: fromCents(newCents),
    newCompareAtPrice: newCompareAt,
    warning,
    valid: true,
    error: null,
  };
}

/** Translate campaign discount settings into a PriceRule. */
export function campaignRule(campaign: {
  discount_type: "percent" | "fixed";
  discount_value: number;
  rounding: Rounding;
  show_compare_at: number;
}): PriceRule {
  return {
    mode: campaign.discount_type === "percent" ? "percent_decrease" : "fixed_decrease",
    value: campaign.discount_value,
    // Classic sale presentation: original price becomes the compare-at.
    compareAtMode: campaign.show_compare_at ? "set_to_old_price" : "keep",
    rounding: campaign.rounding,
  };
}
