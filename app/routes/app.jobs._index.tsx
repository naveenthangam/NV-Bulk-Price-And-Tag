/** Jobs list: status + type filters, live refresh, row-level rollback. */

import { useEffect } from "react";
import {
  redirect,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSearchParams,
} from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  BlockStack,
  Card,
  EmptyState,
  InlineStack,
  Layout,
  Page,
  Pagination,
  Select,
  Text,
} from "~/components/ui";
import { authenticate } from "~/shopify.server";
import { listJobs } from "@server/db/jobs";
import { jobMethodLabel } from "@server/core/job-labels";
import { createRollbackJob, JobError } from "@server/core/job-service";
import { assertFeature } from "@server/shopify/billing";
import type { JobStatus, JobType } from "@server/types";
import { formatInTz } from "@server/utils/time";
import { checkRateLimit } from "@server/utils/rate-limit";
import { JOB_TYPE_LABELS } from "~/components/helpers";
import { JobsTable } from "~/components/JobsTable";

const PAGE_SIZE = 25;
const FILTERABLE: JobStatus[] = [
  "scheduled",
  "queued",
  "running",
  "completed",
  "completed_with_errors",
  "failed",
  "cancelled",
  "rolled_back",
];
const TYPES: JobType[] = ["price_update", "tag_update", "rollback"];
/** Statuses that mean a job is still progressing → keep the list live. */
const ACTIVE: JobStatus[] = ["scheduled", "queued", "running", "building"];
/** Completed price/tag jobs can be rolled back. */
const ROLLBACKABLE_STATUS = new Set<JobStatus>(["completed", "completed_with_errors"]);
const ROLLBACKABLE_TYPE = new Set<JobType>(["price_update", "tag_update"]);

export async function loader({ request, context }: LoaderFunctionArgs) {
  const { env, shop, can } = await authenticate(request, context);
  const url = new URL(request.url);
  const page = Math.max(parseInt(url.searchParams.get("page") ?? "1", 10) || 1, 1);
  const statusParam = url.searchParams.get("status");
  const status = FILTERABLE.includes(statusParam as JobStatus)
    ? (statusParam as JobStatus)
    : undefined;
  const typeParam = url.searchParams.get("type");
  const type = TYPES.includes(typeParam as JobType) ? (typeParam as JobType) : undefined;

  const jobs = await listJobs(env.DB, shop.id, {
    limit: PAGE_SIZE + 1, // sentinel row to detect a next page
    offset: (page - 1) * PAGE_SIZE,
    status,
    type,
  });

  return {
    page,
    status: status ?? "",
    type: type ?? "",
    canRollback: can.rollback,
    hasNext: jobs.length > PAGE_SIZE,
    jobs: jobs.slice(0, PAGE_SIZE).map((j) => ({
      id: j.id,
      type: j.type,
      methodLabel: jobMethodLabel(j.type, j.payload_json),
      status: j.status,
      source: j.source,
      total: j.total_items,
      processed: j.processed_items,
      failed: j.failed_items,
      canRollback: ROLLBACKABLE_TYPE.has(j.type) && ROLLBACKABLE_STATUS.has(j.status),
      createdAt: formatInTz(j.created_at, shop.timezone),
      completedAt: formatInTz(j.completed_at, shop.timezone),
    })),
  };
}

export async function action({ request, context }: ActionFunctionArgs) {
  const { env, shop } = await authenticate(request, context);
  checkRateLimit(`jobs-action:${shop.id}`, 20);
  const form = await request.formData();

  if (form.get("intent") === "rollback") {
    const jobId = parseInt(String(form.get("jobId") ?? ""), 10);
    if (!Number.isInteger(jobId)) return { error: "Invalid job id." };
    try {
      assertFeature(shop, "rollback", "Rollback");
      const { jobId: rollbackJobId } = await createRollbackJob(env, shop, jobId);
      return redirect(`/app/price-preview/${rollbackJobId}`);
    } catch (err) {
      if (err instanceof JobError) return { error: err.message };
      throw err;
    }
  }
  return { error: "Unknown action." };
}

