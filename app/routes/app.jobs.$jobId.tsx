/** Job detail: progress, items, errors, rollback / retry / cancel / report. */

import type React from "react";
import { useEffect, useState } from "react";
import {
  Form,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
  useRevalidator,
} from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  Banner,
  BlockStack,
  Button,
  ButtonGroup,
  Card,
  Collapsible,
  DataTable,
  InlineStack,
  Layout,
  Page,
  Stepper,
  Text,
} from "~/components/ui";
import { authenticate } from "~/shopify.server";
import { createJob, getJobForShop, getJobItems } from "@server/db/jobs";
import { getScheduleForJob } from "@server/db/schedules";
import { getFileForJob } from "@server/db/files";
import {
  cancelJob,
  createRollbackJob,
  retryFailedItems,
  JobError,
} from "@server/core/job-service";
import { assertFeature } from "@server/shopify/billing";
import { formatInTz } from "@server/utils/time";
import { checkRateLimit } from "@server/utils/rate-limit";
import { downloadFile, JobStatusBadge, JOB_TYPE_LABELS, money } from "~/components/helpers";

export async function loader({ request, context, params }: LoaderFunctionArgs) {
  const { env, shop, can } = await authenticate(request, context);
  const jobId = parseInt(params.jobId ?? "", 10);
  if (!Number.isInteger(jobId)) throw new Response("Invalid job id", { status: 400 });

  const job = await getJobForShop(env.DB, shop.id, jobId);
  if (!job) throw new Response("Job not found", { status: 404 });
  const isExport = job.type === "export_products" || job.type === "export_report";
  // Preview (and selection still being prepared) live on the preview page;
  // export jobs being prepared stay here with a "preparing export" state.
  if (job.status === "preview" || (job.status === "building" && !isExport)) {
    throw redirect(`/app/price-preview/${jobId}`);
  }

  // Failed items first so errors are visible without paging.
  const failedItems = await getJobItems(env.DB, jobId, { status: "failed", limit: 100 });
  const items =
    failedItems.length >= 100
      ? failedItems
      : [...failedItems, ...(await getJobItems(env.DB, jobId, { limit: 100 - failedItems.length }))];
  // de-dup (failed items appear in both queries)
  const seen = new Set<number>();
  const visibleItems = items.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));

  const [schedule, file] = await Promise.all([
    job.status === "scheduled" ? getScheduleForJob(env.DB, jobId) : null,
    job.type.startsWith("export") ? getFileForJob(env.DB, jobId) : null,
  ]);

  const canRollback =
    ["completed", "completed_with_errors"].includes(job.status) &&
    ["price_update", "tag_update", "campaign_apply", "csv_import"].includes(job.type) &&
    job.processed_items > 0;

  return {
    planRollback: can.rollback,
    planCsv: can.csv,
    job: {
      id: job.id,
      type: job.type,
      status: job.status,
      source: job.source,
      total: job.total_items,
      processed: job.processed_items,
      failed: job.failed_items,
      error: job.error_message,
      createdAt: formatInTz(job.created_at, shop.timezone),
      startedAt: formatInTz(job.started_at, shop.timezone),
      completedAt: formatInTz(job.completed_at, shop.timezone),
      // Raw epoch ms for the live elapsed/remaining clock.
      startedAtMs: job.started_at,
      createdAtMs: job.created_at,
      completedAtMs: job.completed_at,
    },
    schedule: schedule
      ? { runAt: formatInTz(schedule.run_at, schedule.timezone), timezone: schedule.timezone, status: schedule.status }
      : null,
    file: file ? { id: file.id, filename: file.filename } : null,
    isExport,
    canRollback,
    canRetry: ["completed_with_errors", "failed"].includes(job.status) && job.failed_items > 0,
    canCancel: ["scheduled", "queued", "building"].includes(job.status),
    isLive: ["queued", "running", "building"].includes(job.status),
    items: visibleItems.map((i) => ({
      id: i.id,
      productTitle: i.product_title ?? i.product_id,
      variantTitle: i.variant_title,
      sku: i.sku,
      oldPrice: i.old_price,
      newPrice: i.new_price,
      oldCompareAt: i.old_compare_at_price,
      newCompareAt: i.new_compare_at_price,
      oldTags: i.old_tags_json ? (JSON.parse(i.old_tags_json) as string[]).join(", ") : null,
      newTags: i.new_tags_json ? (JSON.parse(i.new_tags_json) as string[]).join(", ") : null,
      status: i.status,
      error: i.error_message,
    })),
  };
}

