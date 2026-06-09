import type { EntryContext } from "react-router";
import { ServerRouter } from "react-router";
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";

export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
) {
  let status = responseStatusCode;
  const userAgent = request.headers.get("user-agent");

  const body = await renderToReadableStream(
    <ServerRouter context={routerContext} url={request.url} />,
    {
      onError(error: unknown) {
        status = 500;
        console.error(error);
      },
    },
  );

  if (userAgent && isbot(userAgent)) {
    await body.allReady;
  }

  responseHeaders.set("Content-Type", "text/html");

  // Embedded apps must be frameable by the shop's admin only. When the shop
  // is known from the URL, lock the CSP to it; otherwise fall back to the
  // myshopify wildcard. Never set X-Frame-Options.
  const url = new URL(request.url);
  const shop = url.searchParams.get("shop");
  const frameAncestors =
    shop && /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/.test(shop)
      ? `https://${shop} https://admin.shopify.com`
      : "https://*.myshopify.com https://admin.shopify.com";
  responseHeaders.set("Content-Security-Policy", `frame-ancestors ${frameAncestors};`);

  return new Response(body, { headers: responseHeaders, status });
}
