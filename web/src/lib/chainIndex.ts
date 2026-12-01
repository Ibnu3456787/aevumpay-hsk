import {
  createPublicClient,
  getAbiItem,
  http,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { defaultNetwork, type Network } from "./env";
import { aevumPayAbi } from "./aevumPayAbi";
import type { InstanceKey } from "./x402";

/**
 * On-chain event indexer for the three live AevumPayHSK deployments.
 *
 * Risk screening (src/lib/risk.ts) and settlement-backed reputation
 * (src/lib/reputation.ts) are computed ONLY from contract events folded here —
 * no database, no off-chain claims. The fold reconstructs every invoice's
 * lifecycle (created → paid → released / refunded / disputed → ruled →
 * appealed / executed / expired) plus the agent registry, then aggregates
 * per-counterparty counters.
 *
 * Reads use one eth_getLogs pass per instance (topics OR-list, ≤1,000-block
 * chunks, bounded concurrency) from each deployment block. Results are cached
 * in module memory and refreshed incrementally (only new blocks are scanned),
 * the same per-instance caveat as the relayer's rate limits: on serverless
 * each warm instance keeps its own cache and cold-starts with a full scan.
 *
 * Amounts are raw token units. All three instances denominate in
 * micro-USDC-equivalents (the bridged token reports 18 decimals but its raw
 * units are 1:1 with 6-decimal Sepolia USDC — see ONCHAIN-EVIDENCE §A.3), so
 * counts aggregate cleanly; volumes are also tracked per instance because the
 * tokens are not fungible with each other.
 */

export interface IndexedInstance {
  key: InstanceKey;
  label: string;
  address: Address;
  deployBlock: bigint;
}

/** The three live deployments (docs/ONCHAIN-EVIDENCE.md §A, §A.2, §A.3). */
export const INDEXED_INSTANCES: IndexedInstance[] = [
  { key: "primary", label: "Primary (official testnet USDC)", address: "0x5baa7c0495692c3b44b0376Bc788C27be029A698", deployBlock: 36_432_493n },
  { key: "mock", label: "MockUSDC", address: "0x1Ae9cd3551C516D7bBfE19C1e1eE0595Fb3c6754", deployBlock: 36_446_820n },
  { key: "bridged", label: "Bridged USDC", address: "0xFB77b01cBa416cf5e69B0C774F6C5Dd8C578205c", deployBlock: 36_447_468n },
];

const EVENT_NAMES = [
  "InvoiceCreated",
  "Paid",
  "Released",
  "Refunded",
  "InvoiceCancelled",
  "DisputeOpened",
  "DisputeRuled",
  "DisputeAppealed",
  "RulingExecuted",
  "DisputeResolvedExpired",
  "AgentPayment",
  "AgentRegistered",
  "AgentRevoked",
] as const;

export type IndexedEventName = (typeof EVENT_NAMES)[number];

export interface IndexedEvent {
  instance: InstanceKey;
  contract: Address;
  name: IndexedEventName;
  invoiceId: Hex | null;
  blockNumber: bigint;
  transactionHash: Hex;
  logIndex: number;
  args: Record<string, unknown>;
}

export type InvoiceStatusName = "Open" | "Paid" | "Disputed" | "Released" | "Refunded" | "Cancelled";
export type RefundKind = "creator" | "appeal" | "ruling" | "expired";

export interface DisputeRecord {
  opener: Address;
  reason: string;
  block: bigint;
  tx: Hex;
  ruling?: { release: boolean; bond: bigint; judge: Address; appealUntil: bigint; block: bigint; tx: Hex };
  appeal?: { appellant: Address; block: bigint; tx: Hex };
  executed?: { release: boolean; fee: bigint; block: bigint; tx: Hex };
  expired?: { block: bigint; tx: Hex };
}

export interface IndexedInvoice {
  instance: InstanceKey;
  contract: Address;
  invoiceId: Hex;
  creator: Address;
  judge: Address;
  payer?: Address;
  agent?: Address;
  agentOwner?: Address;
  amount: bigint;
  memo: string;
  dueAt: bigint;
  status: InvoiceStatusName;
  createdBlock: bigint;
  createdTx: Hex;
  paidBlock?: bigint;
  paidTx?: Hex;
  dispute?: DisputeRecord;
  releasedBlock?: bigint;
  releasedTx?: Hex;
  releasedViaRuling?: boolean;
  refundedBlock?: bigint;
  refundedTx?: Hex;
  refundKind?: RefundKind;
  cancelledBlock?: bigint;
  cancelledTx?: Hex;
  timeline: IndexedEvent[];
}

export interface IndexedAgent {
  instance: InstanceKey;
  owner: Address;
  agent: Address;
  name: string;
  spendLimit: bigint;
  expiry: bigint;
  revoked: boolean;
  registeredBlock: bigint;
  registeredTx: Hex;
  spent: bigint;
  payments: number;
}

export interface MerchantStats {
  invoicesCreated: number;
  openInvoices: number;
  paidAwaiting: number;
  released: number;
  releasedVolume: bigint;
  releasedVolumeByInstance: Record<InstanceKey, bigint>;
  refunded: number;
  refundedVolume: bigint;
  voluntaryRefunds: number;
  cancelled: number;
  disputesAgainst: number;
  disputesLost: number;
  disputesWon: number;
  disputesExpired: number;
  adverseRulingsPending: number;
  settledCount: number;
  settledVolume: bigint;
}

export interface PayerStats {
  invoicesPaid: number;
  paidVolume: bigint;
  releasedAsPayer: number;
  refundedAsPayer: number;
  disputesOpened: number;
  disputesLost: number;
  disputesWon: number;
  disputesExpired: number;
  adverseRulingsPending: number;
  settledCount: number;
  maxSettledAmount: bigint;
}

export interface AgentStats {
  payments: number;
  volume: bigint;
  disputesOnAgentPayments: number;
  disputesLostOnAgentPayments: number;
}

export interface JudgeStats {
  rulings: number;
  rulingsExecuted: number;
  bondsSlashed: number;
  feesEarned: bigint;
}

export interface CounterpartyStats {
  address: Address;
  merchant: MerchantStats;
  payer: PayerStats;
  agent: AgentStats;
  judge: JudgeStats;
}

export interface ChainIndex {
  net: Network;
  latestBlock: bigint;
  indexedAt: number;
  invoices: IndexedInvoice[];
  invoicesById: Map<string, IndexedInvoice>;
  agents: IndexedAgent[];
  /** Aggregate stats across all instances (reporting). */
  statsByAddress: Map<string, CounterpartyStats>;
  /** Per-instance stats — risk decisions are scoped to the settling instance. */
  statsByInstance: Map<InstanceKey, Map<string, CounterpartyStats>>;
  recentEvents: IndexedEvent[];
}

const lc = (a: string) => a.toLowerCase();
const invKey = (instance: InstanceKey, invoiceId: string) => `${instance}:${lc(invoiceId)}`;

function emptyMerchant(): MerchantStats {
  return {
    invoicesCreated: 0, openInvoices: 0, paidAwaiting: 0,
    released: 0, releasedVolume: 0n,
    releasedVolumeByInstance: { primary: 0n, mock: 0n, bridged: 0n },
    refunded: 0, refundedVolume: 0n, voluntaryRefunds: 0, cancelled: 0,
    disputesAgainst: 0, disputesLost: 0, disputesWon: 0, disputesExpired: 0,
    adverseRulingsPending: 0, settledCount: 0, settledVolume: 0n,
  };
}
function emptyPayer(): PayerStats {
  return {
    invoicesPaid: 0, paidVolume: 0n, releasedAsPayer: 0, refundedAsPayer: 0,
    disputesOpened: 0, disputesLost: 0, disputesWon: 0, disputesExpired: 0,
    adverseRulingsPending: 0, settledCount: 0, maxSettledAmount: 0n,
  };
}
function emptyStats(address: Address): CounterpartyStats {
  return {
    address,
    merchant: emptyMerchant(),
    payer: emptyPayer(),
    agent: { payments: 0, volume: 0n, disputesOnAgentPayments: 0, disputesLostOnAgentPayments: 0 },
    judge: { rulings: 0, rulingsExecuted: 0, bondsSlashed: 0, feesEarned: 0n },
  };
}

function statsFor(map: Map<string, CounterpartyStats>, address: Address): CounterpartyStats {
  const key = lc(address);
  let s = map.get(key);
  if (!s) {
    s = emptyStats(address);
    map.set(key, s);
  }
  return s;
}

/** Fold one event into the invoice/agent maps. Events must arrive in chain order. */
function applyEvent(
  ev: IndexedEvent,
  invoices: Map<string, IndexedInvoice>,
  agents: Map<string, IndexedAgent>,
): void {
  const a = ev.args;
  const addr = (v: unknown) => v as Address;
  const big = (v: unknown) => BigInt(v as bigint | number | string);

  if (ev.name === "AgentRegistered") {
    const agent = addr(a.agent);
    agents.set(`${ev.instance}:${lc(agent)}`, {
      instance: ev.instance,
      owner: addr(a.owner),
      agent,
      name: String(a.name ?? ""),
      spendLimit: big(a.spendLimit),
      expiry: big(a.expiry),
      revoked: false,
      registeredBlock: ev.blockNumber,
      registeredTx: ev.transactionHash,
      spent: 0n,
      payments: 0,
    });
    return;
  }
  if (ev.name === "AgentRevoked") {
    const rec = agents.get(`${ev.instance}:${lc(addr(a.agent))}`);
    if (rec) rec.revoked = true;
    return;
  }
  if (!ev.invoiceId) return;
  const key = invKey(ev.instance, ev.invoiceId);

  if (ev.name === "InvoiceCreated") {
    invoices.set(key, {
      instance: ev.instance,
      contract: ev.contract,
      invoiceId: ev.invoiceId,
      creator: addr(a.creator),
      judge: addr(a.judge),
      amount: big(a.amount),
      memo: String(a.memo ?? ""),
      dueAt: big(a.dueAt),
      status: "Open",
      createdBlock: ev.blockNumber,
      createdTx: ev.transactionHash,
      timeline: [ev],
    });
    return;
  }

  const inv = invoices.get(key);
  if (!inv) return; // event for an invoice created before the deploy block window — cannot happen, but fail soft
  inv.timeline.push(ev);

  switch (ev.name) {
    case "Paid":
      inv.payer = addr(a.payer);
      inv.status = "Paid";
      inv.paidBlock = ev.blockNumber;
      inv.paidTx = ev.transactionHash;
      break;
    case "AgentPayment": {
      inv.agent = addr(a.agent);
      inv.agentOwner = addr(a.owner);
      const rec = agents.get(`${ev.instance}:${lc(inv.agent)}`);
      if (rec) {
        rec.spent += big(a.amount);
        rec.payments += 1;
      }
      break;
    }
    case "Released":
      inv.status = "Released";
      inv.releasedBlock = ev.blockNumber;
      inv.releasedTx = ev.transactionHash;
      break;
    case "Refunded":
      inv.status = "Refunded";
      inv.refundedBlock = ev.blockNumber;
      inv.refundedTx = ev.transactionHash;
      inv.refundKind = "creator";
      break;
    case "InvoiceCancelled":
      inv.status = "Cancelled";
      inv.cancelledBlock = ev.blockNumber;
      inv.cancelledTx = ev.transactionHash;
      break;
    case "DisputeOpened":
      inv.status = "Disputed";
      inv.dispute = { opener: addr(a.opener), reason: String(a.reason ?? ""), block: ev.blockNumber, tx: ev.transactionHash };
      break;
    case "DisputeRuled":
      if (inv.dispute) {
        inv.dispute.ruling = {
          release: Boolean(a.release),
          bond: big(a.bond),
          judge: addr(a.judge),
          appealUntil: big(a.appealUntil),
          block: ev.blockNumber,
          tx: ev.transactionHash,
        };
      }
      break;
    case "DisputeAppealed":
      // appeal() always refunds the payer and slashes the judge bond.
      if (inv.dispute) inv.dispute.appeal = { appellant: addr(a.appellant), block: ev.blockNumber, tx: ev.transactionHash };
      inv.status = "Refunded";
      inv.refundedBlock = ev.blockNumber;
      inv.refundedTx = ev.transactionHash;
      inv.refundKind = "appeal";
      break;
    case "RulingExecuted": {
      const release = Boolean(a.release);
      if (inv.dispute) inv.dispute.executed = { release, fee: big(a.fee), block: ev.blockNumber, tx: ev.transactionHash };
      if (release) {
        inv.status = "Released";
        inv.releasedBlock = ev.blockNumber;
        inv.releasedTx = ev.transactionHash;
        inv.releasedViaRuling = true;
      } else {
        inv.status = "Refunded";
        inv.refundedBlock = ev.blockNumber;
        inv.refundedTx = ev.transactionHash;
        inv.refundKind = "ruling";
      }
      break;
    }
    case "DisputeResolvedExpired":
      if (inv.dispute) inv.dispute.expired = { block: ev.blockNumber, tx: ev.transactionHash };
      inv.status = "Refunded";
      inv.refundedBlock = ev.blockNumber;
      inv.refundedTx = ev.transactionHash;
      inv.refundKind = "expired";
      break;
    default:
      break;
  }
}

/** Dispute outcome from the merchant's and payer's perspective. */
export function disputeOutcome(inv: IndexedInvoice): "merchantLost" | "payerLost" | "expired" | "pending" | "none" {
  const d = inv.dispute;
  if (!d) return "none";
  if (d.expired) return "expired";
  if (d.appeal) return "merchantLost"; // appeal always refunds the payer
  if (d.executed) return d.executed.release ? "payerLost" : "merchantLost";
  return "pending";
}

function computeStats(invoices: IndexedInvoice[], agents: IndexedAgent[]): Map<string, CounterpartyStats> {
  const map = new Map<string, CounterpartyStats>();
  for (const inv of invoices) {
    const m = statsFor(map, inv.creator).merchant;
    m.invoicesCreated += 1;
    if (inv.status === "Open") m.openInvoices += 1;
    if (inv.status === "Paid" || inv.status === "Disputed") m.paidAwaiting += 1;
    if (inv.status === "Cancelled") m.cancelled += 1;
    if (inv.status === "Released") {
      m.released += 1;
      m.releasedVolume += inv.amount;
      m.releasedVolumeByInstance[inv.instance] += inv.amount;
      m.settledCount += 1;
      m.settledVolume += inv.amount;
    }
    if (inv.status === "Refunded") {
      m.refunded += 1;
      m.refundedVolume += inv.amount;
      m.settledCount += 1;
      m.settledVolume += inv.amount;
      if (inv.refundKind === "creator") m.voluntaryRefunds += 1;
    }

    if (inv.payer) {
      const p = statsFor(map, inv.payer).payer;
      p.invoicesPaid += 1;
      p.paidVolume += inv.amount;
      if (inv.status === "Released") {
        p.releasedAsPayer += 1;
        p.settledCount += 1;
        if (inv.amount > p.maxSettledAmount) p.maxSettledAmount = inv.amount;
      }
      if (inv.status === "Refunded") {
        p.refundedAsPayer += 1;
        p.settledCount += 1;
        if (inv.amount > p.maxSettledAmount) p.maxSettledAmount = inv.amount;
      }
    }

    if (inv.agent) {
      const ag = statsFor(map, inv.agent).agent;
      ag.payments += 1;
      ag.volume += inv.amount;
    }

    const d = inv.dispute;
    if (d) {
      m.disputesAgainst += 1;
      if (inv.payer) statsFor(map, inv.payer).payer.disputesOpened += lc(d.opener) === lc(inv.payer) ? 1 : 0;
      const outcome = disputeOutcome(inv);
      const j = statsFor(map, inv.judge).judge;
      if (d.ruling) j.rulings += 1;
      if (d.appeal) j.bondsSlashed += 1;
      if (d.executed) {
        j.rulingsExecuted += 1;
        j.feesEarned += d.executed.fee;
      }
      if (outcome === "merchantLost") {
        m.disputesLost += 1;
        if (inv.payer) statsFor(map, inv.payer).payer.disputesWon += 1;
        if (inv.agent) statsFor(map, inv.agent).agent.disputesLostOnAgentPayments += 1;
      } else if (outcome === "payerLost") {
        m.disputesWon += 1;
        if (inv.payer) statsFor(map, inv.payer).payer.disputesLost += 1;
      } else if (outcome === "expired") {
        m.disputesExpired += 1;
        if (inv.payer) statsFor(map, inv.payer).payer.disputesExpired += 1;
      } else if (outcome === "pending" && d.ruling) {
        if (d.ruling.release) {
          if (inv.payer) statsFor(map, inv.payer).payer.adverseRulingsPending += 1;
        } else {
          m.adverseRulingsPending += 1;
        }
      }
      if (inv.agent) statsFor(map, inv.agent).agent.disputesOnAgentPayments += 1;
    }
  }
  // Agent registry entries also seed stats rows (agent with no payments still exists).
  for (const rec of agents) statsFor(map, rec.agent);
  return map;
}

// ---- log scanning ----

const CHUNK = 1000n;
const CONCURRENCY = 6;
const STALE_MS = 15_000;

function eventItems(): AbiEvent[] {
  return EVENT_NAMES.map((name) => getAbiItem({ abi: aevumPayAbi, name }));
}

async function scanRange(
  client: PublicClient,
  inst: IndexedInstance,
  fromBlock: bigint,
  toBlock: bigint,
  events: AbiEvent[],
): Promise<IndexedEvent[]> {
  if (toBlock < fromBlock) return [];
  const ranges: Array<[bigint, bigint]> = [];
  for (let s = fromBlock; s <= toBlock; s += CHUNK) {
    ranges.push([s, s + CHUNK - 1n > toBlock ? toBlock : s + CHUNK - 1n]);
  }
  const out: IndexedEvent[] = [];
  let cursor = 0;
  async function worker() {
    while (cursor < ranges.length) {
      const [from, to] = ranges[cursor++];
      const logs = await client.getLogs({ address: inst.address, events, fromBlock: from, toBlock: to, strict: false });
      for (const l of logs) {
        if (!EVENT_NAMES.includes(l.eventName as IndexedEventName)) continue;
        const args = (l.args ?? {}) as Record<string, unknown>;
        out.push({
          instance: inst.key,
          contract: inst.address,
          name: l.eventName as IndexedEventName,
          invoiceId: (args.invoiceId as Hex | undefined) ?? null,
          blockNumber: l.blockNumber ?? 0n,
          transactionHash: l.transactionHash as Hex,
          logIndex: l.logIndex ?? 0,
          args,
        });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ranges.length) }, worker));
  out.sort((x, y) => (x.blockNumber === y.blockNumber ? x.logIndex - y.logIndex : x.blockNumber < y.blockNumber ? -1 : 1));
  return out;
}

