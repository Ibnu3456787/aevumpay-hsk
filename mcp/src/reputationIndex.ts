/**
 * Settlement-backed reputation + counterparty risk for the MCP server.
 *
 * This mirrors the web implementation (web/src/lib/chainIndex.ts,
 * web/src/lib/reputation.ts, web/src/lib/risk.ts) so the MCP `get_risk` and
 * `get_reputation` tools return the same decisions and scores as the web
 * API: same event fold, same dispute-outcome semantics, same risk rules,
 * same score formulas. Headline scores and risk decisions are scoped to the
 * PRIMARY instance (official testnet USDC); mock/bridged scaffolding is
 * indexed and reported per-instance but never moves a headline score.
 *
 * Everything is folded from AevumPayHSK contract events via eth_getLogs —
 * read-only, no private key needed.
 */
import { ethers, Interface, type JsonRpcProvider } from "ethers";
import { AEVUM_PAY_HSK_ABI } from "./abi.js";

export type InstanceKey = "primary" | "mock" | "bridged";

export const INDEXED_INSTANCES: { key: InstanceKey; address: string; deployBlock: number }[] = [
  { key: "primary", address: "0x5baa7c0495692c3b44b0376Bc788C27be029A698", deployBlock: 36432493 },
  { key: "mock", address: "0x1Ae9cd3551C516D7bBfE19C1e1eE0595Fb3c6754", deployBlock: 36446820 },
  { key: "bridged", address: "0xFB77b01cBa416cf5e69B0C774F6C5Dd8C578205c", deployBlock: 36447468 },
];

const EVENT_NAMES = [
  "InvoiceCreated", "Paid", "Released", "Refunded", "InvoiceCancelled",
  "DisputeOpened", "DisputeRuled", "DisputeAppealed", "RulingExecuted",
  "DisputeResolvedExpired", "AgentPayment", "AgentRegistered", "AgentRevoked",
] as const;

const lc = (a: string) => a.toLowerCase();

interface DisputeRecord {
  opener: string;
  ruling?: { release: boolean; bond: bigint; judge: string; appealUntil: bigint };
  appeal?: { appellant: string };
  executed?: { release: boolean; fee: bigint };
  expired?: boolean;
}

interface IndexedInvoice {
  instance: InstanceKey;
  invoiceId: string;
  creator: string;
  judge: string;
  amount: bigint;
  status: "Open" | "Paid" | "Disputed" | "Released" | "Refunded" | "Cancelled";
  payer?: string;
  agent?: string;
  refundKind?: "creator" | "appeal" | "ruling" | "expired";
  dispute?: DisputeRecord;
}

interface IndexedAgent {
  instance: InstanceKey;
  owner: string;
  agent: string;
  name: string;
  spendLimit: bigint;
  expiry: bigint;
  revoked: boolean;
  spent: bigint;
  payments: number;
}

export interface MerchantStats {
  invoicesCreated: number; openInvoices: number; paidAwaiting: number;
  released: number; releasedVolume: bigint; releasedVolumePrimary: bigint;
  refunded: number; refundedVolume: bigint; voluntaryRefunds: number; cancelled: number;
  disputesAgainst: number; disputesLost: number; disputesWon: number; disputesExpired: number;
  adverseRulingsPending: number; settledCount: number; settledVolume: bigint;
}
export interface PayerStats {
  invoicesPaid: number; paidVolume: bigint; releasedAsPayer: number; refundedAsPayer: number;
  disputesOpened: number; disputesLost: number; disputesWon: number; disputesExpired: number;
  adverseRulingsPending: number; settledCount: number; maxSettledAmount: bigint;
}
export interface CounterpartyStats {
  address: string;
  merchant: MerchantStats;
  payer: PayerStats;
  agent: { payments: number; volume: bigint; disputesOnAgentPayments: number; disputesLostOnAgentPayments: number };
  judge: { rulings: number; rulingsExecuted: number; bondsSlashed: number; feesEarned: bigint };
}

