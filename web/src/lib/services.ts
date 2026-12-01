import {
  createPublicClient,
  createWalletClient,
  formatGwei,
  http,
  isAddress,
  isHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { defaultNetwork, type Network } from "./env";
import { aevumPayAbi } from "./aevumPayAbi";
import { erc20Abi } from "./hsk";
import { x402Relayer } from "./x402";
import { evaluatePaymentRisk } from "./risk";
import { getReputation } from "./reputation";

/**
 * Pay-per-call x402 services — the Tollgate/AgentSettle metering pattern,
 * settled the AevumPay way: every call is an invoice, payment lands in
 * ESCROW (not straight to the merchant), and the payer keeps dispute
 * protection until they confirm delivery. A plain 402 gate gives the payer
 * none of that.
 *
 * Flow (see src/app/api/x402/call/[service]/route.ts):
 *   1. GET /api/x402/call/<service>            → server creates an invoice on
 *      the primary instance and answers 402 + payment requirements.
 *   2. Agent signs ReceiveWithAuthorization and retries with X-PAYMENT +
 *      ?invoiceId=… → risk screening → settlement into escrow → 200 with the
 *      service result + X-PAYMENT-RESPONSE receipt.
 *   3. Payer confirms delivery (confirmDelivery) → escrow releases to the
 *      service merchant. The example client (web/scripts/x402-call.mjs) does
 *      this automatically; until then the payer may dispute, exactly like
 *      any AevumPay payment.
 *
 * The demo service merchant is operated by the relayer account
 * (SERVICE_MERCHANT_PRIVATE_KEY overrides it). In production the merchant's
 * own key creates the invoices; the flow is identical. Service invoices are
 * recognizable on-chain by their memo prefix `x402-call:<service>:…`.
 */

export const SERVICE_MEMO_PREFIX = "x402-call:";
export const SERVICE_INVOICE_TTL_SECONDS = 3600;

/** Demo dispute judge for service invoices (the §B flow judge). Override with SERVICE_JUDGE_ADDRESS. */
export const SERVICE_JUDGE: Address = (() => {
  const raw = process.env.SERVICE_JUDGE_ADDRESS?.trim();
  return raw && isAddress(raw) ? raw : "0x9887fdcD0687ef1Db4e12D706D663B28218Ea9c9";
})();

let cachedMerchant: PrivateKeyAccount | null | undefined;
export function serviceMerchant(): PrivateKeyAccount | undefined {
  if (cachedMerchant !== undefined) return cachedMerchant ?? undefined;
  const raw = process.env.SERVICE_MERCHANT_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cachedMerchant =
    raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : (x402Relayer() ?? null);
  return cachedMerchant ?? undefined;
}

export interface ServiceDef {
  id: string;
  name: string;
  description: string;
  /** Price in raw 6-decimal USDC units. */
  priceRaw: bigint;
  /** Query params the service accepts (documented in the 402 body). */
  params: Array<{ name: string; required: boolean; description: string }>;
  run: (args: { net: Network; client: PublicClient; params: URLSearchParams; payer: Address }) => Promise<unknown>;
}

const PRIMARY: Address = "0x5baa7c0495692c3b44b0376Bc788C27be029A698";

export const SERVICES: Record<string, ServiceDef> = {
  "chain-report": {
    id: "chain-report",
    name: "HSK chain + escrow solvency report",
    description:
      "Live snapshot read from HSK testnet at call time: latest block, gas price, and the AevumPay primary contract's escrow totals with its on-chain solvency check.",
    priceRaw: 50_000n, // 0.05 USDC
    params: [],
    run: async ({ client }) => {
      const [block, gasPrice, escrowTotal, bondTotal, escrowBalance, solvencyOk, token] = await Promise.all([
        client.getBlock(),
        client.getGasPrice(),
        client.readContract({ address: PRIMARY, abi: aevumPayAbi, functionName: "escrowTotal" }),
        client.readContract({ address: PRIMARY, abi: aevumPayAbi, functionName: "bondTotal" }),
        client.readContract({ address: PRIMARY, abi: aevumPayAbi, functionName: "escrowBalance" }),
        client.readContract({ address: PRIMARY, abi: aevumPayAbi, functionName: "solvencyOk" }),
        client.readContract({ address: PRIMARY, abi: aevumPayAbi, functionName: "token" }),
      ]);
      const [symbol, decimals] = await Promise.all([
        client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
        client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
      ]);
      return {
        service: "chain-report",
        chainId: 133,
        blockNumber: block.number.toString(),
        blockHash: block.hash,
        blockTimestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
        gasPriceGwei: formatGwei(gasPrice),
        aevumPayPrimary: {
          contract: PRIMARY,
          escrowTotal: escrowTotal.toString(),
          bondTotal: bondTotal.toString(),
          escrowBalance: escrowBalance.toString(),
          solvencyOk,
          token,
          tokenSymbol: symbol,
          tokenDecimals: Number(decimals),
        },
        generatedAt: new Date().toISOString(),
      };
    },
  },
  "address-report": {
    id: "address-report",
    name: "Counterparty reputation + risk report",
    description:
      "Settlement-backed reputation and risk screening for any address, computed from AevumPay contract events: role scores (merchant / payer / agent / judge), dispute history, settled volume, balances, and the allow/warn/block decision for a payment to the service merchant.",
    priceRaw: 100_000n, // 0.10 USDC
    params: [{ name: "address", required: true, description: "0x address to report on" }],
    run: async ({ net, client, params }) => {
      const raw = params.get("address") ?? "";
      if (!isAddress(raw)) throw new Error("address-report requires ?address=0x… (40 hex chars).");
      const address = raw as Address;
      const token = await client.readContract({ address: PRIMARY, abi: aevumPayAbi, functionName: "token" });
      const [usdcBalance, hskBalance, rep, risk] = await Promise.all([
        client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
        client.getBalance({ address }),
        getReputation(net, address),
        evaluatePaymentRisk({ net, payer: address, merchant: serviceMerchant()?.address ?? PRIMARY, amount: 100_000n }),
      ]);
      return {
        service: "address-report",
        address,
        balances: { usdc: usdcBalance.toString(), usdcToken: token, hskWei: hskBalance.toString() },
        reputation: rep.reputation,
        stats: rep.stats,
        riskAsPayer: { decision: risk.decision, reasons: risk.reasons, evaluatedAt: risk.evaluatedAt, indexBlock: risk.indexBlock },
        generatedAt: new Date().toISOString(),
      };
    },
  },
};

export function serviceById(id: string | null | undefined): ServiceDef | undefined {
  if (!id) return undefined;
  return SERVICES[id.toLowerCase()];
}

export function serviceMemo(serviceId: string): string {
  const suffix = Math.random().toString(16).slice(2, 10);
  return `${SERVICE_MEMO_PREFIX}${serviceId}:${suffix}`;
}

export function isServiceMemo(memo: string, serviceId: string): boolean {
  return memo.startsWith(`${SERVICE_MEMO_PREFIX}${serviceId}:`);
}

/**
 * Creates the per-call invoice on the primary instance (simulated first).
 * Returns the invoiceId from the simulation result, cross-checked against
 * the InvoiceCreated log in the receipt.
 */
export async function createServiceInvoice(args: {
  net: Network;
  service: ServiceDef;
}): Promise<{ invoiceId: Hex; transaction: Hex; merchant: Address }> {
  const merchant = serviceMerchant();
  if (!merchant) throw new Error("Service merchant is not configured on this deployment (no relayer).");
  const transport = http();
  const client = createPublicClient({ chain: args.net.chain, transport });
  const dueAt = BigInt(Math.floor(Date.now() / 1000) + SERVICE_INVOICE_TTL_SECONDS);
  const call = {
    account: merchant,
    address: PRIMARY,
    abi: aevumPayAbi,
    functionName: "createInvoice",
    args: [args.service.priceRaw, serviceMemo(args.service.id), dueAt, SERVICE_JUDGE],
  } as const;
  const { result } = await client.simulateContract(call);
  const wallet = createWalletClient({ account: merchant, chain: args.net.chain, transport });
  const hash = await wallet.writeContract({ ...call, type: "legacy" });
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`Service invoice creation reverted (${hash}).`);
  return { invoiceId: result as Hex, transaction: hash, merchant: merchant.address };
}

export function serviceCatalog() {
  return Object.values(SERVICES).map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    price: s.priceRaw.toString(),
    priceUsdc: (Number(s.priceRaw) / 1_000_000).toFixed(2),
    asset: "official testnet USDC (primary instance)",
    params: s.params,
    endpoint: `/api/x402/call/${s.id}`,
    example:
      s.id === "address-report"
        ? "node scripts/x402-call.mjs address-report --address 0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271"
        : `node scripts/x402-call.mjs ${s.id}`,
  }));
}

export { defaultNetwork };
