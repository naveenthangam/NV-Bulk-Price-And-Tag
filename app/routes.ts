import { index, route, type RouteConfig } from "@react-router/dev/routes";

export default [
  // Public landing / login (non-embedded entry).
  index("routes/_index.tsx"),

  // Embedded app (authenticated layout).
  route("app", "routes/app.tsx", [
    index("routes/app._index.tsx"),
    route("price-update", "routes/app.price-update.tsx"),
    route("price-individual", "routes/app.price-individual.tsx"),
    route("price-preview/:jobId", "routes/app.price-preview.$jobId.tsx"),
    route("tag-update", "routes/app.tag-update.tsx"),
    route("campaigns", "routes/app.campaigns._index.tsx"),
    route("campaigns/new", "routes/app.campaigns.new.tsx"),
    route("jobs", "routes/app.jobs._index.tsx"),
    route("jobs/:jobId", "routes/app.jobs.$jobId.tsx"),
    route("settings", "routes/app.settings.tsx"),
  ]),

  // Authenticated JSON/file resource routes (App Bridge attaches the token).
  route("api/collections", "routes/api.collections.ts"),
  route("api/files/:fileId/download", "routes/api.files.download.ts"),
] satisfies RouteConfig;
