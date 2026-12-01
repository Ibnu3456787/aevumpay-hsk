import { NextResponse } from "next/server";
import { createPublicClient, http, isHex, type Hex } from "viem";
import { checkApproverSignature, getApproval, publicApproval } from "@/lib/approvals";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { instanceByKey, locateInvoice, paymentResponseHeader, settleX402Payment } from "@/lib/x402";

/**
 * POST /api/approvals/<id>/approve — { signature } EIP-191 by the approver
 * (agent owner when the payer is a registered agent, else the payer) →
 * settles the held payment.
 * POST /api/approvals/<id>/reject  — { signature } → rejected, no tx sent.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Expose-Headers": "X-PAYMENT-RESPONSE",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

function networkFor(chainId: string | null): Network | undefined {
  if (!chainId) return defaultNetwork;
  return networkByChainId(Number(chainId));
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await ctx.params;
  if (action !== "approve" && action !== "reject") {
    return NextResponse.json({ error: "Use /approve or /reject." }, { status: 404, headers: CORS });
  }
  const approval = getApproval(id);
  if (!approval) return NextResponse.json({ error: "Approval not found (it may have expired on another instance)." }, { status: 404, headers: CORS });
  if (approval.status === "expired") {
    return NextResponse.json({ error: "This approval expired. The payer must sign a fresh payment.", approval: publicApproval(approval) }, { status: 410, headers: CORS });
  }
  if (approval.status !== "pending") {
    return NextResponse.json({ error: `Approval already ${approval.status}.`, approval: publicApproval(approval) }, { status: 409, headers: CORS });
  }

  let signature: unknown;
  try {
    signature = (await req.json())?.signature;
  } catch {
    return NextResponse.json({ error: "Body must be JSON: { signature }." }, { status: 400, headers: CORS });
  }
  if (typeof signature !== "string" || !isHex(signature)) {
    return NextResponse.json({ error: "signature must be a hex EIP-191 signature." }, { status: 400, headers: CORS });
  }
  if (!(await checkApproverSignature(approval, signature as Hex))) {
    return NextResponse.json(
      { error: `Signature does not verify for the approver ${approval.approver} (${approval.approverKind}). Sign the approval message exactly.` },
      { status: 403, headers: CORS },
    );
  }

  if (action === "reject") {
    approval.status = "rejected";
    return NextResponse.json(
      { rejected: true, note: "Payment rejected by the approver. No transaction was sent; the invoice remains Open.", approval: publicApproval(approval) },
      { headers: CORS },
    );
  }

  const url = new URL(req.url);
  const net = networkFor(url.searchParams.get("chainId"));
  if (!net) return NextResponse.json({ error: "This network isn't enabled in the app." }, { status: 400, headers: CORS });
  const client = createPublicClient({ chain: net.chain, transport: http() });
  const state = await locateInvoice(client, approval.invoiceId, instanceByKey(approval.instance, net), net);
  if (!state) return NextResponse.json({ error: "Invoice no longer locatable." }, { status: 404, headers: CORS });
  const result = await settleX402Payment({ net, state, invoiceId: approval.invoiceId, payment: approval.payment });
  if (!result.ok) {
    approval.status = "failed";
    return NextResponse.json({ error: result.error, approval: publicApproval(approval) }, { status: result.status, headers: CORS });
  }
  approval.status = "approved-settled";
  approval.settlementTx = result.transaction;
  return NextResponse.json(
    {
      approved: true,
      success: true,
      transaction: result.transaction,
      network: "hsk-testnet",
      payer: result.payer,
      invoiceId: approval.invoiceId,
      statusAfter: result.statusAfter,
      approval: publicApproval(approval),
    },
    { headers: { ...CORS, "X-PAYMENT-RESPONSE": paymentResponseHeader(result) } },
  );
}
