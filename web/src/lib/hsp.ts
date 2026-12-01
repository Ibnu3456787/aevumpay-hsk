import { createHash, createHmac, createSign, createVerify, generateKeyPairSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * HSP (HashKey Smart Payment) readiness adapter — server-only.
 *
 * HSP is HashKey's hosted x402 checkout: the merchant builds a Cart Mandate,
 * signs it as an ES256K JWT (`merchant_authorization`), and POSTs it to the
 * HSP Merchant API with HMAC-SHA256 request signing. HSP returns a hosted
 * `payment_url`; the payer settles there (x402 v2; EIP-3009 for USDC), and
 * the payment walks payment-required → submitted → verified → processing →
 * included → safe → finalized (or failed). The merchant polls
 * GET /merchant/payments or receives webhooks at included/safe/finalized/failed.
 *
 * This module is the TypeScript port of the standalone `hsp/` package in this
 * repo (16/16 offline tests, crypto cross-checked vs openssl). It is INERT
 * until merchant onboarding completes: without `HSP_APP_KEY` /
 * `HSP_APP_SECRET` / `HSP_MERCHANT_PRIVATE_KEY_PEM` every live call throws
 * `HspNotConfiguredError` and the /api/hsp routes answer with an explicit
 * "onboarding pending" status. **No live HSP payment is claimed anywhere in
 * this app until a real QA payment settles through this adapter.**
 *
 * Testnet-only guard: the base URL defaults to the QA host
 * (https://merchant-qa.hashkeymerchant.com). Any other host is refused unless
 * HSP_ALLOW_NON_QA=true is set deliberately — this demo never touches
 * mainnet HSP (staging/production hosts serve mainnet tokens only).
 *
 * Settlement target: hashkey-testnet (chain 133), official testnet USDC
 * 0x8FE3…53c6 via EIP-3009 — the same asset/instance this app already settles
 * on-chain. Docs mirrored in `hsp/docs/` (source: hashkey-merchant.github.io).
 */

export const HSP_QA_BASE_URL = "https://merchant-qa.hashkeymerchant.com";
export const HSP_API_PREFIX = "/api/v1";
export const HSP_X402_METHOD = "https://www.x402.org/";

/** QA settlement networks from the HSP onboarding docs (testnet table). */
export const HSP_TESTNETS = {
  "hashkey-testnet": {
    chainId: 133,
    usdc: "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6",
    usdt: "0x372325443233fEbaC1F6998aC750276468c83CC6",
  },
  sepolia: {
    chainId: 11155111,
    usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    usdt: "0xff5588b3b38dff1b4b49bfdcbf985e84d8751a0e",
  },
  "base-sepolia": {
    chainId: 84532,
    usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    usdt: null,
  },
} as const;

export type HspNetworkKey = keyof typeof HSP_TESTNETS;

export class HspNotConfiguredError extends Error {
  missing: string[];
  constructor(missing: string[]) {
    super(
      `HSP QA onboarding pending — missing ${missing.join(", ")}. ` +
        "Merchant onboarding (HashKey ops invite → console app) is required before any live HSP call. No live HSP payment is claimed.",
    );
    this.name = "HspNotConfiguredError";
    this.missing = missing;
  }
}

export class HspApiError extends Error {
  code: number;
  httpStatus: number;
  constructor(code: number, msg: string, httpStatus: number) {
    super(`HSP API error code=${code} http=${httpStatus}: ${msg}`);
    this.name = "HspApiError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

// ---------------------------------------------------------------------------
// Config (read lazily so tests and deploys see current env)
// ---------------------------------------------------------------------------

export interface HspConfig {
  baseUrl: string;
  appKey: string | null;
  appSecret: string | null;
  merchantPrivateKeyPem: string | null;
  merchantName: string;
  maxOrderUsd: number;
  allowNonQa: boolean;
}

function pemFromEnv(v: string | undefined): string | null {
  if (!v || !v.trim()) return null;
  // Vercel env values often carry literal "\n" escapes instead of newlines.
  return v.includes("\\n") ? v.replace(/\\n/g, "\n") : v;
}

export function hspConfig(): HspConfig {
  return {
    baseUrl: (process.env.HSP_QA_BASE_URL?.trim() || HSP_QA_BASE_URL).replace(/\/$/, ""),
    appKey: process.env.HSP_APP_KEY?.trim() || null,
    appSecret: process.env.HSP_APP_SECRET?.trim() || null,
    merchantPrivateKeyPem: pemFromEnv(process.env.HSP_MERCHANT_PRIVATE_KEY_PEM),
    merchantName: process.env.HSP_MERCHANT_NAME?.trim() || "ModtDoctor Team",
    maxOrderUsd: Number(process.env.HSP_MAX_ORDER_USD ?? 100),
    allowNonQa: process.env.HSP_ALLOW_NON_QA === "true",
  };
}

/** Names of the env vars still missing for a live QA order. Never returns values. */
export function hspMissingConfig(cfg: HspConfig = hspConfig()): string[] {
  const missing: string[] = [];
  if (!cfg.appKey) missing.push("HSP_APP_KEY");
  if (!cfg.appSecret) missing.push("HSP_APP_SECRET");
  if (!cfg.merchantPrivateKeyPem) missing.push("HSP_MERCHANT_PRIVATE_KEY_PEM");
  return missing;
}

export function assertQaBaseUrl(cfg: HspConfig): void {
  if (cfg.baseUrl !== HSP_QA_BASE_URL && !cfg.allowNonQa) {
    throw new Error(
      `HSP: refusing non-QA base URL (${cfg.baseUrl}). This demo is testnet-only; set HSP_ALLOW_NON_QA=true only for a deliberate staging/production integration.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Canonical JSON + hashing (RFC 8785 subset — see hsp/src/canonicalJson.mjs)
// ---------------------------------------------------------------------------

export function sortKeys(val: unknown): unknown {
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(sortKeys);
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(val as Record<string, unknown>).sort()) {
    sorted[key] = sortKeys((val as Record<string, unknown>)[key]);
  }
  return sorted;
}

export function canonicalStringify(val: unknown): string {
  return JSON.stringify(sortKeys(val));
}

export function sha256Hex(str: string): string {
  return createHash("sha256").update(str, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// Decimal-string money helpers (gateway compares decimals numerically)
// ---------------------------------------------------------------------------

export function decAdd(a: string, b: string): string {
  const toCents = (s: string): bigint => {
    const [whole, frac = ""] = String(s).split(".");
    return BigInt(whole) * 100n + BigInt((frac + "00").slice(0, 2).padEnd(2, "0"));
  };
  const sum = toCents(a) + toCents(b);
  return `${sum / 100n}.${(sum % 100n).toString().padStart(2, "0")}`;
}

export function decSum(values: string[]): string {
  return values.reduce((acc, v) => decAdd(acc, v), "0.00");
}

export function decEq(a: string, b: string): boolean {
  return decAdd(a, "0.00") === decAdd(b, "0.00");
}

// ---------------------------------------------------------------------------
// ES256K JWT (merchant_authorization)
// ---------------------------------------------------------------------------

export interface MerchantJwtClaims {
  iss: string;
  sub: string;
  aud: string;
  iat: number;
  exp: number;
  jti: string;
  cart_hash: string;
}

/** Generate a merchant secp256k1 keypair (onboarding step 1). Private key: store mode 600, never commit. */
export function generateMerchantKeypair(): { privateKeyPem: string; publicKeyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "secp256k1" });
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) as string,
  };
}

export function signES256K(claims: MerchantJwtClaims, privateKeyPem: string): string {
  const header = { alg: "ES256K", typ: "JWT" };
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const sig = createSign("SHA256")
    .update(signingInput)
    .sign({ key: privateKeyPem, dsaEncoding: "ieee-p1363" });
  return `${signingInput}.${Buffer.from(sig).toString("base64url")}`;
}

export function verifyES256K(
  token: string,
  publicKeyPem: string,
): { valid: boolean; header: Record<string, unknown> | null; claims: MerchantJwtClaims | null } {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return { valid: false, header: null, claims: null };
    const [h, p, s] = parts;
    const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8")) as Record<string, unknown>;
    const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as MerchantJwtClaims;
    if (header.alg !== "ES256K") return { valid: false, header, claims };
    const ok = createVerify("SHA256")
      .update(`${h}.${p}`)
      .verify({ key: publicKeyPem, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
    return { valid: ok, header, claims };
  } catch {
    return { valid: false, header: null, claims: null };
  }
}

// ---------------------------------------------------------------------------
// HMAC-SHA256 request signing
// ---------------------------------------------------------------------------

export function newNonce(): string {
  return randomBytes(16).toString("hex");
}

export function hspBodyHash(body: unknown): string {
  if (body === undefined || body === null) return "";
  return sha256Hex(canonicalStringify(body));
}

export interface SignedRequest {
  headers: Record<string, string>;
  message: string;
  signature: string;
}

export function signHspRequest(opts: {
  method: string;
  path: string;
  query?: string;
  body?: unknown;
  appKey: string;
  appSecret: string;
  timestamp?: number;
  nonce?: string;
}): SignedRequest {
  const { method, path, query = "", body, appKey, appSecret } = opts;
  if (!appKey || !appSecret) throw new Error("HSP: appKey and appSecret are required (merchant onboarding not complete)");
  const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000);
  const nonce = opts.nonce ?? newNonce();
  const hash = hspBodyHash(body);
  const message = `${method.toUpperCase()}\n${path}\n${query}\n${hash}\n${timestamp}\n${nonce}`;
  const signature = createHmac("sha256", appSecret).update(message, "utf8").digest("hex");
  return {
    headers: {
      "Content-Type": "application/json",
      "X-App-Key": appKey,
      "X-Signature": signature,
      "X-Timestamp": String(timestamp),
      "X-Nonce": nonce,
    },
    message,
    signature,
  };
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

// ---------------------------------------------------------------------------
// Cart Mandate builder
// ---------------------------------------------------------------------------

export interface CartMandateContents {
  id: string;
  user_cart_confirmation_required: boolean;
  payment_request: {
    method_data: Array<{
      supported_methods: string;
      data: {
        x402Version: number;
        network: string;
        chain_id: number;
        contract_address: string;
        pay_to: string;
        coin: string;
      };
    }>;
    details: {
      id: string;
      display_items: Array<{ label: string; amount: { currency: string; value: string } }>;
      total: { label: string; amount: { currency: string; value: string } };
      modifiers?: Array<{
        supported_methods: string;
        data: { method_data_indexes: number[] };
        additional_display_items: Array<{ label: string; amount: { currency: string; value: string } }>;
        total: { label: string; amount: { currency: string; value: string } };
      }>;
    };
  };
  cart_expiry: string;
  merchant_name: string;
}

export interface CartMandateBody {
  cart_mandate: { contents: CartMandateContents; merchant_authorization: string };
  redirect_url?: string;
}

function validateAmounts(details: CartMandateContents["payment_request"]["details"]): void {
  const items = details.display_items ?? [];
  if (items.length > 0) {
    const sum = decSum(items.map((i) => i.amount.value));
    if (!decEq(sum, details.total.amount.value)) {
      throw new Error(`HSP cart: sum(display_items)=${sum} != total=${details.total.amount.value}`);
    }
  }
  for (const mod of details.modifiers ?? []) {
    const add = mod.additional_display_items ?? [];
    if (add.length === 0) throw new Error("HSP cart: modifier additional_display_items must be non-empty");
    if (mod.total) {
      const expected = decAdd(details.total.amount.value, decSum(add.map((i) => i.amount.value)));
      if (!decEq(mod.total.amount.value, expected)) {
        throw new Error(`HSP cart: modifier total=${mod.total.amount.value} != details.total + additional=${expected}`);
      }
      if (decEq(mod.total.amount.value, "0.00")) throw new Error("HSP cart: modifier total must be > 0");
    }
  }
}

export interface BuildCartMandateOptions {
  orderId: string;
  payTo: string;
  items: Array<{ label: string; value: string }>;
  total: string;
  merchantName: string;
  privateKeyPem: string;
  network?: HspNetworkKey;
  coin?: "USDC" | "USDT";
  expiryHours?: number;
  redirectUrl?: string;
  serviceFee?: string;
  now?: { iat: number; jti: string };
}

/**
 * Build a signed HSP Cart Mandate. Defaults to hashkey-testnet USDC — the
 * chain/token pair on our merchant registration. Amount validation mirrors
 * the gateway (violations return HTTP 400 / code 10001 there).
 */
export function buildCartMandate(opts: BuildCartMandateOptions): {
  body: CartMandateBody;
  cartHash: string;
  jwt: string;
  contents: CartMandateContents;
} {
  const {
    orderId,
    payTo,
    items,
    total,
    merchantName,
    privateKeyPem,
    network = "hashkey-testnet",
    coin = "USDC",
    expiryHours = 2,
    redirectUrl,
    serviceFee,
    now,
  } = opts;
  if (!orderId) throw new Error("HSP cart: orderId is required");
  if (!/^0x[0-9a-fA-F]{40}$/.test(payTo ?? "")) throw new Error("HSP cart: payTo must be an address");
  if (!merchantName) throw new Error("HSP cart: merchantName is required");
  if (!privateKeyPem) throw new Error("HSP cart: privateKeyPem is required");
  if (!items || items.length === 0) throw new Error("HSP cart: at least one line item is required");
  const net = HSP_TESTNETS[network];
  const token = coin === "USDC" ? net.usdc : net.usdt;
  if (!token) throw new Error(`HSP cart: ${coin} is not offered on ${network} in the QA testnet table`);

  const displayItems = items.map((it) => ({ label: it.label, amount: { currency: "USD", value: String(it.value) } }));
  const details: CartMandateContents["payment_request"]["details"] = {
    id: `PAY-REQ-${orderId}`,
    display_items: displayItems,
    total: { label: "Total", amount: { currency: "USD", value: String(total) } },
  };
  if (serviceFee !== undefined) {
    details.modifiers = [
      {
        supported_methods: HSP_X402_METHOD,
        data: { method_data_indexes: [0] },
        additional_display_items: [{ label: "Service fee", amount: { currency: "USD", value: String(serviceFee) } }],
        total: { label: "Amount due", amount: { currency: "USD", value: decAdd(total, serviceFee) } },
      },
    ];
  }
  validateAmounts(details);

  const iat = now?.iat ?? Math.floor(Date.now() / 1000);
  const expiry = new Date((iat + expiryHours * 3600) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const contents: CartMandateContents = {
    id: orderId,
    user_cart_confirmation_required: true,
    payment_request: {
      method_data: [
        {
          supported_methods: HSP_X402_METHOD,
          data: {
            x402Version: 2,
            network,
            chain_id: net.chainId,
            contract_address: token,
            pay_to: payTo,
            coin,
          },
        },
      ],
      details,
    },
    cart_expiry: expiry,
    merchant_name: merchantName,
  };

  const cartHash = sha256Hex(canonicalStringify(contents));
  const jwt = signES256K(
    {
      iss: merchantName,
      sub: merchantName,
      aud: "HashkeyMerchant",
      iat,
      exp: iat + 3600,
      jti: now?.jti ?? `JWT-${iat}-${Math.random().toString(36).slice(2, 10)}`,
      cart_hash: cartHash,
    },
    privateKeyPem,
  );

  const body: CartMandateBody = { cart_mandate: { contents, merchant_authorization: jwt } };
  if (redirectUrl) body.redirect_url = redirectUrl;
  return { body, cartHash, jwt, contents };
}

// ---------------------------------------------------------------------------
// Merchant API client (env-gated; throws until onboarding completes)
// ---------------------------------------------------------------------------

export interface HspOrderResult {
  payment_request_id: string;
  payment_url: string;
  multi_pay: boolean;
}

export interface HspPaymentRecord {
  content_id?: string;
  payment_request_id?: string;
  request_id?: string;
  flow_id?: string;
  status?: string;
  status_reason?: string;
  tx_signature?: string;
  payer_address?: string;
  to_pay_address?: string;
  token?: string;
  token_address?: string;
  chain?: string;
  network?: string;
  extra_protocol?: string;
  pay_amount?: string;
  usd_pay_amount?: string;
  included_at?: string;
  completed_at?: string;
  [key: string]: unknown;
}

export class HSPClient {
  private cfg: HspConfig;
  private fetchImpl: typeof fetch;

  constructor(cfg: HspConfig = hspConfig(), fetchImpl: typeof fetch = fetch) {
    this.cfg = cfg;
    this.fetchImpl = fetchImpl;
  }

  get configured(): boolean {
    return Boolean(this.cfg.appKey && this.cfg.appSecret);
  }

  async request<T>(method: string, path: string, query = "", body?: unknown): Promise<T> {
    if (!this.configured) throw new HspNotConfiguredError(hspMissingConfig(this.cfg));
    assertQaBaseUrl(this.cfg);
    const { headers } = signHspRequest({
      method,
      path: `${HSP_API_PREFIX}${path}`,
      query,
      body,
      appKey: this.cfg.appKey as string,
      appSecret: this.cfg.appSecret as string,
    });
    const url = `${this.cfg.baseUrl}${HSP_API_PREFIX}${path}${query ? `?${query}` : ""}`;
    const res = await this.fetchImpl(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as { code?: number; msg?: string; data?: T } | null;
    if (!res.ok || !json || json.code !== 0) {
      throw new HspApiError(json?.code ?? -1, json?.msg ?? `HTTP ${res.status}`, res.status);
    }
    return json.data as T;
  }

  createOrder(body: CartMandateBody): Promise<HspOrderResult> {
    return this.request<HspOrderResult>("POST", "/merchant/orders", "", body);
  }

  createReusableOrder(body: CartMandateBody): Promise<HspOrderResult> {
    return this.request<HspOrderResult>("POST", "/merchant/orders/reusable", "", body);
  }

  queryPayments(filter: { cartMandateId?: string; paymentRequestId?: string; flowId?: string }): Promise<HspPaymentRecord | HspPaymentRecord[]> {
    const params = new URLSearchParams();
    if (filter.cartMandateId) params.set("cart_mandate_id", filter.cartMandateId);
    else if (filter.paymentRequestId) params.set("payment_request_id", filter.paymentRequestId);
    else if (filter.flowId) params.set("flow_id", filter.flowId);
    else throw new Error("HSP queryPayments: exactly one of cartMandateId/paymentRequestId/flowId is required");
    return this.request<HspPaymentRecord | HspPaymentRecord[]>("GET", "/merchant/payments", params.toString());
  }
}

// ---------------------------------------------------------------------------
// Order creation guard used by /api/hsp/orders
// ---------------------------------------------------------------------------

export interface CreateHspOrderInput {
  amountUsd: string;
  payTo: string;
  label?: string;
  orderId?: string;
  redirectUrl?: string;
  serviceFeeUsd?: string;
  network?: HspNetworkKey;
}

export async function createHspQaOrder(
  input: CreateHspOrderInput,
  cfg: HspConfig = hspConfig(),
  fetchImpl: typeof fetch = fetch,
): Promise<{ order: HspOrderResult; cartMandateId: string; cartHash: string }> {
  const missing = hspMissingConfig(cfg);
  if (missing.length > 0) throw new HspNotConfiguredError(missing);
  assertQaBaseUrl(cfg);
  const amount = Number(input.amountUsd);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("HSP order: amountUsd must be a positive decimal string");
  if (amount > cfg.maxOrderUsd) throw new Error(`HSP order: amountUsd exceeds the QA safety cap of ${cfg.maxOrderUsd} USD`);
  const orderId = input.orderId?.trim() || `APHSK-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString("hex").toUpperCase()}`;
  const { body, cartHash } = buildCartMandate({
    orderId,
    payTo: input.payTo,
    items: [{ label: input.label?.trim() || "AevumPay HSK invoice", value: input.amountUsd }],
    total: input.amountUsd,
    merchantName: cfg.merchantName,
    privateKeyPem: cfg.merchantPrivateKeyPem as string,
    network: input.network,
    redirectUrl: input.redirectUrl,
    serviceFee: input.serviceFeeUsd,
  });
  const client = new HSPClient(cfg, fetchImpl);
  const order = await client.createOrder(body);
  return { order, cartMandateId: orderId, cartHash };
}

// ---------------------------------------------------------------------------
// Webhook verification
// ---------------------------------------------------------------------------

export const HSP_TERMINAL_STATUSES = new Set(["payment-finalized", "payment-failed"]);
export const HSP_WEBHOOK_STATUSES = ["payment-included", "payment-safe", "payment-finalized", "payment-failed"] as const;

export function verifyHspWebhookSignature(opts: {
  signatureHeader: string | null;
  rawBody: string;
  appSecret: string;
  now?: number;
}): { valid: boolean; reason?: string; timestamp?: number } {
  const { signatureHeader, rawBody, appSecret } = opts;
  if (!signatureHeader) return { valid: false, reason: "missing X-Signature header" };
  let t: number | null = null;
  let v1: string | null = null;
  for (const part of signatureHeader.split(",")) {
    const [k, v] = part.split("=");
    if (k === "t") t = Number(v);
    if (k === "v1") v1 = v;
  }
  if (!t || !v1) return { valid: false, reason: "malformed X-Signature header" };
  const ts = Math.floor(opts.now ?? Date.now() / 1000);
  if (Math.abs(ts - t) > 300) return { valid: false, reason: "timestamp out of tolerance", timestamp: t };
  const expected = createHmac("sha256", appSecret).update(`${t}.${rawBody}`, "utf8").digest("hex");
  if (!safeEqualHex(expected, v1)) return { valid: false, reason: "signature mismatch", timestamp: t };
  return { valid: true, timestamp: t };
}

// ---------------------------------------------------------------------------
// Status (shared by /api/hsp and the MCP get_hsp_status tool)
// ---------------------------------------------------------------------------

export interface HspStatus {
  protocol: string;
  environment: string;
  baseUrl: string;
  configured: boolean;
  missing: string[];
  liveHspPaymentClaimed: false;
  claimLine: string;
  settlement: { network: string; chainId: number; token: string; tokenContract: string; protocol: string };
  onboarding: Array<{ step: string; state: "done" | "pending" | "blocked" }>;
  flow: string[];
  endpoints: string[];
}

export function hspStatus(cfg: HspConfig = hspConfig()): HspStatus {
  const missing = hspMissingConfig(cfg);
  const configured = missing.length === 0;
  return {
    protocol: "HSP (HashKey Smart Payment) — hosted x402 Cart Mandate checkout",
    environment: cfg.baseUrl === HSP_QA_BASE_URL ? "QA (testnet)" : "custom base URL (non-QA override set)",
    baseUrl: cfg.baseUrl,
    configured,
    missing,
    liveHspPaymentClaimed: false,
    claimLine:
      "HSP QA onboarding pending — no live HSP payment claimed. The adapter is code-complete and offline-tested; it activates when HashKey ops issues the organization invite and the console app credentials (HSP_APP_KEY / HSP_APP_SECRET) are set.",
    settlement: {
      network: "hashkey-testnet",
      chainId: 133,
      token: "USDC",
      tokenContract: HSP_TESTNETS["hashkey-testnet"].usdc,
      protocol: "EIP-3009 (x402 v2)",
    },
    onboarding: [
      { step: "Generate merchant ES256K keypair", state: "done" },
      { step: "Submit registration details + public key to HashKey ops (30 Nov 2026)", state: "done" },
      { step: "Receive organization invite email; complete signup and bind organization", state: configured ? "done" : "blocked" },
      { step: "Create application in merchant console → app_key / app_secret", state: configured ? "done" : "blocked" },
      { step: "Set HSP_APP_KEY / HSP_APP_SECRET / HSP_MERCHANT_PRIVATE_KEY_PEM (server env)", state: configured ? "done" : "pending" },
      { step: "Configure webhook_url in console (or poll /merchant/payments)", state: "pending" },
      { step: "Create QA order → pay via payment_url → poll to payment-safe/finalized", state: "pending" },
    ],
    flow: [
      "Merchant builds Cart Mandate contents (x402 v2 method_data, hashkey-testnet USDC)",
      "Canonical JSON → SHA-256 cart_hash → ES256K JWT merchant_authorization",
      "HMAC-signed POST /api/v1/merchant/orders → { payment_request_id, payment_url }",
      "Payer settles on the hosted checkout (EIP-3009 authorization)",
      "Payment walks included → safe → finalized; merchant polls GET /merchant/payments or receives webhooks",
      "tx_signature from the payment record is verified on the HSK testnet explorer before any claim is made",
    ],
    endpoints: ["GET /api/hsp", "POST /api/hsp/orders", "GET /api/hsp/payments?payment_request_id=<id>", "POST /api/hsp/webhook"],
  };
}
