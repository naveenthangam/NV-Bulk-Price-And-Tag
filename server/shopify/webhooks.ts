/**
 * Webhook registration + the single /webhooks endpoint.
 *
 * - app/uninstalled is registered via the API at install time.
 * - The GDPR compliance topics (customers/data_request, customers/redact,
 *   shop/redact) CANNOT be registered through the API — they are configured
 *   in shopify.app.toml / the Partner Dashboard and delivered to the same
 *   /webhooks endpoint.
 */

import { verifyWebhookHmac } from "./hmac";
import type { AdminClient } from "./graphql";
import { REGISTER_WEBHOOK } from "./queries";
import { getShopByDomain, markUninstalled, purgeShopData } from "../db/shops";

export async function registerWebhooks(admin: AdminClient, env: Env): Promise<void> {
  const callbackUrl = `${env.SHOPIFY_APP_URL}/webhooks`;
  const result = await admin.request<{
    webhookSubscriptionCreate: {
      webhookSubscription: { id: string } | null;
      userErrors: Array<{ field: string[] | null; message: string }>;
    };
  }>(REGISTER_WEBHOOK, {
    topic: "APP_UNINSTALLED",
    webhookSubscription: { callbackUrl, format: "JSON" },
  });

  const errors = result.webhookSubscriptionCreate.userErrors.filter(
    // Re-installs hit "address already taken" — that's fine.
    (e) => !/taken|exists/i.test(e.message),
  );
  if (errors.length) {
    throw new Error(`Webhook registration failed: ${errors.map((e) => e.message).join("; ")}`);
  }
}

/** POST /webhooks — HMAC-verified entry point for every subscribed topic. */
export async function handleWebhook(
  env: Env,
  request: Request,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const rawBody = await request.arrayBuffer();
  const valid = await verifyWebhookHmac(
    rawBody,
    request.headers.get("X-Shopify-Hmac-Sha256"),
    env.SHOPIFY_API_SECRET,
  );
  if (!valid) return new Response("HMAC validation failed", { status: 401 });

  const topic = request.headers.get("X-Shopify-Topic") ?? "";
  const shopDomain = request.headers.get("X-Shopify-Shop-Domain") ?? "";

  switch (topic) {
    case "app/uninstalled":
      // Respond 200 fast; do cleanup out-of-band.
      ctx.waitUntil(handleUninstalled(env, shopDomain));
      break;

    case "customers/data_request":
      // This app stores no customer data (only product/variant snapshots),
      // so there is nothing to compile. Acknowledging fulfils the request.
      console.log(`GDPR customers/data_request for ${shopDomain}: no customer data stored`);
      break;

    case "customers/redact":
      // No customer data stored — nothing to redact.
      console.log(`GDPR customers/redact for ${shopDomain}: no customer data stored`);
      break;

    case "shop/redact":
      // Sent 48h after uninstall: purge everything we hold for the shop.
      ctx.waitUntil(handleShopRedact(env, shopDomain));
      break;

    default:
      console.log(`Unhandled webhook topic: ${topic}`);
  }

  return new Response(null, { status: 200 });
}

async function handleUninstalled(env: Env, shopDomain: string): Promise<void> {
  const shop = await getShopByDomain(env.DB, shopDomain);
  if (!shop) return;
  // Drop the (now revoked) token, downgrade the plan, cancel pending work.
  await markUninstalled(env.DB, shop.id);
  console.log(`App uninstalled from ${shopDomain}`);
}

async function handleShopRedact(env: Env, shopDomain: string): Promise<void> {
  const shop = await getShopByDomain(env.DB, shopDomain);
  if (!shop) return;

  // Delete R2 files belonging to the shop.
  const prefix = `shops/${shop.id}/`;
  let cursor: string | undefined;
  do {
    const listing = await env.FILES.list({ prefix, cursor });
    if (listing.objects.length) {
      await env.FILES.delete(listing.objects.map((o) => o.key));
    }
    cursor = listing.truncated ? listing.cursor : undefined;
  } while (cursor);

  // Delete every DB row for the shop.
  await purgeShopData(env.DB, shop.id);
  console.log(`shop/redact: purged all data for ${shopDomain}`);
}
