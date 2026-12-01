import { NextResponse } from "next/server";
import { isAddress, type Address } from "viem";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { riskReport } from "@/lib/risk";
import { serviceMerchant } from "@/lib/services";

/**
 * Counterparty risk screening API.
 *
 *   GET /api/risk/<address>?role=payer|merchant&amount=<raw>&counterparty=<address>
 *     → allow/warn/block decision + reasons + the on-chain stats behind it.
 *   GET /api/risk
 *     → the rulebook (deterministic rules, documented in src/lib/risk.ts).
 *
 * The same evaluation gates settlement in /api/x402/invoice/<id> and
 * /api/x402/call/<service>: block → HTTP 403, no transaction sent.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: CORS });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

function networkFor(chainId: string | null): Network | undefined {
  if (!chainId) return defaultNetwork;
  return networkByChainId(Number(chainId));
}

export async function GET(req: Request, ctx: { params: Promise<{ address: string }> }) {
  const { address: raw } = await ctx.params;
  if (!isAddress(raw)) return json({ error: "address must be a 0x address (40 hex chars)." }, 400);
  const address = raw as Address;
  const url = new URL(req.url);
  const net = networkFor(url.searchParams.get("chainId"));
  if (!net) return json({ error: "This network isn't enabled in the app." }, 400);

  const role = (url.searchParams.get("role") ?? "payer").toLowerCase();
  if (role !== "payer" && role !== "merchant") return json({ error: "role must be payer or merchant." }, 400);
  const instanceRaw = (url.searchParams.get("instance") ?? "primary").toLowerCase();
  if (instanceRaw !== "primary" && instanceRaw !== "mock" && instanceRaw !== "bridged") {
    return json({ error: "instance must be primary, mock, or bridged." }, 400);
  }
  const instance = instanceRaw as "primary" | "mock" | "bridged";
  const amountRaw = url.searchParams.get("amount") ?? "100000";
  if (!/^\d{1,78}$/.test(amountRaw)) return json({ error: "amount must be raw 6-decimal USDC units (integer string)." }, 400);
  const amount = BigInt(amountRaw);
  const counterpartyRaw = url.searchParams.get("counterparty");
  const fallback = serviceMerchant()?.address;
  const counterparty = counterpartyRaw && isAddress(counterpartyRaw) ? (counterpartyRaw as Address) : fallback;
  if (!counterparty) return json({ error: "counterparty is required (no service merchant configured)." }, 400);

  const payer = role === "payer" ? address : counterparty;
  const merchant = role === "merchant" ? address : counterparty;
  const report = await riskReport({ net, payer, merchant, amount, instance });
  return json({ role, ...report }, 200);
}
