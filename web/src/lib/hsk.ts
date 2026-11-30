// HSK Chain helpers for AevumPay HSK — replaces the QDay `@aevum-kit/aevum`
// package. Everything here is local so the web app has no workspace deps.
//
// Verified live 30 Nov 2026:
//  - RPC https://testnet.hsk.xyz (chain 133, gas ~1 gwei); the DoraHacks-listed
//    hashkeychain-testnet.alt.technology endpoint is DEAD — never use it.
//  - Testnet USDC 0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6: name "USD Coin",
//    symbol USDC, 6 decimals, version "2", EIP-3009 (Circle FiatToken).
//  - Multicall3 exists at the canonical address.
//  - eth_getLogs: read in ≤1,000-block chunks to stay safe (same as Aevum).

import { defineChain, parseAbi, type AbiEvent, type Address, type GetLogsReturnType, type PublicClient } from "viem";

/** HSK Chain testnet (HashKey Chain). */
export const hskTestnet = defineChain({
  id: 133,
  name: "HSK Chain Testnet",
  nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://testnet.hsk.xyz"] },
  },
  blockExplorers: {
    default: { name: "HSK Explorer", url: "https://testnet-explorer.hskchain.net" },
  },
  contracts: {
    multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" },
  },
  testnet: true,
});

/** Largest block range a single eth_getLogs call may cover. */
export const MAX_LOG_RANGE = 1000n;

export const links = {
  explorer: "https://testnet-explorer.hskchain.net",
  faucetWeb: "https://faucet.hskchain.net/faucet",
  docs: "https://hashkey-merchant.github.io/",
} as const;

export function txUrl(hash: string): string {
  return `${links.explorer}/tx/${hash}`;
}

export function addressUrl(address: string): string {
  return `${links.explorer}/address/${address}`;
}

/** Testnet USDC on HSK Chain: Circle FiatToken, 6 decimals, EIP-3009. */
export const USDC_ADDRESS: Address = "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6";
export const USDC_DECIMALS = 6;
/** Testnet USDT on HSK Chain (Permit2, listed in the HSP docs). */
export const USDT_ADDRESS: Address = "0x372325443233fEbaC1F6998aC750276468c83CC6";

/** EIP-712 domain of testnet USDC. Name "USD Coin", version "2" (verified live). */
export function usdcDomain(chainId: number, verifyingContract: Address) {
  return { name: "USD Coin", version: "2", chainId, verifyingContract } as const;
}

export const erc20Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

export const eip3009Abi = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

/** EIP-712 types for the message a buyer signs to pay `AevumPayHSK.payWithAuthorization`. */
export const receiveWithAuthorizationTypes = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export interface AevumPayAuthorization {
  from: Address;
  /** Must be the AevumPayHSK contract. */
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  /** Must be `AevumPayHSK.authorizationNonce(invoiceId)`. */
  nonce: `0x${string}`;
}

/**
 * Typed data for `signTypedData` (viem / wagmi). Pass the result straight to the wallet.
 *
 *   const sig = await walletClient.signTypedData({ account, ...aevumPayTypedData(...) })
 */
export function aevumPayTypedData(chainId: number, token: Address, message: AevumPayAuthorization) {
  return {
    domain: usdcDomain(chainId, token),
    types: receiveWithAuthorizationTypes,
    primaryType: "ReceiveWithAuthorization" as const,
    message,
  };
}

/** A signature window that is valid at once (validAfter = 0, so clock drift can't reject it) and lasts `seconds`. */
export function authorizationWindow(seconds = 600, nowMs = Date.now()) {
  const now = BigInt(Math.floor(nowMs / 1000));
  return { validAfter: 0n, validBefore: now + BigInt(seconds) };
}

export interface ChunkedLogsArgs<E extends AbiEvent> {
  address: Address;
  event: E;
  args?: Record<string, unknown>;
  fromBlock: bigint;
  toBlock?: bigint;
  /** Blocks per request. */
  step?: bigint;
  /** Called after each chunk; handy for a progress bar. */
  onProgress?: (done: bigint, total: bigint) => void;
}

/**
 * eth_getLogs over any range, split into ≤1,000-block requests.
 * Requests run one after another to stay friendly with the public RPC.
 */
export async function getLogsChunked<E extends AbiEvent>(
  client: PublicClient,
  { address, event, args, fromBlock, toBlock, step = MAX_LOG_RANGE, onProgress }: ChunkedLogsArgs<E>,
): Promise<GetLogsReturnType<E>> {
  if (step < 1n || step > MAX_LOG_RANGE) throw new Error(`step must be between 1 and ${MAX_LOG_RANGE}`);
  const end = toBlock ?? (await client.getBlockNumber());
  const total = end >= fromBlock ? end - fromBlock + 1n : 0n;
  const out: unknown[] = [];
  for (let start = fromBlock; start <= end; start += step) {
    const stop = start + step - 1n > end ? end : start + step - 1n;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const logs = await client.getLogs({ address, event, args, fromBlock: start, toBlock: stop } as any);
    out.push(...logs);
    onProgress?.(stop - fromBlock + 1n, total);
  }
  return out as GetLogsReturnType<E>;
}
