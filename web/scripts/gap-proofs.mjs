// gap-proofs.mjs — on-chain proofs for the §E gap features (pay-per-call risk
// screening + reputation) on the PRIMARY instance with official testnet USDC.
//
//   node scripts/gap-proofs.mjs [--base http://localhost:3210]
//
// Proves, in order:
//   1. ALLOW  — a fresh payer (no history) buys address-report via pay-per-call;
//               risk decision "allow", settlement + confirm → Released.
//   2. BLOCK (blocklist) — the demo-blocklisted payer attempts chain-report;
//               HTTP 403, invoice stays Open, authorization unused, no tx sent.
//   3. Staging — a throwaway "bad merchant" loses 2 disputes (buyer appeals
//               twice; judge bonds slashed) so history-based blocking can fire.
//   4. BLOCK (history) — fresh payer attempts to pay the bad merchant's invoice
//               via /api/x402/invoice/<id>; HTTP 403, invoice stays Open.
//   5. WARN   — buyer pays a deployer invoice via /api/x402/invoice/<id>;
//               HTTP 200 with risk "warn" attached; confirm → Released.
//   6. Reputation — /api/reputation reads for bad merchant / deployer / buyer,
//               cross-checked against cast-style statusOf reads.
//
// Keys are read from files (never printed): deployer (keys/deployer.json),
// flow wallets (flows/keys/flow-wallets.json), demo-blocked payer
// (keys/demo-blocked-payer.json). Fresh-payer and bad-merchant keypairs are
// generated once into keys/ (mode 600) and reused on re-runs. Every tx is
// simulated before broadcast. Testnet only; total official-USDC spend < 2.
import { createPublicClient, createWalletClient, http, defineChain, parseAbi, isHex } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const base = (args[args.indexOf("--base") + 1] || "http://localhost:3210").replace(/\/$/, "");
const PRIMARY = "0x5baa7c0495692c3b44b0376Bc788C27be029A698";
const USDC = "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6";

const chain = defineChain({
  id: 133,
  name: "HSK Chain Testnet",
  nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
  rpcUrls: { default: { http: ["https://testnet.hsk.xyz"] } },
});
const pub = createPublicClient({ chain, transport: http() });

const KEYS = join(homedir(), "workspace/hsk-hackathon/keys");
const keyOf = (raw) => privateKeyToAccount(raw.startsWith("0x") ? raw : `0x${raw}`);
const deployer = keyOf(JSON.parse(readFileSync(join(KEYS, "deployer.json"), "utf8")).data[0].private_key);
const flow = JSON.parse(readFileSync(join(homedir(), "workspace/hsk-hackathon/flows/keys/flow-wallets.json"), "utf8")).wallets;
const buyer = keyOf(flow.buyer.private_key);
const judge = keyOf(flow.judge.private_key);
const blockedPayer = keyOf(JSON.parse(readFileSync(join(KEYS, "demo-blocked-payer.json"), "utf8")).private_key);

function loadOrCreateKey(file, note) {
  const path = join(KEYS, file);
  if (existsSync(path)) return keyOf(JSON.parse(readFileSync(path, "utf8")).private_key);
  const pk = generatePrivateKey();
  const acct = privateKeyToAccount(pk);
  writeFileSync(path, JSON.stringify({ address: acct.address, private_key: pk, note }, null, 2), { mode: 0o600 });
  return acct;
}
const freshPayer = loadOrCreateKey("gap-fresh-payer.json", "Throwaway fresh payer for §E risk/reputation proofs. Testnet only.");
const badMerchant = loadOrCreateKey("gap-bad-merchant.json", "Throwaway bad-merchant for §E risk proofs (loses 2 disputes by design). Testnet only.");

const payAbi = parseAbi([
  "function createInvoice(uint256 amount, string memo, uint64 dueAt, address judge) returns (bytes32 invoiceId)",
  "function statusOf(bytes32 invoiceId) view returns (uint8)",
  "function authorizationNonce(bytes32 invoiceId) view returns (bytes32)",
  "function confirmDelivery(bytes32 invoiceId)",
  "function pay(bytes32 invoiceId, uint256 amount)",
  "function openDispute(bytes32 invoiceId, string reason)",
  "function ruleDispute(bytes32 invoiceId, bool release)",
  "function appeal(bytes32 invoiceId)",
  "function invoiceOf(bytes32 invoiceId) view returns ((address creator, address payer, address agent, uint256 amount, uint64 dueAt, uint64 paidAt, uint64 releaseAfter, uint64 disputedAt, uint64 ruledAt, uint64 appealUntil, uint256 judgeBond, address judge, uint8 status, uint8 ruling, string memo, string reason))",
]);
const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);
const eip3009Abi = parseAbi(["function authorizationState(address authorizer, bytes32 nonce) view returns (bool)"]);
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
const usdcBal = (addr) => pub.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [addr] });
const hskBal = (addr) => pub.getBalance({ address: addr });
const statusOf = (id) => pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "statusOf", args: [id] });

