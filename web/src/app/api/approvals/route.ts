import { NextResponse } from "next/server";
import { approvalSoftLimit, listApprovals, publicApproval } from "@/lib/approvals";

/**
 * GET /api/approvals — approval queue (payments above the soft limit held
 * for owner approval). Lists public views only; stored payment payloads are
 * never exposed.
 */
export const runtime = "nodejs";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET() {
  return NextResponse.json(
    { softLimitRaw: approvalSoftLimit().toString(), approvals: listApprovals().map(publicApproval) },
    { headers: CORS },
  );
}
