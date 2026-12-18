-- Price-list (market / B2B / POS catalog) jobs: remember how each variant was
-- priced on the catalog before the change, so a rollback can put it back.
--   'FIXED'    → the catalog had its own fixed price (old_price) → restore it
--   'RELATIVE' → the catalog price was calculated from the base price → remove
--                our fixed price so it is calculated again
--   NULL       → base-price jobs and jobs created before this column existed
ALTER TABLE job_items ADD COLUMN price_origin TEXT;
