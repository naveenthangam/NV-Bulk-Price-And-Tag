-- Shopify no longer accepts non-expiring offline access tokens.
-- We now request expiring tokens (expiring=1): a 1-hour access token plus a
-- ~90-day refresh token. Store the refresh token and the access-token expiry so
-- both request handlers and the queue consumer can refresh before calls.

ALTER TABLE shops ADD COLUMN refresh_token TEXT;
ALTER TABLE shops ADD COLUMN access_token_expires_at INTEGER;