function emptyStats(address: string): CounterpartyStats {
  return {
    address,
    merchant: {
      invoicesCreated: 0, openInvoices: 0, paidAwaiting: 0, released: 0, releasedVolume: 0n,
      releasedVolumePrimary: 0n, refunded: 0, refundedVolume: 0n, voluntaryRefunds: 0, cancelled: 0,
      disputesAgainst: 0, disputesLost: 0, disputesWon: 0, disputesExpired: 0,
      adverseRulingsPending: 0, settledCount: 0, settledVolume: 0n,
    },
    payer: {
      invoicesPaid: 0, paidVolume: 0n, releasedAsPayer: 0, refundedAsPayer: 0,
      disputesOpened: 0, disputesLost: 0, disputesWon: 0, disputesExpired: 0,
      adverseRulingsPending: 0, settledCount: 0, maxSettledAmount: 0n,
    },
    agent: { payments: 0, volume: 0n, disputesOnAgentPayments: 0, disputesLostOnAgentPayments: 0 },
    judge: { rulings: 0, rulingsExecuted: 0, bondsSlashed: 0, feesEarned: 0n },
  };
}

function disputeOutcome(inv: IndexedInvoice): "merchantLost" | "payerLost" | "expired" | "pending" | "none" {
  const d = inv.dispute;
  if (!d) return "none";
  if (d.expired) return "expired";
  if (d.appeal) return "merchantLost"; // appeal always refunds the payer
  if (d.executed) return d.executed.release ? "payerLost" : "merchantLost";
  return "pending";
}

function computeStats(invoices: IndexedInvoice[], agents: IndexedAgent[]): Map<string, CounterpartyStats> {
  const map = new Map<string, CounterpartyStats>();
  const forAddr = (address: string): CounterpartyStats => {
    const key = lc(address);
    let s = map.get(key);
    if (!s) { s = emptyStats(address); map.set(key, s); }
    return s;
  };
  for (const inv of invoices) {
    const m = forAddr(inv.creator).merchant;
    m.invoicesCreated += 1;
    if (inv.status === "Open") m.openInvoices += 1;
    if (inv.status === "Paid" || inv.status === "Disputed") m.paidAwaiting += 1;
    if (inv.status === "Cancelled") m.cancelled += 1;
    if (inv.status === "Released") {
      m.released += 1; m.releasedVolume += inv.amount;
      if (inv.instance === "primary") m.releasedVolumePrimary += inv.amount;
      m.settledCount += 1; m.settledVolume += inv.amount;
    }
    if (inv.status === "Refunded") {
      m.refunded += 1; m.refundedVolume += inv.amount;
      m.settledCount += 1; m.settledVolume += inv.amount;
      if (inv.refundKind === "creator") m.voluntaryRefunds += 1;
    }
    if (inv.payer) {
      const p = forAddr(inv.payer).payer;
      p.invoicesPaid += 1; p.paidVolume += inv.amount;
      if (inv.status === "Released") {
        p.releasedAsPayer += 1; p.settledCount += 1;
        if (inv.amount > p.maxSettledAmount) p.maxSettledAmount = inv.amount;
      }
      if (inv.status === "Refunded") {
        p.refundedAsPayer += 1; p.settledCount += 1;
        if (inv.amount > p.maxSettledAmount) p.maxSettledAmount = inv.amount;
      }
    }
    if (inv.agent) {
      const ag = forAddr(inv.agent).agent;
      ag.payments += 1; ag.volume += inv.amount;
    }
    const d = inv.dispute;
    if (d) {
      m.disputesAgainst += 1;
      if (inv.payer) forAddr(inv.payer).payer.disputesOpened += lc(d.opener) === lc(inv.payer) ? 1 : 0;
      const outcome = disputeOutcome(inv);
      const j = forAddr(inv.judge).judge;
      if (d.ruling) j.rulings += 1;
      if (d.appeal) j.bondsSlashed += 1;
      if (d.executed) { j.rulingsExecuted += 1; j.feesEarned += d.executed.fee; }
      if (outcome === "merchantLost") {
        m.disputesLost += 1;
        if (inv.payer) forAddr(inv.payer).payer.disputesWon += 1;
        if (inv.agent) forAddr(inv.agent).agent.disputesLostOnAgentPayments += 1;
      } else if (outcome === "payerLost") {
        m.disputesWon += 1;
        if (inv.payer) forAddr(inv.payer).payer.disputesLost += 1;
      } else if (outcome === "expired") {
        m.disputesExpired += 1;
        if (inv.payer) forAddr(inv.payer).payer.disputesExpired += 1;
      } else if (outcome === "pending" && d.ruling) {
        if (d.ruling.release) {
          if (inv.payer) forAddr(inv.payer).payer.adverseRulingsPending += 1;
        } else {
          m.adverseRulingsPending += 1;
        }
      }
      if (inv.agent) forAddr(inv.agent).agent.disputesOnAgentPayments += 1;
    }
  }
  for (const rec of agents) forAddr(rec.agent);
  return map;
}

