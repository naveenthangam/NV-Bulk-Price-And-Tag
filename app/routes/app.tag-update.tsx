/**
 * Bulk tag update — same guided wizard shell as the price-change screen:
 *   §1 Title · §2 Tag change · §3 Products · §4 When
 */

import { useEffect, useState } from "react";
import { Form, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  Banner,
  BlockStack,
  Button,
  Card,
  Layout,
  Page,
  Select,
  Stepper,
  Text,
  TextField,
} from "~/components/ui";
import { authenticate } from "~/shopify.server";
import { GET_COLLECTIONS, GET_PRODUCT_FACETS } from "@server/shopify/queries";
import { createTagPreviewJob, scheduleJobForLater, JobError } from "@server/core/job-service";
import { parseProductFilter, parseTagOperation, ValidationError } from "@server/utils/validation";
import { timezoneLabel, zonedTimeToUtc } from "@server/utils/time";
import { checkRateLimit } from "@server/utils/rate-limit";
import { assertFeature } from "@server/shopify/billing";
import type { TagJobPayload } from "@server/types";
import { ProductSelector, DEFAULT_FILTER } from "~/components/ProductSelector";
import { ScheduleFields } from "~/components/ScheduleFields";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const { admin, shop, can } = await authenticate(request, context);

  const [collectionsData, facetsData] = await Promise.all([
    admin.request<{ collections: { nodes: Array<{ id: string; title: string }> } }>(GET_COLLECTIONS, {
      first: 100,
      query: null,
    }),
    admin.request<{
      productVendors: { edges: Array<{ node: string }> };
      productTypes: { edges: Array<{ node: string }> };
    }>(GET_PRODUCT_FACETS),
  ]);

  return {
    canSchedule: can.scheduling,
    timezoneLabel: timezoneLabel(shop.timezone),
    collections: collectionsData.collections.nodes,
    vendors: facetsData.productVendors.edges.map((e) => e.node).filter(Boolean),
    productTypes: facetsData.productTypes.edges.map((e) => e.node).filter(Boolean),
  };
}

export async function action({ request, context }: ActionFunctionArgs) {
  const { env, shop } = await authenticate(request, context);
  checkRateLimit(`tag-update:${shop.id}`, 10);

  const form = await request.formData();
  try {
    const title = String(form.get("title") ?? "");
    const filter = parseProductFilter(form.get("filter"));
    const op = String(form.get("op"));
    const operation = parseTagOperation(
      op === "replace"
        ? { op, from: form.get("fromTag"), to: form.get("toTag") }
        : { op, tags: form.get("tags") },
    );

    if (form.get("runMode") === "schedule") {
      assertFeature(shop, "scheduling", "Scheduling");
      const timezone = shop.timezone; // store timezone from Shopify
      const runAtUtc = zonedTimeToUtc(String(form.get("runAt") ?? ""), timezone);

      const payload: TagJobPayload = { kind: "tag", operation, filter, title: title.trim() || undefined };
      const jobId = await scheduleJobForLater(env, shop, {
        payload,
        type: "tag_update",
        runAtUtc,
        timezone,
      });
      return redirect(`/app/jobs/${jobId}`);
    }

    const { jobId } = await createTagPreviewJob(env, shop, { operation, filter, title });
    return redirect(`/app/price-preview/${jobId}`);
  } catch (err) {
    if (err instanceof ValidationError || err instanceof JobError) {
      return { error: err.message };
    }
    throw err;
  }
}

