// x402-e2e.mjs — end-to-end proof for the AevumPay x402 endpoint on HSK testnet.
//
//   node scripts/x402-e2e.mjs [--base http://localhost:3210]
//
// Assumes the web app is running with RELAYER_PRIVATE_KEY set (see x402-setup-relayer.mjs
// output / keys/x402-relayer.json in the hackathon workspace). Creates a fresh invoice on
// the mock instance, then proves: 402 → sign → 200 settlement → on-chain Paid →
// confirmDelivery → Released; replay of the same X-PAYMENT settles nothing twice; a
// bad-signature payment is rejected with no transaction sent. Prints a JSON summary of
// every transaction hash for docs/ONCHAIN-EVIDENCE.md.
//
// Keys are read from files (never printed): DEPLOYER_KEY_FILE (default
// ~/workspace/hsk-hackathon/keys/deployer.json) and FLOW_WALLETS_FILE (default
// ~/workspace/hsk-hackathon/flows/keys/flow-wallets.json). Testnet only.
import { createPublicClient, createWalletClient, http, defineChain, parseAbi, isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const base = (args[args.indexOf("--base") + 1] || "http://localhost:3210").replace(/\/$/, "");
const MOCK = "0x1Ae9cd3551C516D7bBfE19C1e1eE0595Fb3c6754";
const MOCK_USDC = "0x4DA7243Bc6C9ABC23275bEDBd287ea9E342F70db";
const AMOUNT = 750_000n; // 0.75 MockUSDC

const chain = defineChain({
  id: 133,
  name: "HSK Chain Testnet",
  nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
  rpcUrls: { default: { http: ["https://testnet.hsk.xyz"] } },
});
const pub = createPublicClient({ chain, transport: http() });

const keyOf = (raw) => privateKeyToAccount(raw.startsWith("0x") ? raw : `0x${raw}`);
const deployer = keyOf(JSON.parse(readFileSync(process.env.DEPLOYER_KEY_FILE || join(homedir(), "workspace/hsk-hackathon/keys/deployer.json"), "utf8")).data[0].private_key);
const flow = JSON.parse(readFileSync(process.env.FLOW_WALLETS_FILE || join(homedir(), "workspace/hsk-hackathon/flows/keys/flow-wallets.json"), "utf8")).wallets;
const buyer = keyOf(flow.buyer.private_key);
const judge = keyOf(flow.judge.private_key);

const payAbi = parseAbi([
  "function createInvoice(uint256 amount, string memo, uint64 dueAt, address judge) returns (bytes32 invoiceId)",
  "function statusOf(bytes32 invoiceId) view returns (uint8)",
  "function authorizationNonce(bytes32 invoiceId) view returns (bytes32)",
  "function confirmDelivery(bytes32 invoiceId)",
]);
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const types = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};

const summary = { base, steps: [] };
const step = (name, data) => {
  summary.steps.push({ name, ...data });
  console.log(`\n== ${name} ==`, JSON.stringify(data, null, 2));
};
const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
};
const bal = (addr) => pub.readContract({ address: MOCK_USDC, abi: erc20Abi, functionName: "balanceOf", args: [addr] });
const statusOf = (id) => pub.readContract({ address: MOCK, abi: payAbi, functionName: "statusOf", args: [id] });

async function createInvoice(memo) {
  const wal = createWalletClient({ account: deployer, chain, transport: http() });
  const dueAt = BigInt(Math.floor(Date.now() / 1000) + 86_400);
  const { result, request } = await pub.simulateContract({
    account: deployer,
    address: MOCK,
    abi: payAbi,
    functionName: "createInvoice",
    args: [AMOUNT, memo, dueAt, judge.address],
  });
  const hash = await wal.writeContract({ ...request, type: "legacy" });
  const rc = await pub.waitForTransactionReceipt({ hash });
  assert(rc.status === "success", "createInvoice reverted");
  return { invoiceId: result, tx: hash };
}

async function signPayment(invoiceId, signer, fromOverride) {
  const nonce = await pub.readContract({ address: MOCK, abi: payAbi, functionName: "authorizationNonce", args: [invoiceId] });
  const authorization = {
    from: fromOverride ?? signer.address,
    to: MOCK,
    value: AMOUNT,
    validAfter: 0n,
    validBefore: BigInt(Math.floor(Date.now() / 1000) + 600),
    nonce,
  };
  const signature = await signer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 133, verifyingContract: MOCK_USDC },
    types,
    primaryType: "ReceiveWithAuthorization",
    message: authorization,
  });
  return Buffer.from(
    JSON.stringify({
      x402Version: 1,
      scheme: "exact",
      network: "hsk-testnet",
      payload: {
        signature,
        authorization: {
          from: authorization.from,
          to: authorization.to,
          value: authorization.value.toString(),
          validAfter: authorization.validAfter.toString(),
          validBefore: authorization.validBefore.toString(),
          nonce: authorization.nonce,
        },
      },
    }),
    "utf8",
  ).toString("base64");
}

// ---- 1. create invoice, expect 402 ----
const inv1 = await createInvoice("x402 E2E proof — agent pays over HTTP");
step("create invoice (mock instance)", { invoiceId: inv1.invoiceId, tx: inv1.tx });
assert((await statusOf(inv1.invoiceId)) === 0, "invoice not Open after create");

