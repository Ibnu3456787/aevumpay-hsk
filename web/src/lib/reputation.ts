import { createPublicClient, http, type Address } from "viem";
import { aevumPayAbi } from "./aevumPayAbi";
import { defaultNetwork, type Network } from "./env";
import { erc20Abi } from "./hsk";
import {
  INDEXED_INSTANCES,
  agentRecordOf,
  getChainIndex,
  serializeStats,
  statsOf,
  statsOfInstance,
  type ChainIndex,
  type CounterpartyStats,
  type IndexedAgent,
} from "./chainIndex";

/**
 * Settlement-backed reputation.
 *
 * A counterparty's score is computed ONLY from AevumPayHSK contract events
 * (src/lib/chainIndex.ts): releases, refunds, dispute outcomes, settled
 * volume, agent payments, judge rulings. Nobody can write a score — only
 * settled on-chain history moves it. The same computation backs the web UI,
 * GET /api/reputation, and the MCP `get_reputation` tool (mirrored in mcp/).
 *
 * Scores run 0–1000 from a 500 baseline. Headline scores are computed on the
 * PRIMARY instance (the official-USDC production rail); the mock/bridged
 * test scaffolding is indexed and reported separately (per-instance stats in
 * every response) but never inflates or deflates the headline score. Formulas
 * (raw units; 1.00 USDC = 1_000_000):
 *
 * Merchant (invoice creator):
 *   500
 *   + 8 per released invoice                (cap +240)
 *   + 1 per 1.00 USDC released on primary  (cap +100)
 *   + success adjustment: settled ≥ 3 → round((released/settled − 0.5) × 200)  (−100…+100)
 *   − 60 per dispute lost (appeal / executed refund ruling)
 *   − 25 per other dispute on record (opened against, not lost)
 *   − 15 per voluntary refund
 *
 * Payer:
 *   500
 *   + 5 per invoice released after their payment  (cap +150)
 *   + 1 per 1.00 USDC paid on primary            (cap +50)
 *   − 40 per dispute lost (executed release ruling)
 *   − 15 per dispute opened
 *
 * Agent (registered session key):
 *   500
 *   + 10 per agent payment                  (cap +200)
 *   + 1 per 1.00 USDC agent volume          (cap +100)
 *   − 60 per dispute lost on an agent-paid invoice
 *   revoked → score capped at 200
 *
 * Judge:
 *   500
 *   + 15 per ruling executed                (cap +150)
 *   + 1 per 0.01 USDC of judge fees earned  (cap +50)
 *   − 50 per bond slashed (appeal against their ruling)
 *
 * Grades: A ≥ 750 · B ≥ 600 · C ≥ 450 · D ≥ 300 · E < 300. An address with
 * no settled history in a role is "New" in that role (baseline 500 shown for
 * reference, not earned). The overall score averages the roles the address
 * actually has history in (merchant 50% / payer 30% / agent 20% when all
 * three are active; judge reported separately, never blended into overall).
 */

export type Grade = "A" | "B" | "C" | "D" | "E" | "New";

export interface RoleScore {
  score: number;
  grade: Grade;
  active: boolean;
  breakdown: Record<string, number>;
}

export interface Reputation {
  address: Address;
  overall: { score: number; grade: Grade };
  merchant: RoleScore;
  payer: RoleScore;
  agent: RoleScore & { registered: boolean; revoked?: boolean; name?: string; owner?: Address };
  judge: RoleScore;
}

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

