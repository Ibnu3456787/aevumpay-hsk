// x402-call.mjs — example agent client for AevumPay pay-per-call x402 services.
//
//   node scripts/x402-call.mjs <service> [--base https://aevumpay-hsk.vercel.app] [--address 0x…]
//
// Flow: GET the service → server creates an escrow invoice + answers 402 → sign the
// EIP-3009 ReceiveWithAuthorization → retry with X-PAYMENT → server risk-screens,
// settles into escrow, returns the service result + settlement receipt → this client
// confirms delivery on-chain (confirmDelivery) so the escrow releases to the merchant.
// Until that confirmation the payer could dispute instead — the protection a plain
// 402 gate does not offer.
//
// Payer key: PAYER_PRIVATE_KEY env, or the flow buyer from FLOW_WALLETS_FILE
// (default ~/workspace/hsk-hackathon/flows/keys/flow-wallets.json). The payer needs
// official testnet USDC (primary instance) and a little HSK for the confirm tx;
// settlement itself is gasless (the relayer submits payWithAuthorization).
//
// Testnet only. Never point this at a mainnet key.
import { createPublicClient, createWalletClient, http, defineChain, parseAbi, isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const service = args.find((a) => !a.startsWith("--") && a !== flag("base", "") && a !== flag("address", ""));
const base = flag("base", "https://aevumpay-hsk.vercel.app").replace(/\/$/, "");
const reportAddress = flag("address", "");
const noConfirm = args.includes("--no-confirm");
if (!service) {
  console.error("usage: node scripts/x402-call.mjs <chain-report|address-report> [--base URL] [--address 0x…] [--no-confirm]");
  process.exit(2);
}

const keyOf = (raw) => privateKeyToAccount(raw.startsWith("0x") ? raw : `0x${raw}`);
const account = process.env.PAYER_PRIVATE_KEY
  ? keyOf(process.env.PAYER_PRIVATE_KEY)
  : keyOf(JSON.parse(readFileSync(process.env.FLOW_WALLETS_FILE || join(homedir(), "workspace/hsk-hackathon/flows/keys/flow-wallets.json"), "utf8")).wallets.buyer.private_key);

const chain = defineChain({
  id: 133,
  name: "HSK Chain Testnet",
  nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
  rpcUrls: { default: { http: ["https://testnet.hsk.xyz"] } },
});
const pub = createPublicClient({ chain, transport: http() });
const payAbi = parseAbi([
  "function statusOf(bytes32 invoiceId) view returns (uint8)",
  "function confirmDelivery(bytes32 invoiceId)",
]);

const qs = reportAddress ? `?address=${reportAddress}` : "";
const callUrl = `${base}/api/x402/call/${service}${qs}`;
console.log(`payer: ${account.address}\nGET ${callUrl}`);

// ---- 1. call without payment → 402 + fresh escrow invoice ----
const first = await fetch(callUrl);
const firstBody = await first.json().catch(() => ({}));
if (first.status !== 402) {
  console.error(`expected 402, got ${first.status}:`, JSON.stringify(firstBody, null, 2));
  process.exit(1);
}
const req = firstBody.accepts?.[0];
const invoiceId = firstBody.invoiceId;
if (!req || !isHex(invoiceId)) {
  console.error("402 carried no usable requirements:", JSON.stringify(firstBody, null, 2));
  process.exit(1);
}
console.log(`402 received: pay ${req.maxAmountRequired} raw USDC to escrow ${req.payTo} (invoice ${invoiceId})`);
console.log(`merchant risk preview: ${firstBody.merchantRisk?.decision} ${(firstBody.merchantRisk?.reasons ?? []).join(" ")}`);

// ---- 2. sign + retry with X-PAYMENT ----
const now = BigInt(Math.floor(Date.now() / 1000));
const authorization = {
  from: account.address,
  to: req.payTo,
  value: BigInt(req.maxAmountRequired),
  validAfter: 0n,
  validBefore: now + BigInt(req.maxTimeoutSeconds),
  nonce: req.extra.nonce,
};
const signature = await account.signTypedData({
  domain: { name: req.extra.name, version: req.extra.version, chainId: req.extra.chainId, verifyingContract: req.asset },
  types: {
    ReceiveWithAuthorization: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
    ],
  },
  primaryType: "ReceiveWithAuthorization",
  message: authorization,
});
const payment = Buffer.from(
  JSON.stringify({
    x402Version: 1,
    scheme: req.scheme,
    network: req.network,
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

const payUrl = `${base}/api/x402/call/${service}?invoiceId=${invoiceId}${reportAddress ? `&address=${reportAddress}` : ""}`;
const second = await fetch(payUrl, { headers: { "X-PAYMENT": payment } });
const secondBody = await second.json().catch(() => ({}));
console.log(`\nsettlement response: HTTP ${second.status}`);
console.log(JSON.stringify(secondBody, null, 2));
const receipt = second.headers.get("x-payment-response");
if (receipt) console.log("X-PAYMENT-RESPONSE:", Buffer.from(receipt, "base64").toString("utf8"));
if (second.status !== 200) process.exit(1);

const settleTx = secondBody.settlement?.transaction;
const statusAfter = await pub.readContract({ address: req.payTo, abi: payAbi, functionName: "statusOf", args: [invoiceId] });
console.log(`\non-chain status after settlement: ${statusAfter} (1 = Paid/escrowed)`);

// ---- 3. confirm delivery → escrow releases to the merchant ----
let confirmTx = null;
if (!noConfirm && statusAfter === 1) {
  const wal = createWalletClient({ account, chain, transport: http() });
  confirmTx = await wal.writeContract({ address: req.payTo, abi: payAbi, functionName: "confirmDelivery", args: [invoiceId], type: "legacy" });
  const rc = await pub.waitForTransactionReceipt({ hash: confirmTx });
  const finalStatus = await pub.readContract({ address: req.payTo, abi: payAbi, functionName: "statusOf", args: [invoiceId] });
  console.log(`confirmDelivery tx ${confirmTx} (block ${rc.blockNumber}, ${rc.status}) → status ${finalStatus} (3 = Released)`);
}

console.log("\n=== SUMMARY ===");
console.log(JSON.stringify({
  service,
  invoiceId,
  invoiceTx: firstBody.invoiceTx ?? null,
  settlementTx: settleTx ?? null,
  confirmTx,
  risk: secondBody.risk ? { decision: secondBody.risk.decision, reasons: secondBody.risk.reasons } : null,
  result: secondBody.result ?? null,
}, null, 2));
