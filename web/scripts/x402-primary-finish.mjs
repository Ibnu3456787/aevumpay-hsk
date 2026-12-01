// x402-primary-finish.mjs — after the production x402 settlement on the PRIMARY
// instance: confirmDelivery (buyer) → Released, then create a fresh Open
// primary invoice for judges (0.50 official USDC, due 8 Dec 2026 22:00 WIB).
// Keys read from files, never printed. Testnet only.
import { createPublicClient, createWalletClient, http, defineChain, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PRIMARY = "0x5baa7c0495692c3b44b0376Bc788C27be029A698";
const USDC = "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6";
const SETTLED_INVOICE = "0x72e9ae82e46d975061c8c6c44a524582a623a5f4d2900ce9ba727c2508c2037c";
const AMOUNT = 500_000n;

const chain = defineChain({
  id: 133,
  name: "HSK Chain Testnet",
  nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
  rpcUrls: { default: { http: ["https://testnet.hsk.xyz"] } },
});
const pub = createPublicClient({ chain, transport: http() });
const keyOf = (raw) => privateKeyToAccount(raw.startsWith("0x") ? raw : `0x${raw}`);
const deployer = keyOf(
  JSON.parse(readFileSync(join(homedir(), "workspace/hsk-hackathon/keys/deployer.json"), "utf8")).data[0].private_key,
);
const flow = JSON.parse(
  readFileSync(join(homedir(), "workspace/hsk-hackathon/flows/keys/flow-wallets.json"), "utf8"),
).wallets;
const buyer = keyOf(flow.buyer.private_key);
const judge = keyOf(flow.judge.private_key);

const payAbi = parseAbi([
  "function createInvoice(uint256 amount, string memo, uint64 dueAt, address judge) returns (bytes32 invoiceId)",
  "function statusOf(bytes32 invoiceId) view returns (uint8)",
  "function confirmDelivery(bytes32 invoiceId)",
]);
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const bal = (a) => pub.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const statusOf = (id) => pub.readContract({ address: PRIMARY, abi: payAbi, functionName: "statusOf", args: [id] });
const assert = (c, m) => {
  if (!c) throw new Error(`ASSERT FAILED: ${m}`);
};
const out = {};

// ---- 1. confirmDelivery on the settled primary invoice ----
const stBefore = await statusOf(SETTLED_INVOICE);
out.settledInvoice = { id: SETTLED_INVOICE, statusBefore: stBefore };
assert(stBefore === 1, `settled invoice not Paid (status ${stBefore})`);
const creatorBefore = await bal(deployer.address);
const escrowBefore = await bal(PRIMARY);
const buyerWal = createWalletClient({ account: buyer, chain, transport: http() });
const { request: confirmReq } = await pub.simulateContract({
  account: buyer,
  address: PRIMARY,
  abi: payAbi,
  functionName: "confirmDelivery",
  args: [SETTLED_INVOICE],
});
const confirmHash = await buyerWal.writeContract({ ...confirmReq, type: "legacy" });
const confirmRc = await pub.waitForTransactionReceipt({ hash: confirmHash });
assert(confirmRc.status === "success", "confirmDelivery reverted");
out.confirmDelivery = {
  tx: confirmHash,
  block: Number(confirmRc.blockNumber),
  gasUsed: confirmRc.gasUsed.toString(),
  statusAfter: await statusOf(SETTLED_INVOICE),
  creatorDelta: (await bal(deployer.address)) - creatorBefore,
  escrowDelta: (await bal(PRIMARY)) - escrowBefore,
};
assert(out.confirmDelivery.statusAfter === 3, "invoice not Released");
assert(out.confirmDelivery.creatorDelta === AMOUNT, "creator did not receive 0.50 USDC");

// ---- 2. fresh judges' invoice on primary ----
const dueAt = BigInt(Math.floor(Date.UTC(2026, 11, 8, 15, 0, 0) / 1000)); // 8 Dec 2026 22:00 WIB
const depWal = createWalletClient({ account: deployer, chain, transport: http() });
const { result: freshId, request: createReq } = await pub.simulateContract({
  account: deployer,
  address: PRIMARY,
  abi: payAbi,
  functionName: "createInvoice",
  args: [AMOUNT, "x402 live proof - primary (official USDC)", dueAt, judge.address],
});
const createHash = await depWal.writeContract({ ...createReq, type: "legacy" });
const createRc = await pub.waitForTransactionReceipt({ hash: createHash });
assert(createRc.status === "success", "createInvoice reverted");
out.freshInvoice = {
  id: freshId,
  createTx: createHash,
  block: Number(createRc.blockNumber),
  dueAt: dueAt.toString(),
  status: await statusOf(freshId),
};
assert(out.freshInvoice.status === 0, "fresh invoice not Open");

out.balances = {
  deployer: (await bal(deployer.address)).toString(),
  buyer: (await bal(buyer.address)).toString(),
  judge: (await bal(judge.address)).toString(),
  escrow: (await bal(PRIMARY)).toString(),
};
out.result = "PASS";
console.log(JSON.stringify(out, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
