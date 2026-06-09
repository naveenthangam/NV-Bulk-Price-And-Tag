/**
 * Sale campaigns: apply a discount at start_at, automatically restore the
 * exact original prices at end_at.
 *
 * The revert NEVER recalculates — it replays the old_price /
 * old_compare_at_price snapshot captured by the apply job's items.
 */

import type { CampaignRecord, ProductFilter, Rounding, ShopRecord } from "../types";
import { MAX_JOB_VARIANTS } from "../types";
import {
  createCampaign as dbCreateCampaign,
  getCampaignById,
  setCampaignStatus,
} from "../db/campaigns";
import { cancelSchedulesForCampaign, createSchedule } from "../db/schedules";
import {
  createJob,
  getAllJobItems,
  insertJobItems,
  setJobTotals,
  updateJobStatus,
  type NewJobItem,
} from "../db/jobs";
import { adminClientForShop } from "../shopify/graphql";
import { campaignRule } from "./pricing";
import { fetchTargetProducts } from "./product-selection";
import {
  assertUsageAllowance,
  buildPriceItems,
  enqueueJobBatches,
  JobError,
} from "./job-service";

export async function createCampaign(
  env: Env,
  shop: ShopRecord,
  input: {
    name: string;
    startAtUtc: number;
    endAtUtc: number | null;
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
  if (input.startAtUtc < now - 60_000) throw new JobError("Start time is in the past.");
  if (input.autoRevert) {
    if (!input.endAtUtc) throw new JobError("Auto-revert requires an end time.");
    if (input.endAtUtc <= input.startAtUtc)
      throw new JobError("End time must be after the start time.");
  }
  if (input.discountType === "percent" && (input.discountValue <= 0 || input.discountValue >= 100))
    throw new JobError("Percentage discount must be between 0 and 100.");
  if (input.discountType === "fixed" && input.discountValue <= 0)
    throw new JobError("Fixed discount must be greater than zero.");

  const campaignId = await dbCreateCampaign(env.DB, {
    shopId: shop.id,
    name: input.name,
    startAt: input.startAtUtc,
    endAt: input.endAtUtc,
    discountType: input.discountType,
    discountValue: input.discountValue,
    rounding: input.rounding,
    autoRevert: input.autoRevert,
    showCompareAt: input.showCompareAt,
    saleTag: input.saleTag,
    timezone: input.timezone,
    filter: input.filter,
  });

  await createSchedule(env.DB, {
    shopId: shop.id,
    type: "campaign_start",
    runAt: input.startAtUtc,
    timezone: input.timezone,
    campaignId,
  });
  if (input.autoRevert && input.endAtUtc) {
    await createSchedule(env.DB, {
      shopId: shop.id,
      type: "campaign_end",
      runAt: input.endAtUtc,
      timezone: input.timezone,
      campaignId,
    });
  }
  return campaignId;
}

/**
 * Campaign start (invoked by cron → queue):
 *  1. snapshot current prices of matching products,
 *  2. compute sale prices,
 *  3. queue the apply job (price items + optional sale-tag items).
 */
export async function startCampaign(
  env: Env,
  shop: ShopRecord,
  campaign: CampaignRecord,
): Promise<void> {
  const admin = adminClientForShop(shop, env);
  const filter = JSON.parse(campaign.product_filter_json) as ProductFilter;
  const selection = await fetchTargetProducts(admin, filter, MAX_JOB_VARIANTS);

  if (selection.variantCount === 0) {
    await setCampaignStatus(env.DB, campaign.id, "error", "No products matched at start time");
    return;
  }

  const rule = campaignRule(campaign);
  const items: NewJobItem[] = buildPriceItems(rule, selection.products);

  // Optional sale tag: one product-level tag item per product.
  if (campaign.sale_tag) {
    for (const product of selection.products) {
      if (product.tags.includes(campaign.sale_tag)) continue;
      items.push({
        productId: product.id,
        productTitle: product.title,
        oldTags: product.tags,
        newTags: [...product.tags, campaign.sale_tag],
        status: "pending",
      });
    }
  }

  const actionable = items.filter((i) => i.status !== "skipped").length;
  await assertUsageAllowance(env, shop, actionable);

  const jobId = await createJob(env.DB, {
    shopId: shop.id,
    type: "campaign_apply",
    status: "queued",
    source: "campaign",
    campaignId: campaign.id,
    payload: { kind: "campaign", campaignId: campaign.id },
    totalItems: actionable,
  });
  await insertJobItems(env.DB, jobId, items);
  await setCampaignStatus(env.DB, campaign.id, "active");
  await enqueueJobBatches(env, shop.id, jobId);
}

/**
 * Campaign end: build the revert job from the apply job's stored snapshot.
 */
export async function endCampaign(
  env: Env,
  shop: ShopRecord,
  campaign: CampaignRecord,
): Promise<void> {
  // Find the most recent apply job for this campaign.
  const applyJob = await env.DB.prepare(
    `SELECT id FROM jobs WHERE campaign_id = ? AND type = 'campaign_apply'
     ORDER BY id DESC LIMIT 1`,
  )
    .bind(campaign.id)
    .first<{ id: number }>();

  if (!applyJob) {
    await setCampaignStatus(env.DB, campaign.id, "ended", "No apply job found — nothing to revert");
    return;
  }

  const completedItems = await getAllJobItems(env.DB, applyJob.id, "completed");
  if (completedItems.length === 0) {
    await setCampaignStatus(env.DB, campaign.id, "ended", "Apply job had no completed items");
    return;
  }

  // Reverse the snapshot: old becomes the target. For tag items the reverse
  // diff is exactly "remove the sale tag" (the only thing apply added).
  const items: NewJobItem[] = completedItems.map((it) => ({
    productId: it.product_id,
    productTitle: it.product_title,
    variantId: it.variant_id,
    variantTitle: it.variant_title,
    sku: it.sku,
    oldPrice: it.new_price,
    newPrice: it.old_price,
    oldCompareAtPrice: it.new_compare_at_price,
    newCompareAtPrice: it.old_compare_at_price,
    oldTags: it.new_tags_json ? (JSON.parse(it.new_tags_json) as string[]) : null,
    newTags: it.old_tags_json ? (JSON.parse(it.old_tags_json) as string[]) : null,
    status: "pending",
  }));

  await assertUsageAllowance(env, shop, items.length);

  const jobId = await createJob(env.DB, {
    shopId: shop.id,
    type: "campaign_revert",
    status: "queued",
    source: "campaign",
    campaignId: campaign.id,
    payload: { kind: "campaign", campaignId: campaign.id },
    totalItems: items.length,
  });
  await insertJobItems(env.DB, jobId, items);
  await setCampaignStatus(env.DB, campaign.id, "reverting");
  await enqueueJobBatches(env, shop.id, jobId);
}

/**
 * Merchant-initiated cancel. A scheduled campaign is simply cancelled; an
 * active one is reverted immediately (using the snapshot).
 */
export async function cancelCampaign(
  env: Env,
  shop: ShopRecord,
  campaignId: number,
): Promise<void> {
  const campaign = await getCampaignById(env.DB, campaignId);
  if (!campaign || campaign.shop_id !== shop.id) throw new JobError("Campaign not found.");

  await cancelSchedulesForCampaign(env.DB, campaignId);

  if (campaign.status === "scheduled") {
    await setCampaignStatus(env.DB, campaignId, "cancelled");
    return;
  }
  if (campaign.status === "active") {
    await endCampaign(env, shop, campaign);
    return;
  }
  throw new JobError(`Campaign is ${campaign.status} and cannot be cancelled.`);
}

/** Called by the queue consumer when a campaign job finishes. */
export async function onCampaignJobFinished(
  env: Env,
  jobType: "campaign_apply" | "campaign_revert",
  campaignId: number,
  hadFailures: boolean,
): Promise<void> {
  const campaign = await getCampaignById(env.DB, campaignId);
  if (!campaign) return;
  if (jobType === "campaign_apply") {
    // Stay "active"; note partial failures on the campaign for visibility.
    if (hadFailures) {
      await setCampaignStatus(env.DB, campaignId, "active", "Some items failed to apply — check the job report");
    }
  } else {
    await setCampaignStatus(
      env.DB,
      campaignId,
      "ended",
      hadFailures ? "Some items failed to revert — check the job report" : undefined,
    );
  }
}
