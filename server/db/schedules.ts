import type { ScheduleRecord, ScheduleStatus, ScheduleType } from "../types";

export async function createSchedule(
  db: D1Database,
  fields: {
    shopId: number;
    type: ScheduleType;
    runAt: number;
    timezone: string;
    jobId?: number | null;
    campaignId?: number | null;
    payload?: unknown;
  },
): Promise<number> {
  const now = Date.now();
  const row = await db
    .prepare(
      `INSERT INTO schedules (shop_id, job_id, campaign_id, type, run_at, timezone, status, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?) RETURNING id`,
    )
    .bind(
      fields.shopId,
      fields.jobId ?? null,
      fields.campaignId ?? null,
      fields.type,
      fields.runAt,
      fields.timezone,
      fields.payload ? JSON.stringify(fields.payload) : null,
      now,
      now,
    )
    .first<{ id: number }>();
  if (!row) throw new Error("Failed to create schedule");
  return row.id;
}

/**
 * Claim due schedules atomically: flip pending → processing and return the
 * claimed rows. The UPDATE-then-SELECT pattern prevents double-processing if
 * two cron invocations ever overlap (D1 serializes writes).
 */
/**
 * Claim schedules that are due. Job runs and reverts are also claimed up to
 * `lookaheadMs` before their time: the cron only fires once a minute, so the
 * caller hands those to the queue with a delay and they start on time instead
 * of up to a minute late.
 */
export async function claimDueSchedules(
  db: D1Database,
  limit = 20,
  lookaheadMs = 0,
): Promise<ScheduleRecord[]> {
  const now = Date.now();
  const due = await db
    .prepare(
      `SELECT id FROM schedules
        WHERE status = 'pending'
          AND (run_at <= ? OR (type IN ('job_run', 'job_revert') AND run_at <= ?))
        ORDER BY run_at LIMIT ?`,
    )
    .bind(now, now + lookaheadMs, limit)
    .all<{ id: number }>();
  if (due.results.length === 0) return [];

  const ids = due.results.map((r) => r.id);
  const placeholders = ids.map(() => "?").join(",");
  await db
    .prepare(
      `UPDATE schedules SET status = 'processing', updated_at = ? WHERE id IN (${placeholders}) AND status = 'pending'`,
    )
    .bind(now, ...ids)
    .run();

  const claimed = await db
    .prepare(`SELECT * FROM schedules WHERE id IN (${placeholders}) AND status = 'processing'`)
    .bind(...ids)
    .all<ScheduleRecord>();
  return claimed.results;
}

export async function markSchedule(
  db: D1Database,
  scheduleId: number,
  status: ScheduleStatus,
  errorMessage?: string,
): Promise<void> {
  await db
    .prepare("UPDATE schedules SET status = ?, error_message = ?, updated_at = ? WHERE id = ?")
    .bind(status, errorMessage ?? null, Date.now(), scheduleId)
    .run();
}

/** How many schedules of a given type exist for a job (revert idempotency). */
export async function countSchedulesOfType(
  db: D1Database,
  jobId: number,
  type: ScheduleType,
): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS c FROM schedules WHERE job_id = ? AND type = ?")
    .bind(jobId, type)
    .first<{ c: number }>();
  return row?.c ?? 0;
}

export async function cancelSchedulesForJob(db: D1Database, jobId: number): Promise<void> {
  await db
    .prepare(
      "UPDATE schedules SET status = 'cancelled', updated_at = ? WHERE job_id = ? AND status = 'pending'",
    )
    .bind(Date.now(), jobId)
    .run();
}

export async function cancelSchedulesForCampaign(db: D1Database, campaignId: number): Promise<void> {
  await db
    .prepare(
      "UPDATE schedules SET status = 'cancelled', updated_at = ? WHERE campaign_id = ? AND status = 'pending'",
    )
    .bind(Date.now(), campaignId)
    .run();
}

export async function getScheduleForJob(
  db: D1Database,
  jobId: number,
): Promise<ScheduleRecord | null> {
  return db
    .prepare("SELECT * FROM schedules WHERE job_id = ? ORDER BY id DESC LIMIT 1")
    .bind(jobId)
    .first<ScheduleRecord>();
}

export async function cleanupExpiredSessions(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()).run();
}
