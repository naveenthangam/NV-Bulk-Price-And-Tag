/**
 * "Set prices individually" was folded into the unified price-change wizard.
 * Keep this path as a redirect so old links/bookmarks land on the right place.
 */

import { redirect } from "react-router";

export function loader() {
  return redirect("/app/price-update?method=individual");
}

export default function PriceIndividualRedirect() {
  return null;
}
