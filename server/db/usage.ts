import type { UsageRecord } from "../types";

export async function ensureUsageRow(
  db: D1Database,
  shopId: number,
  month: string,
  limit: number,
): Promise<UsageRecord> {
  await db
    .prepare(
      `INSERT INTO usage_limits (shop_id, month, updates_used, updates_limit)
       VALUES (?, ?, 0, ?)
       ON CONFLICT (shop_id, month) DO NOTHING`,
    )
    .bind(shopId, month, limit)
    .run();
  const row = await db
    .prepare("SELECT * FROM usage_limits WHERE shop_id = ? AND month = ?")
    .bind(shopId, month)
    .first<UsageRecord>();
  if (!row) throw new Error("usage row missing after insert");
  return row;
}

export async function getUsage(
  db: D1Database,
  shopId: number,
  month: string,
): Promise<UsageRecord | null> {
  return db
    .prepare("SELECT * FROM usage_limits WHERE shop_id = ? AND month = ?")
    .bind(shopId, month)
    .first<UsageRecord>();
}

export async function incrementUsage(
  db: D1Database,
  shopId: number,
  month: string,
  by: number,
): Promise<void> {
  if (by <= 0) return;
  await db
    .prepare(
      "UPDATE usage_limits SET updates_used = updates_used + ? WHERE shop_id = ? AND month = ?",
    )
    .bind(by, shopId, month)
    .run();
}

/** Plan changes adjust the limit for the current month. */
export async function setUsageLimitForMonth(
  db: D1Database,
  shopId: number,
  month: string,
  limit: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO usage_limits (shop_id, month, updates_used, updates_limit)
       VALUES (?, ?, 0, ?)
       ON CONFLICT (shop_id, month) DO UPDATE SET updates_limit = excluded.updates_limit`,
    )
    .bind(shopId, month, limit)
    .run();
}
