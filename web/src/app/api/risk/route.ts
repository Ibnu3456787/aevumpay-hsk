import { NextResponse } from "next/server";
import { blocklist } from "@/lib/risk";

/** GET /api/risk — the screening rulebook (see src/lib/risk.ts for the code). */
export const runtime = "nodejs";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET() {
  return NextResponse.json(
    {
      description:
        "Counterparty risk screening for AevumPay payments. Decisions are computed only from AevumPayHSK contract events (disputes, refunds, settled volume, agent registry) plus an operator blocklist. block → settlement refused with HTTP 403 and no transaction sent; warn → settlement proceeds with reasons attached; allow → silent.",
      evaluate: "GET /api/risk/<address>?role=payer|merchant&amount=<raw 6-decimal units>&counterparty=<address>",
      enforcement: [
        "GET/POST /api/x402/invoice/<invoiceId> (x402 settlement)",
        "GET/POST /api/x402/call/<service> (pay-per-call settlement)",
      ],
      rules: {
        merchant: {
          block: [
            "Merchant is on the operator blocklist.",
            "Merchant lost ≥ 2 disputes (appeals against it + executed refund rulings).",
            "Merchant refund rate ≥ 50% over ≥ 4 settled invoices.",
          ],
          warn: [
            "Merchant lost exactly 1 dispute.",
            "Merchant has ≥ 1 dispute on record.",
            "Merchant voluntarily refunded ≥ 1 paid invoice.",
            "A refund ruling against the merchant is inside its 48h appeal window.",
          ],
        },
        payer: {
          block: [
            "Payer is on the operator blocklist.",
            "Payer lost ≥ 2 disputes (executed release rulings).",
          ],
          warn: [
            "Payer lost exactly 1 dispute.",
            "Payer opened ≥ 1 dispute.",
            "A release ruling against the payer is inside its 48h appeal window.",
            "Payer has no settled history and the amount exceeds 1.00 USDC.",
            "Amount exceeds 5× the payer's largest settled payment (≥ 3 settled).",
            "Payer is a registered agent that is revoked or expired.",
          ],
        },
      },
      blocklist: [...blocklist()],
      degradedMode:
        "If the chain index cannot be read, evaluation degrades to the static blocklist only (hard blocks still apply) and reports degraded: true.",
    },
    { headers: CORS },
  );
}
