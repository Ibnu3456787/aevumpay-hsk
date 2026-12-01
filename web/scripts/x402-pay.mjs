// x402-pay.mjs — minimal x402 agent client for AevumPay invoices.
//
//   PAYER_PRIVATE_KEY=0x… node scripts/x402-pay.mjs <invoiceId> [--base https://aevumpay-hsk.vercel.app] [--instance mock]
//
// Flow: GET the invoice resource → read the 402 payment requirements → sign the
// EIP-3009 ReceiveWithAuthorization typed data they describe → retry with the
// base64 X-PAYMENT header → print the settlement receipt. The payer needs the
// invoice's token (MockUSDC on the mock instance, testnet USDC on primary) but
// no gas: the AevumPay relayer submits payWithAuthorization and pays the HSK.
//
// Testnet only. Never point this at a mainnet key.
import { createPublicClient, http, isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const invoiceId = args.find((a) => isHex(a) && a.length === 66);
const base = flag("base", "https://aevumpay-hsk.vercel.app").replace(/\/$/, "");
const instance = flag("instance", "");
const key = process.env.PAYER_PRIVATE_KEY;
if (!invoiceId || !key) {
  console.error("usage: PAYER_PRIVATE_KEY=0x… node scripts/x402-pay.mjs <invoiceId> [--base URL] [--instance mock|primary|bridged]");
  process.exit(2);
}
const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
const url = `${base}/api/x402/invoice/${invoiceId}${instance ? `?instance=${instance}` : ""}`;

const first = await fetch(url);
const firstBody = await first.json().catch(() => ({}));
if (first.status === 200 && firstBody.paid) {
  console.log("already paid:", JSON.stringify(firstBody, null, 2));
  process.exit(0);
}
if (first.status !== 402) {
  console.error(`expected 402, got ${first.status}:`, JSON.stringify(firstBody, null, 2));
  process.exit(1);
}
const req = firstBody.accepts?.[0];
if (!req) {
  console.error("402 carried no payment requirements:", JSON.stringify(firstBody, null, 2));
  process.exit(1);
}
console.log(`402 received: pay ${req.maxAmountRequired} of ${req.asset} to escrow ${req.payTo} (${req.extra.instance} instance)`);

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

const second = await fetch(url, { headers: { "X-PAYMENT": payment } });
const secondBody = await second.json().catch(() => ({}));
console.log(`settlement response: HTTP ${second.status}`);
console.log(JSON.stringify(secondBody, null, 2));
const receipt = second.headers.get("x-payment-response");
if (receipt) console.log("X-PAYMENT-RESPONSE:", Buffer.from(receipt, "base64").toString("utf8"));
process.exit(second.status === 200 ? 0 : 1);
