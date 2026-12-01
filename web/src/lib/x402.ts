import {
  BaseError,
  createPublicClient,
  createWalletClient,
  http,
  isAddress,
  isHex,
  parseAbi,
  parseSignature,
  verifyTypedData,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { defaultNetwork, type Network } from "./env";
import { aevumPayAbi } from "./aevumPayAbi";
import { eip3009Abi, erc20Abi, receiveWithAuthorizationTypes } from "./hsk";
import { explain } from "./errors";

/**
 * x402 ("HTTP 402 Payment Required") agent payments for AevumPay invoices.
 *
 * The flow an agent runs:
 *   1. GET /api/x402/invoice/<invoiceId>            → 402 + payment requirements (JSON)
 *   2. Sign an EIP-3009 ReceiveWithAuthorization    (typed data described in `extra`)
 *   3. GET again with header  X-PAYMENT: <base64>   → 200 + X-PAYMENT-RESPONSE (settlement)
 *
 * Settlement is the same rail the web checkout's gasless mode uses: this server submits
 * AevumPayHSK.payWithAuthorization as relayer, the contract pulls the exact invoice amount
 * into escrow via receiveWithAuthorization, and the invoice moves Open → Paid. The signed
 * nonce must be AevumPayHSK.authorizationNonce(invoiceId), so an authorization is bound to
 * one invoice on one instance and can never be replayed against another.
 *
 * Two honest differences from vanilla x402 "exact" on EVM, both forced by invoice escrow:
 *  - the authorization type is ReceiveWithAuthorization (only the payee contract can submit
 *    it), not TransferWithAuthorization;
 *  - `payTo` is the AevumPayHSK contract (escrow), not the merchant directly. Funds release
 *    to the merchant on delivery confirmation, exactly like every other AevumPay payment.
 * Everything else follows the x402 v1 shapes: `accepts[]` requirements, the base64
 * X-PAYMENT payload, and the base64 X-PAYMENT-RESPONSE settlement receipt.
 *
 * Instances: the app is configured for one checkout (the primary, official-USDC instance).
 * x402 additionally knows the two other live deployments of the same contract so an agent
 * can pay an invoice on any of them (`?instance=mock|primary|bridged`; without the
 * parameter the endpoint discovers which instance holds the invoice). The settlement token
 * is always read from the instance's own `token()` — never assumed. The bridged-USDC token
 * does not implement EIP-3009, so x402 settlement is unavailable there and the endpoint
 * says so instead of failing obscurely. The primary instance settles through the identical
 * code path the moment its official USDC is funded; the mock instance is where the flow is
 * live-proven today.
 *
 * Safety rails mirror /api/relay: amount read from chain, invoice must be Open, signature
 * verified against the token's EIP-712 domain before anything is sent, authorization nonce
 * must be unused, simulated first, per-IP/per-payer rate limits, daily cap, in-flight lock
 * per invoice. Limits are in-memory (per serverless instance on Vercel) — see the relay
 * route's header note.
 */

export const X402_VERSION = 1;
export const X402_NETWORK = "hsk-testnet";
export const X402_SCHEME = "exact";
const MAX_TIMEOUT_SECONDS = 600;
const MAX_WINDOW_SECONDS = 3600n;
const PER_IP_PER_MINUTE = 20;
const PER_PAYER_PER_MINUTE = 3;
const DAILY_TX_LIMIT = Number(process.env.RELAYER_DAILY_TX_LIMIT ?? 500);
const IN_FLIGHT_MS = 120_000;

export type InstanceKey = "primary" | "mock" | "bridged";

export interface X402Instance {
  key: InstanceKey;
  label: string;
  address: Address;
}

/** The three live AevumPayHSK deployments on HSK testnet (see docs/ONCHAIN-EVIDENCE.md §A). */
const KNOWN_INSTANCES: X402Instance[] = [
  { key: "primary", label: "Primary (official testnet USDC)", address: "0x5baa7c0495692c3b44b0376Bc788C27be029A698" },
  { key: "mock", label: "MockUSDC (EIP-3009 live-proven)", address: "0x1Ae9cd3551C516D7bBfE19C1e1eE0595Fb3c6754" },
  { key: "bridged", label: "Bridged USDC (no EIP-3009)", address: "0xFB77b01cBa416cf5e69B0C774F6C5Dd8C578205c" },
];

/** Instances to try, configured checkout first so discovery matches the web UI's default. */
export function x402Instances(net: Network = defaultNetwork): X402Instance[] {
  const configured = net.checkout?.toLowerCase();
  const ordered = [...KNOWN_INSTANCES].sort((a, b) =>
    a.address.toLowerCase() === configured ? -1 : b.address.toLowerCase() === configured ? 1 : 0,
  );
  if (net.checkout && !ordered.some((i) => i.address.toLowerCase() === configured)) {
    ordered.unshift({ key: "primary", label: "Configured checkout", address: net.checkout });
  }
  return ordered;
}

export function instanceByKey(key: string | null | undefined, net: Network = defaultNetwork): X402Instance | undefined {
  if (!key) return undefined;
  return x402Instances(net).find((i) => i.key === key.toLowerCase());
}

// ---- relayer account (same env contract as /api/relay) ----
let cachedAccount: PrivateKeyAccount | null | undefined;
export function x402Relayer(): PrivateKeyAccount | undefined {
  if (cachedAccount !== undefined) return cachedAccount ?? undefined;
  const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cachedAccount = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  return cachedAccount ?? undefined;
}

// ---- in-memory limits (see header note) ----
const hits = new Map<string, number[]>();
export function x402Limited(bucket: string, max: number): boolean {
  const now = Date.now();
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(bucket, recent);
  if (hits.size > 10_000) {
    for (const [k, times] of hits) if (times.every((t) => now - t >= 60_000)) hits.delete(k);
  }
  return recent.length > max;
}
export const x402Limits = { perIp: PER_IP_PER_MINUTE, perPayer: PER_PAYER_PER_MINUTE };

let day = "";
let sentToday = 0;
function overDailyLimit(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    sentToday = 0;
  }
  return sentToday >= DAILY_TX_LIMIT;
}