interface InstanceState {
  lastBlock: bigint;
  invoices: Map<string, IndexedInvoice>;
  agents: Map<string, IndexedAgent>;
  events: IndexedEvent[];
}

const cache: { net?: Network; updatedAt: number; latestBlock: bigint; perInstance: Map<InstanceKey, InstanceState> } = {
  updatedAt: 0,
  latestBlock: 0n,
  perInstance: new Map(),
};
let inFlight: Promise<ChainIndex> | null = null;

async function refresh(net: Network): Promise<ChainIndex> {
  const client = createPublicClient({ chain: net.chain, transport: http() });
  const latest = await client.getBlockNumber();
  const events = eventItems();

  await Promise.all(
    INDEXED_INSTANCES.map(async (inst) => {
      let st = cache.perInstance.get(inst.key);
      if (!st) {
        st = { lastBlock: inst.deployBlock - 1n, invoices: new Map(), agents: new Map(), events: [] };
        cache.perInstance.set(inst.key, st);
      }
      const fresh = await scanRange(client, inst, st.lastBlock + 1n, latest, events);
      for (const ev of fresh) {
        applyEvent(ev, st.invoices, st.agents);
        st.events.push(ev);
      }
      st.lastBlock = latest;
    }),
  );

  cache.net = net;
  cache.latestBlock = latest;
  cache.updatedAt = Date.now();
  return buildView(net);
}

