# Testing checklist

Run against a **development store** with `BILLING_TEST=true`. Create a handful of products
first (mix of statuses, vendors, multi-variant products, some with compare-at prices).

## 1. Install & auth

- [ ] `https://<app>/auth/login?shop=<store>.myshopify.com` → consent screen → lands in the
      embedded app (Dashboard).
- [ ] Tampering with the `hmac` param on `/auth/callback` → 401.
- [ ] Replaying an old `state` → 401 (state expired/unknown).
- [ ] Re-installing after uninstall works (token refreshed, `uninstalled_at` cleared).
- [ ] App loads inside the Shopify admin iframe; left nav (Dashboard, Price update, …) renders.
- [ ] Direct browser hit on `/app` without a token → bounce page → reloads authenticated.
- [ ] D1 `shops` row has the access token; the token never appears in any HTML/JSON response.

## 2. Bulk price update

- [ ] All-products + 10% decrease → preview shows correct old → new for every variant.
- [ ] Rounding: `.99`, `.95`, nearest 10, nearest 100 produce expected values.
- [ ] 100% (or more) percent decrease is rejected at validation.
- [ ] Fixed decrease larger than price → items shown as skipped (⊘) in preview, not sent.
- [ ] Compare-at set lower than price → warning banner in preview; applying works after confirm.
- [ ] "Clear compare-at" removes compare-at in Shopify.
- [ ] "Set to current price (show as sale)" + decrease → storefront shows sale pricing.
- [ ] Cancel from preview → job cancelled, nothing changed in Shopify.
- [ ] Confirm → job runs via the queue; progress bar updates live; final status `completed`.
- [ ] Verify actual prices in Shopify admin match the preview.

## 3. Product selection

- [ ] Manual search: search, tick products, chips appear, only those update.
- [ ] Collection filter targets exactly the collection members.
- [ ] Vendor / product type / tag filters target the right subsets.
- [ ] Status filter: draft-only update leaves active products untouched.
- [ ] Title-contains narrows any of the above.

## 4. Scheduling (Pro)

- [ ] On Free: "Schedule for later" is disabled; forcing `runMode=schedule` via devtools → 403.
- [ ] On Pro: schedule a price update 2–3 minutes out; job shows status `Scheduled` with run
      time + timezone.
- [ ] Cron promotes it on time; items are built from prices *at run time*; job completes.
- [ ] Timezone math: schedule 09:00 `America/New_York` → `schedules.run_at` is 13:00/14:00 UTC
      depending on DST.
- [ ] Cancel a scheduled job before run time → it never runs.

## 5. Campaigns & auto-revert (Pro)

- [ ] Create a campaign (20% off, start +2 min, end +5 min, auto-revert, sale tag `on-sale`,
      show compare-at).
- [ ] At start: prices drop, compare-at = original price, `on-sale` tag added, campaign `Active`.
- [ ] Edit one product's price manually mid-sale (note: revert restores the snapshot).
- [ ] At end: prices restored **exactly** to snapshot values, compare-at restored, `on-sale`
      tag removed, campaign `Ended`.
- [ ] "End & revert now" on an active campaign reverts immediately.
- [ ] Cancel a scheduled (not yet started) campaign → start never fires.
- [ ] Campaign page shows apply/revert job links with progress.

## 6. Tag updates

- [ ] Add tags to a vendor's products → tags appear; products already carrying them are skipped.
- [ ] Remove tags; replace tag A→B; "clear selected tags".
- [ ] Tag preview shows old → new tag lists before confirm.
- [ ] Concurrent-edit safety: add an unrelated tag manually between preview and confirm — the
      unrelated tag survives (diff-based add/remove, not overwrite).

## 7. Jobs, retry, rollback

- [ ] Job history lists jobs with type/status/progress/source/dates; status filter works.
- [ ] Job detail shows items (failures first), timestamps, error messages.
- [ ] Force a failure (e.g. delete a product after preview, then confirm) → item fails with a
      readable error; job ends `completed_with_errors`.
- [ ] Retry failed items re-queues only failures.
- [ ] Rollback (Pro) on a completed price job → preview shows reversed old/new → confirm →
      original prices restored; source job marked `Rolled back`.
- [ ] Rollback of a tag job restores the previous tag set.
- [ ] Free plan: rollback button gated; direct POST → 403.

## 8. CSV (Pro)

- [ ] Export product prices → job completes → file downloads, opens in Excel/Sheets, values match.
- [ ] Import by SKU and by variant_id; bad rows (unknown SKU, negative price) appear as skipped
      with reasons; valid rows go through preview → confirm → applied.
- [ ] `compare_at_price = clear` removes compare-at.
- [ ] Job report export contains every item with statuses/errors.
- [ ] Downloading another shop's file id → 404.

## 9. Billing & quota

- [ ] Upgrade → Shopify confirmation page (test charge) → approve → returns to Settings, plan
      = Pro, limit 100,000.
- [ ] Decline the charge → plan stays Free.
- [ ] Cancel subscription → back to Free, limit 100.
- [ ] Free quota: with usage near 100, a job that would exceed it is blocked with a clear
      message at confirm time.
- [ ] Usage counter increments by exactly the number of successfully updated items.

## 10. Webhooks & GDPR

- [ ] Uninstall the app → `shops.access_token` NULL, pending schedules/jobs/campaigns cancelled.
- [ ] Webhook with a bad HMAC → 401 (test with curl).
- [ ] `shop/redact` (Partner Dashboard test delivery) → all shop rows + R2 files deleted.
- [ ] `customers/data_request` / `customers/redact` → 200.

## 11. Security spot checks

- [ ] All `/app` and `/api` routes return 401 without a valid session token.
- [ ] Session token signed with a wrong secret → 401.
- [ ] Job/file ids from another shop → 404 (ownership enforced in queries).
- [ ] `/billing/confirm` with a forged `sig` → 401.
- [ ] Hammering a form action (>10/min) → 429.
- [ ] CSP header on app pages contains `frame-ancestors` with the shop + admin.shopify.com.

## 12. Load sanity

- [ ] 500+ variant update completes via multiple queue batches; progress increments smoothly;
      no Shopify throttle failures (client backs off automatically).
- [ ] Two jobs running concurrently don't interleave incorrectly (items are per-job).