export function computeReputation(stats: CounterpartyStats, agentRec?: IndexedAgent): Reputation {
  const m = stats.merchant;
  const merchantActive = m.settledCount > 0;
  const successAdj = m.settledCount >= 3 ? Math.round((m.released / m.settledCount - 0.5) * 200) : 0;
  const merchantBreakdown = {
    base: 500,
    releases: Math.min(240, 8 * m.released),
    primaryVolume: Math.min(100, usdcWhole(m.releasedVolumeByInstance.primary)),
    successRate: successAdj,
    disputesLost: -60 * m.disputesLost,
    otherDisputes: -25 * Math.max(0, m.disputesAgainst - m.disputesLost),
    voluntaryRefunds: -15 * m.voluntaryRefunds,
  };
  const merchantScore = clamp(Object.values(merchantBreakdown).reduce((a, b) => a + b, 0));

  const p = stats.payer;
  const payerActive = p.settledCount > 0;
  const payerBreakdown = {
    base: 500,
    releases: Math.min(150, 5 * p.releasedAsPayer),
    primaryVolume: Math.min(50, usdcWhole(p.paidVolume)),
    disputesLost: -40 * p.disputesLost,
    disputesOpened: -15 * p.disputesOpened,
  };
  const payerScore = clamp(Object.values(payerBreakdown).reduce((a, b) => a + b, 0));

  const ag = stats.agent;
  const agentActive = ag.payments > 0;
  const agentBreakdown = {
    base: 500,
    payments: Math.min(200, 10 * ag.payments),
    volume: Math.min(100, usdcWhole(ag.volume)),
    disputesLost: -60 * ag.disputesLostOnAgentPayments,
  };
  let agentScore = clamp(Object.values(agentBreakdown).reduce((a, b) => a + b, 0));
  if (agentRec?.revoked) agentScore = Math.min(agentScore, 200);

  const j = stats.judge;
  const judgeActive = j.rulings > 0;
  const judgeBreakdown = {
    base: 500,
    rulingsExecuted: Math.min(150, 15 * j.rulingsExecuted),
    fees: Math.min(50, Number(j.feesEarned / 10_000n)),
    bondsSlashed: -50 * j.bondsSlashed,
  };
  const judgeScore = clamp(Object.values(judgeBreakdown).reduce((a, b) => a + b, 0));

  const weighted: Array<[number, number]> = [];
  if (merchantActive) weighted.push([merchantScore, 0.5]);
  if (payerActive) weighted.push([payerScore, 0.3]);
  if (agentActive) weighted.push([agentScore, 0.2]);
  const totalWeight = weighted.reduce((a, [, w]) => a + w, 0);
  const overallScore = totalWeight > 0 ? clamp(weighted.reduce((a, [s, w]) => a + s * w, 0) / totalWeight) : 500;

  return {
    address: stats.address,
    overall: { score: overallScore, grade: gradeOf(overallScore, totalWeight > 0) },
    merchant: { score: merchantScore, grade: gradeOf(merchantScore, merchantActive), active: merchantActive, breakdown: merchantBreakdown },
    payer: { score: payerScore, grade: gradeOf(payerScore, payerActive), active: payerActive, breakdown: payerBreakdown },
    agent: {
      score: agentScore,
      grade: gradeOf(agentScore, agentActive),
      active: agentActive,
      breakdown: agentBreakdown,
      registered: Boolean(agentRec),
      revoked: agentRec?.revoked,
      name: agentRec?.name,
      owner: agentRec?.owner,
    },
    judge: { score: judgeScore, grade: gradeOf(judgeScore, judgeActive), active: judgeActive, breakdown: judgeBreakdown },
  };
}

export async function getReputation(net: Network, address: Address) {
  const index = await getChainIndex(net);
  const primaryStats = statsOfInstance(index, "primary", address);
  const reputation = computeReputation(primaryStats, agentRecordOf(index, address));
  return {
    reputation,
    headlineInstance: "primary" as const,
    stats: serializeStats(primaryStats),
    aggregateStats: serializeStats(statsOf(index, address)),
    perInstanceStats: {
      primary: serializeStats(primaryStats),
      mock: serializeStats(statsOfInstance(index, "mock", address)),
      bridged: serializeStats(statsOfInstance(index, "bridged", address)),
    },
    indexBlock: index.latestBlock.toString(),
  };
}

export interface LeaderboardEntry {
  address: Address;
  score: number;
  grade: Grade;
  released?: number;
  settledVolume?: string;
  disputesLost?: number;
  payments?: number;
  volume?: string;
  name?: string;
  owner?: Address;
  revoked?: boolean;
}