// ---- log scanning (mirrors web chainIndex; 5,000-block chunks like list_invoices) ----

export interface ChainIndex {
  latestBlock: number;
  invoices: IndexedInvoice[];
  agents: IndexedAgent[];
  statsByAddress: Map<string, CounterpartyStats>;
  statsByInstance: Map<InstanceKey, Map<string, CounterpartyStats>>;
}

let cache: { at: number; index: ChainIndex } | null = null;
const STALE_MS = 30_000;

export async function getChainIndex(provider: JsonRpcProvider): Promise<ChainIndex> {
  if (cache && Date.now() - cache.at < STALE_MS) return cache.index;
  const iface = new Interface(AEVUM_PAY_HSK_ABI);
  const topics = EVENT_NAMES.map((n) => iface.getEvent(n)!.topicHash);
  const latest = await provider.getBlockNumber();
  const allInvoices: IndexedInvoice[] = [];
  const allAgents: IndexedAgent[] = [];
  const statsByInstance = new Map<InstanceKey, Map<string, CounterpartyStats>>();

  for (const inst of INDEXED_INSTANCES) {
    const invoices = new Map<string, IndexedInvoice>();
    const agents = new Map<string, IndexedAgent>();
    const CHUNK = 5000;
    for (let from = inst.deployBlock; from <= latest; from += CHUNK) {
      const logs = await provider.getLogs({
        address: inst.address,
        topics: [topics],
        fromBlock: from,
        toBlock: Math.min(from + CHUNK - 1, latest),
      });
      const sorted = [...logs].sort((x, y) => (x.blockNumber === y.blockNumber ? x.index - y.index : x.blockNumber - y.blockNumber));
      for (const log of sorted) {
        const parsed = iface.parseLog({ topics: [...log.topics], data: log.data });
        if (!parsed) continue;
        const a = parsed.args;
        const big = (v: unknown) => BigInt(v as bigint);
        switch (parsed.name) {
          case "AgentRegistered":
            agents.set(lc(a.agent), {
              instance: inst.key, owner: a.owner, agent: a.agent, name: String(a.name ?? ""),
              spendLimit: big(a.spendLimit), expiry: big(a.expiry), revoked: false, spent: 0n, payments: 0,
            });
            break;
          case "AgentRevoked": {
            const rec = agents.get(lc(a.agent));
            if (rec) rec.revoked = true;
            break;
          }
          case "InvoiceCreated":
            invoices.set(lc(a.invoiceId), {
              instance: inst.key, invoiceId: a.invoiceId, creator: a.creator, judge: a.judge,
              amount: big(a.amount), status: "Open",
            });
            break;
          default: {
            const inv = invoices.get(lc(a.invoiceId ?? ""));
            if (!inv) break;
            if (parsed.name === "Paid") { inv.payer = a.payer; inv.status = "Paid"; }
            else if (parsed.name === "AgentPayment") {
              inv.agent = a.agent;
              const rec = agents.get(lc(a.agent));
              if (rec) { rec.spent += big(a.amount); rec.payments += 1; }
            } else if (parsed.name === "Released") inv.status = "Released";
            else if (parsed.name === "Refunded") { inv.status = "Refunded"; inv.refundKind = "creator"; }
            else if (parsed.name === "InvoiceCancelled") inv.status = "Cancelled";
            else if (parsed.name === "DisputeOpened") { inv.status = "Disputed"; inv.dispute = { opener: a.opener }; }
            else if (parsed.name === "DisputeRuled") {
              if (inv.dispute) inv.dispute.ruling = { release: Boolean(a.release), bond: big(a.bond), judge: a.judge, appealUntil: big(a.appealUntil) };
            } else if (parsed.name === "DisputeAppealed") {
              if (inv.dispute) inv.dispute.appeal = { appellant: a.appellant };
              inv.status = "Refunded"; inv.refundKind = "appeal";
            } else if (parsed.name === "RulingExecuted") {
              const release = Boolean(a.release);
              if (inv.dispute) inv.dispute.executed = { release, fee: big(a.fee) };
              inv.status = release ? "Released" : "Refunded";
              if (!release) inv.refundKind = "ruling";
            } else if (parsed.name === "DisputeResolvedExpired") {
              if (inv.dispute) inv.dispute.expired = true;
              inv.status = "Refunded"; inv.refundKind = "expired";
            }
          }
        }
      }
    }
    const instInvoices = [...invoices.values()];
    const instAgents = [...agents.values()];
    allInvoices.push(...instInvoices);
    allAgents.push(...instAgents);
    statsByInstance.set(inst.key, computeStats(instInvoices, instAgents));
  }

  const index: ChainIndex = {
    latestBlock: latest,
    invoices: allInvoices,
    agents: allAgents,
    statsByAddress: computeStats(allInvoices, allAgents),
    statsByInstance,
  };
  cache = { at: Date.now(), index };
  return index;
}

