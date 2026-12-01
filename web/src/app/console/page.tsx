"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatUnits, isAddress } from "viem";
import { useAccount, useSignMessage } from "wagmi";
import { GradeBadge, RiskBadge } from "@/components/RiskBadge";
import { addressUrl, txUrl } from "@/lib/hsk";
import { short } from "@/lib/invoice";
import type { RiskDecision } from "@/lib/risk";

interface Overview {
  indexBlock: string;
  totals: {
    invoices: number;
    released: number;
    refunded: number;
    disputed: number;
    settledVolume: string;
    agents: number;
    counterparties: number;
  };
  solvency: { contract: string; escrowTotal: string; bondTotal: string; escrowBalance: string; solvencyOk: boolean };
  leaderboard: {
    merchants: LbEntry[];
    payers: LbEntry[];
    agents: LbEntry[];
    judges: LbEntry[];
  };
  recentEvents: { instance: string; name: string; invoiceId: string | null; blockNumber: string; transactionHash: string; amount: string | null; memo: string | null }[];
  recentInvoices: {
    instance: string; invoiceId: string; creator: string; payer: string | null; agent: string | null;
    amount: string; memo: string; status: string; createdBlock: string;
    createdTx: string; paidTx: string | null; releasedTx: string | null; refundedTx: string | null;
  }[];
}
interface LbEntry {
  address: string; score: number; grade: string;
  released?: number; settledVolume?: string; disputesLost?: number;
  payments?: number; volume?: string; name?: string; owner?: string; revoked?: boolean;
}
interface Service { id: string; name: string; description: string; priceUsdc: string; endpoint: string; example: string }
interface RiskResult {
  decision: RiskDecision; reasons: string[];
  payer: { decision: RiskDecision; reasons: string[] };
  merchant: { decision: RiskDecision; reasons: string[] };
  degraded: boolean; indexBlock: string;
}

const usdc = (raw: string | bigint) => `${formatUnits(BigInt(raw), 6)} USDC`;
const PRESETS = [
  { label: "Deployer (merchant)", address: "0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271", role: "merchant" as const },
  { label: "Flow buyer (payer)", address: "0x59b684FfF7cd66073cC83685C91Fe2C767329901", role: "payer" as const },
  { label: "Bad merchant (lost 2 disputes)", address: "0xDa10dA913D33e3523F8E23e1B259cA44012339Bf", role: "merchant" as const },
  { label: "Blocklisted demo payer", address: "0x22645C846Be438b60aBEa2e784aab1F58651f32c", role: "payer" as const },
];