export function leaderboard(index: ChainIndex, limit = 10) {
  const merchants: LeaderboardEntry[] = [];
  const payers: LeaderboardEntry[] = [];
  const agents: LeaderboardEntry[] = [];
  const judges: LeaderboardEntry[] = [];
  const primaryStats = index.statsByInstance.get("primary") ?? new Map<string, CounterpartyStats>();
  for (const stats of primaryStats.values()) {
    const rep = computeReputation(stats, agentRecordOf(index, stats.address));
    if (rep.merchant.active) {
      merchants.push({
        address: stats.address, score: rep.merchant.score, grade: rep.merchant.grade,
        released: stats.merchant.released, settledVolume: stats.merchant.settledVolume.toString(),
        disputesLost: stats.merchant.disputesLost,
      });
    }
    if (rep.payer.active) {
      payers.push({
        address: stats.address, score: rep.payer.score, grade: rep.payer.grade,
        released: stats.payer.releasedAsPayer, settledVolume: stats.payer.paidVolume.toString(),
        disputesLost: stats.payer.disputesLost,
      });
    }
    if (rep.agent.active || rep.agent.registered) {
      agents.push({
        address: stats.address, score: rep.agent.score, grade: rep.agent.grade,
        payments: stats.agent.payments, volume: stats.agent.volume.toString(),
        name: rep.agent.name, owner: rep.agent.owner, revoked: rep.agent.revoked,
      });
    }
    if (rep.judge.active) {
      judges.push({
        address: stats.address, score: rep.judge.score, grade: rep.judge.grade,
        payments: stats.judge.rulingsExecuted, disputesLost: stats.judge.bondsSlashed,
      });
    }
  }
  const byScore = (a: LeaderboardEntry, b: LeaderboardEntry) => b.score - a.score;
  return {
    merchants: merchants.sort(byScore).slice(0, limit),
    payers: payers.sort(byScore).slice(0, limit),
    agents: agents.sort(byScore).slice(0, limit),
    judges: judges.sort(byScore).slice(0, limit),
  };
}

export async function reputationOverview(net: Network = defaultNetwork) {
  const index = await getChainIndex(net);
  let settledVolume = 0n;
  let released = 0;
  let refunded = 0;
  let disputed = 0;
  for (const inv of index.invoices) {
    if (inv.status === "Released") { released += 1; settledVolume += inv.amount; }
    if (inv.status === "Refunded") { refunded += 1; settledVolume += inv.amount; }
    if (inv.dispute) disputed += 1;
  }
  const primary = INDEXED_INSTANCES.find((i) => i.key === "primary") ?? INDEXED_INSTANCES[0];
  const client = createPublicClient({ chain: net.chain, transport: http() });
  const token = await client.readContract({ address: primary.address, abi: aevumPayAbi, functionName: "token" });
  const [escrowTotal, bondTotal, escrowBalance, solvencyOk] = await Promise.all([
    client.readContract({ address: primary.address, abi: aevumPayAbi, functionName: "escrowTotal" }),
    client.readContract({ address: primary.address, abi: aevumPayAbi, functionName: "bondTotal" }),
    client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [primary.address] }),
    client.readContract({ address: primary.address, abi: aevumPayAbi, functionName: "solvencyOk" }),
  ]);
  return {
    indexBlock: index.latestBlock.toString(),
    indexedAt: new Date(index.indexedAt).toISOString(),
    totals: {
      invoices: index.invoices.length,
      released,
      refunded,
      disputed,
      settledVolume: settledVolume.toString(),
      agents: index.agents.length,
      counterparties: index.statsByAddress.size,
    },
    solvency: {
      contract: primary.address,
      escrowTotal: escrowTotal.toString(),
      bondTotal: bondTotal.toString(),
      escrowBalance: escrowBalance.toString(),
      solvencyOk,
    },
    leaderboard: leaderboard(index),
    recentEvents: index.recentEvents.slice(0, 25).map((e) => ({
      instance: e.instance,
      name: e.name,
      invoiceId: e.invoiceId,
      blockNumber: e.blockNumber.toString(),
      transactionHash: e.transactionHash,
      amount: typeof e.args.amount === "bigint" ? e.args.amount.toString() : null,
      memo: e.name === "InvoiceCreated" ? String(e.args.memo ?? "") : null,
    })),
    recentInvoices: index.invoices.slice(0, 15).map((i) => ({
      instance: i.instance,
      invoiceId: i.invoiceId,
      creator: i.creator,
      payer: i.payer ?? null,
      agent: i.agent ?? null,
      amount: i.amount.toString(),
      memo: i.memo,
      status: i.status,
      createdBlock: i.createdBlock.toString(),
      createdTx: i.createdTx,
      paidTx: i.paidTx ?? null,
      releasedTx: i.releasedTx ?? null,
      refundedTx: i.refundedTx ?? null,
    })),
  };
}
