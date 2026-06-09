/**
 * Premium job table shared by the Dashboard (compact) and the Jobs page (full).
 * Pure markup + the .bpts-jobs styles in app/styles/app.css — no Polaris table.
 *  - compact: Job (+type subtext) · Status · Progress · Created
 *  - full:    Job · Type · Status · Progress · Source · Created · Completed · Actions
 */

import { Form, Link } from "react-router";
import { Button } from "@shopify/polaris";
import type { JobStatus } from "@server/types";
import { JobStatusBadge, JOB_TYPE_LABELS } from "./helpers";

export type JobTableRow = {
  id: number;
  type: string;
  /** The option chosen in the wizard (e.g. "Sale", "Add tags", "Reverts #31"). */
  methodLabel?: string | null;
  status: JobStatus;
  total: number;
  processed: number;
  failed: number;
  createdAt: string;
  completedAt?: string;
  source?: string;
  canRollback?: boolean;
};

/** Statuses where work is actively moving — only then is a live bar useful. */
const IN_PROGRESS = new Set<JobStatus>(["queued", "running", "building"]);

function Progress({ job }: { job: JobTableRow }) {
  if (job.total <= 0) {
    return <span className="bpts-jobs__count bpts-jobs__muted">—</span>;
  }
  const pct = Math.min((job.processed / job.total) * 100, 100);
  return (
    <span className="bpts-jobs__progress">
      {IN_PROGRESS.has(job.status) && (
        <span className="bpts-progress" aria-hidden="true">
          <span className="bpts-progress__bar" style={{ width: `${pct}%` }} />
        </span>
      )}
      <span className="bpts-jobs__count">
        {job.processed}/{job.total}
        {job.failed > 0 && <span className="bpts-jobs__failed"> · {job.failed} failed</span>}
      </span>
    </span>
  );
}

export function JobsTable({
  jobs,
  compact = false,
  canRollback = false,
  submitting = false,
}: {
  jobs: JobTableRow[];
  compact?: boolean;
  canRollback?: boolean;
  submitting?: boolean;
}) {
  return (
    <div className="bpts-jobs-wrap">
      <table className="bpts-jobs">
        <thead>
          <tr>
            <th>Job</th>
            {!compact && <th>Type</th>}
            <th>Status</th>
            <th className="bpts-jobs__r">Progress</th>
            {!compact && <th>Source</th>}
            <th>Created</th>
            {!compact && <th className="bpts-jobs__r" aria-label="Actions" />}
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr key={job.id}>
              <td>
                <Link className="bpts-jobs__id" to={`/app/jobs/${job.id}`}>
                  #{job.id}
                </Link>
                {compact && (
                  <span className="bpts-jobs__sub">
                    {JOB_TYPE_LABELS[job.type] ?? job.type}
                    {job.methodLabel ? ` · ${job.methodLabel}` : ""}
                  </span>
                )}
              </td>
              {!compact && (
                <td className="bpts-jobs__type">
                  {JOB_TYPE_LABELS[job.type] ?? job.type}
                  {job.methodLabel && <span className="bpts-jobs__sub">{job.methodLabel}</span>}
                </td>
              )}
              <td>
                <JobStatusBadge status={job.status} />
              </td>
              <td className="bpts-jobs__r">
                <Progress job={job} />
              </td>
              {!compact && <td className="bpts-jobs__type">{job.source ?? "—"}</td>}
              <td className="bpts-jobs__date">{job.createdAt}</td>
              {!compact && (
                <td className="bpts-jobs__r">
                  {job.canRollback && (
                    <Form method="post">
                      <input type="hidden" name="intent" value="rollback" />
                      <input type="hidden" name="jobId" value={job.id} />
                      <Button
                        submit
                        size="micro"
                        tone="critical"
                        loading={submitting}
                        disabled={!canRollback}
                      >
                        {canRollback ? "Roll back" : "Roll back (Pro)"}
                      </Button>
                    </Form>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
