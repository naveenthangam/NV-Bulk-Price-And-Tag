/** GET /api/files/:fileId/download — stream a shop-owned file from R2. */

import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "~/shopify.server";
import { getFileForShop } from "@server/db/files";

export async function loader({ request, context, params }: LoaderFunctionArgs) {
  const { env, shop } = await authenticate(request, context);

  const fileId = parseInt(params.fileId ?? "", 10);
  if (!Number.isInteger(fileId)) throw new Response("Invalid file id", { status: 400 });

  // Ownership enforced in the query — a shop can only fetch its own files.
  const file = await getFileForShop(env.DB, shop.id, fileId);
  if (!file) throw new Response("File not found", { status: 404 });

  const object = await env.FILES.get(file.r2_key);
  if (!object) throw new Response("File content missing", { status: 404 });

  return new Response(object.body, {
    headers: {
      "Content-Type": object.httpMetadata?.contentType ?? "text/csv",
      "Content-Disposition": `attachment; filename="${file.filename.replace(/"/g, "")}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