export async function action({ request, context, params }: ActionFunctionArgs) {
  const { env, shop } = await authenticate(request, context);
  checkRateLimit(`job-action:${shop.id}`, 20);

  const jobId = parseInt(params.jobId ?? "", 10);
  if (!Number.isInteger(jobId)) throw new Response("Invalid job id", { status: 400 });

  const form = await request.formData();
  const intent = form.get("intent");

  try {
    switch (intent) {
      case "rollback": {
        assertFeature(shop, "rollback", "Rollback");
        const { jobId: rollbackJobId } = await createRollbackJob(env, shop, jobId);
        // Rollback goes through the same preview → confirm flow.
        return redirect(`/app/price-preview/${rollbackJobId}`);
      }
      case "retry": {
        await retryFailedItems(env, shop, jobId);
        return { ok: true };
      }
      case "cancel": {
        await cancelJob(env, shop, jobId);
        return { ok: true };
      }
      case "export-report": {
        assertFeature(shop, "csv", "CSV export");
        const exportJobId = await createJob(env.DB, {
          shopId: shop.id,
          type: "export_report",
          status: "queued",
          source: "manual",
          payload: { kind: "export", targetJobId: jobId },
        });
        await env.JOB_QUEUE.send({
          kind: "export_job_report",
          shopId: shop.id,
          jobId: exportJobId,
          targetJobId: jobId,
        });
        return redirect(`/app/jobs/${exportJobId}`);
      }
      default:
        return { error: "Unknown action." };
    }
  } catch (err) {
    if (err instanceof JobError) return { error: err.message };
    throw err;
  }
}

/** Tiny inline-SVG icon set (zero dependencies, currentColor-aware). */
function SvgIcon({ name, size = 16 }: { name: string; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "play":
      return (
        <svg {...common} fill="currentColor" stroke="none">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      );
    case "check":
      return (
        <svg {...common} strokeWidth={2.5}>
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );
    case "x":
      return (
        <svg {...common} strokeWidth={2.5}>
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      );
    case "alert":
      return (
        <svg {...common}>
          <path d="M12 7v6" />
          <circle cx="12" cy="16.5" r="0.9" fill="currentColor" stroke="none" />
        </svg>
      );
    case "tag":
      return (
        <svg {...common}>
          <path d="M20.6 13.4 12 22l-9-9V3h10z" />
          <circle cx="7.5" cy="7.5" r="1.3" fill="currentColor" stroke="none" />
        </svg>
      );
    case "price":
      return (
        <svg {...common}>
          <path d="M12 1v22" />
          <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
        </svg>
      );
    default:
      return null;
  }
}

type PillTone = "neutral" | "info" | "success" | "warning" | "critical" | "magic";

function Pill({ tone = "neutral", children }: { tone?: PillTone; children: React.ReactNode }) {
  return <span className={`bpts-pill bpts-pill--${tone}`}>{children}</span>;
}

function Field({ label, tone, value }: { label: string; tone?: PillTone; value: React.ReactNode }) {
  return (
    <span className="bpts-field">
      <span className="bpts-field__label">{label}</span>
      <Pill tone={tone}>{value}</Pill>
    </span>
  );
}

const STATUS_PILL: Record<string, PillTone> = {
  building: "info",
  queued: "info",
  scheduled: "info",
  running: "warning",
  completed: "success",
  completed_with_errors: "warning",
  failed: "critical",
  cancelled: "neutral",
  rolled_back: "magic",
};

const STATUS_LABEL: Record<string, string> = {
  building: "Preparing",
  queued: "Queued",
  scheduled: "Scheduled",
  running: "In Progress",
  completed: "Completed",
  completed_with_errors: "Completed with errors",
  failed: "Failed",
  cancelled: "Cancelled",
  rolled_back: "Rolled back",
};

function formatDuration(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec < 0) return "—";
  if (totalSec < 60) return `${totalSec} sec`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  if (m < 60) return s ? `${m} min ${s} sec` : `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} hr ${m % 60} min`;
}

