/**
 * §4 "When should prices change" — run now / schedule for later, plus an
 * optional "revert to original prices later". Scheduling + revert unlock on
 * Starter+. Values are emitted as plain form fields.
 */

import { BlockStack, Banner, Checkbox, RadioButton, TextField } from "@shopify/polaris";

interface Props {
  canSchedule: boolean;
  /** Store timezone label for display, e.g. "India Standard Time (IST)". */
  timezoneLabel: string;
  /** What's being changed, for the radio labels — "prices" (default) or "tags". */
  subject?: string;
  runMode: "now" | "schedule";
  onRunModeChange: (mode: "now" | "schedule") => void;
  runAt: string;
  onRunAtChange: (v: string) => void;
  // Revert ("revert to original prices later?") — optional; omit to hide it.
  revertEnabled?: boolean;
  onRevertEnabledChange?: (v: boolean) => void;
  revertAt?: string;
  onRevertAtChange?: (v: string) => void;
}

export function ScheduleFields({
  canSchedule,
  timezoneLabel,
  subject = "prices",
  runMode,
  onRunModeChange,
  runAt,
  onRunAtChange,
  revertEnabled,
  onRevertEnabledChange,
  revertAt,
  onRevertAtChange,
}: Props) {
  return (
    <BlockStack gap="300">
      <RadioButton
        label={`Change ${subject} now`}
        checked={runMode === "now"}
        id="run-now"
        name="runModeChoice"
        onChange={() => onRunModeChange("now")}
      />
      <RadioButton
        label={canSchedule ? `Change ${subject} later` : `Change ${subject} later (Starter)`}
        checked={runMode === "schedule"}
        disabled={!canSchedule}
        id="run-schedule"
        name="runModeChoice"
        onChange={() => onRunModeChange("schedule")}
      />

      {!canSchedule && (
        <Banner tone="info">
          Scheduling and auto-revert are available on the Starter plan and above. Upgrade in
          Plans.
        </Banner>
      )}

      {runMode === "schedule" && canSchedule && (
        <BlockStack gap="300">
          <TextField
            label="Run at"
            type="datetime-local"
            value={runAt}
            onChange={onRunAtChange}
            autoComplete="off"
            helpText={`Times are in your store timezone — ${timezoneLabel}`}
          />
        </BlockStack>
      )}

      {canSchedule && onRevertEnabledChange && (
        <BlockStack gap="300">
          <Checkbox
            label="Revert to original prices later"
            checked={!!revertEnabled}
            onChange={onRevertEnabledChange}
            helpText="The original prices (and any added tags) are restored automatically at this time."
          />
          {revertEnabled && (
            <BlockStack gap="300">
              <TextField
                label="Revert at"
                type="datetime-local"
                value={revertAt ?? ""}
                onChange={onRevertAtChange}
                autoComplete="off"
                helpText={`Must be after the change goes live — ${timezoneLabel}`}
              />
            </BlockStack>
          )}
        </BlockStack>
      )}
    </BlockStack>
  );
}
