/**
 * Shopify OAuth.
 *
 * Two complementary flows are implemented:
 *
 *  1. Classic authorization-code grant (/auth/login → Shopify → /auth/callback)
 *     — works for direct installs and as a universal fallback.
 *  2. Token exchange — when an embedded request arrives with a valid session
 *     token but we have no offline access token stored (fresh install via
 *     Shopify-managed installation, or token revoked), we silently exchange
 *     the session token for an offline Admin token. No redirects needed.
 */

import { verifyOAuthHmac } from "./hmac";
import { upsertShopInstall, setShopTimezone, setShopTokens, type TokenSet } from "../db/shops";
import type { ShopRecord } from "../types";
import { ensureUsageRow } from "../db/usage";
import { registerWebhooks } from "./webhooks";
import { adminClientForShop } from "./graphql";
import { GET_SHOP_INFO } from "./queries";
import { currentMonth } from "../utils/time";
import { PLANS } from "./billing";

/** Refresh ~2 minutes before the access token actually expires. */
const TOKEN_REFRESH_BUFFER_MS = 2 * 60 * 1000;

function tokenSetFrom(json: {
  access_token: string;
  scope: string;
  expires_in?: number;
  refresh_token?: string;
}): TokenSet {
  return {
    accessToken: json.access_token,
    scope: json.scope,
    refreshToken: json.refresh_token ?? null,
    expiresAt: json.expires_in ? Date.now() + json.expires_in * 1000 : null,
  };
}

export function isValidShopDomain(shop: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/.test(shop);
}

const STATE_TTL_MS = 10 * 60 * 1000;

/** GET /auth/login?shop=my-store.myshopify.com */
export async function beginOAuth(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const shop = (url.searchParams.get("shop") ?? "").trim().toLowerCase();
  if (!isValidShopDomain(shop)) {
    return new Response("Invalid or missing `shop` parameter", { status: 400 });
  }

  // CSRF protection: random state nonce persisted server-side, checked on callback.
  const state = crypto.randomUUID().replace(/-/g, "");
  await env.DB.prepare(
    "INSERT INTO sessions (id, shop_id, session_data, expires_at) VALUES (?, NULL, ?, ?)",
  )
    .bind(`oauth_state:${state}`, JSON.stringify({ shop }), Date.now() + STATE_TTL_MS)
    .run();

  const authorizeUrl = new URL(`https://${shop}/admin/oauth/authorize`);
  authorizeUrl.searchParams.set("client_id", env.SHOPIFY_API_KEY);
  authorizeUrl.searchParams.set("scope", env.SHOPIFY_SCOPES);
  authorizeUrl.searchParams.set("redirect_uri", `${env.SHOPIFY_APP_URL}/auth/callback`);
  authorizeUrl.searchParams.set("state", state);

  return Response.redirect(authorizeUrl.toString(), 302);
}

/** GET /auth/callback?code=...&hmac=...&shop=...&state=... */
export async function handleOAuthCallback(
  env: Env,
  request: Request,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const params = url.searchParams;
  const shop = (params.get("shop") ?? "").trim().toLowerCase();
  const code = params.get("code") ?? "";
  const state = params.get("state") ?? "";

  if (!isValidShopDomain(shop)) return new Response("Invalid shop", { status: 400 });
  if (!code || !state) return new Response("Missing code/state", { status: 400 });

  // 1. HMAC validation — proves the redirect came from Shopify.
  if (!(await verifyOAuthHmac(params, env.SHOPIFY_API_SECRET))) {
    return new Response("HMAC validation failed", { status: 401 });
  }

  // 2. State validation — proves *we* started this flow (CSRF protection).
  const row = await env.DB.prepare(
    "SELECT session_data, expires_at FROM sessions WHERE id = ?",
  )
    .bind(`oauth_state:${state}`)
    .first<{ session_data: string; expires_at: number }>();
  await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(`oauth_state:${state}`).run();

  if (!row || row.expires_at < Date.now()) {
    return new Response("OAuth state expired or unknown — restart the install", { status: 401 });
  }
  const stateData = JSON.parse(row.session_data) as { shop: string };
  if (stateData.shop !== shop) return new Response("Shop mismatch", { status: 401 });

  // 3. Exchange the authorization code for an EXPIRING offline token
  //    (expiring=1). Shopify no longer accepts non-expiring offline tokens.
  const tokenRes = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: env.SHOPIFY_API_KEY,
      client_secret: env.SHOPIFY_API_SECRET,
      code,
      expiring: "1",
    }),
  });
  if (!tokenRes.ok) {
    return new Response(`Token exchange failed (HTTP ${tokenRes.status})`, { status: 502 });
  }
  const tokenJson = (await tokenRes.json()) as {
    access_token: string;
    scope: string;
    expires_in?: number;
    refresh_token?: string;
  };

  const shopRecord = await completeInstall(env, ctx, shop, tokenSetFrom(tokenJson));

  // 4. Send the merchant into the embedded app inside Shopify admin.
  void shopRecord;
  return Response.redirect(`https://${shop}/admin/apps/${env.SHOPIFY_API_KEY}`, 302);
}

