import { NextResponse } from "next/server";
import { createHspQaOrder, hspMissingConfig, HspApiError, HspNotConfiguredError, type HspNetworkKey } from "@/lib/hsp";

/**
 * POST /api/hsp/orders — create an HSP QA checkout order (Cart Mandate →
 * hosted payment_url).
 *
 * While merchant onboarding is incomplete this returns HTTP 503 with an
 * explicit pending status — it never fabricates a payment_url. When the QA
 * credentials are configured it builds + signs the Cart Mandate
 * (hashkey-testnet USDC by default) and calls POST /merchant/orders on the
 * QA gateway. Creating an order moves no funds; the payer settles on the
 * hosted checkout. Amounts are capped (HSP_MAX_ORDER_USD, default 100).
 *
 * Body: { amountUsd: "0.50", payTo: "0x…", label?, orderId?, redirectUrl?,
 *         serviceFeeUsd?, network?: "hashkey-testnet"|"sepolia"|"base-sepolia" }
 */
export const runtime = "nodejs";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const NETWORKS: HspNetworkKey[] = ["hashkey-testnet", "sepolia", "base-sepolia"];

// Light per-IP rate limit (in-memory per serverless instance, like /api/relay).
const hits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(ip, list);
  return list.length > 10;
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (rateLimited(ip)) {
    return NextResponse.json({ error: "rate_limited", message: "Too many HSP order attempts; retry in a minute." }, { status: 429, headers: CORS });
  }
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "bad_json", message: "Request body must be JSON." }, { status: 400, headers: CORS });
  }
  const amountUsd = typeof body.amountUsd === "string" ? body.amountUsd : "";
  const payTo = typeof body.payTo === "string" ? body.payTo : "";
  if (!/^\d+(\.\d{1,6})?$/.test(amountUsd)) {
    return NextResponse.json({ error: "bad_amount", message: "amountUsd must be a decimal string like \"0.50\"." }, { status: 400, headers: CORS });
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) {
    return NextResponse.json({ error: "bad_payto", message: "payTo must be a 0x address." }, { status: 400, headers: CORS });
  }
  const network = typeof body.network === "string" && NETWORKS.includes(body.network as HspNetworkKey) ? (body.network as HspNetworkKey) : undefined;

  try {
    const { order, cartMandateId, cartHash } = await createHspQaOrder({
      amountUsd,
      payTo,
      label: typeof body.label === "string" ? body.label : undefined,
      orderId: typeof body.orderId === "string" ? body.orderId : undefined,
      redirectUrl: typeof body.redirectUrl === "string" ? body.redirectUrl : undefined,
      serviceFeeUsd: typeof body.serviceFeeUsd === "string" ? body.serviceFeeUsd : undefined,
      network,
    });
    return NextResponse.json(
      {
        status: "order_created",
        cartMandateId,
        cartHash,
        paymentRequestId: order.payment_request_id,
        paymentUrl: order.payment_url,
        multiPay: order.multi_pay,
        next: "Open paymentUrl and settle on the hosted checkout, then poll GET /api/hsp/payments?payment_request_id=<id> until payment-safe / payment-finalized.",
      },
      { headers: CORS },
    );
  } catch (err) {
    if (err instanceof HspNotConfiguredError) {
      return NextResponse.json(
        {
          status: "pending",
          configured: false,
          message: "HSP QA onboarding pending — no live HSP payment claimed",
          missing: hspMissingConfig(),
          detail: err.message,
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
      { status: "error", message: err instanceof Error ? err.message : "HSP order failed" },
      { status: 400, headers: CORS },
    );
  }
}
