/**
 * "Create a scheduled sale" was folded into the unified price-change wizard.
 * Redirect to the wizard's "Create a sale" method.
 */

import { redirect } from "react-router";

export function loader() {
  return redirect("/app/price-update?method=sale");
}

export default function CampaignNewRedirect() {
  return null;
}
