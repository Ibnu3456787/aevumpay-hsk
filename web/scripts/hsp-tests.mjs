// HSP adapter tests for web/src/lib/hsp.ts — offline, no credentials, no network
// (the one client test uses a stub fetch). Cross-checks the TypeScript port
// against the standalone hsp/ package (itself cross-checked vs openssl):
// same cart_hash for the same contents, JWTs verify across implementations.
//
// Run: node scripts/hsp-tests.mjs   (Node ≥ 22.18 strips TS types natively)

import { createHmac } from "node:crypto";
import * as hsp from "../src/lib/hsp.ts";
import { buildCartMandate as buildCartMandateMjs } from "../../hsp/src/cartMandate.mjs";
import { verifyES256K as verifyES256KMjs, signES256K as signES256KMjs } from "../../hsp/src/jwt.mjs";

let passed = 0;
let failed = 0;
function check(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`ok   ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}
function throws(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}
async function throwsAsync(fn) {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}

// 1. Canonical JSON — the docs' worked example.
check(
  "canonical JSON matches the docs' worked example",
  hsp.canonicalStringify({ merchant_name: "My Store", id: "cart-123", cart_expiry: "2024-03-01T12:00:00Z" }) ===
    '{"cart_expiry":"2024-03-01T12:00:00Z","id":"cart-123","merchant_name":"My Store"}',
);

// 2. Decimal helpers.
check("decEq: 10.0 == 10.00", hsp.decEq("10.0", "10.00"));
check("decAdd: 15.00 + 1.00 = 16.00", hsp.decAdd("15.00", "1.00") === "16.00");

// 3. ES256K roundtrip + cross-implementation parity.
const { privateKeyPem, publicKeyPem } = hsp.generateMerchantKeypair();
const claims = { iss: "ModtDoctor Team", sub: "ModtDoctor Team", aud: "HashkeyMerchant", iat: 1796150000, exp: 1796153600, jti: "JWT-test-1", cart_hash: "a".repeat(64) };
const jwtTs = hsp.signES256K(claims, privateKeyPem);
check("ES256K (TS) verifies with the public key", hsp.verifyES256K(jwtTs, publicKeyPem).valid);
check("ES256K (TS) verifies via the hsp/ package verifier", verifyES256KMjs(jwtTs, publicKeyPem).valid);
const jwtMjs = signES256KMjs(claims, privateKeyPem);
check("ES256K (hsp/ package) verifies via the TS verifier", hsp.verifyES256K(jwtMjs, publicKeyPem).valid);
const [h, , s] = jwtTs.split(".");
const tamperedPayload = Buffer.from(JSON.stringify({ ...claims, cart_hash: "b".repeat(64) })).toString("base64url");
check("ES256K tampered payload fails verification", !hsp.verifyES256K(`${h}.${tamperedPayload}.${s}`, publicKeyPem).valid);
const wrongAlg = `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")}.${jwtTs.split(".")[1]}.${s}`;
check("ES256K wrong-alg header fails", !hsp.verifyES256K(wrongAlg, publicKeyPem).valid);

// 4. Cart mandate parity: TS builder vs hsp/ builder, fixed clock.
const fixedNow = { iat: 1796150000, jti: "JWT-fixed-1" };
const mandateOpts = {
  orderId: "APHSK-TEST-1",
  payTo: "0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271",
  items: [
    { label: "Item A", value: "10.00" },
    { label: "Item B", value: "5.00" },
  ],
  total: "15.00",
  merchantName: "ModtDoctor Team",
  privateKeyPem,
  serviceFee: "1.00",
  now: fixedNow,
};
const tsMandate = hsp.buildCartMandate(mandateOpts);
const mjsMandate = buildCartMandateMjs(mandateOpts);
check("cart_hash parity TS == hsp/ package", tsMandate.cartHash === mjsMandate.cartHash, `${tsMandate.cartHash} vs ${mjsMandate.cartHash}`);
check("contents parity TS == hsp/ package", hsp.canonicalStringify(tsMandate.contents) === hsp.canonicalStringify(mjsMandate.contents));
check("cart_hash = sha256(canonical contents)", tsMandate.cartHash === hsp.sha256Hex(hsp.canonicalStringify(tsMandate.contents)));
check("mandate JWT verifies + carries cart_hash", (() => {
  const v = hsp.verifyES256K(tsMandate.jwt, publicKeyPem);
  return v.valid && v.claims.cart_hash === tsMandate.cartHash && v.claims.aud === "HashkeyMerchant";
})());
check("mandate targets hashkey-testnet USDC EIP-3009 rail", (() => {
  const md = tsMandate.contents.payment_request.method_data[0].data;
  return md.chain_id === 133 && md.contract_address === "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6" && md.x402Version === 2;
})());
check("service-fee modifier math (15.00 + 1.00 = 16.00)", tsMandate.contents.payment_request.details.modifiers[0].total.amount.value === "16.00");
check("mismatched item sum throws (gateway would 400/10001)", throws(() => hsp.buildCartMandate({ ...mandateOpts, total: "14.00" })));
check("bad payTo throws", throws(() => hsp.buildCartMandate({ ...mandateOpts, payTo: "not-an-address" })));
check("USDT on base-sepolia throws (not in QA table)", throws(() => hsp.buildCartMandate({ ...mandateOpts, network: "base-sepolia", coin: "USDT" })));

// 5. HMAC signing — message format + independent recomputation.
const signed = hsp.signHspRequest({
  method: "POST",
  path: "/api/v1/merchant/orders",
  query: "",
  body: { b: 2, a: 1 },
  appKey: "ak_test",
  appSecret: "secret_test",
  timestamp: 1709123456,
  nonce: "a3f1b2c4d5e6",
});
const expectedHash = hsp.sha256Hex('{"a":1,"b":2}');
const expectedMessage = `POST\n/api/v1/merchant/orders\n\n${expectedHash}\n1709123456\na3f1b2c4d5e6`;
const expectedSig = createHmac("sha256", "secret_test").update(expectedMessage, "utf8").digest("hex");
check("HMAC message format matches docs (METHOD\\nPATH\\nQUERY\\nbodyHash\\nts\\nnonce)", signed.message === expectedMessage);
check("HMAC signature matches independent recomputation", signed.signature === expectedSig);
check("HMAC headers carry app key / signature / timestamp / nonce", signed.headers["X-App-Key"] === "ak_test" && signed.headers["X-Signature"] === expectedSig && signed.headers["X-Timestamp"] === "1709123456" && signed.headers["X-Nonce"] === "a3f1b2c4d5e6");
const signedGet = hsp.signHspRequest({ method: "GET", path: "/api/v1/merchant/payments", query: "cart_mandate_id=ORDER-1", appKey: "ak_test", appSecret: "secret_test", timestamp: 1709123456, nonce: "a3f1b2c4d5e6" });
check("HMAC GET without body uses the empty bodyHash line", signedGet.message === "GET\n/api/v1/merchant/payments\ncart_mandate_id=ORDER-1\n\n1709123456\na3f1b2c4d5e6");

// 6. Client guards (no network).
const unconfigured = new hsp.HSPClient({ ...hsp.hspConfig(), appKey: null, appSecret: null, merchantPrivateKeyPem: null });
check("client throws HspNotConfiguredError without credentials", await throwsAsync(async () => {
  try {
    await unconfigured.createOrder(tsMandate.body);
  } catch (e) {
    if (e instanceof hsp.HspNotConfiguredError) throw e;
    throw new Error(`wrong error: ${e}`);
  }
}));
check("createHspQaOrder refuses while unconfigured (pending, no call)", await throwsAsync(() =>
  hsp.createHspQaOrder({ amountUsd: "0.50", payTo: mandateOpts.payTo }, { ...hsp.hspConfig(), appKey: null, appSecret: null, merchantPrivateKeyPem: null }),
));
check("non-QA base URL refused without override", throws(() =>
  hsp.assertQaBaseUrl({ ...hsp.hspConfig(), baseUrl: "https://hsp.hashkey.com", allowNonQa: false }),
));
check("non-QA base URL allowed only with explicit override", !throws(() =>
  hsp.assertQaBaseUrl({ ...hsp.hspConfig(), baseUrl: "https://hsp.hashkey.com", allowNonQa: true }),
));

// 7. Client with stub fetch: headers sent, envelope parsed, errors surfaced.
let lastRequest = null;
const stubFetch = async (url, init) => {
  lastRequest = { url, init };
  return {
    ok: true,
    status: 200,
    json: async () => ({ code: 0, msg: "success", data: { payment_request_id: "PAY-REQ-APHSK-TEST-1", payment_url: "https://pay.hashkey.com/flow/test", multi_pay: false } }),
  };
};
const configuredCfg = { ...hsp.hspConfig(), appKey: "ak_test", appSecret: "secret_test", merchantPrivateKeyPem: privateKeyPem };
const created = await hsp.createHspQaOrder({ amountUsd: "0.50", payTo: mandateOpts.payTo, label: "Test invoice" }, configuredCfg, stubFetch);
check("createHspQaOrder (stub) returns payment_url", created.order.payment_url === "https://pay.hashkey.com/flow/test" && created.cartMandateId.startsWith("APHSK-"));
check("stub request hit the QA orders endpoint with HMAC headers", lastRequest.url === "https://merchant-qa.hashkeymerchant.com/api/v1/merchant/orders" && lastRequest.init.headers["X-App-Key"] === "ak_test" && /^[0-9a-f]{64}$/.test(lastRequest.init.headers["X-Signature"]));
check("amount above the QA safety cap is refused before any call", await throwsAsync(() =>
  hsp.createHspQaOrder({ amountUsd: "500.00", payTo: mandateOpts.payTo }, configuredCfg, stubFetch),
));
const errFetch = async () => ({ ok: false, status: 400, json: async () => ({ code: 10001, msg: "Invalid parameters" }) });
check("gateway error envelope surfaces as HspApiError with code", await (async () => {
  try {
    await hsp.createHspQaOrder({ amountUsd: "0.50", payTo: mandateOpts.payTo }, configuredCfg, errFetch);
    return false;
  } catch (e) {
    return e instanceof hsp.HspApiError && e.code === 10001;
  }
})());
check("queryPayments requires exactly one filter", await throwsAsync(() => new hsp.HSPClient(configuredCfg, stubFetch).queryPayments({})));

// 8. Webhook verification.
const webhookBody = JSON.stringify({ event_type: "payment", request_id: "req_1", status: "payment-finalized", tx_signature: "0xabc" });
const webhookTs = 1796150000;
const webhookSig = createHmac("sha256", "secret_test").update(`${webhookTs}.${webhookBody}`, "utf8").digest("hex");
const webhookHeader = `t=${webhookTs},v1=${webhookSig}`;
check("webhook: valid signature verifies", hsp.verifyHspWebhookSignature({ signatureHeader: webhookHeader, rawBody: webhookBody, appSecret: "secret_test", now: webhookTs + 10 }).valid);
check("webhook: tampered body fails", !hsp.verifyHspWebhookSignature({ signatureHeader: webhookHeader, rawBody: webhookBody.replace("0xabc", "0xdef"), appSecret: "secret_test", now: webhookTs + 10 }).valid);
check("webhook: stale timestamp fails", !hsp.verifyHspWebhookSignature({ signatureHeader: webhookHeader, rawBody: webhookBody, appSecret: "secret_test", now: webhookTs + 1000 }).valid);
check("webhook: missing header fails", !hsp.verifyHspWebhookSignature({ signatureHeader: null, rawBody: webhookBody, appSecret: "secret_test", now: webhookTs }).valid);

// 9. Status honesty.
const status = hsp.hspStatus({ ...hsp.hspConfig(), appKey: null, appSecret: null, merchantPrivateKeyPem: null });
check("status: unconfigured → configured=false, missing lists env names", status.configured === false && status.missing.includes("HSP_APP_KEY") && status.missing.includes("HSP_MERCHANT_PRIVATE_KEY_PEM"));
check("status: never claims a live HSP payment", status.liveHspPaymentClaimed === false && status.claimLine.includes("no live HSP payment claimed"));
check("status: settlement target is hashkey-testnet official USDC", status.settlement.chainId === 133 && status.settlement.tokenContract === "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6");

console.log(`\n${passed} checks passed, ${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
