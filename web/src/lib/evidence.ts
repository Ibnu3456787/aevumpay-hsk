import { createHash } from "node:crypto";
import { createPublicClient, http, type Address, type Hex } from "viem";
import { aevumPayAbi } from "./aevumPayAbi";
import { getChainIndex, INDEXED_INSTANCES, type IndexedInvoice } from "./chainIndex";
import { defaultNetwork, type Network } from "./env";
import { erc20Abi } from "./hsk";
import { getReputation } from "./reputation";
import { riskReport } from "./risk";
import type { InstanceKey } from "./x402";

/**
 * Per-invoice evidence bundle: a self-contained JSON audit export that a
 * third party can verify against the chain without trusting this server
 * (the /verify page re-reads chain state in the browser and checks every
 * field; `web/scripts/verify-bundle.mjs` does the same from the CLI).
 *
 * The bundle carries a SHA-256 checksum over its canonical JSON (sorted
 * keys, checksum field excluded) so any tampering with the exported file is
 * detectable before chain checks even start.
 */

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function bundleChecksum(bundle: Record<string, unknown>): string {
  const { checksum: _ignored, ...rest } = bundle;
  return createHash("sha256").update(canonicalJson(rest), "utf8").digest("hex");
}

const STATUS_CODE: Record<string, number> = { Open: 0, Paid: 1, Disputed: 2, Released: 3, Refunded: 4, Cancelled: 5 };

function serializeArgs(args: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === "bigint") out[k] = v.toString();
    else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = String(v);
  }
  return out;
}