function buildView(net: Network): ChainIndex {
  const invoices: IndexedInvoice[] = [];
  const agents: IndexedAgent[] = [];
  const recentEvents: IndexedEvent[] = [];
  const statsByInstance = new Map<InstanceKey, Map<string, CounterpartyStats>>();
  for (const inst of INDEXED_INSTANCES) {
    const st = cache.perInstance.get(inst.key);
    if (!st) continue;
    const instInvoices = [...st.invoices.values()];
    const instAgents = [...st.agents.values()];
    invoices.push(...instInvoices);
    agents.push(...instAgents);
    recentEvents.push(...st.events);
    statsByInstance.set(inst.key, computeStats(instInvoices, instAgents));
  }
  invoices.sort((a, b) => (a.createdBlock === b.createdBlock ? 0 : a.createdBlock > b.createdBlock ? -1 : 1));
  recentEvents.sort((x, y) => (y.blockNumber === x.blockNumber ? y.logIndex - x.logIndex : y.blockNumber > x.blockNumber ? 1 : -1));
  return {
    net,
    latestBlock: cache.latestBlock,
    indexedAt: cache.updatedAt,
    invoices,
    invoicesById: new Map(invoices.map((i) => [invKey(i.instance, i.invoiceId), i])),
    agents,
    statsByAddress: computeStats(invoices, agents),
    statsByInstance,
    recentEvents: recentEvents.slice(0, 200),
  };
}

