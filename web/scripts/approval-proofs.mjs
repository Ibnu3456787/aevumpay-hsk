// approval-proofs.mjs — approval-queue proofs for evidence §E.8.
//   node scripts/approval-proofs.mjs [--base http://localhost:3210]
// 1) Agent-owner path: demo-agent (payer) pays a 2.50 USDC deployer invoice
//    via x402 → 202 held (approver = deployer, the agent owner) → deployer
//    signs approval → settled → agent confirms → Released.
// 2) Reject path: buyer pays a 2.50 USDC invoice → 202 held → buyer rejects
//    → invoice stays Open, authorization unused, balances unchanged.
// 3) Wrong-signer path: a non-approver signature gets 403.
import { createPublicClient, createWalletClient, http, defineChain, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const BASE = (args[args.indexOf("--base") + 1] || "http://localhost:3210").replace(/\/$/, "");
const PRIMARY = "0x5baa7c0495692c3b44b0376Bc788C27be029A698";
const USDC = "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6";
const chain = defineChain({ id: 133, name: "HSK Chain Testnet", nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 }, rpcUrls: { default: { http: ["https://testnet.hsk.xyz"] } } });
const pub = createPublicClient({ chain, transport: http() });
const keyOf = (raw) => privateKeyToAccount(raw.startsWith("0x") ? raw : `0x${raw}`);
const deployer = keyOf(JSON.parse(readFileSync(join(homedir(), "workspace/hsk-hackathon/keys/deployer.json"), "utf8")).data[0].private_key);
const flow = JSON.parse(readFileSync(join(homedir(), "workspace/hsk-hackathon/flows/keys/flow-wallets.json"), "utf8")).wallets;
const buyer = keyOf(flow.buyer.private_key);
const agent = keyOf(flow.agent.private_key);
const judge = keyOf(flow.judge.private_key);

const payAbi = parseAbi([
  "function createInvoice(uint256 amount, string memo, uint64 dueAt, address judge) returns (bytes32)",
  "function statusOf(bytes32) view returns (uint8)",
  "function authorizationNonce(bytes32) view returns (bytes32)",
  "function confirmDelivery(bytes32)",
  "function agentOf(address) view returns ((address owner, address agentAddress, string name, uint256 spendLimit, uint256 spent, uint64 expiry, bool revoked))",
]);
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)", "function transfer(address, uint256) returns (bool)"]);
const eip3009Abi = parseAbi(["function authorizationState(address, bytes32) view returns (bool)"]);
const types = { ReceiveWithAuthorization: [
  { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
  { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
]};
const assert = (c, m) => { if (!c) throw new Error(`ASSERT FAILED: ${m}`); };
const statusOf = (id) => pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "statusOf", args: [id] });
const bal = (a) => pub.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [a] });

async function send(account, call) {
  const { request } = await pub.simulateContract({ account, ...call });
  const wal = createWalletClient({ account, chain, transport: http() });
  const hash = await wal.writeContract({ ...request, type: "legacy" });
  const rc = await pub.waitForTransactionReceipt({ hash });
  assert(rc.status === "success", `tx ${hash} reverted`);
  return { hash, block: Number(rc.blockNumber) };
}
async function createInvoice(amount, memo) {
  const dueAt = BigInt(Math.floor(Date.now() / 1000) + 86_400);
  const { result } = await pub.simulateContract({ account: deployer, address: PRIMARY, abi: payAbi, functionName: "createInvoice", args: [amount, memo, dueAt, judge.address] });
  const tx = await send(deployer, { address: PRIMARY, abi: payAbi, functionName: "createInvoice", args: [amount, memo, dueAt, judge.address] });
  return { invoiceId: result, ...tx };
}
async function signX402(signer, invoiceId, amount) {
  const nonce = await pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "authorizationNonce", args: [invoiceId] });
  const authorization = { from: signer.address, to: PRIMARY, value: amount, validAfter: 0n, validBefore: BigInt(Math.floor(Date.now() / 1000) + 3600), nonce };
  const signature = await signer.signTypedData({ domain: { name: "USD Coin", version: "2", chainId: 133, verifyingContract: USDC }, types, primaryType: "ReceiveWithAuthorization", message: authorization });
  return Buffer.from(JSON.stringify({ x402Version: 1, scheme: "exact", network: "hsk-testnet", payload: { signature, authorization: { from: authorization.from, to: authorization.to, value: authorization.value.toString(), validAfter: "0", validBefore: authorization.validBefore.toString(), nonce } } }), "utf8").toString("base64");
}
async function attemptPay(signer, invoiceId, amount) {
  const header = await signX402(signer, invoiceId, amount);
  const res = await fetch(`${BASE}/api/x402/invoice/${invoiceId}?instance=primary`, { headers: { "X-PAYMENT": header } });
  return { res, body: await res.json().catch(() => ({})) };
}