export function statsOfInstance(index: ChainIndex, instance: InstanceKey, address: string): CounterpartyStats {
  return index.statsByInstance.get(instance)?.get(lc(address)) ?? emptyStats(ethers.getAddress(address));
}

export function serializeStats(s: CounterpartyStats) {
  return {
    address: s.address,
    merchant: { ...s.merchant, releasedVolume: s.merchant.releasedVolume.toString(), releasedVolumePrimary: s.merchant.releasedVolumePrimary.toString(), refundedVolume: s.merchant.refundedVolume.toString(), settledVolume: s.merchant.settledVolume.toString() },
    payer: { ...s.payer, paidVolume: s.payer.paidVolume.toString(), maxSettledAmount: s.payer.maxSettledAmount.toString() },
    agent: { ...s.agent, volume: s.agent.volume.toString() },
    judge: { ...s.judge, feesEarned: s.judge.feesEarned.toString() },
  };
}

// ---- reputation (formulas mirror web/src/lib/reputation.ts) ----

export type Grade = "A" | "B" | "C" | "D" | "E" | "New";
const clamp = (n: number) => Math.max(0, Math.min(1000, Math.round(n)));
const gradeOf = (score: number, active: boolean): Grade => {
  if (!active) return "New";
  if (score >= 750) return "A";
  if (score >= 600) return "B";
  if (score >= 450) return "C";
  if (score >= 300) return "D";
  return "E";
};
const usdcWhole = (raw: bigint) => Number(raw / 1_000_000n);

