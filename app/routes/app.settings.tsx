/** Plans: billing/plan selection and monthly usage. */

import { useEffect, useState } from "react";
import { Form, redirect, useActionData, useLoaderData, useNavigation, useSubmit } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  Badge,
  Banner,
  BlockStack,
  Button,
  ButtonGroup,
  Card,
  InlineGrid,
  InlineStack,
  Layout,
  List,
  Modal,
  Page,
  ProgressBar,
  Text,
} from "~/components/ui";
import { authenticate } from "~/shopify.server";
import {
  PLANS,
  PLAN_ORDER,
  TRIAL_DAYS,
  createSubscription,
  cancelSubscription,
  syncBillingStatus,
  effectivePlan,
  BillingError,
} from "@server/shopify/billing";
import type { PlanKey } from "@server/types";
import { ensureUsageRow } from "@server/db/usage";
import { markShopOnboarded } from "@server/db/shops";
import { currentMonth } from "@server/utils/time";
import { checkRateLimit } from "@server/utils/rate-limit";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const auth = await authenticate(request, context);
  const { env } = auth;
  let { shop } = auth;

  // Re-sync with Shopify when billing looks pending (e.g. merchant approved
  // the charge but the return redirect was interrupted).
  if (shop.billing_status === "pending") {
    try {
      shop = await syncBillingStatus(env, shop);
    } catch {
      /* non-fatal */
    }
  }

  const plan = effectivePlan(shop);
  const usage = await ensureUsageRow(
    env.DB,
    shop.id,
    currentMonth(),
    PLANS[plan].monthlyUpdateLimit,
  );

  // Usage resets on the 1st of next month (UTC) — show the merchant when.
  const [uy, um] = usage.month.split("-").map(Number);
  const resetAt = new Date(Date.UTC(um === 12 ? uy + 1 : uy, um === 12 ? 0 : um, 1));
  const usageResets = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(resetAt);

  return {
    plan,
    onboarded: Boolean(shop.onboarded),
    billingStatus: shop.billing_status,
    billingTest: env.BILLING_TEST === "true",
    trialDays: TRIAL_DAYS,
    usage: { used: usage.updates_used, limit: usage.updates_limit, month: usage.month, resets: usageResets },
    plans: PLANS,
    planOrder: PLAN_ORDER,
  };
}

export async function action({ request, context }: ActionFunctionArgs) {
  const { env, shop } = await authenticate(request, context);
  checkRateLimit(`settings:${shop.id}`, 15);

  const form = await request.formData();
  const intent = form.get("intent");

  try {
    switch (intent) {
      // Onboarding gate: confirm the current plan (e.g. stay on Free) and proceed.
      case "confirm-current": {
        await markShopOnboarded(env.DB, shop.id);
        return redirect("/app");
      }
      case "upgrade": {
        const target = String(form.get("plan") ?? "") as PlanKey;
        if (!["free", "starter", "pro", "unlimited"].includes(target)) {
          return { error: "Unknown plan." };
        }
        // Choosing any plan clears the onboarding gate.
        await markShopOnboarded(env.DB, shop.id);
        if (target === "free") {
          await cancelSubscription(env, shop);
          return { ok: true, message: "You are now on the Free plan." };
        }
        const interval = form.get("interval") === "annual" ? "annual" : "monthly";
        const confirmationUrl = await createSubscription(env, shop, target, interval);
        // The client must open this top-level (outside the admin iframe).
        return { confirmationUrl };
      }
      case "cancel-subscription": {
        await markShopOnboarded(env.DB, shop.id);
        await cancelSubscription(env, shop);
        return { ok: true, message: "Subscription cancelled. You are now on the Free plan." };
      }
      default:
        return { error: "Unknown action." };
    }
  } catch (err) {
    if (err instanceof BillingError) return { error: err.message };
    throw err;
  }
}

