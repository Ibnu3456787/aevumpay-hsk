"use client";

import { txUrl } from "@/lib/hsk";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useState } from "react";
import { formatUnits, type Hex, type PublicClient } from "viem";
import { useAccount, usePublicClient, useReadContracts } from "wagmi";
import { useToken } from "@/components/useToken";
import { aevumPayAbi } from "@/lib/aevumPayAbi";
import { fetchActivity, type ActivityRow } from "@/lib/activity";
import { deriveStatus, invoiceLabel, short, STATUS_LABEL } from "@/lib/invoice";
import { useNetwork } from "@/lib/network";

type Scope = "mine" | "all";

const KIND_LABEL: Record<ActivityRow["kind"], string> = {
  Paid: "Paid",
  InvoiceCreated: "Invoice created",
  Released: "Released",
  Refunded: "Refunded",
  InvoiceCancelled: "Cancelled",
  DisputeOpened: "Dispute opened",
  DisputeRuled: "Dispute ruled",
  DisputeAppealed: "Ruling appealed",
  RulingExecuted: "Ruling executed",
  DisputeResolvedExpired: "Dispute auto-refunded",
  AgentPayment: "Agent paid",
  AgentRegistered: "Agent registered",
  AgentRevoked: "Agent revoked",
};

export default function DashboardPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const aevumPayAddress = net.checkout;
  const hasExplorer = net.hasExplorer;
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;
  const { address, isConnected } = useAccount();
  const token = useToken();
  const [scope, setScope] = useState<Scope>("mine");

  const events = useQuery({
    queryKey: ["dashboard-events", appChain.id, aevumPayAddress],
    enabled: Boolean(client && aevumPayAddress),
    refetchInterval: 30_000,
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      const from = net.deployBlock ?? 0n;
      const rows = await fetchActivity(client!, aevumPayAddress!, from, head);
      return { rows, head, from };
    },
  });

  const rows = events.data?.rows ?? [];
  const created = useMemo(
    () => rows.filter((r) => r.kind === "InvoiceCreated" && r.invoiceId),
    [rows],
  );
  // Creator of each invoice, from the InvoiceCreated logs.
  const creatorOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows) if (r.kind === "InvoiceCreated" && r.invoiceId && r.actor) m.set(r.invoiceId.toLowerCase(), r.actor.toLowerCase());
    return m;
  }, [rows]);

  // Accurate live status for the latest 100 created invoices.
  const latestIds = useMemo(() => created.slice(0, 100).map((r) => r.invoiceId as Hex), [created]);
  const statuses = useReadContracts({
    contracts: latestIds.map((id) => ({ address: aevumPayAddress!, abi: aevumPayAbi, functionName: "statusOf", args: [id], chainId: appChain.id })),
    query: { enabled: Boolean(aevumPayAddress) && latestIds.length > 0, refetchInterval: 30_000 },
  });

  const mine = (r: ActivityRow) => {
    if (!address) return false;
    const me = address.toLowerCase();
    if (r.actor?.toLowerCase() === me) return true;
    if (r.invoiceId && creatorOf.get(r.invoiceId.toLowerCase()) === me) return true;
    return false;
  };
  const scoped = scope === "mine" && isConnected ? rows.filter(mine) : rows;
  const scopedCreated = scope === "mine" && isConnected ? created.filter((r) => mine(r)) : created;
  // When no wallet is connected there is no "mine" to show: fall back to the
  // network-wide totals instead of showing 0 received next to N payments.
  const effectiveScope = scope === "mine" && isConnected ? "mine" : "all";

  const paidRows = scoped.filter((r) => r.kind === "Paid");
  const volume = paidRows.reduce((s, r) => s + (r.amount ?? 0n), 0n);
  const myReceived = useMemo(() => {
    if (!address) return 0n;
    const me = address.toLowerCase();
    return rows
      .filter((r) => r.kind === "Paid" && r.invoiceId && creatorOf.get(r.invoiceId.toLowerCase()) === me)
      .reduce((s, r) => s + (r.amount ?? 0n), 0n);
  }, [rows, creatorOf, address]);

  const statusCounts = useMemo(() => {
    const counts = { open: 0, paid: 0, disputed: 0, released: 0, refunded: 0, cancelled: 0, expired: 0 };
    const data = statuses.data ?? [];
    // Only count invoices in the current scope: match by creator map.
    latestIds.forEach((id, i) => {
      const s = data[i]?.result;
      if (s === undefined) return;
      if (scope === "mine" && isConnected && creatorOf.get(id.toLowerCase()) !== address?.toLowerCase()) return;
      const derived = deriveStatus(Number(s), 0n);
      if (derived === 0) counts.open++;
      else if (derived === 1) counts.paid++;
      else if (derived === 2) counts.disputed++;
      else if (derived === 3) counts.released++;
      else if (derived === 4) counts.refunded++;
      else if (derived === 5) counts.cancelled++;
      else counts.expired++;
    });
    return counts;
  }, [statuses.data, latestIds, scope, isConnected, creatorOf, address]);

  // Escrow + solvency, read live from the contract.
  const escrow = useReadContracts({
    contracts: [
      { address: aevumPayAddress!, abi: aevumPayAbi, functionName: "escrowTotal", chainId: appChain.id },
      { address: aevumPayAddress!, abi: aevumPayAbi, functionName: "bondTotal", chainId: appChain.id },
      { address: aevumPayAddress!, abi: aevumPayAbi, functionName: "escrowBalance", chainId: appChain.id },
      { address: aevumPayAddress!, abi: aevumPayAbi, functionName: "solvencyOk", chainId: appChain.id },
    ],
    query: { enabled: Boolean(aevumPayAddress), refetchInterval: 30_000 },
  });
  const escrowTotal = (escrow.data?.[0]?.result as bigint | undefined) ?? 0n;
  const bondTotal = (escrow.data?.[1]?.result as bigint | undefined) ?? 0n;
  const escrowBalance = (escrow.data?.[2]?.result as bigint | undefined) ?? 0n;
  const solvencyOk = (escrow.data?.[3]?.result as boolean | undefined) ?? false;

  const agentsRegistered = scoped.filter((r) => r.kind === "AgentRegistered").length;
  const recent = scoped.slice(0, 8);

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Dashboard · read from {net.chain.name}</p>
          <h1>Your payment dashboard</h1>
          <p className="lede">Totals, invoice counts and the latest activity — all read from AevumPayHSK events, not a database.</p>
        </div>
        <div className="net-switch" role="radiogroup" aria-label="Scope">
          {(
            [
              { id: "mine", label: "Mine" },
              { id: "all", label: "All" },
            ] as const
          ).map((s) => (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={scope === s.id}
              disabled={s.id === "mine" && !isConnected}
              title={s.id === "mine" ? "Only invoices and payments involving your wallet" : "Every invoice and payment on this network"}
              onClick={() => setScope(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {!aevumPayAddress ? (
        <div className="card empty">
          No AevumPayHSK configured for {net.label}. Set <code>NEXT_PUBLIC_CHECKOUT_{net.key.toUpperCase()}</code> in <code>web/.env.local</code>.
        </div>
      ) : events.isLoading ? (
        <div className="card empty">Reading AevumPayHSK events from {net.chain.name}…</div>
      ) : events.isError ? (
        <div className="card empty">Couldn&apos;t read events: {(events.error as Error).message}</div>
      ) : (
        <>
          <section className="stats" aria-label="Totals">
            <div className="stat">
              <b>
                {formatUnits(effectiveScope === "mine" ? myReceived : volume, token.decimals)} <small style={{ fontSize: 16, color: "var(--text-muted)" }}>{token.symbol}</small>
              </b>
              <span>{effectiveScope === "mine" ? "Total received (your invoices)" : "Total volume (all payments)"}</span>
              <span className="stat-sub">
                {paidRows.length} payment{paidRows.length === 1 ? "" : "s"}
              </span>
            </div>
            <div className="stat">
              <b>{scopedCreated.length}</b>
              <span>Invoices created</span>
              <span className="stat-sub">
                {statusCounts.open} open · {statusCounts.paid} paid
              </span>
            </div>
            <div className="stat">
              <b>{statusCounts.paid}</b>
              <span>Paid invoices</span>
              <span className="stat-sub">
                {statusCounts.disputed} disputed · {statusCounts.released} released · {statusCounts.refunded} refunded · {statusCounts.cancelled} cancelled · {statusCounts.expired} expired
              </span>
            </div>
            <div className="stat">
              <b>
                {formatUnits(escrowTotal, token.decimals)} <small style={{ fontSize: 16, color: "var(--text-muted)" }}>{token.symbol}</small>
              </b>
              <span>In escrow</span>
              <span className="stat-sub">
                {formatUnits(bondTotal, token.decimals)} {token.symbol} in judge bonds · contract holds {formatUnits(escrowBalance, token.decimals)} ·{" "}
                {solvencyOk ? "solvency ✓" : "solvency ✗"}
              </span>
            </div>
            <div className="stat">
              <b>{agentsRegistered}</b>
              <span>Agents registered</span>
              <span className="stat-sub">
                <Link href="/agents">Manage agents</Link>
              </span>
            </div>
          </section>

          <section className="card flush" aria-label="Recent activity">
            <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--line)", display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
              <h2 style={{ fontSize: 18 }}>Recent activity</h2>
              <span className="fine">Auto-refreshes every 30s · blocks {events.data?.from?.toString()}–{events.data?.head?.toString()}</span>
            </div>
            {recent.length === 0 ? (
              <p className="empty">
                Nothing yet. <Link href="/invoices/new">Create your first invoice</Link>.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Event</th>
                      <th>Invoice</th>
                      <th>Actor</th>
                      <th className="right">Amount</th>
                      <th className="right">Block</th>
                      <th>Links</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((r) => (
                      <tr key={`${r.transactionHash}-${r.logIndex}`}>
                        <td>{KIND_LABEL[r.kind]}</td>
                        <td className="mono">{r.invoiceId ? invoiceLabel(r.invoiceId) : "—"}</td>
                        <td className="mono">{r.actor ? short(r.actor) : "—"}</td>
                        <td className="right num">{r.amount !== null ? `${formatUnits(r.amount, token.decimals)} ${token.symbol}` : "—"}</td>
                        <td className="right num">{r.blockNumber.toString()}</td>
                        <td style={{ display: "flex", gap: 14 }}>
                          {r.invoiceId && <Link href={`/receipts/${r.invoiceId}`}>Receipt</Link>}
                          {hasExplorer && (
                            <a href={txUrl(r.transactionHash)} target="_blank" rel="noreferrer">
                              Tx
                            </a>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div style={{ padding: "14px 20px", borderTop: "1px solid var(--line)" }}>
              <Link href="/activity">See the full activity feed →</Link>
            </div>
          </section>

          <section className="card stack" aria-label="Status breakdown">
            <h2>Invoice status</h2>
            <p className="sub">Live status of the latest {latestIds.length} invoices ({STATUS_LABEL[0]} / {STATUS_LABEL[1]} / {STATUS_LABEL[2]} / {STATUS_LABEL[3]} / {STATUS_LABEL[4]} / {STATUS_LABEL[5]} / {STATUS_LABEL[6]}).</p>
            <div className="stats">
              <div className="stat"><b>{statusCounts.open}</b><span>Open</span></div>
              <div className="stat"><b>{statusCounts.paid}</b><span>Paid</span></div>
              <div className="stat"><b>{statusCounts.disputed}</b><span>Disputed</span></div>
              <div className="stat"><b>{statusCounts.released}</b><span>Released</span></div>
              <div className="stat"><b>{statusCounts.refunded}</b><span>Refunded</span></div>
              <div className="stat"><b>{statusCounts.cancelled}</b><span>Cancelled</span></div>
              <div className="stat"><b>{statusCounts.expired}</b><span>Expired</span></div>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              <Link href="/invoices" className="btn secondary">Manage invoices</Link>
              <Link href="/invoices/new" className="btn">Create an invoice</Link>
            </div>
          </section>
        </>
      )}
    </main>
  );
}