export function computeReputation(stats: CounterpartyStats, agentRec?: IndexedAgent) {
  const m = stats.merchant;
  const merchantActive = m.settledCount > 0;
  const merchantBreakdown = {
    base: 500,
    releases: Math.min(240, 8 * m.released),
    primaryVolume: Math.min(100, usdcWhole(m.releasedVolumePrimary)),
    successRate: m.settledCount >= 3 ? Math.round((m.released / m.settledCount - 0.5) * 200) : 0,
    disputesLost: -60 * m.disputesLost,
    otherDisputes: -25 * Math.max(0, m.disputesAgainst - m.disputesLost),
    voluntaryRefunds: -15 * m.voluntaryRefunds,
  };
  const merchantScore = clamp(Object.values(merchantBreakdown).reduce((x, y) => x + y, 0));

  const p = stats.payer;
  const payerActive = p.settledCount > 0;
  const payerBreakdown = {
    base: 500,
    releases: Math.min(150, 5 * p.releasedAsPayer),
    primaryVolume: Math.min(50, usdcWhole(p.paidVolume)),
    disputesLost: -40 * p.disputesLost,
    disputesOpened: -15 * p.disputesOpened,
  };
  const payerScore = clamp(Object.values(payerBreakdown).reduce((x, y) => x + y, 0));

  const ag = stats.agent;
  const agentActive = ag.payments > 0;
  const agentBreakdown = {
    base: 500,
    payments: Math.min(200, 10 * ag.payments),
    volume: Math.min(100, usdcWhole(ag.volume)),
    disputesLost: -60 * ag.disputesLostOnAgentPayments,
  };
  let agentScore = clamp(Object.values(agentBreakdown).reduce((x, y) => x + y, 0));
  if (agentRec?.revoked) agentScore = Math.min(agentScore, 200);

  const j = stats.judge;
  const judgeActive = j.rulings > 0;
  const judgeBreakdown = {
    base: 500,
    rulingsExecuted: Math.min(150, 15 * j.rulingsExecuted),
    fees: Math.min(50, Number(j.feesEarned / 10_000n)),
    bondsSlashed: -50 * j.bondsSlashed,
  };
  const judgeScore = clamp(Object.values(judgeBreakdown).reduce((x, y) => x + y, 0));

  const weighted: [number, number][] = [];
  if (merchantActive) weighted.push([merchantScore, 0.5]);
  if (payerActive) weighted.push([payerScore, 0.3]);
  if (agentActive) weighted.push([agentScore, 0.2]);
  const totalWeight = weighted.reduce((x, [, w]) => x + w, 0);
  const overallScore = totalWeight > 0 ? clamp(weighted.reduce((x, [s, w]) => x + s * w, 0) / totalWeight) : 500;

  return {
    address: stats.address,
    overall: { score: overallScore, grade: gradeOf(overallScore, totalWeight > 0) },
    merchant: { score: merchantScore, grade: gradeOf(merchantScore, merchantActive), active: merchantActive, breakdown: merchantBreakdown },
    payer: { score: payerScore, grade: gradeOf(payerScore, payerActive), active: payerActive, breakdown: payerBreakdown },
    agent: {
      score: agentScore, grade: gradeOf(agentScore, agentActive), active: agentActive, breakdown: agentBreakdown,
      registered: Boolean(agentRec), revoked: agentRec?.revoked, name: agentRec?.name, owner: agentRec?.owner,
    },
    judge: { score: judgeScore, grade: gradeOf(judgeScore, judgeActive), active: judgeActive, breakdown: judgeBreakdown },
  };
}

export async function getReputation(provider: JsonRpcProvider, address: string) {
  const index = await getChainIndex(provider);
  const stats = statsOfInstance(index, "primary", address);
  const agentRec = index.agents.find((a) => lc(a.agent) === lc(address));
  return {
    reputation: computeReputation(stats, agentRec),
    headlineInstance: "primary" as const,
    stats: serializeStats(stats),
    aggregateStats: serializeStats(index.statsByAddress.get(lc(address)) ?? emptyStats(ethers.getAddress(address))),
    perInstanceStats: {
      primary: serializeStats(stats),
      mock: serializeStats(statsOfInstance(index, "mock", address)),
      bridged: serializeStats(statsOfInstance(index, "bridged", address)),
    },
    indexBlock: index.latestBlock.toString(),
  };
}

// ---- risk (rules mirror web/src/lib/risk.ts) ----