/** The folded chain index, refreshed incrementally when stale. */
export async function getChainIndex(net: Network = defaultNetwork): Promise<ChainIndex> {
  if (cache.net === net && Date.now() - cache.updatedAt < STALE_MS && cache.perInstance.size > 0) {
    // Rebuild the view from cached state without new RPC calls.
    return buildView(net);
  }
  if (!inFlight) {
    inFlight = refresh(net).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

export function statsOf(index: ChainIndex, address: Address): CounterpartyStats {
  return index.statsByAddress.get(lc(address)) ?? emptyStats(address);
}

/** Stats scoped to one instance (risk decisions use the settling instance). */
export function statsOfInstance(index: ChainIndex, instance: InstanceKey, address: Address): CounterpartyStats {
  return index.statsByInstance.get(instance)?.get(lc(address)) ?? emptyStats(address);
}

export function agentRecordOf(index: ChainIndex, agent: Address): IndexedAgent | undefined {
  return index.agents.find((a) => lc(a.agent) === lc(agent));
}

/** JSON-safe stats (bigints → strings). */
export function serializeStats(s: CounterpartyStats) {
  const vol = (v: bigint) => v.toString();
  return {
    address: s.address,
    merchant: {
      ...s.merchant,
      releasedVolume: vol(s.merchant.releasedVolume),
      releasedVolumeByInstance: {
        primary: vol(s.merchant.releasedVolumeByInstance.primary),
        mock: vol(s.merchant.releasedVolumeByInstance.mock),
        bridged: vol(s.merchant.releasedVolumeByInstance.bridged),
      },
      refundedVolume: vol(s.merchant.refundedVolume),
      settledVolume: vol(s.merchant.settledVolume),
    },
    payer: { ...s.payer, paidVolume: vol(s.payer.paidVolume), maxSettledAmount: vol(s.payer.maxSettledAmount) },
    agent: { ...s.agent, volume: vol(s.agent.volume) },
    judge: { ...s.judge, feesEarned: vol(s.judge.feesEarned) },
  };
}
