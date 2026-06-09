/**
 * Shopify Billing API integration (GraphQL appSubscription*) — 4 plan tiers.
 *
 *   Free       — $0       — 100 updates/month, price + tag updates.
 *   Starter    — $9.99    — 1,000 updates/month, + scheduling.
 *   Pro        — $14.99   — 10,000 updates/month, + campaigns/auto-revert,
 *                           rollback, CSV import/export.
 *   Unlimited  — $19.99   — unlimited updates, everything.
 *
 * Paid plans include a 14-day free trial (TRIAL_DAYS). Yearly billing saves 20%.
 *
 * Feature access is capability-based (see FEATURE_MIN_PLAN), so a feature
 * unlocks at the first tier that includes it and every tier above.
 */

import type { PlanKey, ShopRecord } from "../types";
import { adminClientForShop } from "./graphql";
import {
  CANCEL_APP_SUBSCRIPTION,
  CREATE_APP_SUBSCRIPTION,
  GET_ACTIVE_SUBSCRIPTIONS,
} from "./queries";
import { signParams } from "./hmac";
import { setShopBilling } from "../db/shops";
import { setUsageLimitForMonth } from "../db/usage";
import { currentMonth } from "../utils/time";

export type Feature = "scheduling" | "campaigns" | "rollback" | "csv" | "markets";

/** Billing interval the merchant can choose. Annual saves ANNUAL_DISCOUNT. */
export type BillingInterval = "monthly" | "annual";

/** Yearly plans are 20% cheaper than 12× the monthly price. */
export const ANNUAL_DISCOUNT = 0.2;

/** Free-trial length on paid plans (days) — matches competitor apps. */
export const TRIAL_DAYS = 14;

export interface PlanDef {
  key: PlanKey;
  name: string;
  price: number;
  monthlyUpdateLimit: number;
  /** Display "Unlimited" instead of the numeric cap. */
  unlimited?: boolean;
  features: string[];
}

/** Stored value used for the "unlimited" tier's monthly cap (D1 INTEGER-safe). */
export const UNLIMITED_UPDATES = 1_000_000_000;

export const PLANS: Record<PlanKey, PlanDef> = {
  free: {
    key: "free",
    name: "Free",
    price: 0,
    monthlyUpdateLimit: 100,
    features: ["Bulk price updates", "Bulk tag updates", "100 updates / month"],
  },
  starter: {
    key: "starter",
    name: "Starter",
    price: 9.99,
    monthlyUpdateLimit: 1_000,
    features: ["Everything in Free", "Scheduled changes + auto-revert", "1,000 updates / month"],
  },
  pro: {
    key: "pro",
    name: "Pro",
    price: 14.99,
    monthlyUpdateLimit: 10_000,
    features: [
      "Everything in Starter",
      "Sale campaigns with auto-revert",
      "One-click rollback",
      "CSV price import",
      "10,000 updates / month",
    ],
  },
  unlimited: {
    key: "unlimited",
    name: "Unlimited",
    price: 19.99,
    monthlyUpdateLimit: UNLIMITED_UPDATES,
    unlimited: true,
    features: [
      "Everything in Pro",
      "Market, B2B & POS pricing",
      "Unlimited updates / month",
      "Priority processing",
    ],
  },
};

/** Annual (yearly) total charge for a plan — 12 months at ANNUAL_DISCOUNT off. */
export function annualPrice(planKey: PlanKey): number {
  return Math.round(PLANS[planKey].price * 12 * (1 - ANNUAL_DISCOUNT) * 100) / 100;
}

export const PLAN_ORDER: PlanKey[] = ["free", "starter", "pro", "unlimited"];
const RANK: Record<PlanKey, number> = { free: 0, starter: 1, pro: 2, unlimited: 3 };

/** First tier that unlocks each feature. */
export const FEATURE_MIN_PLAN: Record<Feature, PlanKey> = {
  scheduling: "starter",
  campaigns: "pro",
  rollback: "pro",
  csv: "pro",
  markets: "unlimited",
};

export class BillingError extends Error {}

/** The plan actually in effect — a paid plan only counts while billing is active. */
export function effectivePlan(shop: ShopRecord): PlanKey {
  return shop.plan !== "free" && shop.billing_status === "active" ? shop.plan : "free";
}

export function planAllows(plan: PlanKey, feature: Feature): boolean {
  return RANK[plan] >= RANK[FEATURE_MIN_PLAN[feature]];
}

export function shopAllows(shop: ShopRecord, feature: Feature): boolean {
  return planAllows(effectivePlan(shop), feature);
}

export interface Capabilities {
  scheduling: boolean;
  campaigns: boolean;
  rollback: boolean;
  csv: boolean;
  markets: boolean;
}

export function planCapabilities(plan: PlanKey): Capabilities {
  return {
    scheduling: planAllows(plan, "scheduling"),
    campaigns: planAllows(plan, "campaigns"),
    rollback: planAllows(plan, "rollback"),
    csv: planAllows(plan, "csv"),
    markets: planAllows(plan, "markets"),
  };
}

/** Human label of the minimum plan a feature needs (for "(Pro)" hints). */
export function featureMinPlanName(feature: Feature): string {
  return PLANS[FEATURE_MIN_PLAN[feature]].name;
}

