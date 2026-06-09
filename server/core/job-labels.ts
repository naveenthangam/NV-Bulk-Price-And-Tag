/**
 * Human label for the *option chosen* when a job was created — the wizard
 * method for price jobs (Sale / Bulk price rules / …), the operation for tag
 * jobs (Add tags / …), and the source for rollbacks. Shown under the job type
 * in the Jobs + Dashboard tables. Pure (no UI deps) so loaders can call it.
 */

import type { PriceMethod } from "../types";

const PRICE_METHOD_LABELS: Record<PriceMethod, string> = {
  sale: "Sale",
  rules: "Bulk price rules",
  individual: "Individual prices",
  csv: "CSV upload",
};

export function jobMethodLabel(type: string, payloadJson: string | null): string | null {
  if (!payloadJson) return null;
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(payloadJson) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (type === "price_update") {
    const method = p.method as PriceMethod | undefined;
    return method ? (PRICE_METHOD_LABELS[method] ?? null) : null;
  }

  if (type === "tag_update") {
    const op = (p.operation as { op?: string } | undefined)?.op;
    switch (op) {
      case "add":
        return "Add tags";
      case "remove":
        return "Remove tags";
      case "replace":
        return "Replace tag";
      case "clear":
        return "Clear tags";
      default:
        return null;
    }
  }

  if (type === "rollback") {
    const src = p.sourceJobId;
    return typeof src === "number" ? `Reverts #${src}` : null;
  }

  return null;
}
