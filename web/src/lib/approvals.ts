import { randomBytes } from "node:crypto";
import { createPublicClient, http, verifyMessage, type Address, type Hex } from "viem";
import { aevumPayAbi } from "./aevumPayAbi";
import { defaultNetwork, type Network } from "./env";
import { instanceByKey, type InstanceKey, type X402Payment } from "./x402";

/**
 * Approval queue: x402 payments above a soft limit pause for owner approval
 * before settlement (the Leash-style guardrail, enforced at the settlement
 * layer). The signed authorization is fully verified first (signature,
 * binding, replay, simulation — see verifyX402Payment); only then is it
 * held. Approval is an EIP-191 signature over
 * `AevumPay approval <id> <invoiceId> <amountRaw>` by the approver: the
 * agent's owner when the payer is a registered agent, otherwise the payer.
 * Rejection settles nothing and sends no transaction.
 *
 * Storage is in-memory (globalThis), like the relayer rate limits: on
 * serverless, a held approval lives on the instance that created it and
 * expires after APPROVAL_TTL_MS (10 min). The authorization itself also
 * expires (max 1h window) — approving after expiry returns 410 and the
 * payer simply signs again. No funds are at risk while held: the
 * authorization is unsubmitted and the invoice stays Open.
 */

export const APPROVAL_TTL_MS = 10 * 60 * 1000;

export function approvalSoftLimit(): bigint {
  const raw = process.env.APPROVAL_SOFT_LIMIT_USDC?.trim();
  if (raw && /^\d+$/.test(raw)) return BigInt(raw);
  return 2_000_000n; // 2.00 USDC
}

export type ApprovalStatus = "pending" | "approved-settled" | "rejected" | "expired" | "failed";

export interface Approval {
  id: string;
  invoiceId: Hex;
  instance: InstanceKey;
  payer: Address;
  merchant: Address;
  amount: string;
  approver: Address;
  approverKind: "agent-owner" | "payer";
  status: ApprovalStatus;
  createdAt: number;
  expiresAt: number;
  settlementTx?: Hex;
  /** Stored X-PAYMENT payload (never exposed via the API). */
  payment: X402Payment;
  resource: string;
}

const store: Map<string, Approval> = ((globalThis as Record<string, unknown>).__aevumApprovals as Map<string, Approval>) ?? new Map();
(globalThis as Record<string, unknown>).__aevumApprovals = store;

function sweep(): void {
  const now = Date.now();
  for (const a of store.values()) {
    if (a.status === "pending" && a.expiresAt <= now) a.status = "expired";
  }
}

/** Who may approve a payment from `payer` on `instance`: agent owner, else the payer. */
export async function resolveApprover(
  net: Network,
  instance: InstanceKey,
  payer: Address,
): Promise<{ approver: Address; kind: "agent-owner" | "payer" }> {
  const inst = instanceByKey(instance, net);
  if (inst) {
    try {
      const client = createPublicClient({ chain: net.chain, transport: http() });
      const agent = await client.readContract({ address: inst.address, abi: aevumPayAbi, functionName: "agentOf", args: [payer] });
      if (agent.owner !== "0x0000000000000000000000000000000000000000") {
        return { approver: agent.owner as Address, kind: "agent-owner" };
      }
    } catch {
      /* fall through to payer-as-approver */
    }
  }
  return { approver: payer, kind: "payer" };
}

export async function createApproval(args: {
  net?: Network;
  invoiceId: Hex;
  instance: InstanceKey;
  payer: Address;
  merchant: Address;
  amount: bigint;
  payment: X402Payment;
  resource: string;
}): Promise<Approval> {
  sweep();
  const net = args.net ?? defaultNetwork;
  const { approver, kind } = await resolveApprover(net, args.instance, args.payer);
  const approval: Approval = {
    id: randomBytes(8).toString("hex"),
    invoiceId: args.invoiceId,
    instance: args.instance,
    payer: args.payer,
    merchant: args.merchant,
    amount: args.amount.toString(),
    approver,
    approverKind: kind,
    status: "pending",
    createdAt: Date.now(),
    expiresAt: Date.now() + APPROVAL_TTL_MS,
    payment: args.payment,
    resource: args.resource,
  };
  store.set(approval.id, approval);
  return approval;
}

export function getApproval(id: string): Approval | undefined {
  sweep();
  return store.get(id);
}

export function listApprovals(): Approval[] {
  sweep();
  return [...store.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export function approvalMessage(a: Approval): string {
  return `AevumPay approval ${a.id} ${a.invoiceId} ${a.amount}`;
}

/** Public view (no stored payment payload). */
export function publicApproval(a: Approval) {
  return {
    id: a.id,
    invoiceId: a.invoiceId,
    instance: a.instance,
    payer: a.payer,
    merchant: a.merchant,
    amount: a.amount,
    approver: a.approver,
    approverKind: a.approverKind,
    status: a.status,
    createdAt: new Date(a.createdAt).toISOString(),
    expiresAt: new Date(a.expiresAt).toISOString(),
    settlementTx: a.settlementTx ?? null,
    message: approvalMessage(a),
  };
}

/** True when `signature` is the approver's EIP-191 signature over the approval message. */
export async function checkApproverSignature(a: Approval, signature: Hex): Promise<boolean> {
  try {
    return await verifyMessage({ address: a.approver, message: approvalMessage(a), signature });
  } catch {
    return false;
  }
}