const inFlight = new Map<string, number>();
function claimInFlight(key: string): boolean {
  const now = Date.now();
  for (const [k, t] of inFlight) if (now - t > IN_FLIGHT_MS) inFlight.delete(k);
  if (inFlight.has(key)) return false;
  inFlight.set(key, now);
  return true;
}

export function x402ClientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",").at(-1)?.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

// ---- on-chain reads ----

export const STATUS_LABELS = ["Open", "Paid", "Disputed", "Released", "Refunded", "Cancelled", "Expired"] as const;

const tokenMetaAbi = parseAbi([
  "function name() view returns (string)",
  "function version() view returns (string)",
]);

export interface InvoiceState {
  instance: X402Instance;
  token: Address;
  tokenName: string;
  tokenVersion: string;
  tokenDecimals: number;
  eip3009: boolean;
  creator: Address;
  amount: bigint;
  status: number;
  nonce: Hex;
}

/** Reads one instance's view of an invoice. Returns undefined when the invoice doesn't exist there. */
export async function readInvoiceState(
  client: PublicClient,
  instance: X402Instance,
  invoiceId: Hex,
): Promise<InvoiceState | undefined> {
  const invoice = await client.readContract({
    address: instance.address,
    abi: aevumPayAbi,
    functionName: "invoiceOf",
    args: [invoiceId],
  });
  if (invoice.creator === "0x0000000000000000000000000000000000000000") return undefined;
  const [token, status, nonce] = await Promise.all([
    client.readContract({ address: instance.address, abi: aevumPayAbi, functionName: "token" }),
    client.readContract({ address: instance.address, abi: aevumPayAbi, functionName: "statusOf", args: [invoiceId] }),
    client.readContract({ address: instance.address, abi: aevumPayAbi, functionName: "authorizationNonce", args: [invoiceId] }),
  ]);
  const [tokenName, tokenDecimals] = await Promise.all([
    client.readContract({ address: token, abi: erc20Abi, functionName: "name" }),
    client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
  ]);
  // FiatToken exposes version(); MockUSDC hardcodes "2" in its EIP712 domain without the getter.
  let tokenVersion = "2";
  try {
    tokenVersion = await client.readContract({ address: token, abi: tokenMetaAbi, functionName: "version" });
  } catch {
    /* keep the FiatToken-standard "2" */
  }
  // EIP-3009 support probe: authorizationState exists on FiatToken + MockUSDC, absent on the bridged token.
  let eip3009 = false;
  try {
    await client.readContract({
      address: token,
      abi: eip3009Abi,
      functionName: "authorizationState",
      args: ["0x0000000000000000000000000000000000000000", `0x${"00".repeat(32)}` as Hex],
    });
    eip3009 = true;
  } catch {
    eip3009 = false;
  }
  return {
    instance,
    token,
    tokenName,
    tokenVersion,
    tokenDecimals: Number(tokenDecimals),
    eip3009,
    creator: invoice.creator,
    amount: invoice.amount,
    status: Number(status),
    nonce,
  };
}

