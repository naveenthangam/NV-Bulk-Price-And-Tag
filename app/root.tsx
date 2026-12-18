import {
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  isRouteErrorResponse,
  useLoaderData,
  useRouteError,
} from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import uiStyles from "./styles/ui.css?url";
import appStyles from "./styles/app.css?url";

export function links() {
  return [
    { rel: "preconnect", href: "https://fonts.googleapis.com" },
    { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" as const },
    {
      rel: "stylesheet",
      href: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap",
    },
    { rel: "stylesheet", href: uiStyles },
    { rel: "stylesheet", href: appStyles },
  ];
}

export async function loader({ context }: LoaderFunctionArgs) {
  return { apiKey: context.cloudflare.env.SHOPIFY_API_KEY };
}

export default function App() {
  const { apiKey } = useLoaderData<typeof loader>();

  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <meta name="shopify-api-key" content={apiKey} />
        {/* App Bridge must be the first script in <head>. It also patches
            same-origin fetch() to attach the session token automatically. */}
        <script src="https://cdn.shopify.com/shopifycloud/app-bridge.js" />
        <Meta />
        <Links />
      </head>
      <body>
        <Outlet />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText} — ${typeof error.data === "string" ? error.data : ""}`
    : error instanceof Error
      ? error.message
      : "Unknown error";

  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <title>Something went wrong</title>
        <Meta />
        <Links />
      </head>
      <body style={{ fontFamily: "system-ui", padding: "2rem" }}>
        <h1>Something went wrong</h1>
        <p>{message}</p>
        <Scripts />
      </body>
    </html>
  );
}
