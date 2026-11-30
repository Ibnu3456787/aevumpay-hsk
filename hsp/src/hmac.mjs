// HMAC-SHA256 request signing for the HSP Merchant API (docs/en/authentication.md).
//
//   message   = "{METHOD}\n{PATH}\n{QUERY}\n{bodyHash}\n{timestamp}\n{nonce}"
//   signature = hex(HMAC-SHA256(app_secret, message))
//   bodyHash  = hex(SHA256(canonicalJSON(requestBody))) — or "" for a body-less GET.
//
// Headers sent on every /api/v1/merchant/* call:
//   X-App-Key, X-Signature, X-Timestamp, X-Nonce.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { canonicalStringify } from "./canonicalJson.mjs";
import { sha256Hex } from "./jwt.mjs";

/** 12–32 hex chars nonce (docs: UUID or 12–32 hex chars). */
export function newNonce() {
  return randomBytes(16).toString("hex");
}

export function bodyHash(body) {
  if (body === undefined || body === null) return "";
  return sha256Hex(canonicalStringify(body));
}

/**
 * Build the HMAC signature + headers for one request.
 * `opts`: { method, path, query = "", body, appKey, appSecret,
 *           timestamp = now(), nonce = newNonce() }.
 * Returns { headers, message, signature }.
 */
export function signRequest(opts) {
  const {
    method,
    path,
    query = "",
    body,
    appKey,
    appSecret,
    timestamp = Math.floor(Date.now() / 1000),
    nonce = newNonce(),
  } = opts;
  if (!appKey || !appSecret) {
    throw new Error("HSP: appKey and appSecret are required (merchant onboarding not complete)");
  }
  const hash = bodyHash(body);
  const message = `${method.toUpperCase()}\n${path}\n${query}\n${hash}\n${timestamp}\n${nonce}`;
  const signature = createHmac("sha256", appSecret).update(message, "utf8").digest("hex");
  return {
    headers: {
      "Content-Type": "application/json",
      "X-App-Key": appKey,
      "X-Signature": signature,
      "X-Timestamp": String(timestamp),
      "X-Nonce": nonce,
    },
    message,
    signature,
  };
}

/** Constant-time hex comparison (for webhook v1 values). */
export function safeEqualHex(a, b) {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