/** Finds the instance holding an invoice: the requested one, or discovery across all three. */
export async function locateInvoice(
  client: PublicClient,
  invoiceId: Hex,
  requested?: X402Instance,
  net: Network = defaultNetwork,
): Promise<InvoiceState | undefined> {
  const candidates = requested ? [requested] : x402Instances(net);
  for (const instance of candidates) {
    const state = await readInvoiceState(client, instance, invoiceId);
    if (state) return state;
  }
  return undefined;
}

// ---- x402 shapes ----

export interface PaymentRequirements {
  scheme: typeof X402_SCHEME;
  network: typeof X402_NETWORK;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: "application/json";
  payTo: Address;
  maxTimeoutSeconds: number;
  asset: Address;
  extra: {
    name: string;
    version: string;
    chainId: number;
    invoiceId: Hex;
    nonce: Hex;
    authorizationType: "ReceiveWithAuthorization";
    instance: InstanceKey;
    tokenDecimals: number;
    eip3009: boolean;
  };
}

export function paymentRequirements(state: InvoiceState, invoiceId: Hex, resource: string, chainId: number): PaymentRequirements {
  return {
    scheme: X402_SCHEME,
    network: X402_NETWORK,
    maxAmountRequired: state.amount.toString(),
    resource,
    description: `AevumPay invoice ${invoiceId} — exact-amount EIP-3009 payment into escrow on the ${state.instance.key} instance`,
    mimeType: "application/json",
    payTo: state.instance.address,
    maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
    asset: state.token,
    extra: {
      name: state.tokenName,
      version: state.tokenVersion,
      chainId,
      invoiceId,
      nonce: state.nonce,
      authorizationType: "ReceiveWithAuthorization",
      instance: state.instance.key,
      tokenDecimals: state.tokenDecimals,
      eip3009: state.eip3009,
    },
  };
}

export interface X402Authorization {
  from: Address;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}

export interface X402Payment {
  signature: Hex;
  authorization: X402Authorization;
}

const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);

