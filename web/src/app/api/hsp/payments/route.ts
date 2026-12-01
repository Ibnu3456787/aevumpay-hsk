import { NextResponse } from "next/server";
import { HSPClient, hspMissingConfig, HspApiError, HspNotConfiguredError } from "@/lib/hsp";

/**
 * GET /api/hsp/payments — poll an HSP QA payment's state.
 *
 * Exactly one filter: ?payment_request_id=<id> | ?cart_mandate_id=<id> |
 * ?flow_id=<id>. Returns the gateway's payment record (status walks
 * payment-required → … → payment-safe → payment-finalized; `tx_signature`
 * appears once the settlement tx is on-chain). While onboarding is
 * incomplete: HTTP 503 pending status, no fabricated records.
 */
export const runtime = "nodejs";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const paymentRequestId = url.searchParams.get("payment_request_id") ?? undefined;
  const cartMandateId = url.searchParams.get("cart_mandate_id") ?? undefined;
  const flowId = url.searchParams.get("flow_id") ?? undefined;
  const filters = [paymentRequestId, cartMandateId, flowId].filter(Boolean);
  if (filters.length !== 1) {
    return NextResponse.json(
      { error: "bad_filter", message: "Provide exactly one of payment_request_id, cart_mandate_id, flow_id." },
      { status: 400, headers: CORS },
    );
  }
  try {
    const client = new HSPClient();
    const record = await client.queryPayments({ paymentRequestId, cartMandateId, flowId });
    return NextResponse.json({ status: "ok", payment: record }, { headers: CORS });
  } catch (err) {
    if (err instanceof HspNotConfiguredError) {
      return NextResponse.json(
        {
          status: "pending",
          configured: false,
          message: "HSP QA onboarding pending — no live HSP payment claimed",
          missing: hspMissingConfig(),
        },
        { status: 503, headers: CORS },
      );
    }
    if (err instanceof HspApiError) {
      return NextResponse.json(
        { status: "hsp_error", code: err.code, message: err.message },
        { status: err.httpStatus >= 400 && err.httpStatus < 600 ? err.httpStatus : 502, headers: CORS },
      );
    }
    return NextResponse.json(
      { status: "error", message: err instanceof Error ? err.message : "HSP payment query failed" },
      { status: 502, headers: CORS },
    );
  }
}