const url1 = `${base}/api/x402/invoice/${inv1.invoiceId}?instance=mock`;
const r402 = await fetch(url1);
const b402 = await r402.json();
step("GET without X-PAYMENT", { http: r402.status, body: b402 });
assert(r402.status === 402, "expected HTTP 402");
const req = b402.accepts?.[0];
assert(req?.scheme === "exact" && req?.network === "hsk-testnet", "requirements scheme/network wrong");
assert(req?.maxAmountRequired === AMOUNT.toString(), "requirements amount wrong");
assert(req?.asset?.toLowerCase() === MOCK_USDC.toLowerCase(), "requirements asset wrong");
assert(req?.payTo?.toLowerCase() === MOCK.toLowerCase(), "requirements payTo wrong");
assert(isHex(req?.extra?.nonce) && req.extra.nonce.length === 66, "requirements nonce missing");

// discovery without ?instance= must find the same invoice on mock
const rDisc = await fetch(`${base}/api/x402/invoice/${inv1.invoiceId}`);
const bDisc = await rDisc.json();
step("GET discovery (no instance param)", { http: rDisc.status, instance: bDisc.accepts?.[0]?.extra?.instance });
assert(rDisc.status === 402 && bDisc.accepts?.[0]?.extra?.instance === "mock", "discovery failed");

// ---- 2. pay via X-PAYMENT ----
const buyerBefore = await bal(buyer.address);
const contractBefore = await bal(MOCK);
const header = await signPayment(inv1.invoiceId, buyer);
const r200 = await fetch(url1, { headers: { "X-PAYMENT": header } });
const b200 = await r200.json();
const receiptHeader = r200.headers.get("x-payment-response");
step("GET with X-PAYMENT (settlement)", {
  http: r200.status,
  body: b200,
  paymentResponse: receiptHeader ? JSON.parse(Buffer.from(receiptHeader, "base64").toString("utf8")) : null,
});
assert(r200.status === 200, "expected HTTP 200 after payment");
assert(isHex(b200.transaction), "settlement tx missing");
const settleRc = await pub.waitForTransactionReceipt({ hash: b200.transaction });
assert(settleRc.status === "success", "settlement tx reverted");
assert((await statusOf(inv1.invoiceId)) === 1, "invoice not Paid after settlement");
assert((await bal(buyer.address)) === buyerBefore - AMOUNT, "buyer balance did not decrease by amount");
assert((await bal(MOCK)) === contractBefore + AMOUNT, "escrow balance did not increase by amount");

// ---- 3. replay must not settle twice ----
const rReplay = await fetch(url1, { headers: { "X-PAYMENT": header } });
const bReplay = await rReplay.json();
step("replay same X-PAYMENT", { http: rReplay.status, body: bReplay });
assert(rReplay.status === 200 && bReplay.paid === true, "replay should report already-paid state");
assert((await bal(buyer.address)) === buyerBefore - AMOUNT, "replay moved funds twice");

// ---- 4. confirm delivery → Released ----
const buyerWal = createWalletClient({ account: buyer, chain, transport: http() });
const creatorBefore = await bal(deployer.address);
const confirmHash = await buyerWal.writeContract({ address: MOCK, abi: payAbi, functionName: "confirmDelivery", args: [inv1.invoiceId], type: "legacy" });
const confirmRc = await pub.waitForTransactionReceipt({ hash: confirmHash });
step("confirmDelivery → Released", { tx: confirmHash, status: confirmRc.status });
assert(confirmRc.status === "success", "confirmDelivery reverted");
assert((await statusOf(inv1.invoiceId)) === 3, "invoice not Released");
assert((await bal(deployer.address)) === creatorBefore + AMOUNT, "creator did not receive release");

// ---- 5. bad signature is rejected, no tx ----
const inv2 = await createInvoice("x402 E2E proof — bad signature must fail");
const buyerBefore2 = await bal(buyer.address);
const badHeader = await signPayment(inv2.invoiceId, judge, buyer.address); // signed by judge, claims buyer
const rBad = await fetch(`${base}/api/x402/invoice/${inv2.invoiceId}?instance=mock`, { headers: { "X-PAYMENT": badHeader } });
const bBad = await rBad.json();
step("bad-signature payment", { http: rBad.status, error: bBad.error });
assert(rBad.status === 402, "bad signature should re-issue 402");
assert(/signature/i.test(bBad.error ?? ""), "bad-signature error should name the signature");
assert((await statusOf(inv2.invoiceId)) === 0, "invoice2 must still be Open");
assert((await bal(buyer.address)) === buyerBefore2, "bad signature moved funds");

summary.invoice1 = { id: inv1.invoiceId, createTx: inv1.tx, settleTx: b200.transaction, confirmTx: confirmHash };
summary.invoice2 = { id: inv2.invoiceId, createTx: inv2.tx, badSignatureHttp: rBad.status };
summary.result = "PASS";
console.log("\n=== SUMMARY ===");
console.log(JSON.stringify(summary, null, 2));