/** Parses the base64 X-PAYMENT header into a typed payment, or an error message. */
export function parsePaymentHeader(header: string | null): { payment: X402Payment } | { error: string } {
  if (!header) return { error: "X-PAYMENT header is required" };
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    return { error: "X-PAYMENT header is not base64-encoded JSON" };
  }
  const p = decoded as Record<string, unknown>;
  if (p.x402Version !== undefined && p.x402Version !== X402_VERSION) {
    return { error: `Unsupported x402Version ${String(p.x402Version)}; this endpoint speaks x402 v${X402_VERSION}` };
  }
  if (p.scheme !== undefined && p.scheme !== X402_SCHEME) return { error: `Unsupported scheme ${String(p.scheme)}` };
  if (p.network !== undefined && p.network !== X402_NETWORK) return { error: `Unsupported network ${String(p.network)}` };
  const payload = p.payload as Record<string, unknown> | undefined;
  const auth = payload?.authorization as Record<string, unknown> | undefined;
  if (!payload || !auth) return { error: "X-PAYMENT payload must carry { signature, authorization }" };
  const { signature } = payload;
  const { from, to, value, validAfter, validBefore, nonce } = auth;
  if (
    !(typeof signature === "string" && isHex(signature) && signature.length === 132) ||
    !(typeof from === "string" && isAddress(from)) ||
    !(typeof to === "string" && isAddress(to)) ||
    !isUint(value) || !isUint(validAfter) || !isUint(validBefore) ||
    !(typeof nonce === "string" && isHex(nonce) && nonce.length === 66)
  ) {
    return { error: "Malformed authorization in X-PAYMENT payload" };
  }
  return {
    payment: {
      signature: signature as Hex,
      authorization: {
        from: from as Address,
        to: to as Address,
        value: BigInt(value),
        validAfter: BigInt(validAfter),
        validBefore: BigInt(validBefore),
        nonce: nonce as Hex,
      },
    },
  };
}

export type SettleResult =
  | { ok: true; transaction: Hex; payer: Address; statusAfter: number }
  | { ok: false; status: number; error: string };

export type VerifyResult = { ok: true; payer: Address } | { ok: false; status: number; error: string };

/**
 * Verifies an x402 payment against the chain WITHOUT broadcasting: binding
 * checks, EIP-712 signature recovery, replay check, fresh status read, and a
 * full payWithAuthorization simulation. Used directly by the approval queue
 * (hold → owner approves → settle) and as the first half of settlement.
 */
export async function verifyX402Payment(args: {
  net: Network;
  state: InvoiceState;
  invoiceId: Hex;
  payment: X402Payment;
}): Promise<VerifyResult> {
  const { net, state, invoiceId, payment } = args;
  const { authorization: auth, signature } = payment;
  const bad = (error: string, status = 422): VerifyResult => ({ ok: false, status, error });

  if (!state.eip3009) {
    return bad("This invoice's asset does not implement EIP-3009, so x402 settlement is unavailable for it. Pay via the standard (approve + pay) flow instead.");
  }
  if (auth.to.toLowerCase() !== state.instance.address.toLowerCase()) {
    return bad(`Authorization "to" must be the AevumPay escrow contract ${state.instance.address}.`);
  }
  if (auth.value !== state.amount) {
    return bad(`Authorization value ${auth.value} does not match the invoice amount ${state.amount}. AevumPay only accepts the exact invoice amount.`);
  }
  if (auth.nonce.toLowerCase() !== state.nonce.toLowerCase()) {
    return bad("Authorization nonce does not match this invoice's authorizationNonce. Sign with the nonce from the 402 requirements.");
  }
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (auth.validAfter > now) return bad("Authorization is not yet valid (validAfter is in the future).");
  if (auth.validBefore <= now) return bad("Authorization has expired (validBefore is in the past). Sign again.");
  if (auth.validBefore > now + MAX_WINDOW_SECONDS) return bad("Authorization window is too long (max 1 hour).");

  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });

  // The signature must recover to `from` under the token's own EIP-712 domain.
  let signatureOk = false;
  try {
    signatureOk = await verifyTypedData({
      address: auth.from,
      domain: { name: state.tokenName, version: state.tokenVersion, chainId: net.chain.id, verifyingContract: state.token },
      types: receiveWithAuthorizationTypes,
      primaryType: "ReceiveWithAuthorization",
      message: auth,
      signature,
    });
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) return bad("Signature does not verify for this authorization. Sign the ReceiveWithAuthorization typed data from the 402 requirements with the payer key.");

  // Replay protection on top of the on-chain nonce: a used authorization is refused before any gas is spent.
  const used = await client.readContract({
    address: state.token,
    abi: eip3009Abi,
    functionName: "authorizationState",
    args: [auth.from, auth.nonce],
  });
  if (used) return bad("This authorization was already used. Each authorization settles at most once.", 409);

  // Re-read status right before settling; the invoice may have been paid since the 402 was issued.
  const status = await client.readContract({
    address: state.instance.address,
    abi: aevumPayAbi,
    functionName: "statusOf",
    args: [invoiceId],
  });
  if (Number(status) !== 0) {
    return bad(`Invoice is ${STATUS_LABELS[Number(status)] ?? "not Open"} and can no longer be paid.`, 409);
  }

  // Full simulation (sender-independent: the escrow contract is the token's
  // counterparty either way). Simulate as the relayer when configured.
  try {
    const { v, r, s, yParity } = parseSignature(signature);
    const vNum = v !== undefined ? Number(v) : 27 + (yParity ?? 0);
    await client.simulateContract({
      account: x402Relayer() ?? auth.from,
      address: state.instance.address,
      abi: aevumPayAbi,
      functionName: "payWithAuthorization",
      args: [invoiceId, auth.from, auth.validAfter, auth.validBefore, vNum, r, s],
    });
  } catch (e) {
    return bad(explain(e));
  }
  return { ok: true, payer: auth.from };
}

