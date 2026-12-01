"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { createPublicClient, http, isHex, type Hex } from "viem";
import { aevumPayAbi } from "@/lib/aevumPayAbi";
import { erc20Abi, hskTestnet, txUrl } from "@/lib/hsk";
import { short } from "@/lib/invoice";

interface Check { name: string; status: "pass" | "fail" | "info"; detail: string }
interface Bundle {
  checksum?: string;
  contract: string;
  token: string;
  instance: string;
  invoice: {
    invoiceId: string; creator: string; payer: string | null; judge: string;
    amount: string; memo: string; status: string; statusCode: number;
  };
  timeline: { event: string; blockNumber: string; transactionHash: string }[];
  balancesSnapshot: { escrowTotal: string; bondTotal: string; escrowBalance: string; solvencyOk: boolean; statusCodeOnChain: number };
  [k: string]: unknown;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const client = createPublicClient({ chain: hskTestnet, transport: http() });

async function verifyBundle(bundle: Bundle): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, status: ok ? "pass" : "fail", detail });

  // 1. Checksum (tamper evidence over the exported file itself).
  const { checksum, ...rest } = bundle;
  const recomputed = await sha256Hex(canonicalJson(rest));
  add("Bundle checksum (SHA-256 over canonical JSON)", recomputed === checksum, recomputed === checksum ? "matches — bundle untampered" : `recomputed ${short(recomputed, 10, 6)} ≠ bundle ${short(checksum ?? "", 10, 6)}`);

  const contract = bundle.contract as Hex;
  const token = bundle.token as Hex;
  const invoiceId = bundle.invoice.invoiceId as Hex;

  // 2. Invoice fields vs live invoiceOf/statusOf.
  const [inv, statusCode] = await Promise.all([
    client.readContract({ address: contract, abi: aevumPayAbi, functionName: "invoiceOf", args: [invoiceId] }),
    client.readContract({ address: contract, abi: aevumPayAbi, functionName: "statusOf", args: [invoiceId] }),
  ]);
  add("Creator matches invoiceOf", inv.creator.toLowerCase() === bundle.invoice.creator.toLowerCase(), `${short(inv.creator)} on-chain`);
  add("Amount matches invoiceOf", inv.amount.toString() === bundle.invoice.amount, `${inv.amount.toString()} raw on-chain`);
  add("Judge matches invoiceOf", inv.judge.toLowerCase() === bundle.invoice.judge.toLowerCase(), `${short(inv.judge)} on-chain`);
  add("Memo matches invoiceOf", inv.memo === bundle.invoice.memo, `“${inv.memo}”`);
  add("Status matches statusOf", Number(statusCode) === bundle.invoice.statusCode, `statusOf = ${Number(statusCode)} (${bundle.invoice.status})`);
  if (bundle.invoice.payer) {
    add("Payer matches invoiceOf", inv.payer.toLowerCase() === bundle.invoice.payer.toLowerCase(), `${short(inv.payer)} on-chain`);
  }

  // 3. Solvency: bundle snapshot internal consistency + live invariant.
  const snap = bundle.balancesSnapshot;
  add(
    "Bundle solvency snapshot is internally consistent",
    BigInt(snap.escrowTotal) + BigInt(snap.bondTotal) === BigInt(snap.escrowBalance) && snap.solvencyOk,
    `escrow ${snap.escrowTotal} + bonds ${snap.bondTotal} = balance ${snap.escrowBalance}`,
  );
  const [escrowTotal, bondTotal, balance, solvencyOk] = await Promise.all([
    client.readContract({ address: contract, abi: aevumPayAbi, functionName: "escrowTotal" }),
    client.readContract({ address: contract, abi: aevumPayAbi, functionName: "bondTotal" }),
    client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [contract] }),
    client.readContract({ address: contract, abi: aevumPayAbi, functionName: "solvencyOk" }),
  ]);
  add(
    "Live solvency invariant holds now",
    escrowTotal + bondTotal === balance && solvencyOk,
    `escrow ${escrowTotal.toString()} + bonds ${bondTotal.toString()} = balance ${balance.toString()}, solvencyOk ${solvencyOk}`,
  );

  // 4. Every timeline tx: successful receipt at the stated block.
  for (const t of bundle.timeline) {
    try {
      const rc = await client.getTransactionReceipt({ hash: t.transactionHash as Hex });
      add(
        `${t.event} tx ${short(t.transactionHash)}`,
        rc.status === "success" && rc.blockNumber.toString() === t.blockNumber,
        `block ${rc.blockNumber.toString()}, status ${rc.status}`,
      );
    } catch {
      add(`${t.event} tx ${short(t.transactionHash)}`, false, "receipt not found on-chain");
    }
  }
  return checks;
}