export type RiskDecision = "allow" | "warn" | "block";

/** Demo blocklist entry (see web risk.ts) + RISK_BLOCKLIST env additions. */
export const DEMO_BLOCKLIST = ["0x22645C846Be438b60aBEa2e784aab1F58651f32c"];
const NEW_COUNTERPARTY_CAP = 1_000_000n; // 1.00 USDC

function blocklist(): Set<string> {
  const fromEnv = (process.env.RISK_BLOCKLIST ?? "")
    .split(",").map((s) => s.trim().toLowerCase()).filter((s) => /^0x[0-9a-f]{40}$/.test(s));
  return new Set([...DEMO_BLOCKLIST.map(lc), ...fromEnv]);
}
const RANK: Record<RiskDecision, number> = { allow: 0, warn: 1, block: 2 };
const worst = (a: RiskDecision, b: RiskDecision): RiskDecision => (RANK[a] >= RANK[b] ? a : b);

function merchantRisk(index: ChainIndex, instance: InstanceKey, merchant: string) {
  const reasons: string[] = [];
  let decision: RiskDecision = "allow";
  const raise = (d: RiskDecision, r: string) => { decision = worst(decision, d); reasons.push(r); };
  if (blocklist().has(lc(merchant))) {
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

function payerRisk(index: ChainIndex, instance: InstanceKey, payer: string, amount: bigint, agentActive: boolean | null) {
  const reasons: string[] = [];
  let decision: RiskDecision = "allow";
  const raise = (d: RiskDecision, r: string) => { decision = worst(decision, d); reasons.push(r); };
  if (blocklist().has(lc(payer))) {
    raise("block", "Payer is on the operator blocklist.");
    return { address: payer, decision, reasons };
  }
  const p = statsOfInstance(index, instance, payer).payer;
  if (p.disputesLost >= 2) raise("block", `Payer lost ${p.disputesLost} disputes (executed release rulings).`);
  if (p.disputesLost === 1) raise("warn", "Payer lost 1 dispute (executed release ruling).");
  if (p.disputesOpened >= 1) raise("warn", `Payer opened ${p.disputesOpened} dispute(s).`);
  if (p.adverseRulingsPending >= 1) raise("warn", "A release ruling against this payer is inside its 48h appeal window.");
  const hasHistory = p.settledCount > 0 || p.invoicesPaid > 0;
  if (!hasHistory && amount > NEW_COUNTERPARTY_CAP) raise("warn", "Payer has no settled history and the amount exceeds 1.00 USDC.");
  if (p.settledCount >= 3 && p.maxSettledAmount > 0n && amount > p.maxSettledAmount * 5n) raise("warn", "Amount exceeds 5× the payer's largest settled payment.");
  if (agentActive === false) raise("warn", "Payer is a registered agent that is revoked or expired.");
  return { address: payer, decision, reasons };
}

export async function getRisk(
  provider: JsonRpcProvider,
  args: { payer: string; merchant: string; amount: bigint; instance?: InstanceKey },
) {
  const instance = args.instance ?? "primary";
  const index = await getChainIndex(provider);
  const rec = index.agents.find((a) => lc(a.agent) === lc(args.payer));
  let agentActive: boolean | null = null;
  if (rec) {
    try {
      const c = new ethers.Contract(INDEXED_INSTANCES.find((i) => i.key === rec.instance)!.address, AEVUM_PAY_HSK_ABI, provider);
      agentActive = Boolean(await c.isAgentActive(args.payer));
    } catch { agentActive = null; }
  }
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
    payerStats: serializeStats(statsOfInstance(index, instance, args.payer)),
    merchantStats: serializeStats(statsOfInstance(index, instance, args.merchant)),
    agent: rec ? {
      instance: rec.instance, owner: rec.owner, name: rec.name,
      spendLimit: rec.spendLimit.toString(), spent: rec.spent.toString(),
      expiry: rec.expiry.toString(), revoked: rec.revoked, payments: rec.payments,
    } : null,
  };
}