/**
 * Verifies an x402 payment against the chain and settles it via payWithAuthorization.
 * Every check fails closed with a 4xx; nothing is broadcast until the signature, the
 * invoice binding, and a full simulation have all passed.
 */
export async function settleX402Payment(args: {
  net: Network;
  state: InvoiceState;
  invoiceId: Hex;
  payment: X402Payment;
}): Promise<SettleResult> {
  const { net, state, invoiceId, payment } = args;
  const { authorization: auth, signature } = payment;
  const bad = (error: string, status = 422): SettleResult => ({ ok: false, status, error });

  const verified = await verifyX402Payment(args);
  if (!verified.ok) return verified;

  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });

  const account = x402Relayer();
  if (!account) {
    return { ok: false, status: 503, error: "x402 settlement is not configured on this deployment (no relayer). The 402 requirements above remain valid for a self-submitted payWithAuthorization." };
  }
  if (overDailyLimit()) return { ok: false, status: 503, error: "The relayer reached its daily limit. Try again tomorrow." };

  const flightKey = `${net.chain.id}:${state.instance.address.toLowerCase()}:${invoiceId.toLowerCase()}`;
  if (!claimInFlight(flightKey)) return bad("This invoice is already being settled.", 409);
  try {
    let v: bigint | undefined, r: Hex, s: Hex, yParity: number | undefined;
    ({ v, r, s, yParity } = parseSignature(signature));
    const vNum = v !== undefined ? Number(v) : 27 + (yParity ?? 0);
    const call = {
      account,
      address: state.instance.address,
      abi: aevumPayAbi,
      functionName: "payWithAuthorization",
      args: [invoiceId, auth.from, auth.validAfter, auth.validBefore, vNum, r, s],
    } as const;
    await client.simulateContract(call);
    const wallet = createWalletClient({ account, chain: net.chain, transport });
    const hash = await wallet.writeContract({ ...call, type: "legacy" });
    sentToday++;
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (receipt.status !== "success") {
      inFlight.delete(flightKey);
      return bad(`Settlement transaction ${hash} reverted on-chain. No funds moved.`, 502);
    }
    const statusAfter = await client.readContract({
      address: state.instance.address,
      abi: aevumPayAbi,
      functionName: "statusOf",
      args: [invoiceId],
    });
    inFlight.delete(flightKey);
    return { ok: true, transaction: hash, payer: auth.from, statusAfter: Number(statusAfter) };
  } catch (e) {
    inFlight.delete(flightKey);
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
      console.error("[x402] relayer is out of gas", account.address);
      return { ok: false, status: 503, error: "The relayer is out of gas. Try again later." };
    }
    return bad(explain(e));
  }
}

/** Base64 settlement receipt for the X-PAYMENT-RESPONSE header (x402 v1 shape). */
export function paymentResponseHeader(result: { transaction: Hex; payer: Address }): string {
  return Buffer.from(
    JSON.stringify({ success: true, transaction: result.transaction, network: X402_NETWORK, payer: result.payer }),
    "utf8",
  ).toString("base64");
}
