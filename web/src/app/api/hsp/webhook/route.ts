import { NextResponse } from "next/server";
import { hspConfig, verifyHspWebhookSignature } from "@/lib/hsp";

/**
 * POST /api/hsp/webhook — HSP payment notifications (payment-included /
 * payment-safe / payment-finalized / payment-failed).
 *
 * Verifies the gateway's HMAC signature (X-Signature: t=…,v1=…, key =
 * app_secret, ±300s, constant-time compare) over the RAW body, then acks
 * 200 {"code":0} within the gateway's 10s budget. Handling is idempotent
 * per request_id (the gateway retries up to 6×). Events are kept in a
 * bounded in-memory ring (ids + status + tx hash only) so GET can show the
 * latest callbacks for the demo; the API query remains the ground truth.
 *
 * While onboarding is incomplete (no app_secret) signatures cannot be
 * verified, so POST answers 503 pending — the gateway only calls this URL
 * after it is set in the merchant console, which itself needs onboarding.
 */
export const runtime = "nodejs";

interface WebhookEvent {
  requestId: string;
  cartMandateId?: string;
  paymentRequestId?: string;
  status: string;
  txSignature?: string;
  receivedAt: string;
}

const MAX_EVENTS = 50;
const events: WebhookEvent[] = [];
const seenRequestIds = new Set<string>();

export async function POST(req: Request) {
  const cfg = hspConfig();
  if (!cfg.appSecret) {
    return NextResponse.json(
      { status: "pending", message: "HSP QA onboarding pending — webhook verification unavailable until HSP_APP_SECRET is set" },
      { status: 503 },
    );
  }
  const rawBody = await req.text();
  const check = verifyHspWebhookSignature({
    signatureHeader: req.headers.get("x-signature"),
    rawBody,
    appSecret: cfg.appSecret,
  });
  if (!check.valid) {
    return NextResponse.json({ status: "rejected", reason: check.reason ?? "invalid signature" }, { status: 401 });
  }
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ status: "rejected", reason: "body is not JSON" }, { status: 400 });
  }
  const requestId = typeof payload.request_id === "string" ? payload.request_id : "";
  const status = typeof payload.status === "string" ? payload.status : "unknown";
  if (requestId && !seenRequestIds.has(requestId)) {
    seenRequestIds.add(requestId);
    if (seenRequestIds.size > 500) {
      // Bound memory: drop the oldest ids (Set preserves insertion order).
      const oldest = seenRequestIds.values().next().value;
      if (oldest) seenRequestIds.delete(oldest);
    }
    events.unshift({
      requestId,
      cartMandateId: typeof payload.cart_mandate_id === "string" ? payload.cart_mandate_id : undefined,
      paymentRequestId: typeof payload.payment_request_id === "string" ? payload.payment_request_id : undefined,
      status,
      txSignature: typeof payload.tx_signature === "string" ? payload.tx_signature : undefined,
      receivedAt: new Date().toISOString(),
    });
    if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
  }
  return NextResponse.json({ code: 0 });
}

export async function GET() {
  return NextResponse.json({
    description:
      "Latest verified HSP webhook events (in-memory, per serverless instance). Empty until the gateway delivers a callback. Ground truth: GET /api/hsp/payments.",
    events,
  });
}