export default function SettingsPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const submit = useSubmit();
  const submitting = navigation.state === "submitting";
  const [interval, setBillingInterval] = useState<"monthly" | "annual">("monthly");
  const [confirmDowngrade, setConfirmDowngrade] = useState(false);
  const annual = interval === "annual";
  const priceLabel = (price: number) => {
    if (price === 0) return "Free";
    if (annual) return `$${(Math.round(price * 12 * 0.8 * 100) / 100).toFixed(2)}/yr`;
    return `$${price}/mo`;
  };

  // Billing confirmation must happen top-level, outside the admin iframe.
  useEffect(() => {
    if (actionData && "confirmationUrl" in actionData && actionData.confirmationUrl) {
      window.open(actionData.confirmationUrl, "_top");
    }
  }, [actionData]);

  const onboarding = !data.onboarded;
  const isUnlimited = data.plan === "unlimited";
  const usagePct =
    data.usage.limit > 0 ? Math.min((data.usage.used / data.usage.limit) * 100, 100) : 0;
  // Colour the usage bar as the merchant approaches the monthly cap.
  const usageTone: "primary" | "success" | "critical" =
    !isUnlimited && usagePct >= 100 ? "critical" : !isUnlimited && usagePct >= 80 ? "primary" : "success";
  const nearCap = !isUnlimited && usagePct >= 80;

  const doDowngrade = () => {
    setConfirmDowngrade(false);
    submit({ intent: "upgrade", plan: "free", interval }, { method: "post" });
  };

  return (
    <Page
      title="Plans"
      subtitle="Start free and upgrade anytime. Paid plans include a 14-day free trial."
      backAction={onboarding ? undefined : { url: "/app" }}
    >
      <Layout>
        <Layout.Section>
          <BlockStack gap="400">
            {onboarding && (
              <Banner tone="info" title="Welcome — choose a plan to get started">
                <p>
                  Pick a plan to start using Bulk Price &amp; Tag Scheduler. You can start free and
                  upgrade anytime — paid plans include a {data.trialDays}-day free trial.
                </p>
              </Banner>
            )}
            {actionData && "error" in actionData && actionData.error && (
              <Banner tone="critical">
                <p>{actionData.error}</p>
              </Banner>
            )}
            {actionData && "message" in actionData && actionData.message && (
              <Banner tone="success">
                <p>{actionData.message}</p>
              </Banner>
            )}
            {data.billingTest && (
              <Banner tone="info">
                <p>Billing is in test mode — charges are not real.</p>
              </Banner>
            )}

            {/* ── Usage (above Plan & billing) ─────────────────────────── */}
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">
                    Usage — {data.usage.month}
                  </Text>
                  <Text as="span" tone="subdued" variant="bodySm">
                    Resets {data.usage.resets}
                  </Text>
                </InlineStack>
                <Text as="p">
                  {data.usage.used.toLocaleString()} of{" "}
                  {isUnlimited ? "Unlimited" : data.usage.limit.toLocaleString()} updates used
                </Text>
                <ProgressBar progress={usagePct} size="small" tone={usageTone} />
                {nearCap && (
                  <Banner tone={usagePct >= 100 ? "critical" : "warning"}>
                    <p>
                      {usagePct >= 100
                        ? "You've reached your monthly update limit. Upgrade to keep making changes."
                        : "You're close to your monthly update limit. Upgrade for more headroom."}
                    </p>
                  </Banner>
                )}
                <Text as="p" tone="subdued" variant="bodySm">
                  Every successfully updated variant (price) or product (tags) counts as one update.
                </Text>
              </BlockStack>
            </Card>

            {/* ── Plan & billing ───────────────────────────────────────── */}
            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">
                    Plan & billing
                  </Text>
                  <ButtonGroup variant="segmented">
                    <Button pressed={!annual} onClick={() => setBillingInterval("monthly")}>
                      Monthly
                    </Button>
                    <Button pressed={annual} onClick={() => setBillingInterval("annual")}>
                      Yearly · save 20%
                    </Button>
                  </ButtonGroup>
                </InlineStack>
                <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
                  {data.planOrder.map((key) => {
                    const plan = data.plans[key];
                    const current = data.plan === key;
                    const rank = data.planOrder.indexOf(key);
                    const currentRank = data.planOrder.indexOf(data.plan);
                    const isUpgrade = rank > currentRank;
                    // Coming from Free onto a paid plan grants the free trial.
                    const upgradeFromFree = isUpgrade && data.plan === "free" && plan.price > 0;
                    const cta = current
                      ? "Current plan"
                      : key === "free"
                        ? "Downgrade to Free"
                        : upgradeFromFree
                          ? `Start ${data.trialDays}-day free trial`
                          : isUpgrade
                            ? `Upgrade to ${plan.name}`
                            : `Switch to ${plan.name}`;
                    return (
                      <div
                        key={key}
                        className={`bpts-plan-card${current ? " bpts-plan-card--current" : ""}`}
                      >
                        <InlineStack align="space-between" blockAlign="center">
                          <Text as="h3" variant="headingMd">
                            {plan.name}
                          </Text>
                          {current && <Badge tone="success">Current</Badge>}
                        </InlineStack>
                        <BlockStack gap="050">
                          <Text as="p" variant="headingLg">
                            {priceLabel(plan.price)}
                          </Text>
                          {plan.price > 0 && annual && (
                            <Text as="span" tone="subdued" variant="bodySm">
                              ${plan.price}/mo, billed yearly
                            </Text>
                          )}
                          {plan.price > 0 && (
                            <Text as="span" tone="success" variant="bodySm">
                              {data.trialDays}-day free trial
                            </Text>
                          )}
                        </BlockStack>
                        <List type="bullet">
                          {plan.features.map((f) => (
                            <List.Item key={f}>{f}</List.Item>
                          ))}
                        </List>
                        <div className="bpts-plan-card__cta">
                          {current ? (
                            onboarding ? (
                              <Form method="post">
                                <input type="hidden" name="intent" value="confirm-current" />
                                <Button submit fullWidth variant="primary" loading={submitting}>
                                  {`Continue with ${plan.name}`}
                                </Button>
                              </Form>
                            ) : (
                              <Button disabled fullWidth>
                                Current plan
                              </Button>
                            )
                          ) : key === "free" ? (
                            <Button
                              fullWidth
                              tone="critical"
                              loading={submitting}
                              onClick={() => setConfirmDowngrade(true)}
                            >
                              {cta}
                            </Button>
                          ) : (
                            <Form method="post">
                              <input type="hidden" name="intent" value="upgrade" />
                              <input type="hidden" name="plan" value={key} />
                              <input type="hidden" name="interval" value={interval} />
                              <Button submit fullWidth loading={submitting} variant={isUpgrade ? "primary" : "secondary"}>
                                {cta}
                              </Button>
                            </Form>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </InlineGrid>
              </BlockStack>
            </Card>
          </BlockStack>
        </Layout.Section>
      </Layout>

      <Modal
        open={confirmDowngrade}
        onClose={() => setConfirmDowngrade(false)}
        title="Downgrade to Free?"
        primaryAction={{ content: "Downgrade", destructive: true, onAction: doDowngrade, loading: submitting }}
        secondaryActions={[{ content: "Keep my plan", onAction: () => setConfirmDowngrade(false) }]}
      >
        <Modal.Section>
          <BlockStack gap="200">
            <Text as="p">
              Downgrading cancels your subscription and drops you to the Free plan (100 updates/month).
            </Text>
            <Text as="p" tone="subdued">
              You'll lose scheduling &amp; auto-revert, one-click rollback, CSV import, and market/B2B/POS
              pricing, plus any remaining free-trial days. Existing prices already applied stay as they are.
            </Text>
          </BlockStack>
        </Modal.Section>
      </Modal>
    </Page>
  );
}