export default function ConsolePage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [riskAddr, setRiskAddr] = useState(PRESETS[0].address);
  const [riskRole, setRiskRole] = useState<"payer" | "merchant">("merchant");
  const [riskAmount, setRiskAmount] = useState("0.25");
  const [risk, setRisk] = useState<RiskResult | null>(null);
  const [riskBusy, setRiskBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [repRes, callRes] = await Promise.all([fetch("/api/reputation"), fetch("/api/x402/call")]);
      if (!repRes.ok) throw new Error(`reputation API HTTP ${repRes.status}`);
      setOverview(await repRes.json());
      if (callRes.ok) setServices((await callRes.json()).services ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load console data.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const checkRisk = useCallback(async () => {
    if (!isAddress(riskAddr)) { setError("Enter a valid 0x address for the risk check."); return; }
    setRiskBusy(true);
    try {
      const raw = BigInt(Math.round(parseFloat(riskAmount || "0") * 1_000_000));
      const res = await fetch(`/api/risk/${riskAddr}?role=${riskRole}&amount=${raw}`);
      if (!res.ok) throw new Error(`risk API HTTP ${res.status}`);
      setRisk(await res.json());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Risk check failed.");
    } finally {
      setRiskBusy(false);
    }
  }, [riskAddr, riskRole, riskAmount]);

  const loopInvoice = useMemo(
    () => overview?.recentInvoices.find((i) => i.instance === "primary" && i.status === "Released" && i.paidTx && i.releasedTx),
    [overview],
  );
  const callSettlements = useMemo(
    () => (overview?.recentInvoices ?? []).filter((i) => i.memo.startsWith("x402-call:")),
    [overview],
  );

  return (
    <main className="shell">
      <header className="page-head">
        <p className="eyebrow">Agent Commerce Console</p>
        <h1>The full agent-commerce loop, live on HSK testnet</h1>
        <p className="lede">
          Invoice → x402 payment → escrow → release or bonded-judge dispute → reputation — every number below is
          folded from AevumPayHSK contract events on the primary (official testnet USDC) instance, with explorer
          links for each step. Risk screening runs before any settlement: blocked counterparties get HTTP 403 and
          no transaction is ever sent.
        </p>
        <div className="hero-cta">
          <Link className="btn" href="/invoices/new">Create an invoice</Link>
          <Link className="btn" href="/docs">Read the docs</Link>
          <button className="btn" onClick={() => void load()}>Refresh live data</button>
        </div>
      </header>

      {error ? <p className="notice">{error}</p> : null}
      {!overview && !error ? <p className="fine">Loading live chain index…</p> : null}

      {overview ? (
        <>
          <section className="stats" aria-label="Network totals">
            <div className="stat"><span className="num">{overview.totals.invoices}</span><span>Invoices (3 instances)</span></div>
            <div className="stat"><span className="num">{overview.totals.released}</span><span>Released</span></div>
            <div className="stat"><span className="num">{usdc(overview.totals.settledVolume)}</span><span>Settled volume</span></div>
            <div className="stat"><span className="num">{overview.totals.counterparties}</span><span>Counterparties</span></div>
            <div className="stat">
              <span className={overview.solvency.solvencyOk ? "status-pill good" : "status-pill bad"}>
                solvencyOk: {String(overview.solvency.solvencyOk)}
              </span>
              <span>Escrow {usdc(overview.solvency.escrowTotal)} + bonds {usdc(overview.solvency.bondTotal)} = {usdc(overview.solvency.escrowBalance)}</span>
            </div>
          </section>
          <p className="fine">Chain index at block {overview.indexBlock}. Primary contract{" "}
            <a href={addressUrl(overview.solvency.contract)} target="_blank" rel="noreferrer">{short(overview.solvency.contract)}</a>.
          </p>

          <section>
            <h2 className="section-title">1 · The loop, with real transactions</h2>
            <p className="section-sub">The latest fully-released primary invoice, step by step.</p>
            {loopInvoice ? (
              <div className="steps">
                <div className="step">
                  <div className="step-top"><span className="step-dot" /><span className="step-title">Invoice created</span></div>
                  <div className="step-body">
                    {usdc(loopInvoice.amount)} — “{loopInvoice.memo}” by{" "}
                    <a href={addressUrl(loopInvoice.creator)} target="_blank" rel="noreferrer">{short(loopInvoice.creator)}</a>.{" "}
                    <a href={txUrl(loopInvoice.createdTx)} target="_blank" rel="noreferrer">tx {short(loopInvoice.createdTx)}</a>
                  </div>
                </div>
                <div className="step">
                  <div className="step-top"><span className="step-dot" /><span className="step-title">Paid into escrow (x402 or direct)</span></div>
                  <div className="step-body">
                    Payer <a href={addressUrl(loopInvoice.payer ?? "")} target="_blank" rel="noreferrer">{short(loopInvoice.payer ?? "")}</a>{" "}
                    screened by the risk engine, then settled.{" "}
                    <a href={txUrl(loopInvoice.paidTx ?? "")} target="_blank" rel="noreferrer">tx {short(loopInvoice.paidTx ?? "")}</a>
                  </div>
                </div>
                <div className="step">
                  <div className="step-top"><span className="step-dot" /><span className="step-title">Released to merchant</span></div>
                  <div className="step-body">
                    Delivery confirmed — escrow released, reputation updated from the Released event.{" "}
                    <a href={txUrl(loopInvoice.releasedTx ?? "")} target="_blank" rel="noreferrer">tx {short(loopInvoice.releasedTx ?? "")}</a>
                  </div>
                </div>
                <div className="step">
                  <div className="step-top"><span className="step-dot" /><span className="step-title">Dispute path (when needed)</span></div>
                  <div className="step-body">
                    Either party can dispute a Paid invoice; a bonded judge rules, the loser may appeal inside 48h
                    (appeal slashes the judge bond 50/50), otherwise the ruling executes with a 1% judge fee.{" "}
                    <Link href="/activity">See disputes in Activity</Link>.
                  </div>
                </div>
              </div>
            ) : <p className="fine">No released primary invoice in the current index window.</p>}
          </section>

          <section>
            <h2 className="section-title">2 · Pay-per-call services (x402)</h2>
            <p className="section-sub">
              Call without payment → HTTP 402 with a fresh primary invoice → pay with an X-PAYMENT header → funds
              escrow, result + settlement receipt returned. Unlike plain x402 facilitators, the payment stays
              dispute-protected in escrow until delivery is confirmed.
            </p>
            <div className="grid-2">
              {services.map((s) => (
                <div className="card" key={s.id}>
                  <h3>{s.name} — {s.priceUsdc} USDC / call</h3>
                  <p>{s.description}</p>
                  <p className="fine">Endpoint: <code>GET {s.endpoint}</code></p>
                  <pre style={{ overflowX: "auto" }}><code>{s.example}</code></pre>
                </div>
              ))}
            </div>
            {callSettlements.length ? (
              <>
                <h3>Recent pay-per-call settlements</h3>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Service</th><th>Amount</th><th>Status</th><th>Invoice tx</th><th>Settlement tx</th></tr></thead>
                    <tbody>
                      {callSettlements.map((i) => (
                        <tr key={i.invoiceId}>
                          <td>{i.memo.split(":")[1]}</td>
                          <td>{usdc(i.amount)}</td>
                          <td>{i.status}</td>
                          <td><a href={txUrl(i.createdTx)} target="_blank" rel="noreferrer">{short(i.createdTx)}</a></td>
                          <td>{i.paidTx ? <a href={txUrl(i.paidTx)} target="_blank" rel="noreferrer">{short(i.paidTx)}</a> : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : null}
          </section>

          <section>
            <h2 className="section-title">3 · Counterparty risk check</h2>
            <p className="section-sub">
              Deterministic rules over on-chain history (disputes lost/opened, refund rate, volume, agent status,
              operator blocklist), scoped to the settling instance. Block = HTTP 403, no transaction.{" "}
              <a href="/api/risk" target="_blank" rel="noreferrer">Full rulebook (JSON)</a>.
            </p>
            <div className="stack">
              <div>
                {PRESETS.map((p) => (
                  <button key={p.address} className="btn" onClick={() => { setRiskAddr(p.address); setRiskRole(p.role); }}>
                    {p.label}
                  </button>
                ))}
              </div>
              <label className="field-label">Address
                <input value={riskAddr} onChange={(e) => setRiskAddr(e.target.value)} size={44} />
              </label>
              <label className="field-label">Role
                <select value={riskRole} onChange={(e) => setRiskRole(e.target.value as "payer" | "merchant")}>
                  <option value="payer">Payer</option>
                  <option value="merchant">Merchant</option>
                </select>
              </label>
              <label className="field-label">Amount (USDC)
                <input value={riskAmount} onChange={(e) => setRiskAmount(e.target.value)} size={8} />
              </label>
              <button className="btn" disabled={riskBusy} onClick={() => void checkRisk()}>
                {riskBusy ? "Checking…" : "Run risk check"}
              </button>
            </div>
            {risk ? (
              <div className="card">
                <p>
                  <RiskBadge decision={risk.decision} />{" "}
                  <span className="fine">payer: {risk.payer.decision} · merchant: {risk.merchant.decision} · index block {risk.indexBlock}{risk.degraded ? " · degraded (blocklist only)" : ""}</span>
                </p>
                {risk.reasons.length ? (
                  <ul>{risk.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                ) : <p className="fine">No risk signals — clean history at this amount.</p>}
              </div>
            ) : null}
          </section>

          <section>
            <h2 className="section-title">4 · Settlement-backed reputation</h2>
            <p className="section-sub">
              Scores (0–1000, baseline 500) are computed only from contract events on the primary instance —
              releases, dispute outcomes, settled volume. Nobody can write a score; only settled history moves it.{" "}
              <a href="/api/reputation" target="_blank" rel="noreferrer">API</a> · MCP tool <code>get_reputation</code>.
            </p>
            <div className="grid-2">
              <Leaderboard title="Merchants" entries={overview.leaderboard.merchants} kind="merchant" />
              <Leaderboard title="Payers" entries={overview.leaderboard.payers} kind="payer" />
              <Leaderboard title="Agents" entries={overview.leaderboard.agents} kind="agent" />
              <Leaderboard title="Judges" entries={overview.leaderboard.judges} kind="judge" />
            </div>
          </section>

          <ApprovalsPanel />

          <section>
            <h2 className="section-title">6 · Recent on-chain events</h2>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Event</th><th>Instance</th><th>Block</th><th>Transaction</th></tr></thead>
                <tbody>
                  {overview.recentEvents.map((e) => (
                    <tr key={`${e.transactionHash}-${e.name}`}>
                      <td>{e.name}{e.memo ? ` — ${e.memo}` : ""}</td>
                      <td>{e.instance}</td>
                      <td>{e.blockNumber}</td>
                      <td><a href={txUrl(e.transactionHash)} target="_blank" rel="noreferrer">{short(e.transactionHash)}</a></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}
    </main>
  );
}

interface ApprovalView {
  id: string; invoiceId: string; instance: string; payer: string; merchant: string;
  amount: string; approver: string; approverKind: string; status: string;
  expiresAt: string; settlementTx: string | null; message: string;
}

function ApprovalsPanel() {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [approvals, setApprovals] = useState<ApprovalView[]>([]);
  const [softLimit, setSoftLimit] = useState<string>("");
  const [note, setNote] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/approvals");
      if (!res.ok) return;
      const body = await res.json();
      setApprovals(body.approvals ?? []);
      setSoftLimit(body.softLimitRaw ?? "");
    } catch {
      /* panel is best-effort */
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = useCallback(async (a: ApprovalView, action: "approve" | "reject") => {
    setBusyId(a.id);
    setNote(null);
    try {
      const signature = await signMessageAsync({ message: a.message });
      const res = await fetch(`/api/approvals/${a.id}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signature }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setNote(action === "approve" ? `Settled: tx ${body.transaction}` : "Rejected — no transaction sent.");
      await load();
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Action failed.");
    } finally {
      setBusyId(null);
    }
  }, [load, signMessageAsync]);

  const pending = approvals.filter((a) => a.status === "pending");
  return (
    <section>
      <h2 className="section-title">5 · Approval queue</h2>
      <p className="section-sub">
        x402 payments above the soft limit{softLimit ? ` (${usdc(softLimit)})` : ""} pause here for owner approval
        (the agent&apos;s owner, or the payer). The payment is fully verified first; nothing settles until the
        approver signs. Rejection sends no transaction. <button className="btn" onClick={() => void load()}>Refresh</button>
      </p>
      {note ? <p className="notice">{note}</p> : null}
      {pending.length === 0 ? (
        <p className="fine">No payments are waiting for approval.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Amount</th><th>Payer</th><th>Merchant</th><th>Approver</th><th>Expires</th><th>Action</th></tr></thead>
            <tbody>
              {pending.map((a) => {
                const mine = isConnected && address?.toLowerCase() === a.approver.toLowerCase();
                return (
                  <tr key={a.id}>
                    <td>{usdc(a.amount)}</td>
                    <td><a href={addressUrl(a.payer)} target="_blank" rel="noreferrer">{short(a.payer)}</a></td>
                    <td><a href={addressUrl(a.merchant)} target="_blank" rel="noreferrer">{short(a.merchant)}</a></td>
                    <td>{short(a.approver)} ({a.approverKind})</td>
                    <td>{new Date(a.expiresAt).toLocaleTimeString()}</td>
                    <td>
                      <button className="btn" disabled={!mine || busyId === a.id} onClick={() => void act(a, "approve")}>Approve</button>{" "}
                      <button className="btn" disabled={!mine || busyId === a.id} onClick={() => void act(a, "reject")}>Reject</button>
                      {!mine ? <span className="fine"> connect as approver</span> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {approvals.some((a) => a.status !== "pending") ? (
        <p className="fine">
          Recent: {approvals.filter((a) => a.status !== "pending").slice(0, 5).map((a) => `${usdc(a.amount)} → ${a.status}${a.settlementTx ? ` (${short(a.settlementTx)})` : ""}`).join(" · ")}
        </p>
      ) : null}
    </section>
  );
}

function Leaderboard({ title, entries, kind }: { title: string; entries: LbEntry[]; kind: string }) {
  return (
    <div className="card">
      <h3>{title}</h3>
      {entries.length === 0 ? <p className="fine">No activity yet.</p> : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Address</th><th>Score</th><th>Grade</th><th>{kind === "agent" ? "Payments" : kind === "judge" ? "Rulings" : "Released"}</th><th>{kind === "judge" ? "Bonds slashed" : "Volume"}</th></tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.address}>
                  <td>
                    <a href={addressUrl(e.address)} target="_blank" rel="noreferrer">{e.name ?? short(e.address)}</a>
                    {e.revoked ? <span className="fine"> (revoked)</span> : null}
                  </td>
                  <td>{e.score}</td>
                  <td><GradeBadge grade={e.grade} /></td>
                  <td>{kind === "agent" || kind === "judge" ? e.payments ?? 0 : e.released ?? 0}</td>
                  <td>{kind === "judge" ? e.disputesLost ?? 0 : usdc(e.settledVolume ?? e.volume ?? "0")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
