/**
 * Minimal, throttle-aware GraphQL Admin API client.
 */

import type { ShopRecord } from "../types";

const DEFAULT_API_VERSION = "2025-10";
const MAX_RETRIES = 4;

export class ShopifyGraphQLError extends Error {
  constructor(
    message: string,
    public readonly graphQLErrors?: Array<{ message: string; extensions?: { code?: string } }>,
    public readonly httpStatus?: number,
  ) {
    super(message);
  }
}

interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
  extensions?: {
    cost?: {
      requestedQueryCost: number;
      throttleStatus: { currentlyAvailable: number; restoreRate: number };
    };
  };
}

export class AdminClient {
  constructor(
    private readonly shopDomain: string,
    private readonly accessToken: string,
    private readonly apiVersion: string = DEFAULT_API_VERSION,
  ) {}

  get shop(): string {
    return this.shopDomain;
  }

  async request<T = unknown>(query: string, variables?: Record<string, unknown>): Promise<T> {
    let attempt = 0;
    // Retry loop for HTTP 429 + GraphQL THROTTLED responses with a wait
    // derived from Shopify's reported cost-bucket restore rate.
    for (;;) {
      const res = await fetch(
        `https://${this.shopDomain}/admin/api/${this.apiVersion}/graphql.json`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Shopify-Access-Token": this.accessToken,
          },
          body: JSON.stringify({ query, variables: variables ?? {} }),
        },
      );

      if (res.status === 429) {
        if (attempt >= MAX_RETRIES)
          throw new ShopifyGraphQLError("Rate limited by Shopify (HTTP 429)", undefined, 429);
        const retryAfter = parseFloat(res.headers.get("Retry-After") ?? "2");
        await sleep(Math.min(retryAfter, 10) * 1000);
        attempt++;
        continue;
      }

      if (res.status === 401 || res.status === 403) {
        throw new ShopifyGraphQLError(
          `Shopify rejected the access token (HTTP ${res.status}) — the app may have been uninstalled.`,
          undefined,
          res.status,
        );
      }

      if (!res.ok) {
        throw new ShopifyGraphQLError(`Shopify HTTP ${res.status}`, undefined, res.status);
      }

      const body = (await res.json()) as GraphQLResponse<T>;

      if (body.errors?.length) {
        const throttled = body.errors.some((e) => e.extensions?.code === "THROTTLED");
        if (throttled && attempt < MAX_RETRIES) {
          const cost = body.extensions?.cost;
          // Wait until enough cost points restore, default 2s.
          let waitMs = 2000;
          if (cost) {
            const deficit = cost.requestedQueryCost - cost.throttleStatus.currentlyAvailable;
            waitMs = Math.max(1000, Math.ceil((deficit / cost.throttleStatus.restoreRate) * 1000));
          }
          await sleep(Math.min(waitMs, 10_000));
          attempt++;
          continue;
        }
        throw new ShopifyGraphQLError(
          body.errors.map((e) => e.message).join("; "),
          body.errors,
        );
      }

      if (!body.data) throw new ShopifyGraphQLError("Empty GraphQL response");
      return body.data;
    }
  }
}

export function adminClientForShop(shop: ShopRecord, env: Env): AdminClient {
  if (!shop.access_token) {
    throw new ShopifyGraphQLError(`No access token stored for ${shop.shop_domain}`);
  }
  return new AdminClient(
    shop.shop_domain,
    shop.access_token,
    env.SHOPIFY_API_VERSION || DEFAULT_API_VERSION,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
