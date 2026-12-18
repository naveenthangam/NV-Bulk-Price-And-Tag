/**
 * Preview & confirm page. Used for price updates, tag updates, CSV imports
 * and rollbacks — nothing touches Shopify until the merchant confirms here.
 */

import { useEffect } from "react";
import {
  Form,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSearchParams,
} from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  Banner,
  BlockStack,
  Button,
  ButtonGroup,
  Card,
  IconTile,
  InlineStack,
  Layout,
  Page,
  Pagination,
  Spinner,
  Stepper,
  Text,
} from "~/components/ui";
import { authenticate } from "~/shopify.server";
import { getJobForShop, getJobItems } from "@server/db/jobs";
import { confirmJob, cancelJob, JobError } from "@server/core/job-service";
import { checkRateLimit } from "@server/utils/rate-limit";
import { JOB_TYPE_LABELS } from "~/components/helpers";
import { PreviewTable } from "~/components/PreviewTable";

/** Preview renders one page at a time so a 2,000-variant job stays light. */
const PREVIEW_PAGE_SIZE = 10;

export async function loader({ request, context, params }: LoaderFunctionArgs) {
  const { env, shop } = await authenticate(request, context);
  const jobId = parseInt(params.jobId ?? "", 10);
  if (!Number.isInteger(jobId)) throw new Response("Invalid job id", { status: 400 });

  const job = await getJobForShop(env.DB, shop.id, jobId);
  if (!job) throw new Response("Job not found", { status: 404 });

  // Large selections are enumerated asynchronously via a bulk operation; show a
  // "preparing" state and poll until items are built and status flips to preview.
  if (job.status === "building") {
    const bulk = job.payload_json
      ? ((JSON.parse(job.payload_json) as { bulk?: { cursor?: { productsSeen?: number } } }).bulk ??
        {})
      : {};
    return {
      building: true as const,
      jobId,
      productsSeen: bulk.cursor?.productsSeen ?? 0,
    };
  }
  if (job.status !== "preview") throw redirect(`/app/jobs/${jobId}`);

  // Paginate: fetch only the current page of rows so huge jobs stay responsive.
  const url = new URL(request.url);
  const page = Math.max(parseInt(url.searchParams.get("page") ?? "1", 10) || 1, 1);
  const items = await getJobItems(env.DB, jobId, {
    limit: PREVIEW_PAGE_SIZE,
    offset: (page - 1) * PREVIEW_PAGE_SIZE,
  });

  const counts = await env.DB.prepare(
    `SELECT
       SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped,
       SUM(CASE WHEN warning IS NOT NULL THEN 1 ELSE 0 END) AS warnings,
       SUM(CASE WHEN variant_id IS NOT NULL THEN 1 ELSE 0 END) AS priceItems,
       COUNT(*) AS total
     FROM job_items WHERE job_id = ?`,
  )
    .bind(jobId)
    .first<{ pending: number; skipped: number; warnings: number; priceItems: number; total: number }>();

  const payload = job.payload_json ? (JSON.parse(job.payload_json) as { truncated?: boolean }) : {};
  const total = counts?.total ?? 0;
  // Derive from the whole job (not the current page) so the table type is stable across pages.
  const isTagJob = total > 0 && (counts?.priceItems ?? 0) === 0;

  return {
    building: false as const,
    job: { id: job.id, type: job.type, totalItems: job.total_items },
    isTagJob,
    truncated: Boolean(payload.truncated),
    page,
    pageSize: PREVIEW_PAGE_SIZE,
    counts: {
      pending: counts?.pending ?? 0,
      skipped: counts?.skipped ?? 0,
      warnings: counts?.warnings ?? 0,
      total,
    },
    items: items.map((i) => ({
      productTitle: i.product_title ?? i.product_id,
      variantTitle: i.variant_title,
      sku: i.sku,
      oldPrice: i.old_price,
      newPrice: i.new_price,
      oldCompareAt: i.old_compare_at_price,
      newCompareAt: i.new_compare_at_price,
      oldTags: i.old_tags_json ? (JSON.parse(i.old_tags_json) as string[]).join(", ") : "",
      newTags: i.new_tags_json ? (JSON.parse(i.new_tags_json) as string[]).join(", ") : "",
      note: i.warning ?? i.error_message ?? "",
      skipped: i.status === "skipped",
    })),
  };
}

export async function action({ request, context, params }: ActionFunctionArgs) {
  const { env, shop } = await authenticate(request, context);
  checkRateLimit(`confirm:${shop.id}`, 20);

  const jobId = parseInt(params.jobId ?? "", 10);
  if (!Number.isInteger(jobId)) throw new Response("Invalid job id", { status: 400 });

  const form = await request.formData();
  const intent = form.get("intent");
  try {
    if (intent === "confirm") {
      await confirmJob(env, shop, jobId);
      return redirect(`/app/jobs/${jobId}`);
    }
    if (intent === "cancel") {
      await cancelJob(env, shop, jobId);
      return redirect("/app");
    }
    return { error: "Unknown action." };
  } catch (err) {
    if (err instanceof JobError) return { error: err.message };
    throw err;
  }
}

