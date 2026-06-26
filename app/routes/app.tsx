/**
 * Authenticated embedded-app layout: Polaris provider + App Bridge nav menu.
 */

import type React from "react";
import {
  Link,
  Outlet,
  redirect,
  useLoaderData,
  useRouteError,
  isRouteErrorResponse,
} from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { AppProvider } from "@shopify/polaris";
import enTranslations from "@shopify/polaris/locales/en.json";
import { authenticate } from "~/shopify.server";
import { SupportWidget } from "~/components/SupportWidget";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const { shop, isPro } = await authenticate(request, context);

  // Onboarding gate: until the merchant has chosen a plan, every screen is
  // redirected to Plans. (The Plans route itself is exempt to avoid a loop.)
  if (!shop.onboarded) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/app/settings")) {
      // Carry the Shopify context (shop/host/embedded/id_token) through the
      // redirect. A bare `/app/settings` drops them and App Bridge boots with
      // "missing required configuration fields: shop" → blank iframe. Reusing
      // the live id_token also lets Plans authenticate without a token bounce.
      throw redirect(`/app/settings${url.search}`);
    }
  }

  return {
    shopDomain: shop.shop_domain,
    plan: shop.plan,
    isPro,
    timezone: shop.timezone,
  };
}

// Polaris link → React Router link so navigation stays client-side.
function AppLink({
  url,
  children,
  external,
  ...rest
}: {
  url: string;
  children?: React.ReactNode;
  external?: boolean;
  [key: string]: unknown;
}) {
  if (external || /^https?:\/\//.test(url)) {
    return (
      <a href={url} target="_blank" rel="noopener noreferrer" {...rest}>
        {children}
      </a>
    );
  }
  return (
    <Link to={url} {...rest}>
      {children}
    </Link>
  );
}

export default function AppLayout() {
  useLoaderData<typeof loader>();

  return (
    <AppProvider i18n={enTranslations} linkComponent={AppLink as never}>
      {/* App Bridge renders these links in the Shopify admin sidebar. */}
      <ui-nav-menu>
        <a href="/app" rel="home">
          Dashboard
        </a>
        <a href="/app/jobs">Jobs</a>
        <a href="/app/settings">Plans</a>
      </ui-nav-menu>
      <Outlet />
      <SupportWidget />
    </AppProvider>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  let title = "Something went wrong";
  let detail = "Please try again.";

  if (isRouteErrorResponse(error)) {
    title = `Error ${error.status}`;
    detail = typeof error.data === "string" && error.data ? error.data : error.statusText;
  } else if (error instanceof Error) {
    detail = error.message;
  }

  return (
    <div style={{ fontFamily: "system-ui", padding: "2rem", maxWidth: 600, margin: "0 auto" }}>
      <h2>{title}</h2>
      <p>{detail}</p>
      <p>
        <a href="/app">Back to dashboard</a>
      </p>
    </div>
  );
}
