// Offline tests for the HSP modules — no network, no credentials.
// Cross-checks crypto against the system `openssl` CLI (independent impl).
// Run: npm test   (or: node test/run-tests.mjs)

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { canonicalStringify } from "../src/canonicalJson.mjs";
import { generateMerchantKeypair, signES256K, verifyES256K, sha256Hex } from "../src/jwt.mjs";
import { signRequest, newNonce } from "../src/hmac.mjs";
import { buildCartMandate, decAdd, decEq } from "../src/cartMandate.mjs";
import { HSPClient, HspNotConfiguredError } from "../src/client.mjs";
import { verifyWebhookSignature } from "../src/webhook.mjs";

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (e) {
    failures.push(name);
    console.error(`FAIL ${name}\n     ${e.message}`);
  }
}

function opensslSha256Hex(str) {
  return execFileSync("openssl", ["dgst", "-sha256", "-hex"], { input: str })
    .toString()
    .trim()
    .split(" ").pop();
}

// --- Canonical JSON: the docs' worked example ------------------------------
await check("canonical JSON matches the docs' worked example", () => {
  const input = { merchant_name: "My Store", id: "cart-123", cart_expiry: "2024-03-01T12:00:00Z" };
  const s = canonicalStringify(input);
  assert.equal(s, '{"cart_expiry":"2024-03-01T12:00:00Z","id":"cart-123","merchant_name":"My Store"}');
  assert.equal(sha256Hex(s), opensslSha256Hex(s));
});

// --- ES256K JWT: round trip + openssl interop ------------------------------
const { privateKeyPem, publicKeyPem } = generateMerchantKeypair();
const claims = {
  iss: "ModtDoctor Team",
  sub: "ModtDoctor Team",
  aud: "HashkeyMerchant",
  iat: 1709123456,
  exp: 1709127056,
  jti: "JWT-1709123456-test",
  cart_hash: "a".repeat(64),
};
const jwt = signES256K(claims, privateKeyPem);

await check("ES256K JWT verifies with the public key", () => {
  const v = verifyES256K(jwt, publicKeyPem);
  assert.equal(v.valid, true);
  assert.equal(v.header.alg, "ES256K");
  assert.equal(v.claims.cart_hash, claims.cart_hash);
  assert.equal(v.claims.aud, "HashkeyMerchant");
});

