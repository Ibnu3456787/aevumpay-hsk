import { NextResponse } from "next/server";
import { createPublicClient, http, isHex, type Address, type Hex } from "viem";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { aevumPayAbi } from "@/lib/aevumPayAbi";
import { eip3009Abi } from "@/lib/hsk";
import { explain } from "@/lib/errors";
import {
  instanceByKey,
  parsePaymentHeader,
  paymentRequirements,
  paymentResponseHeader,
  readInvoiceState,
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
import { createServiceInvoice, isServiceMemo, serviceById, serviceCatalog, type ServiceDef } from "@/lib/services";
import { evaluatePaymentRisk, merchantRiskPreview } from "@/lib/risk";
import { approvalMessage, approvalSoftLimit, createApproval } from "@/lib/approvals";

/**
 * Pay-per-call x402 services — metering with escrow + dispute protection.
 *
 *   GET /api/x402/call/<service>                          → creates an invoice, 402 + requirements
 *   GET /api/x402/call/<service>?invoiceId=<id>           → 402 + requirements (fresh)
 *   GET /api/x402/call/<service>?invoiceId=<id>  X-PAYMENT → risk screen → settle to escrow → 200 + result
 *   GET /api/x402/call/<service>?invoiceId=<id>  X-PAYMENT (already paid) → 200 + result (idempotent)
 *
 * Unlike a plain 402 gate, payment lands in AevumPay escrow: the payer
 * confirms delivery to release it (the example client does this
 * automatically) and may dispute in between. Settlement is refused with 403
 * when counterparty risk screening blocks the payer or the merchant — no
 * transaction is sent. See src/lib/services.ts and src/lib/risk.ts.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-PAYMENT",
  "Access-Control-Expose-Headers": "X-PAYMENT-RESPONSE",
};
const CREATE_PER_IP_PER_MINUTE = 5;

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

interface ServiceInvoice {
  state: InvoiceState;
  memo: string;
  payer: Address;
}

async function readServiceInvoice(
  net: Network,
  invoiceId: Hex,
): Promise<ServiceInvoice | undefined> {
  const instance = instanceByKey("primary", net);
  if (!instance) return undefined;
  const client = createPublicClient({ chain: net.chain, transport: http() });
  const state = await readInvoiceState(client, instance, invoiceId);
  if (!state) return undefined;
  const invoice = await client.readContract({
    address: instance.address,
    abi: aevumPayAbi,
    functionName: "invoiceOf",
    args: [invoiceId],
  });
  return { state, memo: invoice.memo, payer: invoice.payer };
}

async function deliverResult(args: {
  net: Network;
  service: ServiceDef;
  invoiceId: Hex;
  payer: Address;
  params: URLSearchParams;
  settlement: { transaction: Hex; statusAfter: number } | null;
  risk: unknown;
}) {
  const client = createPublicClient({ chain: args.net.chain, transport: http() });
  const result = await args.service.run({ net: args.net, client, params: args.params, payer: args.payer });
  const body: Record<string, unknown> = {
    success: true,
    service: args.service.id,
    invoiceId: args.invoiceId,
    instance: "primary",
    result,
    escrow: {
      status: args.settlement ? (STATUS_LABELS[args.settlement.statusAfter] ?? "Paid") : "Paid",
      note: "Payment is escrowed in the AevumPay contract. The payer confirms delivery (confirmDelivery) to release it to the merchant, and may dispute until then.",
    },
    risk: args.risk,
  };
  const headers: Record<string, string> = {};
  if (args.settlement) {
    body.settlement = {
      transaction: args.settlement.transaction,
      network: X402_NETWORK,
      payer: args.payer,
      amount: args.service.priceRaw.toString(),
    };
    headers["X-PAYMENT-RESPONSE"] = paymentResponseHeader({ transaction: args.settlement.transaction, payer: args.payer });
  }
  return json(body, 200, headers);
}

async function handle(req: Request, params: Promise<{ service: string }>) {
  if (x402Limited(`x402-ip:${x402ClientIp(req)}`, x402Limits.perIp)) {
    return json({ error: "Too many requests. Wait a minute." }, 429);
  }
  const { service: rawService } = await params;
  const service = serviceById(rawService);
  if (!service) {
    return json({ error: `Unknown service "${rawService}".`, services: serviceCatalog() }, 404);
  }
  const url = new URL(req.url);
  const net = networkFor(url.searchParams.get("chainId"));
  if (!net) return json({ error: "This network isn't enabled in the app." }, 400);

  const header = req.headers.get("x-payment");
  let invoiceId = url.searchParams.get("invoiceId") as Hex | null;
  let createdTx: Hex | undefined;

  // Step 1: no invoice yet → create one and answer 402.
  if (!invoiceId) {
    if (x402Limited(`x402-call-create:${x402ClientIp(req)}`, CREATE_PER_IP_PER_MINUTE)) {
      return json({ error: "Too many service calls. Wait a minute." }, 429);
    }
    try {
      const created = await createServiceInvoice({ net, service });
      invoiceId = created.invoiceId;
      createdTx = created.transaction;
    } catch (e) {
      return json({ error: `Could not create the service invoice: ${explain(e)}` }, 502);
    }
  }
  if (!(isHex(invoiceId) && invoiceId.length === 66)) {
    return json({ error: "invoiceId must be a 32-byte hex id (0x + 64 hex chars)." }, 400);
  }

  let svc: ServiceInvoice | undefined;
  try {
    svc = await readServiceInvoice(net, invoiceId);
  } catch {
    return json({ error: "Could not read the invoice from chain. Try again." }, 502);
  }
  if (!svc) return json({ error: "No invoice with this id exists on the primary instance." }, 404);
  if (!isServiceMemo(svc.memo, service.id)) {
    return json({ error: "This invoice is not a pay-per-call invoice for this service." }, 400);
  }
  const { state } = svc;
  if (state.amount !== service.priceRaw) {
    return json({ error: "Service invoice amount does not match the catalog price." }, 409);
  }

  const resource = `${url.origin}/api/x402/call/${service.id}?invoiceId=${invoiceId}`;
  const requirements = paymentRequirements(state, invoiceId, resource, net.chain.id);
  const merchantRisk = await merchantRiskPreview(net, state.creator);
  const paymentRequired = (error: string, extra: Record<string, unknown> = {}) =>
    json(
      {
        x402Version: X402_VERSION,
        error,
        accepts: [requirements],
        service: { id: service.id, name: service.name, description: service.description, price: service.priceRaw.toString(), params: service.params },
        invoiceId,
        ...(createdTx ? { invoiceTx: createdTx } : {}),
        payUrl: resource,
        merchantRisk,
        ...extra,
      },
      402,
    );

  // Already paid: re-deliver the result only to the payer presenting their payment proof.
  if (state.status === 1 || state.status === 3) {
    if (!header) {
      return json(
        {
          paid: true,
          invoiceId,
          status: state.status,
          statusLabel: STATUS_LABELS[state.status],
          hint: "This call is already paid. Present your X-PAYMENT header to fetch the result.",
        },
        200,
      );
    }
    const parsed = parsePaymentHeader(header);
    if ("error" in parsed) return paymentRequired(parsed.error);
    const auth = parsed.payment.authorization;
    const client = createPublicClient({ chain: net.chain, transport: http() });
    let proofOk = false;
    try {
      const used = await client.readContract({
        address: state.token,
        abi: eip3009Abi,
        functionName: "authorizationState",
        args: [auth.from, auth.nonce],
      });
      proofOk =
        used &&
        auth.from.toLowerCase() === svc.payer.toLowerCase() &&
        auth.nonce.toLowerCase() === state.nonce.toLowerCase() &&
        auth.value === state.amount;
    } catch {
      proofOk = false;
    }
    if (!proofOk) return paymentRequired("Payment proof does not match this invoice's payer.");
    const risk = await evaluatePaymentRisk({ net, payer: auth.from, merchant: state.creator, amount: state.amount });
    return deliverResult({ net, service, invoiceId, payer: auth.from, params: url.searchParams, settlement: null, risk });
  }
  if (state.status === 2) {
    return json({ error: "This call is under dispute; the result is withheld until the dispute resolves.", invoiceId, status: 2, statusLabel: "Disputed" }, 409);
  }
  if (state.status === 4) {
    return json({ error: "This call was refunded; the result is no longer available.", invoiceId, status: 4, statusLabel: "Refunded" }, 410);
  }
  if (state.status === 5 || state.status === 6) {
    return json({ error: `This call invoice is ${STATUS_LABELS[state.status]} and can no longer be paid. Start a new call.`, invoiceId }, 410);
  }

  // Open: demand payment.
  if (!header) return paymentRequired("X-PAYMENT header is required");
  const parsed = parsePaymentHeader(header);
  if ("error" in parsed) return paymentRequired(parsed.error);
  const payer = parsed.payment.authorization.from;
  if (x402Limited(`x402-payer:${payer.toLowerCase()}`, x402Limits.perPayer)) {
    return json({ error: "Too many payments from this address. Wait a minute." }, 429);
  }

  // Counterparty risk screening before any settlement attempt.
  const risk = await evaluatePaymentRisk({ net, payer, merchant: state.creator, amount: state.amount });
  if (risk.decision === "block") {
    return json(
      {
        x402Version: X402_VERSION,
        error: `Payment blocked by counterparty risk screening: ${risk.reasons.join(" ")}`,
        risk,
        accepts: [requirements],
        invoiceId,
      },
      403,
    );
  }

  // Approval queue: payments above the soft limit pause for owner approval
  // (service prices are below the default limit; the hook keeps the rail
  // uniform if prices or the limit change).
  if (state.amount > approvalSoftLimit()) {
    const verified = await verifyX402Payment({ net, state, invoiceId, payment: parsed.payment });
    if (!verified.ok) {
      if (verified.status === 422) return paymentRequired(verified.error, { risk });
      return json({ x402Version: X402_VERSION, error: verified.error, risk, accepts: [requirements], invoiceId }, verified.status);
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
        note: "Payment verified and held for owner approval. After approval settles, re-request this call with the same X-PAYMENT header to receive the result.",
        risk,
        accepts: [requirements],
        invoiceId,
      },
      202,
    );
  }

  const result = await settleX402Payment({ net, state, invoiceId, payment: parsed.payment });
  if (!result.ok) {
    if (result.status === 422) return paymentRequired(result.error, { risk });
    return json({ x402Version: X402_VERSION, error: result.error, risk, accepts: [requirements], invoiceId }, result.status);
  }
  return deliverResult({
    net,
    service,
    invoiceId,
    payer: result.payer,
    params: url.searchParams,
    settlement: { transaction: result.transaction, statusAfter: result.statusAfter },
    risk,
  });
}

export async function GET(req: Request, ctx: { params: Promise<{ service: string }> }) {
  return handle(req, ctx.params);
}

export async function POST(req: Request, ctx: { params: Promise<{ service: string }> }) {
  return handle(req, ctx.params);
}
