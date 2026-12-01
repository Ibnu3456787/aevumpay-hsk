import { NextResponse } from "next/server";
import { isHex, type Hex } from "viem";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { buildEvidenceBundle } from "@/lib/evidence";
import type { InstanceKey } from "@/lib/x402";

/**
 * GET /api/evidence/<invoiceId>?instance=primary|mock|bridged
 * Per-invoice JSON audit bundle (invoice, event timeline with block
 * timestamps, solvency snapshot, reputation/risk snapshots, cast
 * verification commands, SHA-256 checksum). Verify it at /verify or with
 * web/scripts/verify-bundle.mjs — both re-read the chain independently.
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

export async function GET(req: Request, ctx: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await ctx.params;
  if (!isHex(invoiceId) || invoiceId.length !== 66) {
    return NextResponse.json({ error: "invoiceId must be a bytes32 hex string (0x + 64 hex chars)." }, { status: 400, headers: CORS });
  }
  const url = new URL(req.url);
  const net = networkFor(url.searchParams.get("chainId"));
  if (!net) return NextResponse.json({ error: "This network isn't enabled in the app." }, { status: 400, headers: CORS });
  const instanceParam = url.searchParams.get("instance");
  const instance = (["primary", "mock", "bridged"] as const).find((k) => k === instanceParam) as InstanceKey | undefined;
  try {
    const bundle = await buildEvidenceBundle(net, invoiceId as Hex, instance);
    if (!bundle) {
      return NextResponse.json({ error: "Invoice not found in the chain index." }, { status: 404, headers: CORS });
    }
    return NextResponse.json(bundle, { headers: CORS });
  } catch {
    return NextResponse.json({ error: "Could not build the evidence bundle. Try again." }, { status: 502, headers: CORS });
  }
}
