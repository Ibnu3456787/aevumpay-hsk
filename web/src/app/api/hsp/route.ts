import { NextResponse } from "next/server";
import { hspStatus } from "@/lib/hsp";

/**
 * GET /api/hsp — HSP (HashKey Smart Payment) readiness status.
 *
 * Honest by construction: reports which onboarding steps are done/blocked and
 * whether the QA credentials are configured (booleans + missing env names
 * only, never values). `liveHspPaymentClaimed` is always false until a real
 * QA payment settles through this adapter and its tx is verified on-chain.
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

export async function GET() {
  return NextResponse.json(hspStatus(), { headers: CORS });
}