/**
 * Token exchange (RFC 8693 profile): trade a *verified* session token for an
 * offline Admin API access token.
 */
export async function exchangeSessionToken(
  env: Env,
  shop: string,
  sessionToken: string,
): Promise<TokenSet> {
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: env.SHOPIFY_API_KEY,
      client_secret: env.SHOPIFY_API_SECRET,
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: sessionToken,
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
      requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
      expiring: "1", // expiring offline token + refresh token
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Token exchange failed (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  return tokenSetFrom(
    (await res.json()) as {
      access_token: string;
      scope: string;
      expires_in?: number;
      refresh_token?: string;
    },
  );
}

/**
 * Refresh an expiring offline access token using the stored refresh token.
 * Works without a session token, so the queue consumer can refresh too.
 */
export async function refreshAccessToken(env: Env, shop: ShopRecord): Promise<ShopRecord> {
  if (!shop.refresh_token) throw new Error("No refresh token stored");
  const res = await fetch(`https://${shop.shop_domain}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: env.SHOPIFY_API_KEY,
      client_secret: env.SHOPIFY_API_SECRET,
      grant_type: "refresh_token",
      refresh_token: shop.refresh_token,
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Token refresh failed (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  const tokens = tokenSetFrom(
    (await res.json()) as {
      access_token: string;
      scope: string;
      expires_in?: number;
      refresh_token?: string;
    },
  );
  await setShopTokens(env.DB, shop.id, tokens);
  return {
    ...shop,
    access_token: tokens.accessToken,
    refresh_token: tokens.refreshToken ?? shop.refresh_token,
    access_token_expires_at: tokens.expiresAt,
    scope: tokens.scope,
  };
}

/**
 * Return a shop whose access token is valid for the next call. Refreshes via
 * the refresh token when expired/expiring (or missing expiry = legacy token);
 * falls back to a session-token exchange when one is available (request path).
 */
export async function ensureFreshToken(
  env: Env,
  shop: ShopRecord,
  sessionToken?: string,
): Promise<ShopRecord> {
  const valid =
    shop.access_token &&
    shop.access_token_expires_at &&
    shop.access_token_expires_at > Date.now() + TOKEN_REFRESH_BUFFER_MS;
  if (valid) return shop;

  // Prefer the refresh token (works in background jobs); fall back to exchange.
  if (shop.refresh_token) {
    try {
      return await refreshAccessToken(env, shop);
    } catch {
      /* fall through to token exchange if we can */
    }
  }
  if (sessionToken) {
    const tokens = await exchangeSessionToken(env, shop.shop_domain, sessionToken);
    await setShopTokens(env.DB, shop.id, tokens);
    return {
      ...shop,
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken ?? shop.refresh_token,
      access_token_expires_at: tokens.expiresAt,
      scope: tokens.scope,
    };
  }
  return shop; // nothing we can do; caller's API call may 401/403
}

/**
 * Shared post-install bookkeeping: persist the shop + token, seed the usage
 * row, register webhooks, and capture the store's IANA timezone.
 */
export async function completeInstall(
  env: Env,
  ctx: ExecutionContext,
  shop: string,
  tokens: TokenSet,
) {
  const shopRecord = await upsertShopInstall(env.DB, shop, tokens);
  await ensureUsageRow(
    env.DB,
    shopRecord.id,
    currentMonth(),
    PLANS[shopRecord.plan].monthlyUpdateLimit,
  );

  // Non-blocking: webhook registration + timezone detection.
  ctx.waitUntil(
    (async () => {
      try {
        const admin = adminClientForShop(shopRecord, env);
        await registerWebhooks(admin, env);
        const info = await admin.request<{ shop: { ianaTimezone: string } }>(GET_SHOP_INFO);
        if (info.shop?.ianaTimezone) {
          await setShopTimezone(env.DB, shopRecord.id, info.shop.ianaTimezone);
        }
      } catch (err) {
        console.error(`post-install setup failed for ${shop}:`, err);
      }
    })(),
  );

  return shopRecord;
}
