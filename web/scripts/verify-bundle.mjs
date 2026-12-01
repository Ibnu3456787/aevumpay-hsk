// verify-bundle.mjs — CLI twin of the /verify page: fetch an evidence bundle
// and re-check every field against HSK testnet directly.
//   node scripts/verify-bundle.mjs <invoiceId> [--base https://aevumpay-hsk.vercel.app] [--instance primary]
//   node scripts/verify-bundle.mjs --file bundle.json
// Exit 0 = all checks pass.
import { createPublicClient, http, defineChain, parseAbi } from "viem";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const base = (args[args.indexOf("--base") + 1] || "https://aevumpay-hsk.vercel.app").replace(/\/$/, "");
const instance = args[args.indexOf("--instance") + 1] || "primary";
const fileIdx = args.indexOf("--file");
const invoiceId = args.find((a) => /^0x[0-9a-fA-F]{64}$/.test(a));

const chain = defineChain({ id: 133, name: "HSK Chain Testnet", nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 }, rpcUrls: { default: { http: ["https://testnet.hsk.xyz"] } } });
const pub = createPublicClient({ chain, transport: http() });
const payAbi = parseAbi([
  "function statusOf(bytes32) view returns (uint8)",
  "function invoiceOf(bytes32) view returns ((address creator, address payer, address agent, uint256 amount, uint64 dueAt, uint64 paidAt, uint64 releaseAfter, uint64 disputedAt, uint64 ruledAt, uint64 appealUntil, uint256 judgeBond, address judge, uint8 status, uint8 ruling, string memo, string reason))",
  "function escrowTotal() view returns (uint256)",
  "function bondTotal() view returns (uint256)",
  "function solvencyOk() view returns (bool)",
]);
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

let bundle;
if (fileIdx >= 0) {
  bundle = JSON.parse(readFileSync(args[fileIdx + 1], "utf8"));
} else {
  if (!invoiceId) { console.error("usage: verify-bundle.mjs <invoiceId> [--base URL] [--instance primary] | --file bundle.json"); process.exit(2); }
  const res = await fetch(`${base}/api/evidence/${invoiceId}?instance=${instance}`);
  bundle = await res.json();
  if (!res.ok) { console.error(`bundle fetch failed: HTTP ${res.status} ${JSON.stringify(bundle)}`); process.exit(1); }
}

let failures = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`); if (!ok) failures++; };

const { checksum, ...rest } = bundle;
const recomputed = createHash("sha256").update(canonicalJson(rest), "utf8").digest("hex");
check("checksum (SHA-256 canonical JSON)", recomputed === checksum, recomputed === checksum ? "untampered" : "MISMATCH");

const [inv, statusCode] = await Promise.all([
  pub.readContract({ address: bundle.contract, abi: payAbi, functionName: "invoiceOf", args: [bundle.invoice.invoiceId] }),
  pub.readContract({ address: bundle.contract, abi: payAbi, functionName: "statusOf", args: [bundle.invoice.invoiceId] }),
]);
check("creator", inv.creator.toLowerCase() === bundle.invoice.creator.toLowerCase(), inv.creator);
check("amount", inv.amount.toString() === bundle.invoice.amount, inv.amount.toString());
check("judge", inv.judge.toLowerCase() === bundle.invoice.judge.toLowerCase(), inv.judge);
check("memo", inv.memo === bundle.invoice.memo, inv.memo);
check("status", Number(statusCode) === bundle.invoice.statusCode, `statusOf=${Number(statusCode)} (${bundle.invoice.status})`);
if (bundle.invoice.payer) check("payer", inv.payer.toLowerCase() === bundle.invoice.payer.toLowerCase(), inv.payer);

const snap = bundle.balancesSnapshot;
check("snapshot solvency consistent", BigInt(snap.escrowTotal) + BigInt(snap.bondTotal) === BigInt(snap.escrowBalance) && snap.solvencyOk, `${snap.escrowTotal}+${snap.bondTotal}=${snap.escrowBalance}`);
const [escrowTotal, bondTotal, balance, solvencyOk] = await Promise.all([
  pub.readContract({ address: bundle.contract, abi: payAbi, functionName: "escrowTotal" }),
  pub.readContract({ address: bundle.contract, abi: payAbi, functionName: "bondTotal" }),
  pub.readContract({ address: bundle.token, abi: erc20Abi, functionName: "balanceOf", args: [bundle.contract] }),
  pub.readContract({ address: bundle.contract, abi: payAbi, functionName: "solvencyOk" }),
]);
check("live solvency invariant", escrowTotal + bondTotal === balance && solvencyOk, `${escrowTotal}+${bondTotal}=${balance}`);

for (const t of bundle.timeline) {
  try {
    const rc = await pub.getTransactionReceipt({ hash: t.transactionHash });
    check(`${t.event} tx`, rc.status === "success" && rc.blockNumber.toString() === t.blockNumber, `block ${rc.blockNumber} ${rc.status}`);
  } catch {
    check(`${t.event} tx`, false, "receipt not found");
  }
}

console.log(failures === 0 ? "\nVERIFY: all checks passed." : `\nVERIFY: ${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
