/// <reference types="@cloudflare/workers-types" />
import type React from "react";
import type { QueueMessage } from "./server/types";

declare global {
  /**
   * Worker bindings + environment variables.
   * Secrets (SHOPIFY_API_KEY / SHOPIFY_API_SECRET) are set with
   * `wrangler secret put` in production and `.dev.vars` locally.
   */
  interface Env {
    DB: D1Database;
    JOB_QUEUE: Queue<QueueMessage>;
    FILES: R2Bucket;
    SHOPIFY_API_KEY: string;
    SHOPIFY_API_SECRET: string;
    SHOPIFY_APP_URL: string;
    SHOPIFY_SCOPES: string;
    SHOPIFY_API_VERSION?: string;
    BILLING_TEST?: string;
  }

  /** A product returned by the App Bridge resource picker. */
  interface PickedProduct {
    id: string;
    title: string;
    handle?: string;
    status?: string;
    images?: Array<{ originalSrc?: string; url?: string; altText?: string | null }>;
    variants?: Array<{ id: string; title?: string }>;
  }

  interface Window {
    // Injected by the App Bridge CDN script.
    shopify?: {
      idToken: () => Promise<string>;
      toast: { show: (msg: string, opts?: { isError?: boolean }) => void };
      /** Native product/variant/collection picker modal. */
      resourcePicker: (options: {
        type: "product" | "variant" | "collection";
        multiple?: boolean | number;
        action?: "select" | "add";
        selectionIds?: Array<{ id: string; variants?: Array<{ id: string }> }>;
        query?: string;
      }) => Promise<PickedProduct[] | undefined>;
      /** Incremental access-scope grant (App Bridge). */
      scopes?: {
        query: () => Promise<{ granted: string[]; required: string[]; optional: string[] }>;
        request: (
          scopes: string[],
        ) => Promise<{ result: "granted-all" | "declined"; detail?: unknown }>;
      };
    };
  }
}

// App Bridge web components used in JSX (React 19 reads these from React.JSX).
declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "ui-nav-menu": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
      "ui-title-bar": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        title?: string;
      };
    }
  }
}

declare module "react-router" {
  interface AppLoadContext {
    cloudflare: {
      env: Env;
      ctx: ExecutionContext;
    };
  }
}

export {};
