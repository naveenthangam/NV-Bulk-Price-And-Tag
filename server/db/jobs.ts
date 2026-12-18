import type {
  BulkState,
  JobItemRecord,
  JobItemStatus,
  JobPayload,
  JobRecord,
  JobSource,
  JobStatus,
  JobType,
} from "../types";

export interface NewJobItem {
  productId: string;
  productTitle?: string | null;
  variantId?: string | null;
  variantTitle?: string | null;
  sku?: string | null;
  oldPrice?: string | null;
  newPrice?: string | null;
  oldCompareAtPrice?: string | null;
  newCompareAtPrice?: string | null;
  oldTags?: string[] | null;
  newTags?: string[] | null;
  status?: JobItemStatus;
  warning?: string | null;
  errorMessage?: string | null;
  /** Price-list jobs: "FIXED" | "RELATIVE" — what the catalog held before. */
  priceOrigin?: "FIXED" | "RELATIVE" | null;
}

export async function createJob(
  db: D1Database,
  fields: {
    shopId: number;
    type: JobType;
    status: JobStatus;
    source: JobSource;
    payload?: JobPayload | null;
    campaignId?: number | null;
    totalItems?: number;
  },
): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO jobs (shop_id, campaign_id, type, status, source, total_items, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(
      fields.shopId,
      fields.campaignId ?? null,
      fields.type,
      fields.status,
      fields.source,
      fields.totalItems ?? 0,
      fields.payload ? JSON.stringify(fields.payload) : null,
      Date.now(),
    )
    .first<{ id: number }>();
  if (!row) throw new Error("Failed to create job");
  return row.id;
}

/**
 * Bulk-insert job items. D1 caps bound parameters at 100/statement, and a
 * job_item row binds 15 values → 6 rows per INSERT, grouped through batch().
 */
