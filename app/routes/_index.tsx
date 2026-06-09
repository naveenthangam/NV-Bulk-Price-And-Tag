/**
 * Public landing page (non-embedded). Embedded loads that hit "/" with shop
 * params are forwarded into /app.
 *
 * Per Shopify App Store requirement 2.3.1, the app must NOT ask merchants to
 * manually type their myshopify.com URL to install. Installs start from the
 * Shopify App Store / admin, which passes the shop into the OAuth flow; the
 * worker's /auth/login still reads `?shop=` when Shopify provides it.
 */

import { redirect } from "react-router";
import type { LoaderFunctionArgs } from "react-router";

export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  if (url.searchParams.get("shop") && url.searchParams.get("embedded")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }
  return null;
}

export default function Index() {
  return (
    <main
      style={{
        fontFamily: "system-ui, sans-serif",
        maxWidth: 480,
        margin: "10vh auto",
        padding: "0 1rem",
      }}
    >
      <h1 style={{ fontSize: "1.5rem" }}>Bulk Price &amp; Tag Scheduler</h1>
      <p style={{ color: "#555" }}>
        Bulk update prices, schedule sales with automatic revert, and manage product tags — right
        from your Shopify admin.
      </p>
      <p
        style={{
          color: "#202223",
          background: "#f1f8f5",
          border: "1px solid #cde2d8",
          borderRadius: 8,
          padding: "12px 16px",
          marginTop: "1.25rem",
        }}
      >
        Install this app from the{" "}
        <a href="https://apps.shopify.com" target="_blank" rel="noopener noreferrer">
          Shopify App Store
        </a>
        , then open it from your Shopify admin — it loads automatically.
      </p>
      <ul style={{ color: "#555", lineHeight: 1.8, marginTop: "2rem" }}>
        <li>Increase/decrease prices by % or fixed amount, with .99/.95 rounding</li>
        <li>Preview every change before it runs</li>
        <li>Scheduled sale campaigns that revert automatically</li>
        <li>Bulk add, remove and replace product tags</li>
        <li>CSV import/export and one-click rollback</li>
      </ul>
    </main>
  );
}