export default function VerifyPage() {
  const [invoiceId, setInvoiceId] = useState("0x5ab067b4edb44f6dee51a1f4a4fba805eafc1176c66f3c62f692d88db721d9cc");
  const [instance, setInstance] = useState("primary");
  const [pasted, setPasted] = useState("");
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [bundleJson, setBundleJson] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (bundle: Bundle) => {
    setBusy(true);
    setError(null);
    try {
      setChecks(await verifyBundle(bundle));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Verification failed to run.");
    } finally {
      setBusy(false);
    }
  }, []);

  const fetchAndVerify = useCallback(async () => {
    if (!isHex(invoiceId) || invoiceId.length !== 66) { setError("Enter a bytes32 invoice id (0x + 64 hex)."); return; }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/evidence/${invoiceId}?instance=${instance}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setBundleJson(JSON.stringify(body, null, 2));
      await run(body as Bundle);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not fetch the bundle.");
      setBusy(false);
    }
  }, [invoiceId, instance, run]);

  const verifyPasted = useCallback(async () => {
    try {
      const parsed = JSON.parse(pasted) as Bundle;
      setBundleJson(null);
      await run(parsed);
    } catch {
      setError("Pasted text is not valid bundle JSON.");
    }
  }, [pasted, run]);

  const passed = checks?.filter((c) => c.status === "pass").length ?? 0;
  const failed = checks?.filter((c) => c.status === "fail").length ?? 0;

  return (
    <main className="shell">
      <header className="page-head">
        <p className="eyebrow">Evidence bundle verification</p>
        <h1>Verify an invoice audit bundle against the chain</h1>
        <p className="lede">
          Fetch a per-invoice evidence bundle (or paste one you received) and this page re-reads HSK testnet
          directly in your browser: checksum, invoice fields, solvency, and a successful receipt for every
          timeline transaction. Nothing here trusts the AevumPay server — the chain is the source of truth.
        </p>
      </header>

      <section className="stack">
        <label className="field-label">Invoice id
          <input value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)} size={70} />
        </label>
        <label className="field-label">Instance
          <select value={instance} onChange={(e) => setInstance(e.target.value)}>
            <option value="primary">Primary (official USDC)</option>
            <option value="mock">MockUSDC</option>
            <option value="bridged">Bridged USDC</option>
          </select>
        </label>
        <div>
          <button className="btn" disabled={busy} onClick={() => void fetchAndVerify()}>{busy ? "Verifying…" : "Fetch bundle + verify"}</button>{" "}
          <a className="btn" href={`/api/evidence/${invoiceId}?instance=${instance}`} target="_blank" rel="noreferrer">Download bundle JSON</a>
        </div>
        <label className="field-label">…or paste a bundle JSON
          <textarea value={pasted} onChange={(e) => setPasted(e.target.value)} rows={6} cols={70} placeholder='{"bundleVersion":1,…}' />
        </label>
        <div>
          <button className="btn" disabled={busy || !pasted} onClick={() => void verifyPasted()}>Verify pasted bundle</button>
        </div>
      </section>

      {error ? <p className="notice">{error}</p> : null}

      {checks ? (
        <section>
          <h2 className="section-title">{failed === 0 ? `All ${passed} checks pass` : `${failed} check(s) FAILED (${passed} passed)`}</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Check</th><th>Result</th><th>Detail</th></tr></thead>
              <tbody>
                {checks.map((c) => (
                  <tr key={c.name}>
                    <td>{c.name}</td>
                    <td><span className={c.status === "pass" ? "status-pill good" : "status-pill bad"}>{c.status === "pass" ? "✓ pass" : "✗ fail"}</span></td>
                    <td>{c.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="fine">
            Prefer the CLI? <code>node web/scripts/verify-bundle.mjs &lt;invoiceId&gt;</code> runs the identical
            checks. See also the <Link href="/console">Agent Commerce Console</Link> and evidence §E.7 in the repo.
          </p>
        </section>
      ) : null}

      {bundleJson ? (
        <section>
          <h2 className="section-title">Bundle</h2>
          <pre style={{ overflowX: "auto", maxHeight: 480, overflowY: "auto" }}><code>{bundleJson}</code></pre>
          <p className="fine">Timeline txs link to the explorer, e.g. <a href={txUrl("0xa67989bfdca498ad74e8014697920c759351a44d2667a2d03898fa35698b4425")} target="_blank" rel="noreferrer">warn-path settlement</a>.</p>
        </section>
      ) : null}
    </main>
  );
}
