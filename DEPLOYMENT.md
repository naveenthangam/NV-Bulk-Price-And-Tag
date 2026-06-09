# Deployment guide

## 0. Prerequisites

- Cloudflare account on the **Workers Paid** plan (required for Queues).
- `wrangler login` completed.
- Shopify app created in the Partner Dashboard (see README §1).

## 1. Provision Cloudflare resources (one time)

```bash
npm install

# D1
npm run d1:create
# → copy the printed database_id into wrangler.toml [[d1_databases]]

# Queues (work queue + dead-letter queue)
npm run queues:create

# R2 bucket for CSV files
npm run r2:create
```

## 2. Configure

`wrangler.toml`:

- `database_id` — from step 1.
- `SHOPIFY_APP_URL` — your final URL, e.g.
  `https://bulk-price-tag-scheduler.<account>.workers.dev` or a custom domain.
- `SHOPIFY_SCOPES` — keep `read_products,write_products`.
- `BILLING_TEST` — `"true"` until the app is approved; then `"false"`.

Secrets (never in wrangler.toml):

```bash
wrangler secret put SHOPIFY_API_KEY      # Client ID
wrangler secret put SHOPIFY_API_SECRET   # Client secret
```

## 3. Migrate the database

```bash
npm run db:migrate:remote
```

## 4. Deploy

```bash
npm run deploy        # = react-router build && wrangler deploy
```

Verify in the Cloudflare dashboard that the Worker has:

- D1 binding `DB`, queue producer + consumer for `bpts-jobs`, R2 binding `FILES`,
- the cron trigger `* * * * *`,
- both secrets present.

## 5. Point Shopify at the deployment

Partner Dashboard → your app → Configuration:

- **App URL**: `https://<worker-url>/`
- **Allowed redirection URL(s)**: `https://<worker-url>/auth/callback`
- **Compliance webhooks**: `https://<worker-url>/webhooks` for all three GDPR topics.
- Embedded app: **enabled**.

(Or update `shopify.app.toml` and run `shopify app deploy` if you manage config via CLI.)

## 6. Install & smoke test

1. Install on a development store: `https://<worker-url>/auth/login?shop=<dev-store>.myshopify.com`.
2. Run a small price update (run-now) and confirm it completes in **Job history**.
3. Check `wrangler tail` while it runs to watch the queue consumer.

## 7. Going live

- Set `BILLING_TEST = "false"` in wrangler.toml and redeploy.
- Submit the app for review (App Store listing, GDPR endpoints already in place).
- Consider:
  - **Custom domain** for stable URLs (Workers → Triggers → Custom Domains).
  - **Observability**: `[observability]` is enabled; add `wrangler tail` / Logpush as needed.
  - **D1 backups**: D1 Time Travel provides point-in-time recovery (30 days).

## Operational notes

| Concern | Where to look |
| --- | --- |
| Stuck jobs | `jobs` table status `queued`/`running`; check DLQ `bpts-jobs-dlq` for poisoned batches |
| Failed schedule | `schedules.status = 'error'` + `error_message` |
| Rate limits | GraphQL client retries THROTTLED/429 with cost-aware backoff (max 4 retries) |
| Uninstall cleanup | `app/uninstalled` webhook cancels pending work; `shop/redact` purges all data + R2 files |
| Quota resets | Usage rows are keyed by `YYYY-MM` (UTC); a new month starts a fresh row automatically |

## Rollback of a bad deploy

```bash
wrangler deployments list
wrangler rollback [deployment-id]
```

D1 migrations are forward-only; write a new migration to undo schema changes.
