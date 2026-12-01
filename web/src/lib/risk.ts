import { createPublicClient, http, type Address } from "viem";
import { defaultNetwork, type Network } from "./env";
import { aevumPayAbi } from "./aevumPayAbi";
import { INDEXED_INSTANCES, agentRecordOf, getChainIndex, serializeStats, statsOfInstance, type ChainIndex } from "./chainIndex";
import type { InstanceKey } from "./x402";

/**
 * Counterparty risk screening for AevumPay payments — the pre-settlement
 * guardrail layer (the thing Leash/PayGuard sell as their headline feature),
 * computed here from AevumPay's own on-chain history.
 *
 * Every input is a contract event folded by src/lib/chainIndex.ts (disputes
 * opened/lost/won, refunds, settled volume, agent registry state) plus an
 * operator blocklist. The rules are deterministic and documented below; the
 * same evaluation runs in the x402 invoice route, the pay-per-call route,
 * the /api/risk endpoint, and the MCP `get_risk` tool (mirrored in mcp/).
 *
 * Decisions:
 *  - block → settlement is refused with HTTP 403 and NO transaction is sent.
 *  - warn  → settlement proceeds; the response carries the warning reasons.
 *  - allow → settlement proceeds silently.
 *
 * Decisions are scoped to the instance that would settle the payment: the
 * history that counts is the counterparty's behavior on that rail (the
 * primary instance is the production rail; mock/bridged are test
 * scaffolding whose demo history must not block production payments).
 * Cross-instance history is still reported by /api/reputation.
 *
 * Rules (amounts in raw 6-decimal units; 1.00 USDC = 1_000_000):
 *
 * Merchant (invoice creator):
 *  - BLOCK  merchant is on the operator blocklist.
 *  - BLOCK  merchant lost ≥ 2 disputes (appeals against it + executed refund rulings).
 *  - BLOCK  merchant refund rate ≥ 50% over ≥ 4 settled invoices.
 *  - WARN   merchant lost exactly 1 dispute.
 *  - WARN   merchant has ≥ 1 dispute on record (opened against it, any outcome).
 *  - WARN   merchant voluntarily refunded ≥ 1 paid invoice.
 *  - WARN   a refund ruling against the merchant is inside its appeal window.
 *
 * Payer:
 *  - BLOCK  payer is on the operator blocklist.
 *  - BLOCK  payer lost ≥ 2 disputes (executed release rulings against its disputes).
 *  - WARN   payer lost exactly 1 dispute.
 *  - WARN   payer opened ≥ 1 dispute.
 *  - WARN   a release ruling against the payer is inside its appeal window.
 *  - WARN   payer has no settled history and the amount exceeds 1.00 USDC.
 *  - WARN   amount exceeds 5× the payer's largest settled payment (≥ 3 settled).
 *  - WARN   payer is a registered agent that is revoked or expired.
 *
 * If the chain index cannot be read, evaluation degrades to the static
 * blocklist only (hard blocks still apply) and says so via `degraded: true` —
 * settlement is never silently unscreened, and a flaky RPC cannot take the
 * payment rail down with it.
 */

export type RiskDecision = "allow" | "warn" | "block";

export interface PartyRisk {
  address: Address;
  decision: RiskDecision;
  reasons: string[];
}

export interface RiskAssessment {
  decision: RiskDecision;
  reasons: string[];
  payer: PartyRisk;
  merchant: PartyRisk;
  amount: string;
  instance: InstanceKey;
  evaluatedAt: string;
  indexBlock: string | null;
  degraded: boolean;
}

const NEW_COUNTERPARTY_CAP = 1_000_000n; // 1.00 USDC

/**
 * Demo blocklist entry: a throwaway testnet address created for the §E.2
 * proof (funded with 0.10 USDC, payment attempt refused with 403). It stands
 * in for an operator-maintained sanction/flag list; production operators add
 * real entries via RISK_BLOCKLIST. Testnet only — this address holds nothing
 * of value and is labelled as a demo entry everywhere it appears.
 */
export const DEMO_BLOCKLIST: Address[] = ["0x22645C846Be438b60aBEa2e784aab1F58651f32c"];

