/**
 * Shared domain types used by the worker, queue consumer, cron scheduler
 * and the React Router server code.
 */

// ── DB row shapes ────────────────────────────────────────────────────────────

/** Subscription tiers (Free + 3 paid; "unlimited" has no monthly update cap). */
export type PlanKey = "free" | "starter" | "pro" | "unlimited";

export interface ShopRecord {
  id: number;
  shop_domain: string;
  access_token: string | null;
  scope: string | null;
  plan: PlanKey;
  billing_status: "none" | "pending" | "active" | "cancelled";
  billing_subscription_id: string | null;
  timezone: string;
  installed_at: number | null;
  uninstalled_at: number | null;
  /** Refresh token for expiring offline access tokens (~90-day lifetime). */
  refresh_token: string | null;
  /** Epoch ms when access_token expires (null = legacy non-expiring token). */
  access_token_expires_at: number | null;
  /** GID of the automatic "discount code blocker" app discount (Phase F). */
  block_discount_id: string | null;
  /** 1 once the merchant has chosen a plan on the Plans screen (onboarding gate). */
  onboarded: number;
}

export type JobType =
  | "price_update"
  | "tag_update"
  | "campaign_apply"
  | "campaign_revert"
  | "rollback"
  | "csv_import"
  | "export_products"
  | "export_report";

export type JobStatus =
  | "preview"
  | "building" // async selection/export enumeration via a Shopify bulk operation is in progress
  | "scheduled"
  | "queued"
  | "running"
  | "completed"
  | "completed_with_errors"
  | "failed"
  | "cancelled"
  | "rolled_back";

export type JobSource = "manual" | "schedule" | "campaign" | "csv" | "rollback";

export interface JobRecord {
  id: number;
  shop_id: number;
  campaign_id: number | null;
  type: JobType;
  status: JobStatus;
  source: JobSource;
  total_items: number;
  processed_items: number;
  failed_items: number;
  payload_json: string | null;
  error_message: string | null;
  created_at: number;
  started_at: number | null;
  completed_at: number | null;
}

export type JobItemStatus = "pending" | "completed" | "failed" | "skipped";

export interface JobItemRecord {
  id: number;
  job_id: number;
  product_id: string;
  product_title: string | null;
  variant_id: string | null;
  variant_title: string | null;
  sku: string | null;
  old_price: string | null;
  new_price: string | null;
  old_compare_at_price: string | null;
  new_compare_at_price: string | null;
  old_tags_json: string | null;
  new_tags_json: string | null;
  status: JobItemStatus;
  warning: string | null;
  error_message: string | null;
  /** Price-list jobs: how the catalog priced this variant before the change. */
  price_origin?: "FIXED" | "RELATIVE" | null;
  created_at: number;
  updated_at: number;
}

export type ScheduleType = "job_run" | "job_revert" | "campaign_start" | "campaign_end";
export type ScheduleStatus = "pending" | "processing" | "done" | "error" | "cancelled";

export interface ScheduleRecord {
  id: number;
  shop_id: number;
  job_id: number | null;
  campaign_id: number | null;
  type: ScheduleType;
  run_at: number;
  timezone: string;
  status: ScheduleStatus;
  payload_json: string | null;
  error_message: string | null;
  created_at: number;
  updated_at: number;
}

export type CampaignStatus =
  | "scheduled"
  | "active"
  | "reverting"
  | "ended"
  | "cancelled"
  | "error";

export interface CampaignRecord {
  id: number;
  shop_id: number;
  name: string;
  status: CampaignStatus;
  start_at: number;
  end_at: number | null;
  discount_type: "percent" | "fixed";
  discount_value: number;
  rounding: Rounding;
  auto_revert: number;
  show_compare_at: number;
  sale_tag: string | null;
  timezone: string;
  product_filter_json: string;
  error_message: string | null;
  created_at: number;
  updated_at: number;
}

export interface UsageRecord {
  id: number;
  shop_id: number;
  month: string;
  updates_used: number;
  updates_limit: number;
}

export interface FileRecord {
  id: number;
  shop_id: number;
  job_id: number | null;
  r2_key: string;
  file_type: "product_export" | "job_report" | "csv_import";
  filename: string;
  size: number | null;
  created_at: number;
}

// ── Price rules ──────────────────────────────────────────────────────────────

export type PriceMode =
  | "keep" // only touch compare-at price
  | "percent_increase"
  | "percent_decrease"
  | "fixed_increase"
  | "fixed_decrease"
  | "set_exact";