async function send(account, call) {
  const { request } = await pub.simulateContract({ account, ...call });
  const wal = createWalletClient({ account, chain, transport: http() });
  const hash = await wal.writeContract({ ...request, type: "legacy" });
  const rc = await pub.waitForTransactionReceipt({ hash });
  assert(rc.status === "success", `tx ${hash} reverted`);
  return { hash, block: Number(rc.blockNumber) };
}

async function fundUsdc(to, amount) {
  if ((await usdcBal(to)) >= amount) return null;
  return send(deployer, { address: USDC, abi: erc20Abi, functionName: "transfer", args: [to, amount] });
}
async function fundHsk(to, amountWei) {
  if ((await hskBal(to)) >= amountWei) return null;
  const wal = createWalletClient({ account: deployer, chain, transport: http() });
  const hash = await wal.sendTransaction({ to, value: amountWei, type: "legacy" });
  const rc = await pub.waitForTransactionReceipt({ hash });
  assert(rc.status === "success", `HSK funding ${hash} reverted`);
  return { hash, block: Number(rc.blockNumber) };
}

async function createInvoice(creator, amount, memo) {
  const dueAt = BigInt(Math.floor(Date.now() / 1000) + 86_400);
  const { result } = await pub.simulateContract({
    account: creator, address: PRIMARY, abi: payAbi, functionName: "createInvoice",
    args: [amount, memo, dueAt, judge.address],
  });
  const { hash, block } = await send(creator, {
    address: PRIMARY, abi: payAbi, functionName: "createInvoice",
    args: [amount, memo, dueAt, judge.address],
  });
  return { invoiceId: result, tx: hash, block };
}

async function signX402(signer, invoiceId, amount) {
  const nonce = await pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "authorizationNonce", args: [invoiceId] });
  const authorization = {
    from: signer.address, to: PRIMARY, value: amount, validAfter: 0n,
    validBefore: BigInt(Math.floor(Date.now() / 1000) + 600), nonce,
  };
  const signature = await signer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 133, verifyingContract: USDC },
    types, primaryType: "ReceiveWithAuthorization", message: authorization,
  });
  return Buffer.from(JSON.stringify({
    x402Version: 1, scheme: "exact", network: "hsk-testnet",
    payload: { signature, authorization: {
      from: authorization.from, to: authorization.to, value: authorization.value.toString(),
      validAfter: authorization.validAfter.toString(), validBefore: authorization.validBefore.toString(),
      nonce: authorization.nonce,
    } },
  }), "utf8").toString("base64");
}

async function payViaCallEndpoint(signer, service, extraQs = "") {
  const first = await fetch(`${base}/api/x402/call/${service}${extraQs}`);
  const firstBody = await first.json().catch(() => ({}));
  assert(first.status === 402, `call ${service}: expected 402, got ${first.status} ${JSON.stringify(firstBody)}`);
  const req = firstBody.accepts[0];
  const invoiceId = firstBody.invoiceId;
  const header = await signX402(signer, invoiceId, BigInt(req.maxAmountRequired));
  const payUrl = `${base}/api/x402/call/${service}?invoiceId=${invoiceId}${extraQs ? `&${extraQs.slice(1)}` : ""}`;
  const second = await fetch(payUrl, { headers: { "X-PAYMENT": header } });
  const secondBody = await second.json().catch(() => ({}));
  return { firstBody, invoiceId, header, second, secondBody };
}

// ---------- 0. funding ----------
step("wallets", {
  deployer: deployer.address, buyer: buyer.address, judge: judge.address,
  freshPayer: freshPayer.address, badMerchant: badMerchant.address, blockedPayer: blockedPayer.address,
});
const funding = {};
funding.freshUsdc = await fundUsdc(freshPayer.address, 600_000n);
funding.freshHsk = await fundHsk(freshPayer.address, 2_000_000_000_000_000n);
funding.blockedUsdc = await fundUsdc(blockedPayer.address, 100_000n);
funding.badMerchantHsk = await fundHsk(badMerchant.address, 3_000_000_000_000_000n);
funding.buyerHsk = await fundHsk(buyer.address, 3_000_000_000_000_000n);
step("funding (null = already funded)", funding);
step("balances", {
  deployerUsdc: (await usdcBal(deployer.address)).toString(),
  buyerUsdc: (await usdcBal(buyer.address)).toString(),
  judgeUsdc: (await usdcBal(judge.address)).toString(),
  freshPayerUsdc: (await usdcBal(freshPayer.address)).toString(),
  blockedPayerUsdc: (await usdcBal(blockedPayer.address)).toString(),
});

