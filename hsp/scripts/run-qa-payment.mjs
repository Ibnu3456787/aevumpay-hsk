// First live HSP QA payment — execution script (merchant side).
//
// STATUS: ready to run the moment merchant onboarding completes. Until
// HSP_APP_KEY / HSP_APP_SECRET exist it refuses to call the gateway.
// `--dry-run` works today: it builds + signs the Cart Mandate locally and
// prints the exact POST body (no network), proving the pipeline end to end.
//
// Live flow (docs: hsp/docs/api-reference.md, cart-mandate.md):
//   1. buildCartMandate (hashkey-testnet USDC, EIP-3009 rail)
//   2. POST /api/v1/merchant/orders  → { payment_request_id, payment_url }
//   3. PAYER step (browser): open payment_url, connect the buyer wallet
//      (holds official testnet USDC), confirm the hosted checkout.
//   4. Poll GET /api/v1/merchant/payments until payment-safe /
//      payment-finalized / payment-failed; print flow_id + tx_signature.
//   5. Verify tx_signature on https://testnet-explorer.hskchain.net
//      BEFORE recording any claim (docs/ONCHAIN-EVIDENCE.md §F).
//
// Safety: testnet only (QA base + chain 133 mandate enforced), amount capped,
// secrets read from env / key file and never printed. Creating an order moves
// no funds; settlement happens only when the payer confirms at checkout.
//
// Usage:
//   node scripts/run-qa-payment.mjs --dry-run
//   HSP_APP_KEY=… HSP_APP_SECRET=… node scripts/run-qa-payment.mjs [--amount 0.50] [--pay-to 0x…] [--label "…"]
//
// Note on egress: merchant-qa.hashkeymerchant.com sits behind Cloudflare;
// datacenter IPs can receive 403 "Attention Required". If order creation
// 403s from this host, run the same flow through the deployed web app
// (POST /api/hsp/orders on Vercel) or ask HashKey ops to allowlist the
// egress IP — see ~/workspace/hsk-hackathon/hsp-readiness.md.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCartMandate } from "../src/cartMandate.mjs";
import { HSPClient, HspNotConfiguredError } from "../src/client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
function argValue(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const AMOUNT = argValue("--amount", "0.50");
const PAY_TO = argValue("--pay-to", "0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271"); // deployer/QA wallet
const LABEL = argValue("--label", "AevumPay HSK — HSP QA demo invoice");
const MAX_USD = Number(process.env.HSP_MAX_ORDER_USD ?? 100);
const KEY_PATH = process.env.HSP_MERCHANT_KEY_PATH ?? join(here, "..", "keys", "merchant_private_key.pem");
const EXPLORER = "https://testnet-explorer.hskchain.net";

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

if (!/^\d+(\.\d{1,6})?$/.test(AMOUNT) || Number(AMOUNT) <= 0) fail(`--amount must be a positive decimal string, got "${AMOUNT}"`);
if (Number(AMOUNT) > MAX_USD) fail(`--amount ${AMOUNT} exceeds the QA safety cap of ${MAX_USD} USD`);
if (!/^0x[0-9a-fA-F]{40}$/.test(PAY_TO)) fail(`--pay-to must be a 0x address, got "${PAY_TO}"`);

if (!dryRun && !(process.env.HSP_APP_KEY && process.env.HSP_APP_SECRET)) {
  fail("HSP not configured: set HSP_APP_KEY and HSP_APP_SECRET (merchant onboarding invite → console app). No live HSP payment is claimed until then. (Use --dry-run to exercise the pipeline offline.)");
}

let privateKeyPem;
try {
  privateKeyPem = readFileSync(KEY_PATH, "utf8");
} catch {
  fail(`merchant private key not readable at ${KEY_PATH} (set HSP_MERCHANT_KEY_PATH). Key material is never printed.`);
}

const orderId = `APHSK-QA-${Date.now().toString(36).toUpperCase()}`;
const { body, cartHash, jwt, contents } = buildCartMandate({
  orderId,
  payTo: PAY_TO,
  items: [{ label: LABEL, value: AMOUNT }],
  total: AMOUNT,
  merchantName: process.env.HSP_MERCHANT_NAME ?? "ModtDoctor Team",
  privateKeyPem,
  redirectUrl: "https://aevumpay-hsk.vercel.app/console",
});

console.log(`Cart Mandate built — order ${orderId}`);
console.log(`  settlement : hashkey-testnet (chain 133), USDC 0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6 (EIP-3009)`);
console.log(`  pay_to     : ${PAY_TO}`);
console.log(`  amount     : ${AMOUNT} USD`);
console.log(`  cart_hash  : ${cartHash}`);
console.log(`  expiry     : ${contents.cart_expiry}`);

if (dryRun) {
  const [h, p] = jwt.split(".");
  console.log("\n--dry-run: no network call made. JWT header/claims:");
  console.log(`  header : ${Buffer.from(h, "base64url").toString("utf8")}`);
  console.log(`  claims : ${Buffer.from(p, "base64url").toString("utf8")}`);
  console.log("\nPOST body (merchant_authorization truncated for display):");
  const shown = structuredClone(body);
  shown.cart_mandate.merchant_authorization = `${jwt.slice(0, 24)}…(${jwt.length} chars)`;
  console.log(JSON.stringify(shown, null, 2));
  console.log("\nDry run OK — pipeline is ready. Live run needs HSP_APP_KEY + HSP_APP_SECRET from merchant onboarding.");
  process.exit(0);
}

const client = new HSPClient();
if (!client.configured) {
  fail("HSP not configured: set HSP_APP_KEY and HSP_APP_SECRET (merchant onboarding invite → console app). No live HSP payment is claimed until then.");
}

let order;
try {
  order = await client.createOrder(body);
} catch (err) {
  if (err instanceof HspNotConfiguredError) fail(err.message);
  fail(`createOrder failed: ${err.message} — if this is a Cloudflare 403, the egress IP is not allowlisted; use the deployed /api/hsp/orders route or ask ops to allowlist this IP.`);
}
console.log(`\n✓ Order created`);
console.log(`  payment_request_id : ${order.payment_request_id}`);
console.log(`  payment_url        : ${order.payment_url}`);
console.log(`\nPAYER STEP: open the payment_url, connect the buyer wallet (official testnet USDC), and confirm the checkout. Polling for settlement…`);

const TERMINAL = new Set(["payment-finalized", "payment-failed"]);
const deadline = Date.now() + 15 * 60_000;
let lastStatus = "";
let record = null;
while (Date.now() < deadline) {
  try {
    record = await client.queryPayments({ paymentRequestId: order.payment_request_id });
  } catch (err) {
    console.log(`  poll error (retrying): ${err.message}`);
    await new Promise((r) => setTimeout(r, 5000));
    continue;
  }
  const status = record?.status ?? "unknown";
  if (status !== lastStatus) {
    console.log(`  status: ${status}${record?.tx_signature ? `  tx: ${record.tx_signature}` : ""}`);
    lastStatus = status;
  }
  if (status === "payment-safe" && record?.tx_signature) {
    console.log(`\n✓ payment-safe reached — settlement tx: ${record.tx_signature}`);
    console.log(`  verify: ${EXPLORER}/tx/${record.tx_signature}`);
    console.log("  (continuing to poll for payment-finalized; safe depth is claimable evidence once the tx verifies on-chain)");
  }
  if (TERMINAL.has(status)) break;
  await new Promise((r) => setTimeout(r, 5000));
}

if (!record) fail("no payment record returned before timeout");
console.log("\nFinal payment record:");
console.log(JSON.stringify(record, null, 2));
if (record.status === "payment-failed") fail(`payment failed: ${record.status_reason ?? "no reason given"}`);
if (!record.tx_signature) fail(`no tx_signature yet (status ${record.status}) — do not claim a live HSP payment`);
console.log(`\n✓ HSP QA payment settled on hashkey-testnet. Verify ${EXPLORER}/tx/${record.tx_signature}, then record flow_id=${record.flow_id ?? "?"} + tx in docs/ONCHAIN-EVIDENCE.md §F.`);