export default function PreviewPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const [searchParams, setSearchParams] = useSearchParams();
  const submitting = navigation.state === "submitting";

  // While a large selection is enumerated by a bulk op, poll until it flips.
  useEffect(() => {
    if (!data.building) return;
    const t = setInterval(() => revalidator.revalidate(), 2000);
    return () => clearInterval(t);
  }, [data.building, revalidator]);

  if (data.building) {
    return (
      <Page title="Preparing preview…" backAction={{ url: "/app" }}>
        <Stepper active={2} />
        <Layout>
          <Layout.Section>
            <Card>
              <BlockStack gap="400" inlineAlign="center">
                <Spinner accessibilityLabel="Preparing preview" size="large" />
                <Text as="p" variant="headingMd">
                  Preparing your selection…
                </Text>
                <Text as="p" tone="subdued" alignment="center">
                  {data.productsSeen > 0
                    ? `Scanned ${data.productsSeen} products so far — this can take a moment for large catalogs.`
                    : "Fetching your catalog from Shopify — this can take a moment for large catalogs."}
                </Text>
              </BlockStack>
            </Card>
          </Layout.Section>
        </Layout>
      </Page>
    );
  }

  const { job, isTagJob, truncated, counts, items, page, pageSize } = data;
  const rangeStart = counts.total === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(page * pageSize, counts.total);
  const hasNext = page * pageSize < counts.total;
  const goToPage = (next: number) => {
    const params = new URLSearchParams(searchParams);
    params.set("page", String(next));
    setSearchParams(params);
  };

  return (
    <Page
      title={`Preview: ${JOB_TYPE_LABELS[job.type] ?? job.type} #${job.id}`}
      subtitle="Review the changes below. Nothing is applied until you confirm."
      backAction={{ url: "/app" }}
    >
      <Stepper active={2} />
      <Layout>
        <Layout.Section>
          <BlockStack gap="400">
            {actionData?.error && (
              <Banner tone="critical" title="Action failed">
                <p>{actionData.error}</p>
              </Banner>
            )}

            <div className="bpts-stats">
              <div className="bpts-stat">
                <IconTile name="check" />
                <div className="bpts-stat__body">
                  <span className="bpts-stat__value">{counts.pending.toLocaleString()}</span>
                  <span className="bpts-stat__label">
                    {isTagJob ? "products" : "variants"} will be updated
                  </span>
                </div>
              </div>
              <div className="bpts-stat">
                <IconTile name="x" tone="info" />
                <div className="bpts-stat__body">
                  <span className="bpts-stat__value">{counts.skipped.toLocaleString()}</span>
                  <span className="bpts-stat__label">invalid rows skipped</span>
                </div>
              </div>
              <div className="bpts-stat">
                <IconTile name="alert" tone="warning" />
                <div className="bpts-stat__body">
                  <span className="bpts-stat__value">{counts.warnings.toLocaleString()}</span>
                  <span className="bpts-stat__label">warnings</span>
                </div>
              </div>
            </div>

            {truncated && (
              <Banner tone="warning">
                <p>The selection hit the per-job cap — narrow the filter to cover the rest.</p>
              </Banner>
            )}

            {counts.warnings > 0 && (
              <Banner tone="warning" title={`${counts.warnings} warnings`}>
                <p>
                  Some items have warnings (e.g. compare-at price not higher than price). Review
                  them below — confirming applies these changes anyway.
                </p>
              </Banner>
            )}

            <Card padding="0">
              <PreviewTable items={items} isTagJob={isTagJob} />
              {counts.total > pageSize && (
                <div className="bpts-jobs-foot">
                  <InlineStack align="space-between" blockAlign="center" gap="200">
                    <Text as="span" tone="subdued" variant="bodySm">
                      Showing {rangeStart}–{rangeEnd} of {counts.total} · all {counts.pending} pending
                      items will be processed on confirm
                    </Text>
                    <Pagination
                      hasPrevious={page > 1}
                      onPrevious={() => goToPage(page - 1)}
                      hasNext={hasNext}
                      onNext={() => goToPage(page + 1)}
                    />
                  </InlineStack>
                </div>
              )}
            </Card>

            <ButtonGroup>
              <Form method="post">
                <input type="hidden" name="intent" value="confirm" />
                <Button
                  variant="primary"
                  size="large"
                  submit
                  loading={submitting}
                  disabled={counts.pending === 0}
                >
                  {`Confirm and apply ${counts.pending} changes`}
                </Button>
              </Form>
              <Form method="post">
                <input type="hidden" name="intent" value="cancel" />
                <Button submit size="large" tone="critical" disabled={submitting}>
                  Cancel
                </Button>
              </Form>
            </ButtonGroup>
          </BlockStack>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
