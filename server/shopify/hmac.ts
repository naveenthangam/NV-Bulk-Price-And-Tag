/**
 * HMAC helpers built on Web Crypto (no Node dependency — runs on Workers).
 */

const encoder = new TextEncoder();

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

export async function hmacBase64(secret: string, message: ArrayBuffer | string): Promise<string> {
  const key = await importHmacKey(secret);
  const data = typeof message === "string" ? encoder.encode(message) : new Uint8Array(message);
  const sig = await crypto.subtle.sign("HMAC", key, data);
  return bytesToBase64(new Uint8Array(sig));
}

/** Constant-time string comparison (prevents timing side channels). */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

/**
 * Validate the `hmac` query parameter Shopify attaches to OAuth redirects
 * and app-load URLs. The message is every query param except `hmac` and
 * `signature`, sorted by key and joined as `key=value` with `&`.
 */
export async function verifyOAuthHmac(params: URLSearchParams, secret: string): Promise<boolean> {
  const provided = params.get("hmac");
  if (!provided) return false;
  const message = [...params.entries()]
    .filter(([k]) => k !== "hmac" && k !== "signature")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const digest = await hmacHex(secret, message);
  return safeEqual(digest, provided);
}

/**
 * Validate a webhook delivery: X-Shopify-Hmac-Sha256 is the base64 HMAC of
 * the *raw* request body.
 */
export async function verifyWebhookHmac(
  rawBody: ArrayBuffer,
  headerValue: string | null,
  secret: string,
): Promise<boolean> {
  if (!headerValue) return false;
  const digest = await hmacBase64(secret, rawBody);
  return safeEqual(digest, headerValue);
}

/**
 * Sign/verify small state payloads we put in URLs we control (e.g. the
 * billing return URL), so the handler can trust the parameters.
 */
export async function signParams(secret: string, params: Record<string, string>): Promise<string> {
  const message = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return hmacHex(secret, message);
}

export async function verifySignedParams(
  secret: string,
  params: Record<string, string>,
  signature: string | null,
): Promise<boolean> {
  if (!signature) return false;
  const expected = await signParams(secret, params);
  return safeEqual(expected, signature);
}

// ── encoding ────────────────────────────────────────────────────────────────

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