export type CompareAtMode =
  | "keep"
  | "clear"
  | "set_to_old_price"
  | "set_exact"
  // Adjust the compare-at by a percentage / fixed amount. Base = the variant's
  // current compare-at price, or its (new) price when no compare-at exists.
  | "increase_percent"
  | "decrease_percent"
  | "increase_fixed"
  | "decrease_fixed";

export type Rounding = "none" | "end_99" | "end_95" | "nearest_10" | "nearest_100";

export interface PriceRule {
  mode: PriceMode;
  value: number; // percent or fixed amount, unused for "keep"
  compareAtMode: CompareAtMode;
  compareAtValue?: number; // for compareAtMode = set_exact
  rounding: Rounding;
}

// ── Product selection filter ────────────────────────────────────────────────

export type ProductStatusFilter = "active" | "draft" | "archived";

export interface ProductFilter {
  mode: "manual" | "collection" | "vendor" | "product_type" | "tag" | "all";
  /** Product GIDs when mode = manual */
  productIds?: string[];
  /** Collection GID when mode = collection */
  collectionId?: string;
  vendor?: string;
  productType?: string;
  tag?: string;
  /** Free-text title search applied on top of the mode */
  search?: string;
  statuses: ProductStatusFilter[];
}

// ── Tag operations ───────────────────────────────────────────────────────────

export type TagOperation =
  | { op: "add"; tags: string[] }
  | { op: "remove"; tags: string[] }
  | { op: "replace"; from: string; to: string }
  | { op: "clear"; tags: string[] }; // remove the selected tags (alias of remove, kept for UI clarity)

// ── Job payloads (stored in jobs.payload_json) ──────────────────────────────

/** How the merchant chose to change prices in the unified wizard. */
export type PriceMethod = "sale" | "rules" | "individual" | "csv";

/**
 * Where a price change is applied. "base" = the normal variant prices (all
 * customers). Otherwise a specific catalog's price list — a Shopify Market
 * (international), B2B (company-location), or POS/retail catalog. The same
 * `priceListFixedPricesAdd` API backs all three.
 */
export interface PriceTarget {
  kind: "base" | "pricelist";
  /** PriceList GID (gid://shopify/PriceList/...) when kind = pricelist. */
  priceListId?: string;
  /** The price list's currency (fixed prices must be in this currency). */
  currencyCode?: string;
  /** Human label for the jobs UI (e.g. "Canada (CAD)"). */
  label?: string;
  /**
   * Which price the rule starts from. "catalog" = the price list's own current
   * price (in its currency). "base" = the store's base price (only allowed when
   * the list uses the store currency). Missing on jobs created before this
   * option existed, which behaved like "base".
   */
  basis?: "catalog" | "base";
}

/** Optional §5 "advanced settings" attached to a price-change job. */
export interface AdvancedSettings {
  /** Tags added to affected products while the change is active (removed on revert). */
  addTags?: string[];
  /** Tags removed from affected products while the change is active (restored on revert). */
  removeTags?: string[];
  /** Block discount codes on carts containing an affected product (Phase F). */
  blockDiscounts?: boolean;
}

export interface PriceJobPayload {
  kind: "price";
  /** Present for the "sale"/"rules" methods (rule + filter selection). */
  rule?: PriceRule;
  filter?: ProductFilter;
  truncated?: boolean;
  /** Set while items are being enumerated via a Shopify bulk operation. */
  bulk?: BulkState;
  // ── Unified wizard metadata ────────────────────────────────────────────────
  /** Merchant-supplied job title (defaults to a millisecond timestamp). */
  title?: string;
  /** Which wizard method produced this job. */
  method?: PriceMethod;
  /** Epoch ms to auto-revert (schedule a rollback). */
  revertAt?: number;
  revertTimezone?: string;
  advanced?: AdvancedSettings;
  /** Where prices are written (base prices, or a market/B2B/POS price list). */
  priceTarget?: PriceTarget;
  /** True when items are inserted at creation time (individual/CSV scheduled jobs). */
  prebuilt?: boolean;
}

export interface TagJobPayload {
  kind: "tag";
  operation: TagOperation;
  filter: ProductFilter;
  truncated?: boolean;
  bulk?: BulkState;
  /** Merchant-supplied job title (unified wizard). */
  title?: string;
}

export interface RollbackJobPayload {
  kind: "rollback";
  sourceJobId: number;
  /** Inherited from the source job so the revert hits the same price list. */
  priceTarget?: PriceTarget;
}

export interface CampaignJobPayload {
  kind: "campaign";
  campaignId: number;
}

export interface ExportJobPayload {
  kind: "export";
  filter?: ProductFilter;
  targetJobId?: number;
  bulk?: BulkState;
}

// ── Bulk operation state (read/query enumeration) ────────────────────────────

