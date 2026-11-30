// HSP webhook verification (docs/en/webhook.md).
//
// Callback header:  X-Signature: t=<unix_timestamp>,v1=<hmac_hex>
//   message   = timestamp + "." + raw_request_body
//   signature = hex(HMAC-SHA256(app_secret, message))
// Checks: header present, |now - t| <= 300s, HMAC matches (constant-time).
// Handlers must be idempotent per request_id (retries up to 6x).

import { createHmac } from "node:crypto";
import { safeEqualHex } from "./hmac.mjs";

/**
 * Verify an HSP webhook callback.
 * `opts`: { signatureHeader, rawBody (string), appSecret, now = Date.now()/1000 }.
 * Returns { valid: boolean, reason?: string, timestamp?: number }.
 */
export function verifyWebhookSignature({ signatureHeader, rawBody, appSecret, now }) {
  if (!signatureHeader) return { valid: false, reason: "missing X-Signature header" };
  let t = null;
  let v1 = null;
  for (const part of signatureHeader.split(",")) {
    const [k, v] = part.split("=");
    if (k === "t") t = Number(v);
    if (k === "v1") v1 = v;
  }
  if (!t || !v1) return { valid: false, reason: "malformed X-Signature header" };
  const ts = Math.floor(now ?? Date.now() / 1000);
  if (Math.abs(ts - t) > 300) return { valid: false, reason: "timestamp out of tolerance", timestamp: t };
  const msg = `${t}.${rawBody}`;
  const expected = createHmac("sha256", appSecret).update(msg, "utf8").digest("hex");
  if (!safeEqualHex(expected, v1)) return { valid: false, reason: "signature mismatch", timestamp: t };
  return { valid: true, timestamp: t };
}

/** Terminal payment statuses per the HSP state machine (cart-mandate.md). */
export const TERMINAL_STATUSES = new Set(["payment-finalized", "payment-failed"]);
