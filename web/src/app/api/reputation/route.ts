import { NextResponse } from "next/server";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { reputationOverview } from "@/lib/reputation";

/**
 * GET /api/reputation — settlement-backed reputation overview: leaderboard
 * (merchants / payers / agents / judges), totals, and recent on-chain
 * activity. Everything is folded from AevumPayHSK contract events; see
 * src/lib/reputation.ts for the scoring formulas.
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

export async function GET(req: Request) {
  const url = new URL(req.url);
  const net = networkFor(url.searchParams.get("chainId"));
  if (!net) return NextResponse.json({ error: "This network isn't enabled in the app." }, { status: 400, headers: CORS });
  try {
    const out = await reputationOverview(net);
    return NextResponse.json(out, { headers: CORS });
  } catch {
    return NextResponse.json({ error: "Could not read chain state. Try again." }, { status: 502, headers: CORS });
  }
}