// ---------- 1. ALLOW: fresh payer buys address-report ----------
{
  const { firstBody, invoiceId, second, secondBody } = await payViaCallEndpoint(freshPayer, "address-report", `?address=${deployer.address}`);
  assert(second.status === 200, `allow proof: expected 200, got ${second.status} ${JSON.stringify(secondBody)}`);
  assert(secondBody.risk?.decision === "allow", `allow proof: risk decision ${secondBody.risk?.decision} != allow`);
  assert(isHex(secondBody.settlement?.transaction), "allow proof: settlement tx missing");
  assert((await statusOf(invoiceId)) === 1, "allow proof: invoice not Paid");
  const confirm = await send(freshPayer, { address: PRIMARY, abi: payAbi, functionName: "confirmDelivery", args: [invoiceId] });
  assert((await statusOf(invoiceId)) === 3, "allow proof: invoice not Released");
  step("1. ALLOW — fresh payer buys address-report (pay-per-call)", {
    invoiceId, invoiceTx: firstBody.invoiceTx, settlementTx: secondBody.settlement.transaction,
    confirmTx: confirm.hash, confirmBlock: confirm.block,
    risk: secondBody.risk.decision, reportedAddress: secondBody.result?.address,
    reportedOverall: secondBody.result?.reputation?.overall,
  });
  summary.allow = { invoiceId, settlementTx: secondBody.settlement.transaction, confirmTx: confirm.hash };
}

// ---------- 2. BLOCK (blocklist): blocked payer attempts chain-report ----------
{
  const { firstBody, invoiceId, header, second, secondBody } = await payViaCallEndpoint(blockedPayer, "chain-report");
  assert(second.status === 403, `blocklist proof: expected 403, got ${second.status} ${JSON.stringify(secondBody)}`);
  assert(secondBody.risk?.decision === "block", "blocklist proof: risk decision != block");
  assert((await statusOf(invoiceId)) === 0, "blocklist proof: invoice must stay Open");
  const nonce = await pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "authorizationNonce", args: [invoiceId] });
  const used = await pub.readContract({ address: USDC, abi: eip3009Abi, functionName: "authorizationState", args: [blockedPayer.address, nonce] });
  assert(used === false, "blocklist proof: authorization must remain unused (no tx sent)");
  assert((await usdcBal(blockedPayer.address)) === 100_000n, "blocklist proof: payer balance must be unchanged");
  step("2. BLOCK (blocklist) — blocked payer refused, no tx", {
    invoiceId, invoiceTx: firstBody.invoiceTx, http: second.status,
    reasons: secondBody.risk.reasons, authorizationUsed: used, payerBalanceAfter: "100000",
  });
  summary.blocklist = { invoiceId, http: second.status };
}

// ---------- 3. staging: bad merchant loses 2 disputes ----------
{
  await send(judge, { address: USDC, abi: erc20Abi, functionName: "approve", args: [PRIMARY, 1_000_000n] });
  await send(buyer, { address: USDC, abi: erc20Abi, functionName: "approve", args: [PRIMARY, 5_000_000n] });
  const losses = [];
  for (let i = 1; i <= 2; i++) {
    const inv = await createInvoice(badMerchant, 100_000n, `E.2 staging — bad merchant dispute ${i}`);
    const pay = await send(buyer, { address: PRIMARY, abi: payAbi, functionName: "pay", args: [inv.invoiceId, 100_000n] });
    const dispute = await send(buyer, { address: PRIMARY, abi: payAbi, functionName: "openDispute", args: [inv.invoiceId, "staging: service not delivered"] });
    const rule = await send(judge, { address: PRIMARY, abi: payAbi, functionName: "ruleDispute", args: [inv.invoiceId, true] });
    const appeal = await send(buyer, { address: PRIMARY, abi: payAbi, functionName: "appeal", args: [inv.invoiceId] });
    assert((await statusOf(inv.invoiceId)) === 4, `staging ${i}: invoice not Refunded after appeal`);
    losses.push({ invoiceId: inv.invoiceId, createTx: inv.tx, payTx: pay.hash, disputeTx: dispute.hash, ruleTx: rule.hash, appealTx: appeal.hash });
  }
  step("3. staging — bad merchant lost 2 disputes (appeals)", { badMerchant: badMerchant.address, losses, judgeUsdcAfter: (await usdcBal(judge.address)).toString() });
  summary.staging = losses;
}

