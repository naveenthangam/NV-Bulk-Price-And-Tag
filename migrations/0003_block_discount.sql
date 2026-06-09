-- Phase F: discount-code blocking.
-- Stores the GID of the shop's single automatic "discount code blocker" app
-- discount (created lazily the first time a blocking job goes active). The
-- per-job set of blocked product GIDs lives in that discount's
-- `$app:bpts/blocked_map` metafield, which the Shopify Function reads.
ALTER TABLE shops ADD COLUMN block_discount_id TEXT;