/** Throw a 403 when a feature isn't available on the shop's current plan. */
export function assertFeature(shop: ShopRecord, feature: Feature, label: string): void {
  if (!shopAllows(shop, feature)) {
    throw new Response(
      `${label} requires the ${featureMinPlanName(feature)} plan or higher. Upgrade in Plans.`,
      { status: 403 },
    );
  }
}

/** True when the shop is on any active paid plan. */
export function isProShop(shop: ShopRecord): boolean {
  return effectivePlan(shop) !== "free";
}

/** Map a Shopify subscription name back to our plan key. */
const NAME_TO_PLAN: Record<string, PlanKey> = {
  Starter: "starter",
  Pro: "pro",
  Unlimited: "unlimited",
};

/**
 * Start a subscription for the chosen paid plan. Returns the Shopify
 * confirmation URL the merchant must approve (top-level, outside the iframe).
 */
export async function createSubscription(
  env: Env,
  shop: ShopRecord,
  planKey: PlanKey,
  interval: BillingInterval = "monthly",
): Promise<string> {
  const plan = PLANS[planKey];
  if (plan.price <= 0) throw new BillingError("The Free plan does not require a subscription.");

  const annual = interval === "annual";
  const amount = annual ? annualPrice(planKey) : plan.price;
  const shopifyInterval = annual ? "ANNUAL" : "EVERY_30_DAYS";

  const admin = adminClientForShop(shop, env);
  const sig = await signParams(env.SHOPIFY_API_SECRET, { shop: shop.shop_domain });
  const returnUrl = `${env.SHOPIFY_APP_URL}/billing/confirm?shop=${encodeURIComponent(
    shop.shop_domain,
  )}&sig=${sig}`;

  const result = await admin.request<{
    appSubscriptionCreate: {
      appSubscription: { id: string; name: string; status: string } | null;
      confirmationUrl: string | null;
      userErrors: Array<{ field: string[] | null; message: string }>;
    };
  }>(CREATE_APP_SUBSCRIPTION, {
    // The subscription name stays plan-only (interval-independent) so
    // syncBillingStatus can map it back via NAME_TO_PLAN.
    name: plan.name,
    returnUrl,
    test: env.BILLING_TEST === "true",
    trialDays: TRIAL_DAYS,
    lineItems: [
      {
        plan: {
          appRecurringPricingDetails: {
            price: { amount, currencyCode: "USD" },
            interval: shopifyInterval,
          },
        },
      },
    ],
  });

  const payload = result.appSubscriptionCreate;
  if (payload.userErrors.length) {
    throw new BillingError(`Billing error: ${payload.userErrors.map((e) => e.message).join("; ")}`);
  }
  if (!payload.confirmationUrl) throw new BillingError("Shopify returned no confirmation URL");

  await setShopBilling(env.DB, shop.id, {
    plan: shop.plan, // unchanged until the merchant approves
    billing_status: "pending",
    billing_subscription_id: payload.appSubscription?.id ?? null,
  });

  return payload.confirmationUrl;
}

/**
 * Re-check subscription state with Shopify (source of truth) and sync our
 * plan/billing columns + the current month's usage limit.
 */
export async function syncBillingStatus(env: Env, shop: ShopRecord): Promise<ShopRecord> {
  const admin = adminClientForShop(shop, env);
  const result = await admin.request<{
    currentAppInstallation: {
      activeSubscriptions: Array<{
        id: string;
        name: string;
        status: string;
        test: boolean;
        currentPeriodEnd: string | null;
      }>;
    };
  }>(GET_ACTIVE_SUBSCRIPTIONS);

  const active = result.currentAppInstallation.activeSubscriptions.find(
    (s) => s.status === "ACTIVE" && NAME_TO_PLAN[s.name],
  );
  const planKey: PlanKey = active ? NAME_TO_PLAN[active.name] : "free";

  await setShopBilling(env.DB, shop.id, {
    plan: planKey,
    billing_status: active ? "active" : "none",
    billing_subscription_id: active?.id ?? null,
  });
  await setUsageLimitForMonth(env.DB, shop.id, currentMonth(), PLANS[planKey].monthlyUpdateLimit);

  return {
    ...shop,
    plan: planKey,
    billing_status: active ? "active" : "none",
    billing_subscription_id: active?.id ?? null,
  };
}

/** Cancel the active subscription and drop back to Free. */
export async function cancelSubscription(env: Env, shop: ShopRecord): Promise<void> {
  if (shop.billing_subscription_id) {
    const admin = adminClientForShop(shop, env);
    const result = await admin.request<{
      appSubscriptionCancel: {
        appSubscription: { id: string; status: string } | null;
        userErrors: Array<{ field: string[] | null; message: string }>;
      };
    }>(CANCEL_APP_SUBSCRIPTION, { id: shop.billing_subscription_id });

    const errs = result.appSubscriptionCancel.userErrors;
    if (errs.length) throw new BillingError(`Cancel failed: ${errs.map((e) => e.message).join("; ")}`);
  }

  await setShopBilling(env.DB, shop.id, {
    plan: "free",
    billing_status: "cancelled",
    billing_subscription_id: null,
  });
  await setUsageLimitForMonth(env.DB, shop.id, currentMonth(), PLANS.free.monthlyUpdateLimit);
}
