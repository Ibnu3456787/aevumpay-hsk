/**
 * AevumPayHSK — MCP server (stdio transport).
 *
 * Stablecoin (testnet USDC) invoice payments for humans and AI agents on
 * HSK Chain testnet (chain 133). HSK Chain Horizon Hackathon · Seoul, Track 2.
 *
 * Contract: 0x5baa7c0495692c3b44b0376Bc788C27be029A698 (deployed + source-verified)
 * RPC:      https://testnet.hsk.xyz (default; override with HSK_RPC_URL)
 * USDC:     0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6 (6 decimals, EIP-3009)
 *
 * Read tools work with no private key. Write tools need PRIVATE_KEY set.
 * All USDC amounts are decimal strings converted to 6-decimal raw units
 * with BigInt — never floats.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Contract, ethers, Interface, JsonRpcProvider, Wallet } from "ethers";
import { z } from "zod";
import { AEVUM_PAY_HSK_ABI } from "./abi.js";
import { getReputation, getRisk, type InstanceKey } from "./reputationIndex.js";
import { getHspStatus } from "./hspStatus.js";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export const DEFAULT_RPC_URL = "https://testnet.hsk.xyz";
export const DEFAULT_CONTRACT_ADDRESS =
  "0x5baa7c0495692c3b44b0376Bc788C27be029A698";
export const DEFAULT_USDC_ADDRESS =
  "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6";
export const HSK_CHAIN_ID = 133;
/** Block the AevumPayHSK contract was deployed in (deploy tx 0x655d45…). */
export const DEPLOY_BLOCK = 36432493;
export const USDC_DECIMALS = 6;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const RPC_URL = process.env.HSK_RPC_URL ?? DEFAULT_RPC_URL;
const CONTRACT_ADDRESS = process.env.CONTRACT_ADDRESS ?? DEFAULT_CONTRACT_ADDRESS;
const USDC_ADDRESS = process.env.USDC_ADDRESS ?? DEFAULT_USDC_ADDRESS;
const PRIVATE_KEY = process.env.PRIVATE_KEY; // optional; write tools only

const STATUS_NAMES = [
  "Open",
  "Paid",
  "Disputed",
  "Released",
  "Refunded",
  "Cancelled",
  "Expired",
] as const;
const RULING_NAMES = ["None", "Release", "Refund"] as const;

const ERC20_ABI = [
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function decimals() view returns (uint8)",
] as const;

// ---------------------------------------------------------------------------
// Validation / conversion helpers (exact — no floats anywhere)
// ---------------------------------------------------------------------------

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;
const USDC_AMOUNT_RE = /^\d+(\.\d{1,6})?$/;

function assertAddress(value: string, field: string): string {
  if (!ADDRESS_RE.test(value)) {
    throw new Error(`${field} must be a 0x address (40 hex chars), got: ${value}`);
  }
  return ethers.getAddress(value);
}

function assertBytes32(value: string, field: string): string {
  if (!BYTES32_RE.test(value)) {
    throw new Error(`${field} must be a bytes32 hex string (0x + 64 hex chars), got: ${value}`);
  }
  return value.toLowerCase();
}

/**
 * Convert a USDC decimal string (e.g. "10.00", "0.000001") to raw 6-decimal
 * units as a BigInt. Exact string math — never parseFloat.
 */
export function parseUsdc(value: string): bigint {
  if (typeof value !== "string" || !USDC_AMOUNT_RE.test(value.trim())) {
    throw new Error(
      `amount must be a positive decimal string with at most 6 decimal places (USDC has 6 decimals), got: ${value}`,
    );
  }
  const [whole, frac = ""] = value.trim().split(".");
  const raw = BigInt(whole) * 10n ** 6n + BigInt(frac.padEnd(6, "0") || "0");
  if (raw <= 0n) throw new Error(`amount must be positive, got: ${value}`);
  return raw;
}

/** Convert raw 6-decimal USDC units back to a human-readable decimal string. */
export function formatUsdc(raw: bigint): string {
  return ethers.formatUnits(raw, USDC_DECIMALS);
}

/**
 * Parse a due date / expiry: unix seconds (number or numeric string) or an
 * ISO 8601 string. Returns unix seconds. `0` means "no expiry" (createInvoice
 * only; registerAgent requires a future expiry — the contract enforces it).
 */