/** Whether a bulk operation is feeding a selection build or a CSV export. */
export type BulkPurpose = "select" | "export";

/** Resume position while ingesting a bulk-operation JSONL result from R2. */
export interface IngestCursor {
  /** Next byte offset to read from the R2 result object. */
  byteOffset: number;
  productsSeen: number;
  variantsSeen: number;
}

/** Persisted in jobs.payload_json.bulk; advances as the bulk op progresses. */
export interface BulkState {
  status?: "kicking_off" | "running" | "ingesting" | "done" | "failed";
  /** What to do once all items are ingested: show a preview, or apply now. */
  finalizeMode?: "preview" | "apply";
  operationId?: string;
  /** Shopify's signed JSONL result URL (short-lived; copied to R2 immediately). */
  resultUrl?: string;
  /** R2 key the JSONL result was copied to. */
  r2Key?: string;
  cursor?: IngestCursor;
  kickoffAttempts?: number;
  // Export-only R2 multipart upload state (spans queue invocations):
  uploadId?: string;
  parts?: Array<{ partNumber: number; etag: string }>;
  /** Accumulated CSV text awaiting a ≥5 MiB multipart flush. */
  csvBuffer?: string;
  rowsWritten?: number;
}

export interface CsvImportJobPayload {
  kind: "csv_import";
  fileId?: number;
  rowCount: number;
}

export type JobPayload =
  | PriceJobPayload
  | TagJobPayload
  | RollbackJobPayload
  | CampaignJobPayload
  | ExportJobPayload
  | CsvImportJobPayload;

// ── Queue messages ───────────────────────────────────────────────────────────

export type QueueMessage =
  | {
      kind: "process_job_items";
      shopId: number;
      jobId: number;
      /** job_items.id values for this batch (25–50 per message) */
      itemIds: number[];
    }
  | {
      /** Build job_items for a scheduled job at run time (fresh price snapshot) */
      kind: "build_job_items";
      shopId: number;
      jobId: number;
    }
  /** Auto-revert a completed price change at its scheduled time */
  | { kind: "run_revert"; shopId: number; jobId: number }
  | { kind: "export_products"; shopId: number; jobId: number }
  | { kind: "export_job_report"; shopId: number; jobId: number; targetJobId: number }
  // ── Bulk-operation pipeline (selection enumeration + export) ──────────────
  | { kind: "bulk_kickoff"; shopId: number; jobId: number; purpose: BulkPurpose }
  | { kind: "poll_bulk"; shopId: number; jobId: number; purpose: BulkPurpose }
  | {
      kind: "ingest_bulk";
      shopId: number;
      jobId: number;
      purpose: BulkPurpose;
      cursor: IngestCursor;
    };

/** Variants/products mutated per queue message — Shopify-friendly batch size. */
export const PROCESS_BATCH_SIZE = 40;

/**
 * Safety cap on how many variants a single job may target. With bulk-operation
 * enumeration the old 5,000 page ceiling is gone; this is now a generous guard
 * against pathological jobs, not a catalog-size limit.
 */
export const MAX_JOB_VARIANTS = 250_000;

/**
 * Below this many explicitly-picked product GIDs (from the native resource
 * picker), selection is built synchronously in the request; at/above it — and
 * for every non-manual filter mode — we enumerate asynchronously via a bulk op.
 */
export const SYNC_SELECTION_MAX = 250;

/**
 * Run-now previews first attempt a synchronous fetch up to this many variants
 * for an instant preview. Only selections larger than this fall back to the
 * asynchronous bulk-operation pipeline (which carries ~12s+ poll latency, so it
 * shouldn't be used for the small/medium catalogs that make up most stores).
 */
export const SYNC_PREVIEW_CAP = 1000;

/** Cap on CSV import rows per upload. */
export const MAX_CSV_ROWS = 1000;

// ── Bulk-operation pipeline tuning ───────────────────────────────────────────

/** Delay between `poll_bulk` re-enqueues while the Shopify op is RUNNING. */
export const BULK_POLL_DELAY_SECONDS = 12;

/** Max `bulk_kickoff` retries while another bulk query holds the shop's slot. */
export const BULK_KICKOFF_MAX_ATTEMPTS = 20;

/** Bytes read from the R2 JSONL per `ingest_bulk` message (extended to the
 * next product boundary so each message consumes whole products). */
export const INGEST_BYTE_WINDOW = 4 * 1024 * 1024;

/** A running bulk op older than this is considered stale and gets cancelled. */
export const STALE_BULK_OP_MS = 10 * 60 * 1000;

/** R2 multipart minimum part size (last part may be smaller). */
export const R2_MULTIPART_MIN_BYTES = 5 * 1024 * 1024;
