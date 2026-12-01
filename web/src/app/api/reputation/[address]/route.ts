import { NextResponse } from "next/server";
import { isAddress, type Address } from "viem";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { getReputation } from "@/lib/reputation";

/**
 * GET /api/reputation/<address> — settlement-backed reputation for one
 * counterparty: role scores (merchant / payer / agent / judge) computed only
 * from AevumPayHSK contract events, plus the raw stats behind them.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

function networkFor(chainId: string | null): Network | undefined {
  if (!chainId) return defaultNetwork;
  return networkByChainId(Number(chainId));
}

export async function GET(req: Request, ctx: { params: Promise<{ address: string }> }) {
  const { address: raw } = await ctx.params;
  if (!isAddress(raw)) {
    return NextResponse.json({ error: "address must be a 0x address (40 hex chars)." }, { status: 400, headers: CORS });
  }
  const url = new URL(req.url);
  const net = networkFor(url.searchParams.get("chainId"));
  if (!net) return NextResponse.json({ error: "This network isn't enabled in the app." }, { status: 400, headers: CORS });
  try {
    const out = await getReputation(net, raw as Address);
    return NextResponse.json(out, { headers: CORS });
  } catch {
    return NextResponse.json({ error: "Could not read chain state. Try again." }, { status: 502, headers: CORS });
  }
}