export function parseTimestamp(
  value: string | number | undefined,
  field: string,
): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`${field} must be unix seconds (non-negative integer) or an ISO 8601 string, got: ${value}`);
    }
    return value;
  }
  const s = value.trim();
  if (/^\d+$/.test(s)) return Number(s);
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) {
    throw new Error(`${field} must be unix seconds or an ISO 8601 string, got: ${value}`);
  }
  return Math.floor(ms / 1000);
}

function isoOrNull(ts: number): string | null {
  return ts === 0 ? null : new Date(ts * 1000).toISOString();
}

function textResult(obj: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(obj, null, 2) }],
  };
}

// ---------------------------------------------------------------------------
// Chain clients
// ---------------------------------------------------------------------------

const provider = new JsonRpcProvider(RPC_URL);
const contract = new Contract(CONTRACT_ADDRESS, AEVUM_PAY_HSK_ABI, provider);
const iface = new Interface(AEVUM_PAY_HSK_ABI);
const usdcRead = new Contract(USDC_ADDRESS, ERC20_ABI, provider);

function getSigner(): Wallet {
  if (!PRIVATE_KEY) {
    throw new Error(
      "PRIVATE_KEY is not set — write tools need it. Set PRIVATE_KEY in the environment (never commit it). Read tools (get_invoice, list_invoices) work without it.",
    );
  }
  return new Wallet(PRIVATE_KEY, provider);
}

function getWritableContract(): Contract {
  return contract.connect(getSigner()) as Contract;
}