export function blocklist(): Set<string> {
  const fromEnv = (process.env.RISK_BLOCKLIST ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^0x[0-9a-f]{40}$/.test(s));
  return new Set([...DEMO_BLOCKLIST.map((a) => a.toLowerCase()), ...fromEnv]);
}

const RANK: Record<RiskDecision, number> = { allow: 0, warn: 1, block: 2 };
const worst = (a: RiskDecision, b: RiskDecision): RiskDecision => (RANK[a] >= RANK[b] ? a : b);

function merchantRisk(index: ChainIndex, instance: InstanceKey, merchant: Address): PartyRisk {
  const reasons: string[] = [];
  let decision: RiskDecision = "allow";
  const raise = (d: RiskDecision, r: string) => {
    decision = worst(decision, d);
    reasons.push(r);
  };
  if (blocklist().has(merchant.toLowerCase())) {
    raise("block", "Merchant is on the operator blocklist.");
    return { address: merchant, decision, reasons };
  }
  const m = statsOfInstance(index, instance, merchant).merchant;
  if (m.disputesLost >= 2) raise("block", `Merchant lost ${m.disputesLost} disputes (appeals / executed refund rulings).`);
  if (m.settledCount >= 4 && m.refunded * 2 >= m.settledCount) {
    raise("block", `Merchant refund rate is ${Math.round((m.refunded / m.settledCount) * 100)}% over ${m.settledCount} settled invoices.`);
  }
  if (m.disputesLost === 1) raise("warn", "Merchant lost 1 dispute (appeal / executed refund ruling).");
  if (m.disputesAgainst >= 1) raise("warn", `Merchant has ${m.disputesAgainst} dispute(s) on record.`);
  if (m.voluntaryRefunds >= 1) raise("warn", `Merchant voluntarily refunded ${m.voluntaryRefunds} paid invoice(s).`);
  if (m.adverseRulingsPending >= 1) raise("warn", "A refund ruling against this merchant is inside its 48h appeal window.");
  return { address: merchant, decision, reasons };
}

function payerRisk(index: ChainIndex, instance: InstanceKey, payer: Address, amount: bigint, agentActive: boolean | null): PartyRisk {
  const reasons: string[] = [];
  let decision: RiskDecision = "allow";
  const raise = (d: RiskDecision, r: string) => {
    decision = worst(decision, d);
    reasons.push(r);
  };
  if (blocklist().has(payer.toLowerCase())) {
    raise("block", "Payer is on the operator blocklist.");
    return { address: payer, decision, reasons };
  }
  const p = statsOfInstance(index, instance, payer).payer;
  if (p.disputesLost >= 2) raise("block", `Payer lost ${p.disputesLost} disputes (executed release rulings).`);
  if (p.disputesLost === 1) raise("warn", "Payer lost 1 dispute (executed release ruling).");
  if (p.disputesOpened >= 1) raise("warn", `Payer opened ${p.disputesOpened} dispute(s).`);
  if (p.adverseRulingsPending >= 1) raise("warn", "A release ruling against this payer is inside its 48h appeal window.");
  const hasHistory = p.settledCount > 0 || p.invoicesPaid > 0;
  if (!hasHistory && amount > NEW_COUNTERPARTY_CAP) {
    raise("warn", "Payer has no settled history and the amount exceeds 1.00 USDC.");
  }
  if (p.settledCount >= 3 && p.maxSettledAmount > 0n && amount > p.maxSettledAmount * 5n) {
    raise("warn", "Amount exceeds 5× the payer's largest settled payment.");
  }
  if (agentActive === false) raise("warn", "Payer is a registered agent that is revoked or expired.");
  return { address: payer, decision, reasons };
}

/** Live agent-registry state for an address, or null when it is not a registered agent. */
async function agentActiveOnChain(net: Network, address: Address): Promise<boolean | null> {
  const client = createPublicClient({ chain: net.chain, transport: http() });
  for (const inst of INDEXED_INSTANCES) {
    try {
      const agent = await client.readContract({ address: inst.address, abi: aevumPayAbi, functionName: "agentOf", args: [address] });
      if (agent.owner === "0x0000000000000000000000000000000000000000") continue;
      const active = await client.readContract({ address: inst.address, abi: aevumPayAbi, functionName: "isAgentActive", args: [address] });
      return Boolean(active);
    } catch {
      /* try next instance */
    }
  }
  return null;
}