const statusLabel = (s: string) => {
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export default function JobsPage() {
  const { jobs, page, status, type, hasNext, canRollback } = useLoaderData<typeof loader>();
  const [, setSearchParams] = useSearchParams();
  const revalidator = useRevalidator();
  const navigation = useNavigation();
  const submitting = navigation.state === "submitting";

  // Keep the list live while any job is still progressing.
  const hasActive = jobs.some((j) => ACTIVE.includes(j.status as JobStatus));
  useEffect(() => {
    if (!hasActive) return;
    const id = setInterval(() => {
      if (revalidator.state === "idle") revalidator.revalidate();
    }, 4000);
    return () => clearInterval(id);
  }, [hasActive, revalidator]);

  const setParam = (key: "status" | "type", value: string) => {
    const next = new URLSearchParams();
    if (key === "status" ? value : status) next.set("status", key === "status" ? value : status);
    if (key === "type" ? value : type) next.set("type", key === "type" ? value : type);
    setSearchParams(next);
  };

  return (
    <Page
      title="Jobs"
      subtitle="Every price change, tag update, rollback and export you have run or scheduled."
      backAction={{ url: "/app" }}
      primaryAction={{ content: "Create price change", url: "/app/price-update" }}
      secondaryActions={[{ content: "Create tag update", url: "/app/tag-update" }]}
    >
      <Layout>
        <Layout.Section>
          <BlockStack gap="400">
            <Card>
              <InlineStack align="space-between" blockAlign="center" gap="300">
                <InlineStack gap="300" blockAlign="center">
                  <div style={{ minWidth: 220 }}>
                    <Select
                      label="Status"
                      labelInline
                      options={[
                        { label: "All statuses", value: "" },
                        ...FILTERABLE.map((s) => ({ label: statusLabel(s), value: s })),
                      ]}
                      value={status}
                      onChange={(v) => setParam("status", v)}
                    />
                  </div>
                  <div style={{ minWidth: 200 }}>
                    <Select
                      label="Type"
                      labelInline
                      options={[
                        { label: "All types", value: "" },
                        ...TYPES.map((t) => ({ label: JOB_TYPE_LABELS[t] ?? t, value: t })),
                      ]}
                      value={type}
                      onChange={(v) => setParam("type", v)}
                    />
                  </div>
                </InlineStack>
                <Text as="span" variant="bodyMd" tone="subdued">
                  {jobs.length === 0
                    ? "No jobs to show"
                    : `Showing ${jobs.length} job${jobs.length === 1 ? "" : "s"}`}
                </Text>
              </InlineStack>
            </Card>

            <Card padding="0">
              {jobs.length === 0 ? (
                <div className="bpts-jobs-empty">
                  <EmptyState
                    heading="No jobs found"
                    action={{ content: "Create price change", url: "/app/price-update" }}
                    image="https://cdn.shopify.com/s/files/1/0262/4071/2726/files/emptystate-files.png"
                  >
                    <p>Jobs appear here as soon as you run or schedule an update.</p>
                  </EmptyState>
                </div>
              ) : (
                <JobsTable jobs={jobs} canRollback={canRollback} submitting={submitting} />
              )}
            </Card>

            <Pagination
              hasPrevious={page > 1}
              hasNext={hasNext}
              onPrevious={() => {
                const next = new URLSearchParams();
                if (status) next.set("status", status);
                if (type) next.set("type", type);
                if (page > 2) next.set("page", String(page - 1));
                setSearchParams(next);
              }}
              onNext={() => {
                const next = new URLSearchParams();
                if (status) next.set("status", status);
                if (type) next.set("type", type);
                next.set("page", String(page + 1));
                setSearchParams(next);
              }}
            />
          </BlockStack>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
