/** GET /api/collections — collection list for the selector. */

import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "~/shopify.server";
import { GET_COLLECTIONS } from "@server/shopify/queries";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const { admin } = await authenticate(request, context);

  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);

  const data = await admin.request<{
    collections: {
      nodes: Array<{
        id: string;
        title: string;
        handle: string;
        productsCount: { count: number } | null;
      }>;
    };
  }>(GET_COLLECTIONS, {
    first: 100,
    query: q ? `title:*${q.replace(/"/g, '\\"')}*` : null,
  });

  return Response.json({
    collections: data.collections.nodes.map((c) => ({
      id: c.id,
      title: c.title,
      productCount: c.productsCount?.count ?? 0,
    })),
  });
}
