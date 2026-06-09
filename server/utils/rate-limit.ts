/**
 * Lightweight per-isolate rate limiter for expensive actions (job creation,
 * preview builds, CSV uploads). This is a best-effort guard: Workers isolates
 * are not shared globally, so a determined client could exceed it across
 * colos — Shopify's own API throttling is the hard backstop. For a global
 * limit, swap this for Durable Objects or the Workers Rate Limiting binding.
 */

interface Bucket {
  count: number;
  windowStart: number;
}

const buckets = new Map<string, Bucket>();
const WINDOW_MS = 60_000;

export function checkRateLimit(key: string, maxPerMinute: number): void {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || now - bucket.windowStart > WINDOW_MS) {
    buckets.set(key, { count: 1, windowStart: now });
    return;
  }
  bucket.count += 1;
  if (bucket.count > maxPerMinute) {
    throw new Response("Too many requests — please wait a moment and try again.", {
      status: 429,
      headers: { "Retry-After": "30" },
    });
  }
  // Opportunistic cleanup so the map never grows unbounded.
  if (buckets.size > 5000) {
    for (const [k, b] of buckets) if (now - b.windowStart > WINDOW_MS) buckets.delete(k);
  }
}