export default function JobDetailPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const { job } = data;
  const [now, setNow] = useState(() => job.completedAtMs ?? job.startedAtMs ?? job.createdAtMs ?? 0);
  const [itemsOpen, setItemsOpen] = useState(false);

  // Poll job state every 3s while live; tick a 1s clock for the elapsed timer.
  useEffect(() => {
    if (!data.isLive) return;
    const poll = setInterval(() => revalidator.revalidate(), 3000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    setNow(Date.now());
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [data.isLive, revalidator]);

  const submitting = navigation.state === "submitting";
  const isTagJob = data.items.length > 0 && data.items.every((i) => !i.variantTitle && i.newTags !== null);

  const done = job.processed + job.failed;
  const pct = job.total > 0 ? Math.min(100, (done / job.total) * 100) : 0;
  const indeterminate = data.isLive && job.total === 0; // building / queued before totals

  const startMs = job.startedAtMs ?? job.createdAtMs ?? null;
  const endMs = job.completedAtMs ?? now;
  const elapsedSec = startMs ? Math.max(0, Math.floor((endMs - startMs) / 1000)) : 0;
  let remaining = "—";
  if (data.isLive && job.status === "running" && job.processed > 0 && job.total > 0) {
    const rate = job.processed / Math.max(elapsedSec, 1);
    remaining = formatDuration(Math.ceil((job.total - done) / Math.max(rate, 0.001)));
  }

  const runState = data.isLive
    ? "live"
    : job.status === "completed"
      ? "completed"
      : job.status === "completed_with_errors"
        ? "warning"
        : job.status === "failed"
          ? "failed"
          : job.status === "cancelled"
            ? "cancelled"
            : "live";
  const runIcon =
    job.status === "completed"
      ? "check"
      : job.status === "failed" || job.status === "completed_with_errors"
        ? "alert"
        : job.status === "cancelled"
          ? "x"
          : "play";

  const verb =
    job.status === "building"
      ? `Preparing ${data.isExport ? "export" : "selection"}…`
      : job.status === "running"
        ? `${JOB_TYPE_LABELS[job.type] ?? job.type} in progress…`
        : STATUS_LABEL[job.status] ?? job.status;

  return (
    <Page
      title={`${JOB_TYPE_LABELS[job.type] ?? job.type} #${job.id}`}
      titleMetadata={<JobStatusBadge status={job.status} />}
      backAction={{ url: "/app/jobs" }}
    >
      {!data.isExport && <Stepper active={3} />}
      <Layout>
        <Layout.Section>
          <BlockStack gap="400">
            {actionData && "error" in actionData && actionData.error && (
              <Banner tone="critical">
                <p>{actionData.error}</p>
              </Banner>
            )}
            {job.error && (
              <Banner tone={job.status === "failed" ? "critical" : "warning"} title="Job message">
                <p>{job.error}</p>
              </Banner>
            )}
            {data.schedule && (
              <Banner tone="info" title="Scheduled">
                <p>
                  Runs at {data.schedule.runAt} ({data.schedule.timezone}). Items are built from a
                  fresh price snapshot at run time.
                </p>
              </Banner>
            )}

            {/* ── Progress header ─────────────────────────────────────────── */}
            <Card>
              <BlockStack gap="300">
                <InlineStack gap="300" blockAlign="center">
                  <span className={`bpts-run-icon bpts-run-icon--${runState}`}>
                    <SvgIcon name={runIcon} size={15} />
                  </span>
                  <BlockStack gap="050">
                    <Text as="h2" variant="headingMd">
                      {verb}
                    </Text>
                    {job.total > 0 && (
                      <Text as="span" tone="subdued" variant="bodySm">
                        {Math.round(pct)}% complete
                      </Text>
                    )}
                  </BlockStack>
                </InlineStack>

                <div
                  className={`bpts-progress${indeterminate ? " bpts-progress--indeterminate" : ""}`}
                  role="progressbar"
                  aria-valuenow={Math.round(pct)}
                >
                  <div className="bpts-progress__bar" style={{ width: indeterminate ? "40%" : `${pct}%` }} />
                </div>

                <InlineStack gap="400" blockAlign="center">
                  <Field label="Elapsed:" value={formatDuration(elapsedSec)} />
                  <Field label="Remaining:" value={remaining} />
                  {job.total > 0 && (
                    <Text as="span" tone="subdued" variant="bodySm">
                      {done} of {job.total} processed
                    </Text>
                  )}
                </InlineStack>
              </BlockStack>
            </Card>

            {/* ── Details ─────────────────────────────────────────────────── */}
            <Card>
              <InlineStack gap="400" blockAlign="center">
                <Field label="ID:" value={`#${job.id}`} />
                <Field label="State:" tone={STATUS_PILL[job.status] ?? "neutral"} value={STATUS_LABEL[job.status] ?? job.status} />
                <Field label="Type:" tone="info" value={JOB_TYPE_LABELS[job.type] ?? job.type} />
                <Field label="Source:" value={job.source} />
                {job.startedAtMs && <Field label="Started At:" value={job.startedAt} />}
                {job.completedAtMs && <Field label="Completed:" value={job.completedAt} />}
              </InlineStack>
            </Card>

            {/* ── Items (the "Sheets" analogue) ───────────────────────────── */}
            {(data.items.length > 0 || job.total > 0) && (
              <Card>
                <BlockStack gap="300">
                  <Text as="h2" variant="headingSm">
                    Items
                  </Text>
                  <div className="bpts-sheet-row">
                    <InlineStack gap="150" blockAlign="center">
                      <span className="bpts-sheet-icon">
                        <SvgIcon name={isTagJob ? "tag" : "price"} size={16} />
                      </span>
                      <Text as="span" variant="bodyMd" fontWeight="medium">
                        {isTagJob ? "Tags" : "Prices"}
                      </Text>
                    </InlineStack>
                    <InlineStack gap="200" blockAlign="center">
                      <Pill tone="success">Done: {job.processed}</Pill>
                      <Pill tone="info">
                        Total: {done} of {job.total}
                      </Pill>
                      {job.failed > 0 && <Pill tone="critical">Failed: {job.failed}</Pill>}
                      {data.items.length > 0 && (
                        <Button
                          variant="tertiary"
                          disclosure={itemsOpen ? "up" : "down"}
                          onClick={() => setItemsOpen((o) => !o)}
                        >
                          {itemsOpen ? "Hide" : "Show"}
                        </Button>
                      )}
                    </InlineStack>
                  </div>

                  <Collapsible id="bpts-items" open={itemsOpen}>
                    {isTagJob ? (
                      <DataTable
                        columnContentTypes={["text", "text", "text", "text", "text"]}
                        headings={["Product", "Old tags", "New tags", "Status", "Error"]}
                        rows={data.items.map((i) => [
                          i.productTitle,
                          i.oldTags ?? "—",
                          i.newTags ?? "—",
                          i.status,
                          i.error ?? "",
                        ])}
                        truncate
                      />
                    ) : (
                      <DataTable
                        columnContentTypes={["text", "text", "text", "numeric", "numeric", "text", "text"]}
                        headings={["Product", "Variant", "SKU", "Old price", "New price", "Status", "Error"]}
                        rows={data.items.map((i) => [
                          i.productTitle,
                          i.variantTitle ?? "—",
                          i.sku ?? "—",
                          money(i.oldPrice),
                          money(i.newPrice),
                          i.status,
                          i.error ?? "",
                        ])}
                        truncate
                      />
                    )}
                    {data.items.length < job.total && (
                      <Text as="p" tone="subdued" variant="bodySm" alignment="center">
                        Showing the first {data.items.length} of {job.total} items (failures first).
                      </Text>
                    )}
                  </Collapsible>
                </BlockStack>
              </Card>
            )}

            {/* ── Actions footer ──────────────────────────────────────────── */}
            <div className="bpts-footer">
              <ButtonGroup>
                {data.canCancel && (
                  <Form method="post">
                    <input type="hidden" name="intent" value="cancel" />
                    <Button submit tone="critical" variant="primary" loading={submitting}>
                      Cancel
                    </Button>
                  </Form>
                )}
                {data.canRollback && (
                  <Form method="post">
                    <input type="hidden" name="intent" value="rollback" />
                    <Button variant="primary" tone="critical" submit loading={submitting}>
                      {`Roll back${data.planRollback ? "" : " (Pro)"}`}
                    </Button>
                  </Form>
                )}
                {data.canRetry && (
                  <Form method="post">
                    <input type="hidden" name="intent" value="retry" />
                    <Button submit loading={submitting}>
                      Retry failed items
                    </Button>
                  </Form>
                )}
                {!data.isExport && job.total > 0 && (
                  <Form method="post">
                    <input type="hidden" name="intent" value="export-report" />
                    <Button submit loading={submitting}>
                      {`Export report (CSV)${data.planCsv ? "" : " (Pro)"}`}
                    </Button>
                  </Form>
                )}
                {data.file && (
                  <Button variant="primary" onClick={() => downloadFile(data.file!.id, data.file!.filename)}>
                    Download CSV
                  </Button>
                )}
              </ButtonGroup>
            </div>
            {data.canRollback && (
              <Text as="p" tone="subdued" variant="bodySm" alignment="center">
                Rollback restores the stored snapshot — old price, compare-at price and tags — and
                shows a preview before applying.
              </Text>
            )}
          </BlockStack>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