// ---------- 4. BLOCK (history): pay bad merchant via x402 invoice endpoint ----------
{
  const inv = await createInvoice(badMerchant, 250_000n, "E.2 proof — bad merchant invoice (must be blocked)");
  const header = await signX402(freshPayer, inv.invoiceId, 250_000n);
  const res = await fetch(`${base}/api/x402/invoice/${inv.invoiceId}?instance=primary`, { headers: { "X-PAYMENT": header } });
  const body = await res.json().catch(() => ({}));
  assert(res.status === 403, `history-block proof: expected 403, got ${res.status} ${JSON.stringify(body)}`);
  assert(body.risk?.decision === "block", "history-block proof: risk decision != block");
  assert((await statusOf(inv.invoiceId)) === 0, "history-block proof: invoice must stay Open");
  const nonce = await pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "authorizationNonce", args: [inv.invoiceId] });
  const used = await pub.readContract({ address: USDC, abi: eip3009Abi, functionName: "authorizationState", args: [freshPayer.address, nonce] });
  assert(used === false, "history-block proof: authorization must remain unused");
  step("4. BLOCK (history) — bad merchant refused, no tx", {
    invoiceId: inv.invoiceId, createTx: inv.tx, http: res.status, reasons: body.risk.reasons, authorizationUsed: used,
  });
  summary.historyBlock = { invoiceId: inv.invoiceId, http: res.status };
}

// ---------- 5. WARN: buyer pays deployer invoice via x402 ----------
{
  const inv = await createInvoice(deployer, 250_000n, "E.2 proof — warn path settles");
  const header = await signX402(buyer, inv.invoiceId, 250_000n);
  const res = await fetch(`${base}/api/x402/invoice/${inv.invoiceId}?instance=primary`, { headers: { "X-PAYMENT": header } });
  const body = await res.json().catch(() => ({}));
  assert(res.status === 200, `warn proof: expected 200, got ${res.status} ${JSON.stringify(body)}`);
  assert(body.risk?.decision === "warn", `warn proof: risk decision ${body.risk?.decision} != warn`);
  assert((await statusOf(inv.invoiceId)) === 1, "warn proof: invoice not Paid");
  const confirm = await send(buyer, { address: PRIMARY, abi: payAbi, functionName: "confirmDelivery", args: [inv.invoiceId] });
  assert((await statusOf(inv.invoiceId)) === 3, "warn proof: invoice not Released");
  step("5. WARN — buyer settles with warning attached", {
    invoiceId: inv.invoiceId, createTx: inv.tx, settlementTx: body.transaction, confirmTx: confirm.hash,
    risk: body.risk.decision, reasons: body.risk.reasons,
  });
  summary.warn = { invoiceId: inv.invoiceId, settlementTx: body.transaction, confirmTx: confirm.hash };
}

// ---------- 6. reputation cross-check ----------
{
  const read = async (addr) => {
    const r = await fetch(`${base}/api/reputation/${addr}`);
    assert(r.status === 200, `reputation read ${addr}: HTTP ${r.status}`);
    return r.json();
  };
  const badRep = await read(badMerchant.address);
  const depRep = await read(deployer.address);
  const buyerRep = await read(buyer.address);
  assert(badRep.stats.merchant.disputesLost === 2, `bad merchant disputesLost ${badRep.stats.merchant.disputesLost} != 2`);
  assert(badRep.reputation.merchant.score < 500, "bad merchant score must be below baseline");
  // cast-style cross-check: staged invoices are Refunded (4) on-chain.
  for (const l of summary.staging) assert((await statusOf(l.invoiceId)) === 4, "staging invoice not Refunded");
  step("6. reputation cross-check", {
    badMerchant: { score: badRep.reputation.merchant.score, grade: badRep.reputation.merchant.grade, disputesLost: badRep.stats.merchant.disputesLost, breakdown: badRep.reputation.merchant.breakdown },
    deployer: { merchant: depRep.reputation.merchant, overall: depRep.reputation.overall },
    buyer: { payer: buyerRep.reputation.payer, overall: buyerRep.reputation.overall },
    indexBlock: badRep.indexBlock,
  });
  summary.reputation = { badMerchantScore: badRep.reputation.merchant.score, deployerOverall: depRep.reputation.overall, buyerOverall: buyerRep.reputation.overall };
}

summary.finalBalances = {
  deployerUsdc: (await usdcBal(deployer.address)).toString(),
  buyerUsdc: (await usdcBal(buyer.address)).toString(),
  judgeUsdc: (await usdcBal(judge.address)).toString(),
  freshPayerUsdc: (await usdcBal(freshPayer.address)).toString(),
  badMerchantUsdc: (await usdcBal(badMerchant.address)).toString(),
  blockedPayerUsdc: (await usdcBal(blockedPayer.address)).toString(),
};
summary.result = "PASS";
console.log("\n=== SUMMARY ===");
console.log(JSON.stringify(summary, null, 2));
