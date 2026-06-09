/**
 * Cloudflare Worker entry point.
 *
 *  - fetch():     OAuth, webhooks, billing return, session-token bounce page;
 *                 everything else is delegated to the React Router app.
 *  - queue():     processes job batches (Shopify mutations, exports).
 *  - scheduled(): cron tick that promotes due schedules into queue work.
 */

import { createRequestHandler } from "react-router";
import type { QueueMessage } from "../server/types";
import { beginOAuth, handleOAuthCallback, isValidShopDomain } from "../server/shopify/oauth";
import { handleWebhook } from "../server/shopify/webhooks";
import { verifySignedParams } from "../server/shopify/hmac";
import { syncBillingStatus } from "../server/shopify/billing";
import { getShopByDomain } from "../server/db/shops";
import { handleQueueBatch } from "../server/queue/consumer";
import { runScheduledTasks } from "../server/cron/scheduler";

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    switch (url.pathname) {
      case "/auth/login":
        return beginOAuth(env, request);
      case "/auth/callback":
        return handleOAuthCallback(env, request, ctx);
      case "/webhooks":
        return handleWebhook(env, request, ctx);
      case "/billing/confirm":
        return handleBillingConfirm(env, request);
      case "/session-token-bounce":
        return sessionTokenBounce(env, request);
    }

    // Everything else (UI pages + API resource routes) → React Router.
    return requestHandler(request, { cloudflare: { env, ctx } });
  },

  async queue(batch, env) {
    await handleQueueBatch(batch as MessageBatch<QueueMessage>, env);
  },

  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(runScheduledTasks(env));
  },
} satisfies ExportedHandler<Env, QueueMessage>;

/**
 * Billing return URL. Shopify redirects the merchant here after they approve
 * (or decline) the subscription. The `sig` param was signed by us when the
 * subscription was created, so `shop` can be trusted; the actual subscription
 * state is then re-read from Shopify (source of truth) before upgrading.
 */
async function handleBillingConfirm(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const shopDomain = (url.searchParams.get("shop") ?? "").toLowerCase();
  const sig = url.searchParams.get("sig");

  if (!isValidShopDomain(shopDomain)) return new Response("Invalid shop", { status: 400 });
  const valid = await verifySignedParams(env.SHOPIFY_API_SECRET, { shop: shopDomain }, sig);
  if (!valid) return new Response("Invalid signature", { status: 401 });

  const shop = await getShopByDomain(env.DB, shopDomain);
  if (!shop || !shop.access_token) {
    return Response.redirect(
      `${env.SHOPIFY_APP_URL}/auth/login?shop=${encodeURIComponent(shopDomain)}`,
      302,
    );
  }

  try {
    await syncBillingStatus(env, shop);
  } catch (err) {
    console.error(`Billing sync failed for ${shopDomain}:`, err);
  }

  // Back into the embedded app's settings page.
  return Response.redirect(
    `https://${shopDomain}/admin/apps/${env.SHOPIFY_API_KEY}/app/settings`,
    302,
  );
}

/**
 * Session-token bounce page.
 *
 * When a document request arrives without a (valid) session token, the app
 * redirects here with ?shopify-reload=<target>. App Bridge loads, mints a
 * fresh session token, and reloads the target URL with `id_token` attached.
 */
function sessionTokenBounce(env: Env, request: Request): Response {
  const url = new URL(request.url);
  const reload = url.searchParams.get("shopify-reload") ?? "/app";
  // Only same-app relative paths — prevents open-redirect abuse.
  if (!reload.startsWith("/") || reload.startsWith("//")) {
    return new Response("Invalid reload target", { status: 400 });
  }

  const html = `<!DOCTYPE html>
<html>
  <head>
    <meta name="shopify-api-key" content="${env.SHOPIFY_API_KEY}" />
    <script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>
  </head>
  <body></body>
</html>`;

  return new Response(html, {
    headers: {
      "Content-Type": "text/html;charset=utf-8",
      // Never cache: the page must always re-mint a fresh token.
      "Cache-Control": "no-store",
      "Content-Security-Policy": "frame-ancestors https://*.myshopify.com https://admin.shopify.com;",
    },
  });
}
