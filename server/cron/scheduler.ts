/**
 * Cron tick (every minute): promote due schedules into queue work.
 *
 * The cron handler itself stays light — it claims due rows, flips job
 * statuses, and pushes messages onto the queue. The heavy lifting (building
 * items, calling Shopify) happens in the queue consumer.
 */

import { claimDueSchedules, cleanupExpiredSessions, markSchedule } from "../db/schedules";
import { getShopById } from "../db/shops";
import { getJob, updateJobStatus } from "../db/jobs";
import { getCampaignById } from "../db/campaigns";
import { startCampaign, endCampaign } from "../core/campaign-service";
import { runRollbackNow } from "../core/job-service";
import type { ScheduleRecord } from "../types";

/** The cron fires once a minute, so look one tick ahead for job schedules. */
const SCHEDULE_LOOKAHEAD_MS = 60_000;

/** Whole seconds until `runAt` (0 when it is already due). */
function secondsUntil(runAt: number): number {
  return Math.max(0, Math.ceil((runAt - Date.now()) / 1000));
}

export async function runScheduledTasks(env: Env): Promise<void> {
  await cleanupExpiredSessions(env.DB);

  const due = await claimDueSchedules(env.DB, 20, SCHEDULE_LOOKAHEAD_MS);
  for (const schedule of due) {
    try {
      await runSchedule(env, schedule);
      await markSchedule(env.DB, schedule.id, "done");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Schedule ${schedule.id} (${schedule.type}) failed: ${message}`);
      await markSchedule(env.DB, schedule.id, "error", message.slice(0, 500));
    }
  }
}

async function runSchedule(env: Env, schedule: ScheduleRecord): Promise<void> {
  const shop = await getShopById(env.DB, schedule.shop_id);
  if (!shop || !shop.access_token) {
    throw new Error("Shop is uninstalled");
  }

  switch (schedule.type) {
    case "job_run": {
      if (!schedule.job_id) throw new Error("job_run schedule has no job_id");
      const job = await getJob(env.DB, schedule.job_id);
      if (!job) throw new Error(`Job ${schedule.job_id} not found`);
      if (job.status !== "scheduled") return; // cancelled or already promoted
      const delaySeconds = secondsUntil(schedule.run_at);
      if (delaySeconds > 0) {
        // Claimed ahead of time: the job stays "scheduled" (and cancellable)
        // until the queue delivers this message at its run time.
        await env.JOB_QUEUE.send(
          { kind: "build_job_items", shopId: shop.id, jobId: job.id },
          { delaySeconds },
        );
        break;
      }
      // queued (build phase) → the consumer materializes items + enqueues batches.
      await updateJobStatus(env.DB, job.id, "queued");
      await env.JOB_QUEUE.send({
        kind: "build_job_items",
        shopId: shop.id,
        jobId: job.id,
      });
      break;
    }

    case "job_revert": {
      if (!schedule.job_id) throw new Error("job_revert schedule has no job_id");
      const job = await getJob(env.DB, schedule.job_id);
      if (!job) return;
      const delaySeconds = secondsUntil(schedule.run_at);
      if (delaySeconds > 0) {
        // Claimed ahead of time: the queue runs the revert at its set time and
        // checks the job's state then.
        await env.JOB_QUEUE.send(
          { kind: "run_revert", shopId: shop.id, jobId: job.id },
          { delaySeconds },
        );
        break;
      }
      // Only revert a change that actually applied (and isn't already undone).
      if (!["completed", "completed_with_errors"].includes(job.status)) return;
      await runRollbackNow(env, shop, job.id);
      break;
    }

    case "campaign_start": {
      if (!schedule.campaign_id) throw new Error("campaign_start schedule has no campaign_id");
      const campaign = await getCampaignById(env.DB, schedule.campaign_id);
      if (!campaign || campaign.status !== "scheduled") return; // cancelled meanwhile
      await startCampaign(env, shop, campaign);
      break;
    }

    case "campaign_end": {
      if (!schedule.campaign_id) throw new Error("campaign_end schedule has no campaign_id");
      const campaign = await getCampaignById(env.DB, schedule.campaign_id);
      if (!campaign) return;
      if (campaign.status !== "active") return; // never started or already reverted
      await endCampaign(env, shop, campaign);
      break;
    }
  }
}
