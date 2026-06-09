/**
 * Campaigns were folded into the unified price-change wizard ("Create a sale"
 * method + optional auto-revert). Redirect to the wizard.
 */

import { redirect } from "react-router";

export function loader() {
  return redirect("/app/price-update?method=sale");
}

export default function CampaignsRedirect() {
  return null;
}
