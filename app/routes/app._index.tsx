/** Dashboard: stats, quick actions, recent jobs. */

import { Link, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { Badge, Card, EmptyState, Icon, IconTile, ProgressBar } from "~/components/ui";
import type { IconName } from "~/components/ui";
import { authenticate } from "~/shopify.server";
import { dashboardStats, listJobs } from "@server/db/jobs";
import { ensureUsageRow } from "@server/db/usage";
import { PLANS } from "@server/shopify/billing";
import { currentMonth, formatInTz } from "@server/utils/time";
import { jobMethodLabel } from "@server/core/job-labels";
import { JobsTable } from "~/components/JobsTable";
import { MoreAppsCard } from "~/components/MoreAppsCard";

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
    shopDomain: shop.shop_domain,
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
  tone?: "brand" | "info" | "critical";
  icon: IconName;
}) {
  return (
    <div className="bpts-stat">
      <IconTile name={icon} tone={tone} />
      <div className="bpts-stat__body">
        <span className="bpts-stat__value">{value}</span>
        <span className="bpts-stat__label">{label}</span>
      </div>
    </div>
  );
}

/** One of the three large choices in the dashboard hero. */
function HeroAction({
  to,
  icon,
  title,
  text,
  cta,
  primary = false,
}: {
  to: string;
  icon: IconName;
  title: string;
  text: string;
  cta: string;
  primary?: boolean;
}) {
  return (
    <Link to={to} className={`bpts-hero__action${primary ? " bpts-hero__action--primary" : ""}`}>
      <IconTile name={icon} />
      <span className="bpts-hero__action-text">
        <span className="bpts-hero__action-title">{title}</span>
        <span className="bpts-hero__action-desc">{text}</span>
      </span>
      <span className="bpts-hero__action-cta">
        {cta} <Icon name="arrowRight" size={14} />
      </span>
    </Link>
  );
}

const HOW_IT_WORKS = [
  {
    title: "Choose what to change",
    text: "Pick a method, then the products by collection, vendor, type, tag or by hand.",
  },
  {
    title: "Check the preview",
    text: "Every old and new price is listed. Nothing changes until you confirm.",
  },
  {
    title: "Apply now or schedule",
    text: "Run it straight away, or set a start and an automatic revert time.",
  },
];

export default function Dashboard() {
  const { stats, usage, recentJobs, plan, planName, shopDomain } = useLoaderData<typeof loader>();
  const unlimited = plan === "unlimited";
  const usagePct = usage.limit > 0 ? Math.min((usage.used / usage.limit) * 100, 100) : 0;
  const left = Math.max(usage.limit - usage.used, 0);

  return (
    <div className="nv-page">
      <header className="nv-page__header">
        <div className="nv-page__title-row">
          <h1 className="nv-page__title">Dashboard</h1>
          <Badge tone={plan !== "free" ? "success" : undefined}>{planName} plan</Badge>
        </div>
        <Link to="/app/settings">View plans</Link>
      </header>

      <section className="bpts-hero">
        <div className="bpts-hero__intro">
          <span className="bpts-hero__eyebrow">NV Bulk Price Editor</span>
          <h2 className="bpts-hero__title">What would you like to change today?</h2>
          <p className="bpts-hero__lead">
            You see a preview of every change before it runs, and you can undo it afterwards.
          </p>
        </div>
        <div className="bpts-hero__actions">
          <HeroAction
            primary
            to="/app/price-update?method=sale"
            icon="tag"
            title="Run a sale"
            text="Take a percent or an amount off, and show the old price struck through."
            cta="Start a sale"
          />
          <HeroAction
            to="/app/price-update?method=rules"
            icon="sliders"
            title="Change prices in bulk"
            text="Increase, decrease, set or round prices across many products."
            cta="Set a price rule"
          />
          <HeroAction
            to="/app/tag-update"
            icon="hash"
            title="Update tags"
            text="Add, remove, replace or clear tags on many products at once."
            cta="Update tags"
          />
        </div>
        <div className="bpts-hero__more">
          <span>Also:</span>
          <Link to="/app/price-update?method=individual">Set prices one by one</Link>
          <Link to="/app/price-update?method=csv">Upload a CSV</Link>
          <Link to="/app/jobs">View all jobs</Link>
        </div>
      </section>

      <div className="bpts-stats">
        <StatCard label="Total jobs" value={stats.total} icon="list" />
        <StatCard label="Scheduled" value={stats.scheduled} tone="info" icon="clock" />
        <StatCard label="Completed" value={stats.completed} icon="check" />
        <StatCard label="Failed" value={stats.failed} tone="critical" icon="alert" />
      </div>

      <div className="bpts-split">
        <Card className="bpts-split__side">
          <div className="bpts-card-stack">
            <h2 className="nv-text--headingMd">This month</h2>
            {unlimited ? (
              <p className="bpts-usage">
                <span className="bpts-usage__big">{usage.used.toLocaleString()}</span>
                <span className="nv-text--subdued">updates used · Unlimited plan</span>
              </p>
            ) : (
              <>
                <p className="bpts-usage">
                  <span className="bpts-usage__big">{left.toLocaleString()}</span>
                  <span className="nv-text--subdued">
                    updates left of {usage.limit.toLocaleString()}
                  </span>
                </p>
                <ProgressBar
                  progress={usagePct}
                  tone={usagePct >= 100 ? "critical" : usagePct >= 80 ? "primary" : "success"}
                />
              </>
            )}
            <p className="nv-field__help">
              {usage.used.toLocaleString()} used so far. One update is one variant price changed,
              or one product tagged.
            </p>
            {!unlimited && (
              <Link to="/app/settings" className="bpts-inline-link">
                Need more? See plans <Icon name="arrowRight" size={14} />
              </Link>
            )}
          </div>
        </Card>

        <Card className="bpts-split__main">
          <div className="bpts-card-stack">
            <h2 className="nv-text--headingMd">How it works</h2>
            <ol className="bpts-how">
              {HOW_IT_WORKS.map((step, i) => (
                <li key={step.title}>
                  <span className="bpts-step__num">{i + 1}</span>
                  <span className="bpts-how__title">{step.title}</span>
                  <span className="nv-field__help">{step.text}</span>
                </li>
              ))}
            </ol>
          </div>
        </Card>
      </div>

      <Card padding="0">
        <div className="bpts-jobs-head">
          <h2 className="nv-text--headingMd">Recent jobs</h2>
          {recentJobs.length > 0 && <Link to="/app/jobs">View all jobs</Link>}
        </div>
        {recentJobs.length === 0 ? (
          <EmptyState
            heading="No jobs yet"
            action={{ content: "Create price change", url: "/app/price-update" }}
          >
            <p>Your bulk updates and scheduled changes will appear here.</p>
          </EmptyState>
        ) : (
          <JobsTable jobs={recentJobs} compact />
        )}
      </Card>

      <MoreAppsCard shopDomain={shopDomain} />
    </div>
  );
}