await check("ES256K JWT verifies via openssl (independent impl, R||S -> DER)", () => {
  const [h, p, s] = jwt.split(".");
  const sig = Buffer.from(s, "base64url");
  const derInt = (b) => {
    let x = Buffer.from(b);
    while (x.length > 1 && x[0] === 0x00) x = x.subarray(1);
    if (x[0] & 0x80) x = Buffer.concat([Buffer.from([0x00]), x]);
    return Buffer.concat([Buffer.from([0x02, x.length]), x]);
  };
  const rs = Buffer.concat([derInt(sig.subarray(0, 32)), derInt(sig.subarray(32))]);
  const der = Buffer.concat([Buffer.from([0x30, rs.length]), rs]);
  const dir = mkdtempSync(join(tmpdir(), "hsp-jwt-"));
  try {
    const pubPath = join(dir, "pub.pem");
    const sigPath = join(dir, "sig.der");
    writeFileSync(pubPath, publicKeyPem);
    writeFileSync(sigPath, der);
    const out = execFileSync("openssl", ["dgst", "-sha256", "-verify", pubPath, "-signature", sigPath], {
      input: `${h}.${p}`,
    }).toString();
    assert.match(out, /Verified OK/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await check("ES256K JWT tampered payload fails verification", () => {
  const [h, p, s] = jwt.split(".");
  const tampered = `${h}.${Buffer.from(JSON.stringify({ ...claims, cart_hash: "b".repeat(64) })).toString("base64url")}.${s}`;
  assert.equal(verifyES256K(tampered, publicKeyPem).valid, false);
});

await check("ES256K JWT with wrong alg header fails", () => {
  const h2 = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const [, p, s] = jwt.split(".");
  assert.equal(verifyES256K(`${h2}.${p}.${s}`, publicKeyPem).valid, false);
});

// --- HMAC request signing ----------------------------------------------------
await check("HMAC signature matches openssl for the docs' POST example shape", () => {
  const secret = "test_app_secret_123";
  const body = { cart_mandate: { contents: { id: "ORDER-1" } } };
  const { signature, message } = signRequest({
    method: "POST",
    path: "/api/v1/merchant/orders",
    query: "",
    body,
    appKey: "ak_test",
    appSecret: secret,
    timestamp: 1709123456,
    nonce: "a3f1b2c4d5e6",
  });
  const expected = execFileSync("openssl", ["dgst", "-sha256", "-hmac", secret, "-hex"], { input: message })
    .toString()
    .trim()
    .split(" ").pop();
  assert.equal(signature, expected);
  assert.equal(message, `POST\n/api/v1/merchant/orders\n\n${sha256Hex(canonicalStringify(body))}\n1709123456\na3f1b2c4d5e6`);
});

await check("HMAC GET without body uses empty bodyHash line", () => {
  const { message } = signRequest({
    method: "GET",
    path: "/api/v1/merchant/payments",
    query: "cart_mandate_id=ORDER-123",
    appKey: "ak_test",
    appSecret: "s3cr3t",
    timestamp: 1709123456,
    nonce: "a3f1b2c4d5e6",
  });
  assert.equal(message, "GET\n/api/v1/merchant/payments\ncart_mandate_id=ORDER-123\n\n1709123456\na3f1b2c4d5e6");
});

await check("nonce is 32 hex chars", () => {
  assert.match(newNonce(), /^[0-9a-f]{32}$/);
});

// --- Cart Mandate builder ------------------------------------------------------
const PAY_TO = "0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271";
const FIXED_NOW = { iat: 1796064000, jti: "JWT-1796064000-fixed" }; // 2026-11-30 18:40:00Z

await check("cart mandate: cart_hash = sha256(canonical contents), JWT verifies", () => {
  const { body, cartHash, jwt: j } = buildCartMandate({
    orderId: "APHSK-TEST-001",
    payTo: PAY_TO,
    items: [
      { label: "Item A", value: "10.00" },
      { label: "Item B", value: "5.00" },
    ],
    total: "15.00",
    merchantName: "ModtDoctor Team",
    privateKeyPem,
    now: FIXED_NOW,
  });
  assert.equal(cartHash, sha256Hex(canonicalStringify(body.cart_mandate.contents)));
  assert.equal(cartHash, opensslSha256Hex(canonicalStringify(body.cart_mandate.contents)));
  const v = verifyES256K(j, publicKeyPem);
  assert.equal(v.valid, true);
  assert.equal(v.claims.cart_hash, cartHash);
  assert.equal(v.claims.iat, 1796064000);
  assert.equal(body.cart_mandate.contents.payment_request.method_data[0].data.chain_id, 133);
  assert.equal(body.cart_mandate.contents.payment_request.method_data[0].data.network, "hashkey-testnet");
  assert.equal(
    body.cart_mandate.contents.payment_request.method_data[0].data.contract_address,
    "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6",
  );
  assert.equal(body.cart_mandate.contents.cart_expiry, "2026-11-30T20:40:00Z");
});

await check("cart mandate: service-fee modifier math (15.00 + 1.00 = 16.00)", () => {
  const { body } = buildCartMandate({
    orderId: "APHSK-TEST-002",
    payTo: PAY_TO,
    items: [{ label: "Item A", value: "15.00" }],
    total: "15.00",
    merchantName: "ModtDoctor Team",
    privateKeyPem,
    serviceFee: "1.00",
    now: FIXED_NOW,
  });
  const mod = body.cart_mandate.contents.payment_request.details.modifiers[0];
  assert.equal(mod.total.amount.value, "16.00");
  assert.equal(decAdd("15.00", "1.00"), "16.00");
  assert.equal(decEq("10.0", "10.00"), true);
});

await check("cart mandate: mismatched item sum throws (gateway would 400/10001)", () => {
  assert.throws(
    () =>
      buildCartMandate({
        orderId: "APHSK-TEST-003",
        payTo: PAY_TO,
        items: [{ label: "Item A", value: "10.00" }],
        total: "15.00",
        merchantName: "ModtDoctor Team",
        privateKeyPem,
        now: FIXED_NOW,
      }),
    /sum\(display_items\)/,
  );
});

await check("cart mandate: bad payTo throws", () => {
  assert.throws(
    () =>
      buildCartMandate({
        orderId: "APHSK-TEST-004",
        payTo: "not-an-address",
        items: [{ label: "Item A", value: "1.00" }],
        total: "1.00",
        merchantName: "ModtDoctor Team",
        privateKeyPem,
        now: FIXED_NOW,
      }),
    /payTo must be an address/,
  );
});

// --- Client ------------------------------------------------------------------
await check("client throws HspNotConfiguredError without credentials", async () => {
  const c = new HSPClient({ appKey: null, appSecret: null });
  await assert.rejects(() => c.createOrder({}), HspNotConfiguredError);
});

await check("client sends HMAC headers + parses envelope (stub fetch)", async () => {
  let seen = null;
  const stubFetch = async (url, init) => {
    seen = { url, init };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        code: 0,
        msg: "success",
        data: { payment_request_id: "PAY-REQ-X", payment_url: "https://pay.hashkey.com/flow/xxx", multi_pay: false },
      }),
    };
  };
  const c = new HSPClient({ appKey: "ak_test", appSecret: "s3cr3t", fetchImpl: stubFetch });
  const data = await c.createOrder({ cart_mandate: { contents: { id: "X" } } });
  assert.equal(data.payment_url, "https://pay.hashkey.com/flow/xxx");
  assert.equal(seen.url, "https://merchant-qa.hashkeymerchant.com/api/v1/merchant/orders");
  assert.equal(seen.init.headers["X-App-Key"], "ak_test");
  assert.match(seen.init.headers["X-Signature"], /^[0-9a-f]{64}$/);
  assert.equal(seen.init.method, "POST");
});

await check("client queryPayments requires exactly one filter", () => {
  const c = new HSPClient({ appKey: "ak", appSecret: "s" });
  assert.throws(() => c.queryPayments({}), /exactly one/);
});

// --- Webhook -----------------------------------------------------------------
await check("webhook: valid signature verifies; tampered body and stale ts fail", () => {
  const secret = "wh_secret";
  const rawBody = JSON.stringify({ event_type: "payment", status: "payment-finalized" });
  const t = 1796064000;
  const v1 = createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest("hex");
  const header = `t=${t},v1=${v1}`;
  assert.equal(verifyWebhookSignature({ signatureHeader: header, rawBody, appSecret: secret, now: t + 10 }).valid, true);
  assert.equal(
    verifyWebhookSignature({ signatureHeader: header, rawBody: rawBody + "x", appSecret: secret, now: t + 10 }).valid,
    false,
  );
  assert.equal(
    verifyWebhookSignature({ signatureHeader: header, rawBody, appSecret: secret, now: t + 301 }).valid,
    false,
  );
  assert.equal(
    verifyWebhookSignature({ signatureHeader: "", rawBody, appSecret: secret, now: t }).valid,
    false,
  );
});

console.log(`\n${passed} checks passed${failures.length ? `, ${failures.length} FAILED: ${failures.join(", ")}` : ""}.`);
process.exitCode = failures.length ? 1 : 0;