function pad(n: number, len = 2): string {
  return String(n).padStart(len, "0");
}
function defaultTitle(): string {
  const d = new Date();
  return `Tag change ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function StepHeading({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <div className="bpts-step">
      <span className="bpts-step__num">{n}</span>
      <Text as="h2" variant="headingMd">
        {children}
      </Text>
    </div>
  );
}

export default function TagUpdatePage() {
  const { canSchedule, timezoneLabel, collections, vendors, productTypes } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const submitting = navigation.state === "submitting";

  const [title, setTitle] = useState("");
  useEffect(() => {
    setTitle((t) => t || defaultTitle());
  }, []);

  const [filter, setFilter] = useState(DEFAULT_FILTER);
  const [op, setOp] = useState("add");
  const [tags, setTags] = useState("");
  const [fromTag, setFromTag] = useState("");
  const [toTag, setToTag] = useState("");
  const [runMode, setRunMode] = useState<"now" | "schedule">("now");
  const [runAt, setRunAt] = useState("");

  return (
    <Page
      title="Bulk tag update"
      subtitle="Add, remove, replace or clear tags across many products at once."
      backAction={{ url: "/app" }}
      narrow
    >
      <Stepper active={1} />
      <Form method="post">
        <input type="hidden" name="title" value={title} />
        <input type="hidden" name="filter" value={JSON.stringify(filter)} />
        <input type="hidden" name="op" value={op} />
        <input type="hidden" name="runMode" value={runMode} />
        <input type="hidden" name="runAt" value={runAt} />

        <Layout>
          <Layout.Section>
            <BlockStack gap="400">
              {actionData?.error && (
                <Banner tone="critical" title="Could not create the tag update">
                  <p>{actionData.error}</p>
                </Banner>
              )}

              <Card>
                <BlockStack gap="300">
                  <StepHeading n={1}>Name this tag update</StepHeading>
                  <TextField
                    label="Job title"
                    labelHidden
                    value={title}
                    onChange={setTitle}
                    autoComplete="off"
                    maxLength={200}
                  />
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="400">
                  <StepHeading n={2}>What tag change?</StepHeading>
                  <Select
                    label="Operation"
                    options={[
                      { label: "Add tags", value: "add" },
                      { label: "Remove tags", value: "remove" },
                      { label: "Replace a tag", value: "replace" },
                      { label: "Clear selected tags", value: "clear" },
                    ]}
                    value={op}
                    onChange={setOp}
                  />
                  {op === "replace" ? (
                    <BlockStack gap="300">
                      <TextField
                        label="Tag to replace"
                        value={fromTag}
                        onChange={setFromTag}
                        autoComplete="off"
                      />
                      <TextField
                        label="Replacement tag"
                        value={toTag}
                        onChange={setToTag}
                        autoComplete="off"
                      />
                      <input type="hidden" name="fromTag" value={fromTag} />
                      <input type="hidden" name="toTag" value={toTag} />
                    </BlockStack>
                  ) : (
                    <>
                      <TextField
                        label="Tags (comma separated)"
                        value={tags}
                        onChange={setTags}
                        autoComplete="off"
                        placeholder="summer-sale, clearance"
                        helpText={
                          op === "add"
                            ? "These tags will be added to every selected product"
                            : "These tags will be removed from every selected product"
                        }
                      />
                      <input type="hidden" name="tags" value={tags} />
                    </>
                  )}
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="400">
                  <StepHeading n={3}>Which products should change?</StepHeading>
                  <ProductSelector
                    filter={filter}
                    onChange={setFilter}
                    collections={collections}
                    vendors={vendors}
                    productTypes={productTypes}
                  />
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="400">
                  <StepHeading n={4}>When should tags change?</StepHeading>
                  <ScheduleFields
                    canSchedule={canSchedule}
                    timezoneLabel={timezoneLabel}
                    subject="tags"
                    runMode={runMode}
                    onRunModeChange={setRunMode}
                    runAt={runAt}
                    onRunAtChange={setRunAt}
                  />
                </BlockStack>
              </Card>

              <div className="bpts-footer">
                <Button variant="primary" submit loading={submitting} size="large">
                  {runMode === "now" ? "Preview changes" : "Schedule update"}
                </Button>
              </div>
            </BlockStack>
          </Layout.Section>
        </Layout>
      </Form>
    </Page>
  );
}
