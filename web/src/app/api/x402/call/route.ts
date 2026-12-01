import { NextResponse } from "next/server";
import { serviceCatalog } from "@/lib/services";

/** GET /api/x402/call — pay-per-call service catalog (see src/lib/services.ts). */
export const runtime = "nodejs";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-PAYMENT",
  "Access-Control-Expose-Headers": "X-PAYMENT-RESPONSE",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET() {
  return NextResponse.json(
    {
      description:
        "Pay-per-call x402 services. GET a service endpoint to receive HTTP 402 + payment requirements (a fresh escrow invoice on the primary instance); sign the EIP-3009 ReceiveWithAuthorization and retry with X-PAYMENT + ?invoiceId=… to settle into escrow and receive the result. The payer confirms delivery to release the escrow and may dispute until then. Counterparty risk screening applies: blocked payments return 403 with no transaction sent.",
      services: serviceCatalog(),
      exampleClient: "web/scripts/x402-call.mjs",
    },
    { headers: CORS },
  );
}
