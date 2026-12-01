/**
 * HSP (HashKey Smart Payment) readiness status for the MCP get_hsp_status tool.
 *
 * Mirrors GET /api/hsp on the web demo: reports onboarding state and whether
 * the QA credentials are configured (missing env NAMES only, never values).
 * `liveHspPaymentClaimed` stays false until a real QA payment settles and
 * its tx is verified on-chain. Read-only; needs no PRIVATE_KEY and makes no
 * network calls.
 */

const HSP_QA_BASE_URL = "https://merchant-qa.hashkeymerchant.com";

export interface HspStatusResult {
  protocol: string;
  environment: string;
  baseUrl: string;
  configured: boolean;
  missing: string[];
  liveHspPaymentClaimed: false;
  claimLine: string;
  settlement: { network: string; chainId: number; token: string; tokenContract: string; protocol: string };
  onboarding: Array<{ step: string; state: "done" | "pending" | "blocked" }>;
  webEndpoints: string[];
}

export function getHspStatus(env: NodeJS.ProcessEnv = process.env): HspStatusResult {
  const missing: string[] = [];
  if (!env.HSP_APP_KEY?.trim()) missing.push("HSP_APP_KEY");
  if (!env.HSP_APP_SECRET?.trim()) missing.push("HSP_APP_SECRET");
  if (!env.HSP_MERCHANT_PRIVATE_KEY_PEM?.trim()) missing.push("HSP_MERCHANT_PRIVATE_KEY_PEM");
  const configured = missing.length === 0;
  const baseUrl = (env.HSP_QA_BASE_URL?.trim() || HSP_QA_BASE_URL).replace(/\/$/, "");
  return {
    protocol: "HSP (HashKey Smart Payment) — hosted x402 Cart Mandate checkout",
    environment: baseUrl === HSP_QA_BASE_URL ? "QA (testnet)" : "custom base URL (non-QA override set)",
    baseUrl,
    configured,
    missing,
    liveHspPaymentClaimed: false,
    claimLine:
      "HSP QA onboarding pending — no live HSP payment claimed. The adapter is code-complete and offline-tested; it activates when HashKey ops issues the organization invite and the console app credentials (HSP_APP_KEY / HSP_APP_SECRET) are set.",
    settlement: {
      network: "hashkey-testnet",
      chainId: 133,
      token: "USDC",
      tokenContract: "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6",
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
    webEndpoints: ["GET /api/hsp", "POST /api/hsp/orders", "GET /api/hsp/payments?payment_request_id=<id>", "POST /api/hsp/webhook"],
  };
}