async function assertChainId(): Promise<void> {
  const network = await provider.getNetwork();
  if (Number(network.chainId) !== HSK_CHAIN_ID) {
    throw new Error(
      `Wrong chain: connected to chain ${network.chainId}, expected HSK testnet chain ${HSK_CHAIN_ID} (${RPC_URL}). Refusing to transact.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Invoice shaping
// ---------------------------------------------------------------------------

type InvoiceTuple = {
  creator: string;
  payer: string;
  agent: string;
  amount: bigint;
  dueAt: bigint | number;
  paidAt: bigint | number;
  releaseAfter: bigint | number;
  disputedAt: bigint | number;
  ruledAt: bigint | number;
  appealUntil: bigint | number;
  judgeBond: bigint;
  judge: string;
  status: bigint | number;
  ruling: bigint | number;
  memo: string;
  reason: string;
};

async function fetchInvoice(invoiceId: string) {
  const inv = (await contract.invoiceOf(invoiceId)) as InvoiceTuple;
  if (inv.creator === ZERO_ADDRESS) {
    throw new Error(`Invoice not found: ${invoiceId} (no invoice with that id exists on-chain)`);
  }
  const statusNum = Number(await contract.statusOf(invoiceId));
  const dueAt = Number(inv.dueAt);
  const paidAt = Number(inv.paidAt);
  return {
    invoiceId,
    creator: inv.creator,
    payer: inv.payer,
    agent: inv.agent,
    amountRaw: inv.amount.toString(),
    amountUsdc: formatUsdc(inv.amount),
    dueAt,
    dueAtIso: isoOrNull(dueAt),
    paidAt,
    paidAtIso: isoOrNull(paidAt),
    releaseAfter: Number(inv.releaseAfter),
    releaseAfterIso: isoOrNull(Number(inv.releaseAfter)),
    disputedAt: Number(inv.disputedAt),
    ruledAt: Number(inv.ruledAt),
    appealUntil: Number(inv.appealUntil),
    judgeBondRaw: inv.judgeBond.toString(),
    judgeBondUsdc: formatUsdc(inv.judgeBond),
    judge: inv.judge,
    status: statusNum,
    statusName: STATUS_NAMES[statusNum] ?? `Unknown(${statusNum})`,
    ruling: Number(inv.ruling),
    rulingName: RULING_NAMES[Number(inv.ruling)] ?? `Unknown(${inv.ruling})`,
    memo: inv.memo,
    reason: inv.reason,
  };
}

// ---------------------------------------------------------------------------
// Server + tools
// ---------------------------------------------------------------------------

const server = new McpServer({
  name: "aevumpay-hsk",
  version: "1.0.0",
});

const dueAtSchema = z
  .union([z.string(), z.number()])
  .optional()
  .describe(
    "Due date: unix seconds (number or numeric string) or ISO 8601 string. 0 / omitted = no expiry. Must be in the future if set.",
  );

// 1. create_invoice — gas-only for the creator; no USDC moves here.
server.tool(
  "create_invoice",
  "Create an AevumPayHSK invoice for an amount of testnet USDC. The caller (PRIVATE_KEY wallet) becomes the creator; the judge cannot be the creator. Funds are NOT moved at creation — the payer escrows them later via pay_invoice. Returns the invoiceId (bytes32) and tx hash. Requires PRIVATE_KEY.",
  {
    amount: z.string().describe('Invoice amount in USDC, decimal string, e.g. "10.00" (max 6 decimal places).'),
    memo: z.string().describe("Human-readable memo, e.g. what the invoice is for."),
    dueAt: dueAtSchema,
    judge: z.string().describe("Dispute judge address (0x + 40 hex). Cannot be the creator."),
  },
  async ({ amount, memo, dueAt, judge }) => {
    const amountRaw = parseUsdc(amount);
    const judgeAddr = assertAddress(judge, "judge");
    const dueAtTs = parseTimestamp(dueAt, "dueAt");
    if (dueAtTs !== 0 && dueAtTs <= Math.floor(Date.now() / 1000)) {
      throw new Error(`dueAt must be in the future (or 0 for no expiry), got: ${dueAt}`);
    }
    await assertChainId();
    const signer = getSigner();
    if (judgeAddr.toLowerCase() === signer.address.toLowerCase()) {
      throw new Error("judge cannot be the creator (the signing wallet)");
    }
    const writable = getWritableContract();
    const tx = await writable.createInvoice(amountRaw, memo, dueAtTs, judgeAddr);
    const receipt = await tx.wait();
    let invoiceId: string | null = null;
    for (const log of receipt.logs) {
      try {
        const parsed = iface.parseLog(log);
        if (parsed?.name === "InvoiceCreated") {
          invoiceId = (parsed.args.invoiceId as string).toLowerCase();
          break;
        }
      } catch {
        // not our event — ignore
      }
    }
    if (!invoiceId) {
      throw new Error(`InvoiceCreated event not found in receipt of tx ${tx.hash} — invoice may not have been created`);
    }
    return textResult({
      invoiceId,
      txHash: tx.hash,
      blockNumber: receipt.blockNumber,
      creator: signer.address,
      amountRaw: amountRaw.toString(),
      amountUsdc: formatUsdc(amountRaw),
      memo,
      dueAt: dueAtTs,
      dueAtIso: isoOrNull(dueAtTs),
      judge: judgeAddr,
      contract: CONTRACT_ADDRESS,
      chainId: HSK_CHAIN_ID,
    });
  },
);

// 2. pay_invoice — approve USDC if needed, then pay() (exact amount, escrowed).
server.tool(
  "pay_invoice",
  "Pay an AevumPayHSK invoice in testnet USDC. Approves the contract first if the signer's USDC allowance is insufficient, then calls pay() with the exact invoice amount. Funds go into contract escrow (not straight to the creator). If amount is omitted it defaults to the invoice amount. Requires PRIVATE_KEY and testnet USDC in the signer wallet.",
  {
    invoiceId: z.string().describe("Invoice id, bytes32 hex (0x + 64 hex chars)."),
    amount: z
      .string()
      .optional()
      .describe('Optional amount in USDC, decimal string. Defaults to the invoice amount. Must equal the invoice amount or the contract reverts (AmountMismatch).'),
  },
  async ({ invoiceId, amount }) => {
    const id = assertBytes32(invoiceId, "invoiceId");
    await assertChainId();
    const signer = getSigner();
    const invoice = await fetchInvoice(id);
    if (invoice.statusName !== "Open") {
      throw new Error(`Invoice ${id} is not payable (status: ${invoice.statusName})`);
    }
    const amountRaw = amount === undefined ? BigInt(invoice.amountRaw) : parseUsdc(amount);
    if (amountRaw !== BigInt(invoice.amountRaw)) {
      throw new Error(
        `pay() requires the exact invoice amount: expected ${invoice.amountUsdc} USDC (${invoice.amountRaw} raw), got ${formatUsdc(amountRaw)} USDC`,
      );
    }
    const balance = (await usdcRead.balanceOf(signer.address)) as bigint;
    if (balance < amountRaw) {
      throw new Error(
        `Insufficient testnet USDC: signer ${signer.address} holds ${formatUsdc(balance)} USDC, invoice needs ${invoice.amountUsdc} USDC. Get testnet USDC first — no transaction was sent.`,
      );
    }
    const usdcWritable = new Contract(USDC_ADDRESS, ERC20_ABI, signer);
    const allowance = (await usdcRead.allowance(signer.address, CONTRACT_ADDRESS)) as bigint;
    let approveTxHash: string | null = null;
    if (allowance < amountRaw) {
      const approveTx = await usdcWritable.approve(CONTRACT_ADDRESS, amountRaw);
      const approveReceipt = await approveTx.wait();
      approveTxHash = approveTx.hash;
      console.error(`[aevumpay-hsk] approve ${formatUsdc(amountRaw)} USDC -> ${approveTxHash} (block ${approveReceipt.blockNumber})`);
    }
    const writable = getWritableContract();
    const tx = await writable.pay(id, amountRaw);
    const receipt = await tx.wait();
    return textResult({
      invoiceId: id,
      payer: signer.address,
      amountRaw: amountRaw.toString(),
      amountUsdc: formatUsdc(amountRaw),
      approveTxHash,
      payTxHash: tx.hash,
      blockNumber: receipt.blockNumber,
      contract: CONTRACT_ADDRESS,
      chainId: HSK_CHAIN_ID,
      note: "Funds are escrowed in the contract until release / refund / dispute resolution.",
    });
  },
);

// 3. pay_as_agent — the AGENT key must sign (msg.sender == agentAddress).
server.tool(
  "pay_as_agent",
  "Pay an invoice as a registered AI agent. The PRIVATE_KEY wallet MUST be the agent address itself (the contract requires msg.sender == agentAddress); the USDC is pulled from the agent owner's wallet via transferFrom, bounded by the agent's on-chain spend limit / expiry / revoke checks. The owner must have approved this contract for at least the invoice amount first. Requires PRIVATE_KEY (agent key) and testnet USDC in the owner's wallet.",
  {
    invoiceId: z.string().describe("Invoice id, bytes32 hex (0x + 64 hex chars)."),
    agentAddress: z.string().describe("Registered agent address (0x + 40 hex). Must equal the PRIVATE_KEY wallet address."),
  },
  async ({ invoiceId, agentAddress }) => {
    const id = assertBytes32(invoiceId, "invoiceId");
    const agentAddr = assertAddress(agentAddress, "agentAddress");
    await assertChainId();
    const signer = getSigner();
    if (signer.address.toLowerCase() !== agentAddr.toLowerCase()) {
      throw new Error(
        `payAsAgent must be called by the agent itself: PRIVATE_KEY wallet is ${signer.address}, but agentAddress is ${agentAddr}. Use the agent's key, not the owner's.`,
      );
    }
    const invoice = await fetchInvoice(id);
    if (invoice.statusName !== "Open") {
      throw new Error(`Invoice ${id} is not payable (status: ${invoice.statusName})`);
    }
    const writable = getWritableContract();
    const tx = await writable.payAsAgent(id, agentAddr);
    const receipt = await tx.wait();
    return textResult({
      invoiceId: id,
      agent: agentAddr,
      amountRaw: invoice.amountRaw,
      amountUsdc: invoice.amountUsdc,
      txHash: tx.hash,
      blockNumber: receipt.blockNumber,
      contract: CONTRACT_ADDRESS,
      chainId: HSK_CHAIN_ID,
    });
  },
);

// 4. get_invoice — read-only, no key needed.
server.tool(
  "get_invoice",
  "Read a full AevumPayHSK invoice: amount (USDC + raw 6-decimal units), creator, payer, agent, judge, status, due/paid/release dates, judge bond, ruling, memo and dispute reason. Read-only — no PRIVATE_KEY needed.",
  {
    invoiceId: z.string().describe("Invoice id, bytes32 hex (0x + 64 hex chars)."),
  },
  async ({ invoiceId }) => {
    const id = assertBytes32(invoiceId, "invoiceId");
    return textResult(await fetchInvoice(id));
  },
);

// 5. list_invoices — event scan (no on-chain enumeration exists).
server.tool(
  "list_invoices",
  "List AevumPayHSK invoices, newest first. The contract has no on-chain enumeration, so this scans InvoiceCreated events via eth_getLogs from the deployment block (36432493) to latest, in 5,000-block chunks, then enriches each id with invoiceOf + statusOf. Read-only — no PRIVATE_KEY needed.",
  {
    limit: z.number().int().min(1).max(100).optional().default(20).describe("Max invoices to return (default 20, max 100)."),
  },
  async ({ limit }) => {
    const latest = await provider.getBlockNumber();
    const topic = iface.getEvent("InvoiceCreated")?.topicHash;
    if (!topic) throw new Error("InvoiceCreated event not found in ABI");
    const ids: { invoiceId: string; blockNumber: number; txHash: string }[] = [];
    const CHUNK = 5000;
    for (let from = DEPLOY_BLOCK; from <= latest; from += CHUNK) {
      const to = Math.min(from + CHUNK - 1, latest);
      const logs = await provider.getLogs({
        address: CONTRACT_ADDRESS,
        topics: [topic],
        fromBlock: from,
        toBlock: to,
      });
      for (const log of logs) {
        const parsed = iface.parseLog(log);
        if (parsed?.name === "InvoiceCreated") {
          ids.push({
            invoiceId: (parsed.args.invoiceId as string).toLowerCase(),
            blockNumber: log.blockNumber,
            txHash: log.transactionHash,
          });
        }
      }
    }
    ids.sort((a, b) => b.blockNumber - a.blockNumber);
    const selected = ids.slice(0, limit);
    const invoices = [];
    for (const entry of selected) {
      try {
        invoices.push({ ...(await fetchInvoice(entry.invoiceId)), createdBlock: entry.blockNumber, createdTxHash: entry.txHash });
      } catch (err) {
        invoices.push({ invoiceId: entry.invoiceId, createdBlock: entry.blockNumber, createdTxHash: entry.txHash, error: (err as Error).message });
      }
    }
    return textResult({
      total: ids.length,
      returned: invoices.length,
      fromBlock: DEPLOY_BLOCK,
      toBlock: latest,
      contract: CONTRACT_ADDRESS,
      chainId: HSK_CHAIN_ID,
      invoices,
    });
  },
);

// 6. register_agent — gas-only for the owner; no USDC moves here.
server.tool(
  "register_agent",
  "Register an AI agent under the signer's ownership with a spend limit and expiry. The agent can then pay invoices on the owner's behalf up to the limit until expiry or revoke. Names must be unique among active agents. Requires PRIVATE_KEY (owner key).",
  {
    name: z.string().min(1).describe("Agent name, e.g. \"berta-agent\". Must be unique among active agents."),
    agentAddress: z.string().describe("Agent wallet address (0x + 40 hex)."),
    spendLimit: z.string().describe('Max total the agent may spend, in USDC, decimal string, e.g. "100.00".'),
    expiry: z.union([z.string(), z.number()]).describe("Expiry: unix seconds or ISO 8601 string. Must be in the future."),
  },
  async ({ name, agentAddress, spendLimit, expiry }) => {
    if (!name.trim()) throw new Error("name must not be empty");
    const agentAddr = assertAddress(agentAddress, "agentAddress");
    const limitRaw = parseUsdc(spendLimit);
    const expiryTs = parseTimestamp(expiry, "expiry");
    if (expiryTs <= Math.floor(Date.now() / 1000)) {
      throw new Error(`expiry must be in the future, got: ${expiry}`);
    }
    await assertChainId();
    const signer = getSigner();
    const writable = getWritableContract();
    const tx = await writable.registerAgent(name, agentAddr, limitRaw, expiryTs);
    const receipt = await tx.wait();
    return textResult({
      name,
      agent: agentAddr,
      owner: signer.address,
      spendLimitRaw: limitRaw.toString(),
      spendLimitUsdc: formatUsdc(limitRaw),
      expiry: expiryTs,
      expiryIso: new Date(expiryTs * 1000).toISOString(),
      txHash: tx.hash,
      blockNumber: receipt.blockNumber,
      contract: CONTRACT_ADDRESS,
      chainId: HSK_CHAIN_ID,
    });
  },
);

// 7. dispute_invoice — only payer/creator, only while Paid.
server.tool(
  "dispute_invoice",
  "Open a dispute on a PAID invoice (only the payer or the creator may call; the contract reverts otherwise). The fixed judge then rules and stakes a bond. Requires PRIVATE_KEY (payer or creator key).",
  {
    invoiceId: z.string().describe("Invoice id, bytes32 hex (0x + 64 hex chars)."),
    reason: z.string().min(1).describe("Dispute reason, e.g. \"goods not delivered\"."),
  },
  async ({ invoiceId, reason }) => {
    const id = assertBytes32(invoiceId, "invoiceId");
    if (!reason.trim()) throw new Error("reason must not be empty");
    await assertChainId();
    const signer = getSigner();
    const invoice = await fetchInvoice(id);
    if (invoice.statusName !== "Paid") {
      throw new Error(
        `Only a Paid invoice can be disputed (status: ${invoice.statusName}). Caller ${signer.address} must also be the payer (${invoice.payer}) or the creator (${invoice.creator}).`,
      );
    }
    if (
      signer.address.toLowerCase() !== invoice.payer.toLowerCase() &&
      signer.address.toLowerCase() !== invoice.creator.toLowerCase()
    ) {
      throw new Error(
        `Only the payer (${invoice.payer}) or creator (${invoice.creator}) may dispute; caller is ${signer.address}`,
      );
    }
    const writable = getWritableContract();
    const tx = await writable.openDispute(id, reason);
    const receipt = await tx.wait();
    return textResult({
      invoiceId: id,
      opener: signer.address,
      reason,
      txHash: tx.hash,
      blockNumber: receipt.blockNumber,
      contract: CONTRACT_ADDRESS,
      chainId: HSK_CHAIN_ID,
    });
  },
);

// 8. get_reputation — settlement-backed score from contract events. Read-only.
server.tool(
  "get_reputation",
  "Settlement-backed reputation for an address: 0-1000 scores (baseline 500) per role (merchant/payer/agent/judge) computed ONLY from AevumPayHSK contract events — releases, dispute outcomes, settled volume, rulings, slashed bonds. Headline scores use the primary (official testnet USDC) instance; per-instance and aggregate stats included. Same computation as GET /api/reputation on the web demo. Read-only — no PRIVATE_KEY needed.",
  {
    address: z.string().describe("Address to score (0x + 40 hex)."),
  },
  async ({ address }) => {
    const addr = assertAddress(address, "address");
    await assertChainId();
    const result = await getReputation(provider, addr);
    return textResult({ ...result, contract: CONTRACT_ADDRESS, chainId: HSK_CHAIN_ID });
  },
);

// 9. get_risk — pre-settlement counterparty screening. Read-only.
server.tool(
  "get_risk",
  "Counterparty risk check for a prospective payment: deterministic allow/warn/block decision from on-chain history (disputes lost/opened, pending adverse rulings, refund rate, amount-vs-history anomalies, revoked/expired agents, operator blocklist), scoped to the settling instance. Block means the web x402 rail refuses settlement with HTTP 403 and sends no transaction. Same rules as GET /api/risk. Read-only — no PRIVATE_KEY needed.",
  {
    payer: z.string().describe("Payer address (0x + 40 hex)."),
    merchant: z.string().describe("Merchant (invoice creator) address (0x + 40 hex)."),
    amount: z.string().describe('Payment amount in USDC, decimal string, e.g. "0.25".'),
    instance: z.enum(["primary", "mock", "bridged"]).optional().describe("Settling instance (default primary)."),
  },
  async ({ payer, merchant, amount, instance }) => {
    const payerAddr = assertAddress(payer, "payer");
    const merchantAddr = assertAddress(merchant, "merchant");
    const amountRaw = parseUsdc(amount);
    await assertChainId();
    const result = await getRisk(provider, {
      payer: payerAddr,
      merchant: merchantAddr,
      amount: amountRaw,
      instance: (instance ?? "primary") as InstanceKey,
    });
    return textResult({ ...result, amountUsdc: formatUsdc(amountRaw), contract: CONTRACT_ADDRESS, chainId: HSK_CHAIN_ID });
  },
);

// 10. get_hsp_status — HSP (HashKey Smart Payment) onboarding/readiness. Read-only, no chain call.
server.tool(
  "get_hsp_status",
  "HSP (HashKey Smart Payment) readiness: merchant-onboarding state for the hosted x402 Cart Mandate checkout on hashkey-testnet USDC (EIP-3009), whether QA credentials are configured (missing env names only, never values), and the honest claim line. liveHspPaymentClaimed is false until a real QA payment settles and its tx is verified on-chain. Same status as GET /api/hsp on the web demo. Read-only — no PRIVATE_KEY needed, no network call.",
  {},
  async () => {
    return textResult({ ...getHspStatus(), contract: CONTRACT_ADDRESS, chainId: HSK_CHAIN_ID });
  },
);

// ---------------------------------------------------------------------------
// Start (stdio)
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[aevumpay-hsk] MCP server up — contract ${CONTRACT_ADDRESS} on HSK testnet (chain ${HSK_CHAIN_ID}), RPC ${RPC_URL}, key ${PRIVATE_KEY ? "set (writes enabled)" : "NOT set (reads only)"}`,
  );
}

main().catch((err: unknown) => {
  console.error("[aevumpay-hsk] fatal:", err);
  process.exit(1);
});
