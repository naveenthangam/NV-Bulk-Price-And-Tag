import type { CampaignRecord, CampaignStatus, ProductFilter, Rounding } from "../types";

export async function createCampaign(
  db: D1Database,
  fields: {
    shopId: number;
    name: string;
    startAt: number;
    endAt: number | null;
    discountType: "percent" | "fixed";
    discountValue: number;
    rounding: Rounding;
    autoRevert: boolean;
    showCompareAt: boolean;
    saleTag: string | null;
    timezone: string;
    filter: ProductFilter;
  },
): Promise<number> {
  const now = Date.now();
  const row = await db
    .prepare(
      `INSERT INTO campaigns
        (shop_id, name, status, start_at, end_at, discount_type, discount_value, rounding,
         auto_revert, show_compare_at, sale_tag, timezone, product_filter_json, created_at, updated_at)
       VALUES (?, ?, 'scheduled', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(
      fields.shopId,
      fields.name,
      fields.startAt,
      fields.endAt,
      fields.discountType,
      fields.discountValue,
      fields.rounding,
      fields.autoRevert ? 1 : 0,
      fields.showCompareAt ? 1 : 0,
      fields.saleTag,
      fields.timezone,
      JSON.stringify(fields.filter),
      now,
      now,
    )
    .first<{ id: number }>();
  if (!row) throw new Error("Failed to create campaign");
  return row.id;
}

export async function getCampaign(
  db: D1Database,
  shopId: number,
  campaignId: number,
): Promise<CampaignRecord | null> {
  return db
    .prepare("SELECT * FROM campaigns WHERE id = ? AND shop_id = ?")
    .bind(campaignId, shopId)
    .first<CampaignRecord>();
}

export async function getCampaignById(
  db: D1Database,
  campaignId: number,
): Promise<CampaignRecord | null> {
  return db.prepare("SELECT * FROM campaigns WHERE id = ?").bind(campaignId).first<CampaignRecord>();
}

export async function listCampaigns(
  db: D1Database,
  shopId: number,
  limit = 50,
): Promise<CampaignRecord[]> {
  const res = await db
    .prepare("SELECT * FROM campaigns WHERE shop_id = ? ORDER BY created_at DESC LIMIT ?")
    .bind(shopId, limit)
    .all<CampaignRecord>();
  return res.results;
}

export async function countActiveCampaigns(db: D1Database, shopId: number): Promise<number> {
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM campaigns WHERE shop_id = ? AND status IN ('scheduled','active','reverting')",
    )
    .bind(shopId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function setCampaignStatus(
  db: D1Database,
  campaignId: number,
  status: CampaignStatus,
  errorMessage?: string,
): Promise<void> {
  await db
    .prepare("UPDATE campaigns SET status = ?, error_message = ?, updated_at = ? WHERE id = ?")
    .bind(status, errorMessage ?? null, Date.now(), campaignId)
    .run();
}