const summary = { base: BASE };

// Fund the agent payer (3.00) + top up buyer to >= 2.50.
if ((await bal(agent.address)) < 3_000_000n) await send(deployer, { address: USDC, abi: erc20Abi, functionName: "transfer", args: [agent.address, 3_000_000n] });
if ((await bal(buyer.address)) < 2_500_000n) await send(deployer, { address: USDC, abi: erc20Abi, functionName: "transfer", args: [buyer.address, 1_500_000n] });
const agentRec = await pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "agentOf", args: [agent.address] });
assert(agentRec.owner.toLowerCase() === deployer.address.toLowerCase(), "agent owner must be deployer");
console.log("agent:", agent.address, "owner:", agentRec.owner, "name:", agentRec.name);

// 1) agent-owner approval path
{
  const inv = await createInvoice(2_500_000n, "E.8 proof — agent payment held for owner approval");
  const { res, body } = await attemptPay(agent, inv.invoiceId, 2_500_000n);
  assert(res.status === 202, `expected 202 held, got ${res.status} ${JSON.stringify(body)}`);
  assert(body.approvalRequired === true && body.approverKind === "agent-owner", "approver must be agent-owner");
  assert(body.approver.toLowerCase() === deployer.address.toLowerCase(), "approver must be deployer");
  assert((await statusOf(inv.invoiceId)) === 0, "invoice must stay Open while held");
  // wrong signer first (buyer is not the approver)
  const wrongSig = await buyer.signMessage({ message: body.message });
  const wrong = await fetch(`${BASE}/api/approvals/${body.approvalId}/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ signature: wrongSig }) });
  assert(wrong.status === 403, `wrong signer: expected 403 got ${wrong.status}`);
  // owner approves
  const sig = await deployer.signMessage({ message: body.message });
  const ok = await fetch(`${BASE}/api/approvals/${body.approvalId}/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ signature: sig }) });
  const okBody = await ok.json();
  assert(ok.status === 200 && okBody.success === true, `approve: ${ok.status} ${JSON.stringify(okBody)}`);
  assert((await statusOf(inv.invoiceId)) === 1, "invoice must be Paid after approval");
  const confirm = await send(agent, { address: PRIMARY, abi: payAbi, functionName: "confirmDelivery", args: [inv.invoiceId] });
  assert((await statusOf(inv.invoiceId)) === 3, "invoice must be Released");
  const settleRc = await pub.getTransactionReceipt({ hash: okBody.transaction });
  summary.agentApproval = { invoiceId: inv.invoiceId, createTx: inv.hash, approvalId: body.approvalId, heldHttp: 202, wrongSignerHttp: 403, settlementTx: okBody.transaction, settlementBlock: Number(settleRc.blockNumber), confirmTx: confirm.hash, confirmBlock: confirm.block };
  console.log("1. agent-owner approval:", JSON.stringify(summary.agentApproval, null, 2));
}

// 2) reject path (buyer is own approver)
{
  const inv = await createInvoice(2_500_000n, "E.8 proof — held then rejected");
  const before = await bal(buyer.address);
  const { res, body } = await attemptPay(buyer, inv.invoiceId, 2_500_000n);
  assert(res.status === 202, `expected 202 held, got ${res.status} ${JSON.stringify(body)}`);
  assert(body.approverKind === "payer", "buyer approver kind must be payer");
  const sig = await buyer.signMessage({ message: body.message });
  const rej = await fetch(`${BASE}/api/approvals/${body.approvalId}/reject`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ signature: sig }) });
  const rejBody = await rej.json();
  assert(rej.status === 200 && rejBody.rejected === true, `reject: ${rej.status} ${JSON.stringify(rejBody)}`);
  assert((await statusOf(inv.invoiceId)) === 0, "invoice must stay Open after reject");
  const nonce = await pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "authorizationNonce", args: [inv.invoiceId] });
  const used = await pub.readContract({ address: USDC, abi: eip3009Abi, functionName: "authorizationState", args: [buyer.address, nonce] });
  assert(used === false, "authorization must remain unused after reject");
  assert((await bal(buyer.address)) === before, "buyer balance must be unchanged after reject");
  summary.reject = { invoiceId: inv.invoiceId, createTx: inv.hash, approvalId: body.approvalId, heldHttp: 202, rejectHttp: 200, authorizationUsed: used, buyerBalanceUnchanged: before.toString() };
  console.log("2. reject:", JSON.stringify(summary.reject, null, 2));
}

summary.finalBalances = { deployer: (await bal(deployer.address)).toString(), buyer: (await bal(buyer.address)).toString(), agent: (await bal(agent.address)).toString() };
summary.result = "PASS";
console.log("\n=== SUMMARY ===");
console.log(JSON.stringify(summary, null, 2));
