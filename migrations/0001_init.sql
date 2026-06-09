-- Migration 0001: initial schema
-- All timestamps are unix epoch milliseconds (INTEGER) written by the app.

CREATE TABLE shops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_domain TEXT NOT NULL UNIQUE,
  access_token TEXT,                       -- offline Admin API token; NULL after uninstall
  scope TEXT,
  plan TEXT NOT NULL DEFAULT 'free',       -- 'free' | 'pro'
  billing_status TEXT NOT NULL DEFAULT 'none', -- 'none' | 'pending' | 'active' | 'cancelled'
  billing_subscription_id TEXT,            -- AppSubscription GID
  timezone TEXT NOT NULL DEFAULT 'UTC',    -- IANA tz used as default for scheduling
  installed_at INTEGER,
  uninstalled_at INTEGER
);

-- Short-lived server-side state (OAuth nonces). Cleaned up by the cron tick.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  shop_id INTEGER REFERENCES shops(id),
  session_data TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  campaign_id INTEGER,                     -- set for campaign_apply / campaign_revert
  type TEXT NOT NULL,                      -- price_update | tag_update | campaign_apply | campaign_revert | rollback | csv_import | export_products | export_report
  status TEXT NOT NULL,                    -- preview | scheduled | queued | running | completed | completed_with_errors | failed | cancelled | rolled_back
  source TEXT NOT NULL DEFAULT 'manual',   -- manual | schedule | campaign | csv | rollback
  total_items INTEGER NOT NULL DEFAULT 0,
  processed_items INTEGER NOT NULL DEFAULT 0,
  failed_items INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT,                       -- rule/filter/operation snapshot (JSON)
  error_message TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER
);
CREATE INDEX idx_jobs_shop_created ON jobs (shop_id, created_at DESC);
CREATE INDEX idx_jobs_shop_status ON jobs (shop_id, status);
CREATE INDEX idx_jobs_campaign ON jobs (campaign_id);

CREATE TABLE job_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  product_id TEXT NOT NULL,                -- Product GID
  product_title TEXT,
  variant_id TEXT,                         -- Variant GID; NULL for product-level (tag) items
  variant_title TEXT,
  sku TEXT,
  old_price TEXT,                          -- decimal strings, exactly as Shopify returns them
  new_price TEXT,
  old_compare_at_price TEXT,
  new_compare_at_price TEXT,               -- NULL = compare-at will be cleared
  old_tags_json TEXT,                      -- JSON array snapshot (tag items)
  new_tags_json TEXT,                      -- JSON array target  (tag items)
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | completed | failed | skipped
  warning TEXT,                            -- non-blocking validation warning shown in preview
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_job_items_job ON job_items (job_id, status);
CREATE INDEX idx_job_items_job_id_pk ON job_items (job_id, id);

CREATE TABLE schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  job_id INTEGER REFERENCES jobs(id),      -- for type 'job_run'
  campaign_id INTEGER,                     -- for campaign_start / campaign_end
  type TEXT NOT NULL,                      -- job_run | campaign_start | campaign_end
  run_at INTEGER NOT NULL,                 -- UTC epoch ms
  timezone TEXT NOT NULL DEFAULT 'UTC',    -- tz the merchant picked (for display)
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | processing | done | error | cancelled
  payload_json TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_schedules_due ON schedules (status, run_at);
CREATE INDEX idx_schedules_shop ON schedules (shop_id, status);

CREATE TABLE campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled', -- scheduled | active | reverting | ended | cancelled | error
  start_at INTEGER NOT NULL,               -- UTC epoch ms
  end_at INTEGER,                          -- NULL when no auto-revert
  discount_type TEXT NOT NULL,             -- percent | fixed
  discount_value REAL NOT NULL,
  rounding TEXT NOT NULL DEFAULT 'none',   -- none | end_99 | end_95 | nearest_10 | nearest_100
  auto_revert INTEGER NOT NULL DEFAULT 1,
  show_compare_at INTEGER NOT NULL DEFAULT 1, -- set compare-at to original price during sale
  sale_tag TEXT,                           -- optional tag added at start, removed at end
  timezone TEXT NOT NULL DEFAULT 'UTC',
  product_filter_json TEXT NOT NULL,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_campaigns_shop ON campaigns (shop_id, status);

CREATE TABLE usage_limits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  month TEXT NOT NULL,                     -- 'YYYY-MM' (UTC)
  updates_used INTEGER NOT NULL DEFAULT 0,
  updates_limit INTEGER NOT NULL,
  UNIQUE (shop_id, month)
);

CREATE TABLE files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  job_id INTEGER REFERENCES jobs(id),
  r2_key TEXT NOT NULL,
  file_type TEXT NOT NULL,                 -- product_export | job_report | csv_import
  filename TEXT NOT NULL,
  size INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_files_shop ON files (shop_id, created_at DESC);
