import type { PlanKey, ShopRecord } from "../types";

export async function getShopByDomain(db: D1Database, domain: string): Promise<ShopRecord | null> {
  return db
    .prepare("SELECT * FROM shops WHERE shop_domain = ?")
    .bind(domain)
    .first<ShopRecord>();
}

export async function getShopById(db: D1Database, id: number): Promise<ShopRecord | null> {
  return db.prepare("SELECT * FROM shops WHERE id = ?").bind(id).first<ShopRecord>();
}

export interface TokenSet {
  accessToken: string;
  scope: string;
  refreshToken: string | null;
  /** Epoch ms the access token expires (null for legacy non-expiring). */
  expiresAt: number | null;
}

/** Insert or refresh a shop at install time. Re-install clears uninstalled_at. */
export async function upsertShopInstall(
  db: D1Database,
  domain: string,
  tokens: TokenSet,
): Promise<ShopRecord> {
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO shops (shop_domain, access_token, refresh_token, access_token_expires_at, scope, plan, billing_status, installed_at, uninstalled_at)
       VALUES (?, ?, ?, ?, ?, 'free', 'none', ?, NULL)
       ON CONFLICT (shop_domain) DO UPDATE SET
         access_token = excluded.access_token,
         refresh_token = excluded.refresh_token,
         access_token_expires_at = excluded.access_token_expires_at,
         scope = excluded.scope,
         installed_at = COALESCE(shops.installed_at, excluded.installed_at),
         uninstalled_at = NULL`,
    )
    .bind(domain, tokens.accessToken, tokens.refreshToken, tokens.expiresAt, tokens.scope, now)
    .run();
  const shop = await getShopByDomain(db, domain);
  if (!shop) throw new Error(`Failed to upsert shop ${domain}`);
  return shop;
}

/** Persist a refreshed token set (used after a token refresh / re-exchange). */
export async function setShopTokens(
  db: D1Database,
  shopId: number,
  tokens: TokenSet,
): Promise<void> {
  await db
    .prepare(
      `UPDATE shops SET access_token = ?, refresh_token = COALESCE(?, refresh_token),
        access_token_expires_at = ?, scope = ? WHERE id = ?`,
    )
    .bind(tokens.accessToken, tokens.refreshToken, tokens.expiresAt, tokens.scope, shopId)
    .run();
}

export async function setShopTimezone(db: D1Database, shopId: number, tz: string): Promise<void> {
  await db.prepare("UPDATE shops SET timezone = ? WHERE id = ?").bind(tz, shopId).run();
}

/** Mark the shop as having chosen a plan (clears the onboarding gate). */
export async function markShopOnboarded(db: D1Database, shopId: number): Promise<void> {
  await db.prepare("UPDATE shops SET onboarded = 1 WHERE id = ?").bind(shopId).run();
}

/** Persist (or clear) the GID of the shop's discount-code-blocker discount. */
export async function setBlockDiscountId(
  db: D1Database,
  shopId: number,
  discountId: string | null,
): Promise<void> {
  await db
    .prepare("UPDATE shops SET block_discount_id = ? WHERE id = ?")
    .bind(discountId, shopId)
    .run();
}

export async function setShopBilling(
  db: D1Database,
  shopId: number,
  fields: {
    plan: PlanKey;
    billing_status: string;
    billing_subscription_id: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      "UPDATE shops SET plan = ?, billing_status = ?, billing_subscription_id = ? WHERE id = ?",
    )
    .bind(fields.plan, fields.billing_status, fields.billing_subscription_id, shopId)
    .run();
}

/** Uninstall: revoke local token, downgrade, cancel queued/scheduled work. */
export async function markUninstalled(db: D1Database, shopId: number): Promise<void> {
  const now = Date.now();
  await db.batch([
    db.prepare(
      `UPDATE shops SET access_token = NULL, refresh_token = NULL,
        access_token_expires_at = NULL, uninstalled_at = ?, plan = 'free',
        billing_status = 'none', billing_subscription_id = NULL WHERE id = ?`,
    ).bind(now, shopId),
    db.prepare(
      "UPDATE schedules SET status = 'cancelled', updated_at = ? WHERE shop_id = ? AND status = 'pending'",
    ).bind(now, shopId),
    db.prepare(
      `UPDATE jobs SET status = 'cancelled', completed_at = ?
       WHERE shop_id = ? AND status IN ('preview','scheduled','queued','running')`,
    ).bind(now, shopId),
    db.prepare(
      "UPDATE campaigns SET status = 'cancelled', updated_at = ? WHERE shop_id = ? AND status IN ('scheduled','active','reverting')",
    ).bind(now, shopId),
  ]);
}

/**
 * GDPR shop/redact: delete every row belonging to the shop.
 *
 * Deletion order matters — D1 enforces foreign keys. Tables that reference
 * jobs(id) (job_items, schedules, files) must be deleted before jobs, and
 * everything referencing shops(id) before shops. Otherwise the whole batch
 * fails with a FOREIGN KEY constraint error and nothing is purged.
 */
export async function purgeShopData(db: D1Database, shopId: number): Promise<void> {
  await db.batch([
    // 1. children of jobs
    db.prepare(
      "DELETE FROM job_items WHERE job_id IN (SELECT id FROM jobs WHERE shop_id = ?)",
    ).bind(shopId),
    db.prepare("DELETE FROM schedules WHERE shop_id = ?").bind(shopId), // FK: job_id → jobs
    db.prepare("DELETE FROM files WHERE shop_id = ?").bind(shopId),     // FK: job_id → jobs
    // 2. jobs themselves
    db.prepare("DELETE FROM jobs WHERE shop_id = ?").bind(shopId),
    // 3. remaining children of shops
    db.prepare("DELETE FROM campaigns WHERE shop_id = ?").bind(shopId),
    db.prepare("DELETE FROM usage_limits WHERE shop_id = ?").bind(shopId),
    db.prepare("DELETE FROM sessions WHERE shop_id = ?").bind(shopId),
    // 4. the shop row last
    db.prepare("DELETE FROM shops WHERE id = ?").bind(shopId),
  ]);
}
