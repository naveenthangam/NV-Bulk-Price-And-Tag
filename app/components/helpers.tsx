import type React from "react";
import { Badge } from "@shopify/polaris";
import type { CampaignStatus, JobStatus } from "@server/types";

const JOB_TONES: Record<JobStatus, { tone: React.ComponentProps<typeof Badge>["tone"]; label: string }> = {
  preview: { tone: "attention", label: "Awaiting confirmation" },
  building: { tone: "info", label: "Preparing" },
  scheduled: { tone: "info", label: "Scheduled" },
  queued: { tone: "info", label: "Queued" },
  running: { tone: "attention", label: "Running" },
  completed: { tone: "success", label: "Completed" },
  completed_with_errors: { tone: "warning", label: "Completed with errors" },
  failed: { tone: "critical", label: "Failed" },
  cancelled: { tone: undefined, label: "Cancelled" },
  rolled_back: { tone: "magic", label: "Rolled back" },
};

export function JobStatusBadge({ status }: { status: JobStatus }) {
  const cfg = JOB_TONES[status] ?? { tone: undefined, label: status };
  return <Badge tone={cfg.tone}>{cfg.label}</Badge>;
}

const CAMPAIGN_TONES: Record<CampaignStatus, { tone: React.ComponentProps<typeof Badge>["tone"]; label: string }> = {
  scheduled: { tone: "info", label: "Scheduled" },
  active: { tone: "success", label: "Active" },
  reverting: { tone: "attention", label: "Reverting" },
  ended: { tone: undefined, label: "Ended" },
  cancelled: { tone: undefined, label: "Cancelled" },
  error: { tone: "critical", label: "Error" },
};

export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  const cfg = CAMPAIGN_TONES[status] ?? { tone: undefined, label: status };
  return <Badge tone={cfg.tone}>{cfg.label}</Badge>;
}

export const JOB_TYPE_LABELS: Record<string, string> = {
  price_update: "Price update",
  tag_update: "Tag update",
  campaign_apply: "Campaign — apply sale",
  campaign_revert: "Campaign — revert sale",
  rollback: "Rollback",
  csv_import: "CSV import",
  export_products: "Product export",
  export_report: "Job report export",
};

export function money(v: string | null | undefined): string {
  return v === null || v === undefined || v === "" ? "—" : v;
}

/**
 * Download an authenticated file: link clicks can't carry the session token,
 * so fetch (App Bridge adds the Authorization header) → blob → anchor click.
 */
export async function downloadFile(fileId: number, filename: string): Promise<void> {
  const res = await fetch(`/api/files/${fileId}/download`);
  if (!res.ok) {
    window.shopify?.toast.show("Download failed", { isError: true });
    return;
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