function blocklistOnly(payer: Address, merchant: Address, amount: bigint, instance: InstanceKey): RiskAssessment {
  const list = blocklist();
  const payerBlocked = list.has(payer.toLowerCase());
  const merchantBlocked = list.has(merchant.toLowerCase());
  const payerR: PartyRisk = { address: payer, decision: payerBlocked ? "block" : "allow", reasons: payerBlocked ? ["Payer is on the operator blocklist."] : [] };
  const merchantR: PartyRisk = { address: merchant, decision: merchantBlocked ? "block" : "allow", reasons: merchantBlocked ? ["Merchant is on the operator blocklist."] : [] };
  return {
    decision: worst(payerR.decision, merchantR.decision),
    reasons: [...payerR.reasons, ...merchantR.reasons],
    payer: payerR,
    merchant: merchantR,
    amount: amount.toString(),
    instance,
    evaluatedAt: new Date().toISOString(),
    indexBlock: null,
    degraded: true,
  };
}

/** Full counterparty evaluation for one prospective payment on one instance. */
export async function evaluatePaymentRisk(args: {
  net?: Network;
  payer: Address;
  merchant: Address;
  amount: bigint;
  instance?: InstanceKey;
}): Promise<RiskAssessment> {
  const net = args.net ?? defaultNetwork;
  const instance = args.instance ?? "primary";
  try {
    const index = await getChainIndex(net);
    const rec = agentRecordOf(index, args.payer);
    const agentActive = rec ? await agentActiveOnChain(net, args.payer) : null;
    const payer = payerRisk(index, instance, args.payer, args.amount, agentActive);
    const merchant = merchantRisk(index, instance, args.merchant);
    return {
      decision: worst(payer.decision, merchant.decision),
      reasons: [...payer.reasons, ...merchant.reasons],
      payer,
      merchant,
      amount: args.amount.toString(),
      instance,
      evaluatedAt: new Date().toISOString(),
      indexBlock: index.latestBlock.toString(),
      degraded: false,
    };
  } catch {
    return blocklistOnly(args.payer, args.merchant, args.amount, instance);
  }
}

/** Merchant-only preview (used in 402 responses, before any payer is known). */
export async function merchantRiskPreview(net: Network, merchant: Address, instance: InstanceKey = "primary"): Promise<PartyRisk & { degraded: boolean }> {
  try {
    const index = await getChainIndex(net);
    return { ...merchantRisk(index, instance, merchant), degraded: false };
  } catch {
    const blocked = blocklist().has(merchant.toLowerCase());
    return {
      address: merchant,
      decision: blocked ? "block" : "allow",
      reasons: blocked ? ["Merchant is on the operator blocklist."] : [],
      degraded: true,
    };
  }
}

/** JSON-safe assessment + the stats behind it (for /api/risk and MCP parity). */
export async function riskReport(args: { net?: Network; payer: Address; merchant: Address; amount: bigint; instance?: InstanceKey }) {
  const net = args.net ?? defaultNetwork;
  const instance = args.instance ?? "primary";
  const assessment = await evaluatePaymentRisk({ ...args, net, instance });
  let payerStats: unknown = null;
  let merchantStats: unknown = null;
  let agent: unknown = null;
  try {
    const index = await getChainIndex(net);
    payerStats = serializeStats(statsOfInstance(index, instance, args.payer));
    merchantStats = serializeStats(statsOfInstance(index, instance, args.merchant));
    const rec = agentRecordOf(index, args.payer);
    if (rec) {
      agent = {
        instance: rec.instance,
        owner: rec.owner,
        name: rec.name,
        spendLimit: rec.spendLimit.toString(),
        spent: rec.spent.toString(),
        expiry: rec.expiry.toString(),
        revoked: rec.revoked,
        payments: rec.payments,
      };
    }
  } catch {
    /* stats unavailable in degraded mode */
  }
  return { ...assessment, payerStats, merchantStats, agent };
}
