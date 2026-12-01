import { NextResponse } from "next/server";
import { createPublicClient, http, isHex, type Hex } from "viem";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import {
  instanceByKey,
  locateInvoice,
  parsePaymentHeader,
  paymentRequirements,
  paymentResponseHeader,
  settleX402Payment,
  verifyX402Payment,
  STATUS_LABELS,
  X402_NETWORK,
  X402_VERSION,
  x402ClientIp,
  x402Limited,
  x402Limits,
  type InvoiceState,
} from "@/lib/x402";
import { evaluatePaymentRisk, merchantRiskPreview } from "@/lib/risk";
import { approvalMessage, approvalSoftLimit, createApproval } from "@/lib/approvals";

/**
 * x402 agent payments for one AevumPay invoice.
 *
 *   GET  /api/x402/invoice/<invoiceId>                 → 402 + payment requirements
 *   GET  /api/x402/invoice/<invoiceId>  (X-PAYMENT)    → 200 + settlement receipt
 *   POST /api/x402/invoice/<invoiceId>  (X-PAYMENT)    → same as GET with the header
 *
 * Query params: `instance=mock|primary|bridged` pins one deployment (default: discover
 * which instance holds the invoice), `chainId=133` selects the network like /api/relay.
 *
 * An invoice that is already Paid/Disputed/Released/Refunded answers 200 with its status
 * (the x402 "resource unlocked" state); Cancelled/Expired answer 410. See src/lib/x402.ts
 * for the settlement rails and the two documented differences from vanilla x402 exact-EVM.
 *
 * Counterparty risk screening (src/lib/risk.ts) gates settlement: the 402 body carries a
 * merchant-risk preview so the agent can see who it is paying before signing, and a blocked
 * payer/merchant pair is refused with 403 — no transaction is sent. Warn-level pairs settle
 * with the reasons attached to the response.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-PAYMENT",
  "Access-Control-Expose-Headers": "X-PAYMENT-RESPONSE",
};

function json(body: unknown, status: number, extraHeaders: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { ...CORS, ...extraHeaders } });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

function networkFor(chainId: string | null): Network | undefined {
  if (!chainId) return defaultNetwork;
  return networkByChainId(Number(chainId));
}

function statusBody(state: InvoiceState, invoiceId: Hex) {
  return {
    invoiceId,
    instance: state.instance.key,
    contract: state.instance.address,
    asset: state.token,
    amount: state.amount.toString(),
    status: state.status,
    statusLabel: STATUS_LABELS[state.status] ?? `status ${state.status}`,
    paid: state.status === 1 || state.status === 2 || state.status === 3,
  };
}

async function handle(req: Request, params: Promise<{ invoiceId: string }>) {
  if (x402Limited(`x402-ip:${x402ClientIp(req)}`, x402Limits.perIp)) {
    return json({ error: "Too many requests. Wait a minute." }, 429);
  }
  const { invoiceId: rawId } = await params;
  if (!(isHex(rawId) && rawId.length === 66)) {
    return json({ error: "invoiceId must be a 32-byte hex id (0x + 64 hex chars)." }, 400);
  }
  const invoiceId = rawId as Hex;
  const url = new URL(req.url);
  const net = networkFor(url.searchParams.get("chainId"));
  if (!net) return json({ error: "This network isn't enabled in the app." }, 400);
  const requestedInstance = instanceByKey(url.searchParams.get("instance"), net);
  if (url.searchParams.get("instance") && !requestedInstance) {
    return json({ error: "Unknown instance. Use instance=mock, instance=primary, or instance=bridged." }, 400);
  }

  const client = createPublicClient({ chain: net.chain, transport: http() });
  let state: InvoiceState | undefined;
  try {
    state = await locateInvoice(client, invoiceId, requestedInstance, net);
  } catch {
    return json({ error: "Could not read the invoice from chain. Try again." }, 502);
  }
  if (!state) {
    return json(
      {
        error: requestedInstance
          ? `No invoice with this id exists on the ${requestedInstance.key} instance.`
          : "No invoice with this id exists on any AevumPay instance on this network.",
      },
      404,
    );
  }

  // Already settled (or beyond): the resource is unlocked; report state instead of demanding payment.
  if (state.status === 1 || state.status === 2 || state.status === 3 || state.status === 4) {
    return json({ ...statusBody(state, invoiceId), network: X402_NETWORK }, 200);
  }
  if (state.status === 5 || state.status === 6) {
    return json({ ...statusBody(state, invoiceId), error: `This invoice is ${STATUS_LABELS[state.status]} and can no longer be paid.` }, 410);
  }

  const resource = `${url.origin}/api/x402/invoice/${invoiceId}?instance=${state.instance.key}`;
  const requirements = paymentRequirements(state, invoiceId, resource, net.chain.id);
  const merchantRisk = await merchantRiskPreview(net, state.creator, state.instance.key);
  const paymentRequired = (error: string, extra: Record<string, unknown> = {}) =>
    json({ x402Version: X402_VERSION, error, accepts: [requirements], merchantRisk, ...extra }, 402);

  const header = req.headers.get("x-payment");
  if (!header) {
    return paymentRequired(
      state.eip3009
        ? "X-PAYMENT header is required"
        : "This invoice's asset does not implement EIP-3009, so x402 settlement is unavailable for it. Pay via the standard (approve + pay) flow instead.",
    );
  }

  const parsed = parsePaymentHeader(header);
  if ("error" in parsed) return paymentRequired(parsed.error);
  const payer = parsed.payment.authorization.from;
  if (x402Limited(`x402-payer:${payer.toLowerCase()}`, x402Limits.perPayer)) {
    return json({ error: "Too many payments from this address. Wait a minute." }, 429);
  }

  // Counterparty risk screening before any settlement attempt (src/lib/risk.ts).
  const risk = await evaluatePaymentRisk({ net, payer, merchant: state.creator, amount: state.amount, instance: state.instance.key });
  if (risk.decision === "block") {
    return json(
      {
        x402Version: X402_VERSION,
        error: `Payment blocked by counterparty risk screening: ${risk.reasons.join(" ")}`,
        risk,
        accepts: [requirements],
      },
      403,
    );
  }

  // Approval queue: payments above the soft limit pause for owner approval.
  if (state.amount > approvalSoftLimit()) {
    const verified = await verifyX402Payment({ net, state, invoiceId, payment: parsed.payment });
    if (!verified.ok) {
      if (verified.status === 422) return paymentRequired(verified.error, { risk });
      return json({ x402Version: X402_VERSION, error: verified.error, risk, accepts: [requirements] }, verified.status);
    }
    const approval = await createApproval({
      net,
      invoiceId,
      instance: state.instance.key,
      payer,
      merchant: state.creator,
      amount: state.amount,
      payment: parsed.payment,
      resource: url.toString(),
    });
    return json(
      {
        approvalRequired: true,
        approvalId: approval.id,
        approveUrl: `/api/approvals/${approval.id}`,
        approver: approval.approver,
        approverKind: approval.approverKind,
        expiresAt: new Date(approval.expiresAt).toISOString(),
        message: approvalMessage(approval),
        note: "Payment verified and held for owner approval. Nothing was settled yet; the invoice remains Open. Approve with an EIP-191 signature over `message` POSTed to `${approveUrl}/approve`.",
        risk,
        accepts: [requirements],
      },
      202,
    );
  }

  const result = await settleX402Payment({ net, state, invoiceId, payment: parsed.payment });
  if (!result.ok) {
    // Verification failures re-issue the 402 with fresh requirements, per x402 convention;
    // conflicts and server-side blocks keep their own status.
    if (result.status === 422) return paymentRequired(result.error, { risk });
    return json({ x402Version: X402_VERSION, error: result.error, risk, accepts: [requirements] }, result.status);
  }
  return json(
    {
      success: true,
      transaction: result.transaction,
      network: X402_NETWORK,
      payer: result.payer,
      invoiceId,
      instance: state.instance.key,
      amount: state.amount.toString(),
      asset: state.token,
      status: result.statusAfter,
      statusLabel: STATUS_LABELS[result.statusAfter] ?? `status ${result.statusAfter}`,
      risk,
    },
    200,
    { "X-PAYMENT-RESPONSE": paymentResponseHeader(result) },
  );
}

export async function GET(req: Request, ctx: { params: Promise<{ invoiceId: string }> }) {
  return handle(req, ctx.params);
}

export async function POST(req: Request, ctx: { params: Promise<{ invoiceId: string }> }) {
  return handle(req, ctx.params);
}
