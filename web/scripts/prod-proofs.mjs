// prod-proofs.mjs — production verification for evidence §E.6.
//   node scripts/prod-proofs.mjs
// 1) Buyer buys chain-report on production (pay-per-call settle + confirm).
// 2) Blocklisted payer attempts chain-report on production → expect 403, no tx.
// 3) Reputation reads on production (bad merchant 380, deployer, solvency).
import { createPublicClient, createWalletClient, http, defineChain, parseAbi, isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const BASE = "https://aevumpay-hsk.vercel.app";
const PRIMARY = "0x5baa7c0495692c3b44b0376Bc788C27be029A698";
const USDC = "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6";
const chain = defineChain({ id: 133, name: "HSK Chain Testnet", nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 }, rpcUrls: { default: { http: ["https://testnet.hsk.xyz"] } } });
const pub = createPublicClient({ chain, transport: http() });
const keyOf = (raw) => privateKeyToAccount(raw.startsWith("0x") ? raw : `0x${raw}`);
const flow = JSON.parse(readFileSync(join(homedir(), "workspace/hsk-hackathon/flows/keys/flow-wallets.json"), "utf8")).wallets;
const buyer = keyOf(flow.buyer.private_key);
const blockedPayer = keyOf(JSON.parse(readFileSync(join(homedir(), "workspace/hsk-hackathon/keys/demo-blocked-payer.json"), "utf8")).private_key);
const payAbi = parseAbi(["function statusOf(bytes32) view returns (uint8)", "function authorizationNonce(bytes32) view returns (bytes32)", "function confirmDelivery(bytes32)"]);
const eip3009Abi = parseAbi(["function authorizationState(address, bytes32) view returns (bool)"]);
const types = { ReceiveWithAuthorization: [
  { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
  { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
]};
const assert = (c, m) => { if (!c) throw new Error(`ASSERT FAILED: ${m}`); };
const statusOf = (id) => pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "statusOf", args: [id] });

async function signX402(signer, invoiceId, amount) {
  const nonce = await pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "authorizationNonce", args: [invoiceId] });
  const authorization = { from: signer.address, to: PRIMARY, value: amount, validAfter: 0n, validBefore: BigInt(Math.floor(Date.now() / 1000) + 600), nonce };
  const signature = await signer.signTypedData({ domain: { name: "USD Coin", version: "2", chainId: 133, verifyingContract: USDC }, types, primaryType: "ReceiveWithAuthorization", message: authorization });
  return Buffer.from(JSON.stringify({ x402Version: 1, scheme: "exact", network: "hsk-testnet", payload: { signature, authorization: { from: authorization.from, to: authorization.to, value: authorization.value.toString(), validAfter: "0", validBefore: authorization.validBefore.toString(), nonce } } }), "utf8").toString("base64");
}

const summary = {};

// 1) production pay-per-call (buyer, warn path)
{
  const first = await fetch(`${BASE}/api/x402/call/chain-report`);
  const fb = await first.json();
  assert(first.status === 402, `expected 402 got ${first.status}`);
  const header = await signX402(buyer, fb.invoiceId, BigInt(fb.accepts[0].maxAmountRequired));
  const second = await fetch(`${BASE}/api/x402/call/chain-report?invoiceId=${fb.invoiceId}`, { headers: { "X-PAYMENT": header } });
  const sb = await second.json();
  assert(second.status === 200, `expected 200 got ${second.status} ${JSON.stringify(sb)}`);
  assert(isHex(sb.settlement?.transaction), "settlement tx missing");
  assert((await statusOf(fb.invoiceId)) === 1, "not Paid");
  const wal = createWalletClient({ account: buyer, chain, transport: http() });
  const { request } = await pub.simulateContract({ account: buyer, address: PRIMARY, abi: payAbi, functionName: "confirmDelivery", args: [fb.invoiceId] });
  const confirmTx = await wal.writeContract({ ...request, type: "legacy" });
  const rc = await pub.waitForTransactionReceipt({ hash: confirmTx });
  assert(rc.status === "success" && (await statusOf(fb.invoiceId)) === 3, "not Released");
  const settleRc = await pub.getTransactionReceipt({ hash: sb.settlement.transaction });
  summary.payPerCall = { invoiceId: fb.invoiceId, invoiceTx: fb.invoiceTx, settlementTx: sb.settlement.transaction, settlementBlock: Number(settleRc.blockNumber), confirmTx, confirmBlock: Number(rc.blockNumber), risk: sb.risk?.decision, reportedBlock: sb.result?.blockNumber, solvencyOk: sb.result?.aevumPayPrimary?.solvencyOk };
  console.log("1. production pay-per-call:", JSON.stringify(summary.payPerCall, null, 2));
}

// 2) production block (blocklisted payer)
{
  const first = await fetch(`${BASE}/api/x402/call/chain-report`);
  const fb = await first.json();
  assert(first.status === 402, `expected 402 got ${first.status}`);
  const header = await signX402(blockedPayer, fb.invoiceId, BigInt(fb.accepts[0].maxAmountRequired));
  const second = await fetch(`${BASE}/api/x402/call/chain-report?invoiceId=${fb.invoiceId}`, { headers: { "X-PAYMENT": header } });
  const sb = await second.json();
  assert(second.status === 403, `expected 403 got ${second.status} ${JSON.stringify(sb)}`);
  assert(sb.risk?.decision === "block", "risk != block");
  assert((await statusOf(fb.invoiceId)) === 0, "invoice must stay Open");
  const nonce = await pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "authorizationNonce", args: [fb.invoiceId] });
  const used = await pub.readContract({ address: USDC, abi: eip3009Abi, functionName: "authorizationState", args: [blockedPayer.address, nonce] });
  assert(used === false, "authorization must be unused");
  summary.block = { invoiceId: fb.invoiceId, invoiceTx: fb.invoiceTx, http: second.status, reasons: sb.risk.reasons, authorizationUsed: used };
  console.log("2. production block:", JSON.stringify(summary.block, null, 2));
}

// 3) production reputation reads
{
  const bad = await (await fetch(`${BASE}/api/reputation/0xDa10dA913D33e3523F8E23e1B259cA44012339Bf`)).json();
  const dep = await (await fetch(`${BASE}/api/reputation/0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271`)).json();
  const ov = await (await fetch(`${BASE}/api/reputation`)).json();
  assert(bad.reputation.merchant.score === 380, `bad merchant score ${bad.reputation.merchant.score} != 380`);
  summary.reputation = { badMerchant: bad.reputation.merchant, deployerOverall: dep.reputation.overall, solvency: ov.solvency, totals: ov.totals, indexBlock: ov.indexBlock };
  console.log("3. production reputation:", JSON.stringify(summary.reputation, null, 2));
}

summary.result = "PASS";
console.log("\n=== SUMMARY ===");
console.log(JSON.stringify(summary, null, 2));
