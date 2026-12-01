import { NextResponse } from "next/server";
import { getApproval, publicApproval } from "@/lib/approvals";

/** GET /api/approvals/<id> — public view of one held payment. */
export const runtime = "nodejs";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const approval = getApproval(id);
  if (!approval) return NextResponse.json({ error: "Approval not found (it may have expired on another instance)." }, { status: 404, headers: CORS });
  return NextResponse.json(publicApproval(approval), { headers: CORS });
}
