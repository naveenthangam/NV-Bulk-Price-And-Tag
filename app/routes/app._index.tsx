/** Dashboard: stats, quick actions, recent jobs. */

import { Link, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import {
  Badge,
  BlockStack,
  Button,
  ButtonGroup,
  Card,
  EmptyState,
  InlineGrid,
  Layout,
  Page,
  ProgressBar,
  Text,
} from "@shopify/polaris";
import { authenticate } from "~/shopify.server";
import { dashboardStats, listJobs } from "@server/db/jobs";
import { ensureUsageRow } from "@server/db/usage";
import { PLANS } from "@server/shopify/billing";
import { currentMonth, formatInTz } from "@server/utils/time";
import { jobMethodLabel } from "@server/core/job-labels";
import { JobsTable } from "~/components/JobsTable";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const { env, shop, plan } = await authenticate(request, context);

  const [stats, usage, recentJobs] = await Promise.all([
    dashboardStats(env.DB, shop.id),
    ensureUsageRow(env.DB, shop.id, currentMonth(), PLANS[plan].monthlyUpdateLimit),
    listJobs(env.DB, shop.id, { limit: 5 }),
  ]);

  return {
    stats,
    usage: { used: usage.updates_used, limit: usage.updates_limit },
    recentJobs: recentJobs
      .filter((j) => j.status !== "preview")
      .map((j) => ({
        id: j.id,
        type: j.type,
        methodLabel: jobMethodLabel(j.type, j.payload_json),
        status: j.status,
        createdAt: formatInTz(j.created_at, shop.timezone),
        total: j.total_items,
        processed: j.processed_items,
        failed: j.failed_items,
      })),
    plan,
    planName: PLANS[plan].name,
  };
}

function StatCard({
  label,
  value,
  tone = "brand",
  icon,
}: {
  label: string;
  value: number | string;
  tone?: "brand" | "info" | "success" | "critical" | "magic";
  icon: string;
}) {
  return (
    <div className={`bpts-stat bpts-stat--${tone}`}>
      <div className="bpts-stat__top">
        <span className="bpts-stat__icon">{icon}</span>
        <span className="bpts-stat__label">{label}</span>
      </div>
      <span className="bpts-stat__value">{value}</span>
    </div>
  );
}

export default function Dashboard() {
  const { stats, usage, recentJobs, plan, planName } = useLoaderData<typeof loader>();
  const usagePct = usage.limit > 0 ? Math.min((usage.used / usage.limit) * 100, 100) : 0;

  return (
    <Page
      title="Dashboard"
      titleMetadata={<Badge tone={plan !== "free" ? "success" : undefined}>{planName}</Badge>}
    >
      <Layout>
        <Layout.Section>
          <BlockStack gap="400">
            <InlineGrid columns={{ xs: 2, sm: 4 }} gap="300">
              <StatCard label="Total jobs" value={stats.total} tone="brand" icon="≡" />
              <StatCard label="Scheduled" value={stats.scheduled} tone="info" icon="◷" />
              <StatCard label="Completed" value={stats.completed} tone="success" icon="✓" />
              <StatCard label="Failed" value={stats.failed} tone="critical" icon="!" />
            </InlineGrid>

            <Card>
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">
                  Quick actions
                </Text>
                <ButtonGroup>
                  <Button variant="primary" url="/app/price-update">
                    Create a price change
                  </Button>
                  <Button url="/app/tag-update">Create tag update</Button>
                  <Button url="/app/jobs">View jobs</Button>
                </ButtonGroup>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">
                  Monthly usage
                </Text>
                <Text as="p">
                  {usage.used.toLocaleString()} of{" "}
                  {plan === "unlimited" ? "Unlimited" : usage.limit.toLocaleString()} updates used
                  this month
                </Text>
                <ProgressBar progress={usagePct} size="small" />
              </BlockStack>
            </Card>

            <Card padding="0">
              <div className="bpts-jobs-head">
                <Text as="h2" variant="headingMd">
                  Recent jobs
                </Text>
                {recentJobs.length > 0 && <Link to="/app/jobs">View all jobs</Link>}
              </div>
              {recentJobs.length === 0 ? (
                <div className="bpts-jobs-empty">
                  <EmptyState
                    heading="No jobs yet"
                    action={{ content: "Create price change", url: "/app/price-update" }}
                    image="https://cdn.shopify.com/s/files/1/0262/4071/2726/files/emptystate-files.png"
                  >
                    <p>Your bulk updates and scheduled changes will appear here.</p>
                  </EmptyState>
                </div>
              ) : (
                <JobsTable jobs={recentJobs} compact />
              )}
            </Card>
          </BlockStack>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
