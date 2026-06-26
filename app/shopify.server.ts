/**
 * Request authentication for React Router loaders/actions.
 *
 * Every embedded request must carry a Shopify session token:
 *  - data/fetch requests: `Authorization: Bearer <jwt>` (App Bridge attaches
 *    this automatically to same-origin fetches, which covers all React
 *    Router navigations/submissions),
 *  - document requests: `id_token` query param (present on initial admin
 *    load; when missing/expired we bounce through /session-token-bounce).
 *
 * If the token is valid but we hold no offline access token for the shop
 * (fresh install via Shopify-managed installation, or token revoked), we
 * silently perform OAuth token exchange — no redirects.
 */

import { redirect, type AppLoadContext } from "react-router";
import type { ShopRecord } from "@server/types";
import {
  verifySessionToken,
  shopFromPayload,
  SessionTokenError,
} from "@server/shopify/session-token";
import { exchangeSessionToken, completeInstall, ensureFreshToken } from "@server/shopify/oauth";
import { adminClientForShop, type AdminClient } from "@server/shopify/graphql";
import { getShopByDomain } from "@server/db/shops";
import { effectivePlan, isProShop, planCapabilities, type Capabilities } from "@server/shopify/billing";
import type { PlanKey } from "@server/types";

export interface AuthContext {
  env: Env;
  ctx: ExecutionContext;
  shop: ShopRecord;
  admin: AdminClient;
  isPro: boolean;
  /** Effective plan (a paid plan only counts while billing is active). */
  plan: PlanKey;
  /** Per-feature access for the effective plan. */
  can: Capabilities;
}

export async function authenticate(
  request: Request,
  context: AppLoadContext,
): Promise<AuthContext> {
  const { env, ctx } = context.cloudflare;
  const url = new URL(request.url);

  const authHeader = request.headers.get("Authorization");
  const token = authHeader?.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length)
    : url.searchParams.get("id_token");

  if (!token) throw unauthenticated(request, url);

  let payload;
  try {
    payload = await verifySessionToken(token, env.SHOPIFY_API_KEY, env.SHOPIFY_API_SECRET);
  } catch (err) {
    if (err instanceof SessionTokenError) throw unauthenticated(request, url);
    throw err;
  }

  const shopDomain = shopFromPayload(payload);
  let shop = await getShopByDomain(env.DB, shopDomain);

  if (!shop || !shop.access_token) {
    // Token exchange: turn the verified session token into an (expiring) offline token.
    const tokens = await exchangeSessionToken(env, shopDomain, token);
    shop = await completeInstall(env, ctx, shopDomain, tokens);
  } else {
    // Refresh the expiring offline token when needed (or migrate a legacy
    // non-expiring token to an expiring one via the session token).
    shop = await ensureFreshToken(env, shop, token);
  }

  const plan = effectivePlan(shop);
  return {
    env,
    ctx,
    shop,
    admin: adminClientForShop(shop, env),
    isPro: isProShop(shop),
    plan,
    can: planCapabilities(plan),
  };
}

/**
 * Document GETs are bounced through the token-minting page; data requests
 * get a 401 with the retry header App Bridge understands.
 */
function unauthenticated(request: Request, url: URL): Response {
  const isDocument =
    request.method === "GET" &&
    (request.headers.get("Sec-Fetch-Dest") === "document" ||
      (request.headers.get("Accept") ?? "").includes("text/html"));

  if (isDocument) {
    // Strip any stale id_token so the reload gets a fresh one.
    const target = new URL(url.toString());
    target.searchParams.delete("id_token");
    const reload = target.pathname + target.search;
    const bounce = new URLSearchParams({ "shopify-reload": reload });
    // App Bridge on the bounce page reads shop/host from its own URL; forward
    // them so it can configure and mint a token instead of erroring out blank.
    const shop = url.searchParams.get("shop");
    const host = url.searchParams.get("host");
    if (shop) bounce.set("shop", shop);
    if (host) bounce.set("host", host);
    return redirect(`/session-token-bounce?${bounce.toString()}`);
  }

  return new Response("Unauthorized", {
    status: 401,
    headers: {
      "X-Shopify-Retry-Invalid-Session-Request": "1",
    },
  });
}