export async function buildEvidenceBundle(
  net: Network = defaultNetwork,
  invoiceId: Hex,
  instanceHint?: InstanceKey,
): Promise<Record<string, unknown> | null> {
  const index = await getChainIndex(net);
  const inv: IndexedInvoice | undefined = instanceHint
    ? index.invoicesById.get(`${instanceHint}:${invoiceId.toLowerCase()}`)
    : index.invoices.find((i) => i.invoiceId.toLowerCase() === invoiceId.toLowerCase());
  if (!inv) return null;

  const client = createPublicClient({ chain: net.chain, transport: http() });
  const token = (await client.readContract({ address: inv.contract, abi: aevumPayAbi, functionName: "token" })) as Address;
  const [escrowTotal, bondTotal, escrowBalance, solvencyOk, statusCode] = await Promise.all([
    client.readContract({ address: inv.contract, abi: aevumPayAbi, functionName: "escrowTotal" }),
    client.readContract({ address: inv.contract, abi: aevumPayAbi, functionName: "bondTotal" }),
    client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [inv.contract] }),
    client.readContract({ address: inv.contract, abi: aevumPayAbi, functionName: "solvencyOk" }),
    client.readContract({ address: inv.contract, abi: aevumPayAbi, functionName: "statusOf", args: [invoiceId] }),
  ]);

  // Block timestamps for the timeline (one getBlock per distinct block).
  const blocks = [...new Set(inv.timeline.map((e) => e.blockNumber))];
  const timestamps = new Map<string, string>();
  await Promise.all(
    blocks.map(async (b) => {
      const block = await client.getBlock({ blockNumber: b });
      timestamps.set(b.toString(), new Date(Number(block.timestamp) * 1000).toISOString());
    }),
  );

  const [creatorRep, payerRep, risk] = await Promise.all([
    getReputation(net, inv.creator),
    inv.payer ? getReputation(net, inv.payer) : Promise.resolve(null),
    inv.payer
      ? riskReport({ net, payer: inv.payer, merchant: inv.creator, amount: inv.amount, instance: inv.instance })
      : Promise.resolve(null),
  ]);

  const bundle: Record<string, unknown> = {
    bundleVersion: 1,
    generatedAt: new Date().toISOString(),
    network: { chainId: net.chain.id, name: net.chain.name, rpc: net.chain.rpcUrls.default.http[0] },
    instance: inv.instance,
    contract: inv.contract,
    token,
    invoice: {
      invoiceId: inv.invoiceId,
      creator: inv.creator,
      payer: inv.payer ?? null,
      agent: inv.agent ?? null,
      agentOwner: inv.agentOwner ?? null,
      judge: inv.judge,
      amount: inv.amount.toString(),
      memo: inv.memo,
      dueAt: inv.dueAt.toString(),
      status: inv.status,
      statusCode: STATUS_CODE[inv.status] ?? Number(statusCode),
      refundKind: inv.refundKind ?? null,
      releasedViaRuling: inv.releasedViaRuling ?? false,
      createdBlock: inv.createdBlock.toString(),
      createdTx: inv.createdTx,
      dispute: inv.dispute
        ? {
            opener: inv.dispute.opener,
            reason: inv.dispute.reason,
            block: inv.dispute.block.toString(),
            tx: inv.dispute.tx,
            ruling: inv.dispute.ruling
              ? {
                  release: inv.dispute.ruling.release,
                  bond: inv.dispute.ruling.bond.toString(),
                  judge: inv.dispute.ruling.judge,
                  appealUntil: inv.dispute.ruling.appealUntil.toString(),
                  block: inv.dispute.ruling.block.toString(),
                  tx: inv.dispute.ruling.tx,
                }
              : null,
            appeal: inv.dispute.appeal
              ? { appellant: inv.dispute.appeal.appellant, block: inv.dispute.appeal.block.toString(), tx: inv.dispute.appeal.tx }
              : null,
            executed: inv.dispute.executed
              ? { release: inv.dispute.executed.release, fee: inv.dispute.executed.fee.toString(), block: inv.dispute.executed.block.toString(), tx: inv.dispute.executed.tx }
              : null,
            expired: inv.dispute.expired ? { block: inv.dispute.expired.block.toString(), tx: inv.dispute.expired.tx } : null,
          }
        : null,
    },
    timeline: inv.timeline.map((e) => ({
      event: e.name,
      blockNumber: e.blockNumber.toString(),
      blockTimestamp: timestamps.get(e.blockNumber.toString()) ?? null,
      transactionHash: e.transactionHash,
      logIndex: e.logIndex,
      args: serializeArgs(e.args),
    })),
    balancesSnapshot: {
      atBlock: index.latestBlock.toString(),
      escrowTotal: escrowTotal.toString(),
      bondTotal: bondTotal.toString(),
      escrowBalance: escrowBalance.toString(),
      solvencyOk,
      statusCodeOnChain: Number(statusCode),
    },
    reputation: {
      creator: { overall: creatorRep.reputation.overall, merchant: creatorRep.reputation.merchant },
      payer: payerRep ? { overall: payerRep.reputation.overall, payer: payerRep.reputation.payer } : null,
    },
    risk: risk
      ? { decision: risk.decision, reasons: risk.reasons, payer: risk.payer, merchant: risk.merchant, indexBlock: risk.indexBlock }
      : null,
    verification: {
      description:
        "Re-read the chain and compare: statusOf/invoiceOf for the invoice fields, solvencyOk + escrowTotal + bondTotal vs token balanceOf(contract), and a successful receipt at the stated block for every timeline tx. The checksum is SHA-256 over this bundle's canonical JSON (sorted keys, checksum excluded).",
      castCommands: [
        `cast call ${inv.contract} "statusOf(bytes32)(uint8)" ${inv.invoiceId} --rpc-url ${net.chain.rpcUrls.default.http[0]}`,
        `cast call ${inv.contract} "invoiceOf(bytes32)" ${inv.invoiceId} --rpc-url ${net.chain.rpcUrls.default.http[0]}`,
        `cast call ${inv.contract} "solvencyOk()(bool)" --rpc-url ${net.chain.rpcUrls.default.http[0]}`,
        `cast call ${inv.contract} "escrowTotal()(uint256)" --rpc-url ${net.chain.rpcUrls.default.http[0]}`,
        `cast call ${token} "balanceOf(address)(uint256)" ${inv.contract} --rpc-url ${net.chain.rpcUrls.default.http[0]}`,
      ],
      instances: INDEXED_INSTANCES.map((i) => ({ key: i.key, address: i.address, deployBlock: i.deployBlock.toString() })),
    },
  };
  bundle.checksum = bundleChecksum(bundle);
  return bundle;
}