export async function insertJobItems(
  db: D1Database,
  jobId: number,
  items: NewJobItem[],
): Promise<void> {
  if (items.length === 0) return;
  const now = Date.now();
  // 17 bound values per row; D1 allows 100 per statement.
  const ROWS_PER_STMT = 5;
  const statements: D1PreparedStatement[] = [];

  for (let i = 0; i < items.length; i += ROWS_PER_STMT) {
    const chunk = items.slice(i, i + ROWS_PER_STMT);
    const placeholders = chunk
      .map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .join(", ");
    const binds: unknown[] = [];
    for (const it of chunk) {
      binds.push(
        jobId,
        it.productId,
        it.productTitle ?? null,
        it.variantId ?? null,
        it.variantTitle ?? null,
        it.sku ?? null,
        it.oldPrice ?? null,
        it.newPrice ?? null,
        it.oldCompareAtPrice ?? null,
        it.newCompareAtPrice ?? null,
        it.oldTags ? JSON.stringify(it.oldTags) : null,
        it.newTags ? JSON.stringify(it.newTags) : null,
        it.status ?? "pending",
        it.warning ?? null,
        it.priceOrigin ?? null,
        now,
        now,
      );
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO job_items
            (job_id, product_id, product_title, variant_id, variant_title, sku,
             old_price, new_price, old_compare_at_price, new_compare_at_price,
             old_tags_json, new_tags_json, status, warning, price_origin, created_at, updated_at)
           VALUES ${placeholders}`,
        )
        .bind(...binds),
    );
  }

  // db.batch with many statements is fine; chunk to stay well under limits.
  for (let i = 0; i < statements.length; i += 20) {
    await db.batch(statements.slice(i, i + 20));
  }
}

export async function getJob(db: D1Database, jobId: number): Promise<JobRecord | null> {
  return db.prepare("SELECT * FROM jobs WHERE id = ?").bind(jobId).first<JobRecord>();
}

export async function getJobForShop(
  db: D1Database,
  shopId: number,
  jobId: number,
): Promise<JobRecord | null> {
  return db
    .prepare("SELECT * FROM jobs WHERE id = ? AND shop_id = ?")
    .bind(jobId, shopId)
    .first<JobRecord>();
}

export async function listJobs(
  db: D1Database,
  shopId: number,
  opts: { limit?: number; offset?: number; status?: JobStatus; type?: JobType } = {},
): Promise<JobRecord[]> {
  const limit = Math.min(opts.limit ?? 25, 100);
  const offset = opts.offset ?? 0;
  const where = ["shop_id = ?"];
  const binds: (string | number)[] = [shopId];
  if (opts.status) {
    where.push("status = ?");
    binds.push(opts.status);
  }
  if (opts.type) {
    where.push("type = ?");
    binds.push(opts.type);
  }
  const res = await db
    .prepare(
      `SELECT * FROM jobs WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, limit, offset)
    .all<JobRecord>();
  return res.results;
}

export async function updateJobStatus(
  db: D1Database,
  jobId: number,
  status: JobStatus,
  fields: { errorMessage?: string | null; startedAt?: number; completedAt?: number } = {},
): Promise<void> {
  await db
    .prepare(
      `UPDATE jobs SET status = ?,
        error_message = COALESCE(?, error_message),
        started_at = COALESCE(?, started_at),
        completed_at = COALESCE(?, completed_at)
       WHERE id = ?`,
    )
    .bind(status, fields.errorMessage ?? null, fields.startedAt ?? null, fields.completedAt ?? null, jobId)
    .run();
}

export async function setJobTotals(db: D1Database, jobId: number, total: number): Promise<void> {
  await db.prepare("UPDATE jobs SET total_items = ? WHERE id = ?").bind(total, jobId).run();
}

/**
 * Read-modify-write the `bulk` block inside a job's payload_json. Used by the
 * bulk-operation pipeline to persist op id / result key / ingest cursor across
 * queue invocations. Safe because the state machine keeps one in-flight message
 * per job at a time.
 */
export async function mergeBulkState(
  db: D1Database,
  jobId: number,
  patch: Partial<BulkState>,
): Promise<void> {
  const job = await getJob(db, jobId);
  if (!job) return;
  const payload = (job.payload_json ? JSON.parse(job.payload_json) : {}) as {
    bulk?: BulkState;
    [k: string]: unknown;
  };
  payload.bulk = { ...(payload.bulk ?? {}), ...patch };
  await db
    .prepare("UPDATE jobs SET payload_json = ? WHERE id = ?")
    .bind(JSON.stringify(payload), jobId)
    .run();
}

/** Count actionable (non-skipped) items — the real total after async ingest. */
export async function countActionableItems(db: D1Database, jobId: number): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM job_items WHERE job_id = ? AND status = 'pending'")
    .bind(jobId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * Remove duplicate items that a retried ingest chunk may have inserted, keeping
 * the lowest id per item. Dedupe on the composite (variant_id, product_id):
 * price items collapse per variant, while product-level advanced-tag items
 * (variant_id = NULL) collapse per product. Grouping by both columns is
 * essential — a single GROUP BY variant_id would lump every NULL-variant_id
 * tag item into one group (SQLite treats all NULLs as equal) and delete all but
 * one of them. Returns rows deleted.
 */
export async function dedupeVariantItems(db: D1Database, jobId: number): Promise<number> {
  const res = await db
    .prepare(
      `DELETE FROM job_items
        WHERE job_id = ?1
          AND id NOT IN (
            SELECT MIN(id) FROM job_items WHERE job_id = ?1 GROUP BY variant_id, product_id
          )`,
    )
    .bind(jobId)
    .run();
  return res.meta.changes ?? 0;
}

export async function markJobStartedIfNeeded(db: D1Database, jobId: number): Promise<void> {
  await db
    .prepare(
      "UPDATE jobs SET status = 'running', started_at = COALESCE(started_at, ?) WHERE id = ? AND status IN ('queued','running')",
    )
    .bind(Date.now(), jobId)
    .run();
}

export async function getJobItems(
  db: D1Database,
  jobId: number,
  opts: { status?: JobItemStatus; limit?: number; offset?: number } = {},
): Promise<JobItemRecord[]> {
  const limit = Math.min(opts.limit ?? 250, 1000);
  const offset = opts.offset ?? 0;
  if (opts.status) {
    const res = await db
      .prepare(
        "SELECT * FROM job_items WHERE job_id = ? AND status = ? ORDER BY id LIMIT ? OFFSET ?",
      )
      .bind(jobId, opts.status, limit, offset)
      .all<JobItemRecord>();
    return res.results;
  }
  const res = await db
    .prepare("SELECT * FROM job_items WHERE job_id = ? ORDER BY id LIMIT ? OFFSET ?")
    .bind(jobId, limit, offset)
    .all<JobItemRecord>();
  return res.results;
}

/** Distinct product GIDs touched by a job (for discount-code blocking). */
export async function getJobProductIds(db: D1Database, jobId: number): Promise<string[]> {
  const res = await db
    .prepare(
      "SELECT DISTINCT product_id FROM job_items WHERE job_id = ? AND product_id IS NOT NULL AND product_id != 'unknown'",
    )
    .bind(jobId)
    .all<{ product_id: string }>();
  return res.results.map((r) => r.product_id);
}

export async function getAllJobItems(
  db: D1Database,
  jobId: number,
  status?: JobItemStatus,
): Promise<JobItemRecord[]> {
  // Page through in chunks to avoid one giant result set.
  const out: JobItemRecord[] = [];
  let offset = 0;
  for (;;) {
    const page = await getJobItems(db, jobId, { status, limit: 1000, offset });
    out.push(...page);
    if (page.length < 1000) break;
    offset += 1000;
  }
  return out;
}

export async function getPendingItemsByIds(
  db: D1Database,
  jobId: number,
  itemIds: number[],
): Promise<JobItemRecord[]> {
  if (itemIds.length === 0) return [];
  const placeholders = itemIds.map(() => "?").join(",");
  const res = await db
    .prepare(
      `SELECT * FROM job_items WHERE job_id = ? AND status = 'pending' AND id IN (${placeholders})`,
    )
    .bind(jobId, ...itemIds)
    .all<JobItemRecord>();
  return res.results;
}

export async function getPendingItemIds(db: D1Database, jobId: number): Promise<number[]> {
  const res = await db
    .prepare("SELECT id FROM job_items WHERE job_id = ? AND status = 'pending' ORDER BY id")
    .bind(jobId)
    .all<{ id: number }>();
  return res.results.map((r) => r.id);
}

export async function markItems(
  db: D1Database,
  itemIds: number[],
  status: JobItemStatus,
  errorMessage?: string | null,
): Promise<void> {
  if (itemIds.length === 0) return;
  const now = Date.now();
  for (let i = 0; i < itemIds.length; i += 90) {
    const chunk = itemIds.slice(i, i + 90);
    const placeholders = chunk.map(() => "?").join(",");
    await db
      .prepare(
        `UPDATE job_items SET status = ?, error_message = ?, updated_at = ? WHERE id IN (${placeholders})`,
      )
      .bind(status, errorMessage ?? null, now, ...chunk)
      .run();
  }
}

export async function resetFailedItems(db: D1Database, jobId: number): Promise<number> {
  const now = Date.now();
  const res = await db
    .prepare(
      "UPDATE job_items SET status = 'pending', error_message = NULL, updated_at = ? WHERE job_id = ? AND status = 'failed'",
    )
    .bind(now, jobId)
    .run();
  return res.meta.changes ?? 0;
}

/**
 * Recompute progress counters from job_items and finalize the job when all
 * items reached a terminal state. Returns the refreshed job row.
 */
export async function refreshJobProgress(db: D1Database, jobId: number): Promise<JobRecord | null> {
  await db
    .prepare(
      `UPDATE jobs SET
         processed_items = (SELECT COUNT(*) FROM job_items WHERE job_id = ? AND status = 'completed'),
         failed_items   = (SELECT COUNT(*) FROM job_items WHERE job_id = ? AND status = 'failed')
       WHERE id = ?`,
    )
    .bind(jobId, jobId, jobId)
    .run();

  const job = await getJob(db, jobId);
  if (!job) return null;

  if (
    (job.status === "running" || job.status === "queued") &&
    job.processed_items + job.failed_items >= job.total_items &&
    job.total_items > 0
  ) {
    const final: JobStatus = job.failed_items > 0 ? "completed_with_errors" : "completed";
    await updateJobStatus(db, jobId, final, { completedAt: Date.now() });
    return { ...job, status: final, completed_at: Date.now() };
  }
  return job;
}

export interface DashboardStats {
  total: number;
  scheduled: number;
  running: number;
  completed: number;
  failed: number;
}

export async function dashboardStats(db: D1Database, shopId: number): Promise<DashboardStats> {
  const row = await db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END) AS scheduled,
         SUM(CASE WHEN status IN ('queued','running') THEN 1 ELSE 0 END) AS running,
         SUM(CASE WHEN status IN ('completed','completed_with_errors') THEN 1 ELSE 0 END) AS completed,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM jobs WHERE shop_id = ? AND status NOT IN ('preview','building')`,
    )
    .bind(shopId)
    .first<DashboardStats>();
  return {
    total: row?.total ?? 0,
    scheduled: row?.scheduled ?? 0,
    running: row?.running ?? 0,
    completed: row?.completed ?? 0,
    failed: row?.failed ?? 0,
  };
}
