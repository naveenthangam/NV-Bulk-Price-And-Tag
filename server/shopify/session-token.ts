/**
 * Shopify session token (JWT) verification.
 *
 * Embedded apps authenticate every request with a short-lived JWT minted by
 * App Bridge, signed HS256 with the app's API secret. We verify it manually
 * with Web Crypto — no library needed.
 *
 * https://shopify.dev/docs/apps/build/authentication-authorization/session-tokens
 */

import { safeEqual } from "./hmac";

export interface SessionTokenPayload {
  iss: string; // https://{shop}/admin
  dest: string; // https://{shop}
  aud: string; // app API key
  sub: string; // user id
  exp: number;
  nbf: number;
  iat: number;
  jti: string;
  sid: string;
}

export class SessionTokenError extends Error {}

const encoder = new TextEncoder();
const CLOCK_SKEW_S = 10;

export async function verifySessionToken(
  token: string,
  apiKey: string,
  apiSecret: string,
): Promise<SessionTokenPayload> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new SessionTokenError("Malformed token");
  const [headerB64, payloadB64, signatureB64] = parts;

  const header = parseJsonSegment(headerB64);
  if (header.alg !== "HS256") throw new SessionTokenError("Unexpected JWT algorithm");

  // Verify signature over `header.payload`
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(apiSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${headerB64}.${payloadB64}`),
  );
  const expected = base64UrlEncode(new Uint8Array(sig));
  if (!safeEqual(expected, signatureB64)) throw new SessionTokenError("Invalid signature");

  const payload = parseJsonSegment(payloadB64) as unknown as SessionTokenPayload;

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || now > payload.exp + CLOCK_SKEW_S)
    throw new SessionTokenError("Token expired");
  if (typeof payload.nbf === "number" && now < payload.nbf - CLOCK_SKEW_S)
    throw new SessionTokenError("Token not yet valid");
  if (payload.aud !== apiKey) throw new SessionTokenError("Token audience mismatch");

  const shop = shopFromPayload(payload);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/.test(shop))
    throw new SessionTokenError("Invalid shop in token");
  if (!payload.iss?.startsWith(payload.dest))
    throw new SessionTokenError("Token issuer mismatch");

  return payload;
}

export function shopFromPayload(payload: SessionTokenPayload): string {
  try {
    return new URL(payload.dest).hostname;
  } catch {
    throw new SessionTokenError("Invalid dest claim");
  }
}

function parseJsonSegment(segment: string): Record<string, unknown> {
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlDecode(segment)));
  } catch {
    throw new SessionTokenError("Malformed token segment");
  }
}

function base64UrlDecode(input: string): Uint8Array {
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
