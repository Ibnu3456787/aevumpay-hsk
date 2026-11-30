"use client";

import { txUrl } from "@/lib/hsk";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useState } from "react";
import { formatUnits, type PublicClient } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import { useToken } from "@/components/useToken";
import { fetchActivity, type ActivityRow } from "@/lib/activity";
import { invoiceLabel, short } from "@/lib/invoice";
import { useNetwork } from "@/lib/network";

const WINDOWS = [
  { blocks: 1_000n, label: "Last 1k blocks" },
  { blocks: 5_000n, label: "Last 5k blocks" },
  { blocks: 20_000n, label: "Last 20k blocks" },
];

const KIND_FILTERS = [
  { id: "all", label: "All events" },
  { id: "Paid", label: "Payments" },
  { id: "InvoiceCreated", label: "Invoices created" },
  { id: "Released", label: "Releases" },
  { id: "Refunded", label: "Refunds" },
  { id: "InvoiceCancelled", label: "Cancels" },
  { id: "DisputeOpened", label: "Disputes opened" },
  { id: "DisputeRuled", label: "Disputes ruled" },
  { id: "DisputeAppealed", label: "Appeals" },
  { id: "RulingExecuted", label: "Rulings executed" },
  { id: "DisputeResolvedExpired", label: "Auto-refunds" },
  { id: "AgentPayment", label: "Agent payments" },
  { id: "AgentRegistered", label: "Agents registered" },
  { id: "AgentRevoked", label: "Agents revoked" },
] as const;

type KindFilter = (typeof KIND_FILTERS)[number]["id"];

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

export default function ActivityPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const aevumPayAddress = net.checkout;
  const deployBlock = net.deployBlock;
  const hasExplorer = net.hasExplorer;
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;
  const { address } = useAccount();
  const token = useToken();
  const [windowSize, setWindowSize] = useState(5_000n);
  const [onlyMine, setOnlyMine] = useState(false);
  const [kind, setKind] = useState<KindFilter>("all");

  const feed = useQuery({
    queryKey: ["activity-feed", appChain.id, aevumPayAddress, windowSize.toString()],
    enabled: Boolean(client && aevumPayAddress),
    refetchInterval: 15_000,
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      let from = head > windowSize ? head - windowSize + 1n : 0n;
      if (deployBlock !== undefined && deployBlock > from) from = deployBlock;
      const rows = await fetchActivity(client!, aevumPayAddress!, from, head);
      return { from, head, rows };
    },
  });

  const rows = feed.data?.rows ?? [];
  const creatorOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows) if (r.kind === "InvoiceCreated" && r.invoiceId && r.actor) m.set(r.invoiceId.toLowerCase(), r.actor.toLowerCase());
    return m;
  }, [rows]);

  const visible = useMemo(() => {
    const me = address?.toLowerCase();
    return rows.filter((r) => {
      if (kind !== "all" && r.kind !== kind) return false;
      if (onlyMine && me) {
        if (r.actor?.toLowerCase() === me) return true;
        if (r.invoiceId && creatorOf.get(r.invoiceId.toLowerCase()) === me) return true;
        return false;
      }
      return true;
    });
  }, [rows, kind, onlyMine, address, creatorOf]);

  const totalPaid = useMemo(
    () => visible.filter((r) => r.kind === "Paid").reduce((s, r) => s + (r.amount ?? 0n), 0n),
    [visible],
  );

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">On-chain · read from {net.chain.name}</p>
          <h1>Activity feed</h1>
          <p className="lede">
            Every AevumPayHSK event — payments, invoices, refunds, cancels, agent activity — read straight from the chain in ≤1,000-block
            chunks.
          </p>
        </div>
        {feed.data && (
          <div className="score">
            <span className="score-num">{visible.length}</span>
            <span className="fine">
              events · {formatUnits(totalPaid, token.decimals)} {token.symbol} paid
            </span>
          </div>
        )}
      </div>

      {!aevumPayAddress ? (
        <div className="card empty">
          No AevumPayHSK configured for {net.label}. Set <code>NEXT_PUBLIC_CHECKOUT_{net.key.toUpperCase()}</code> in <code>web/.env.local</code>.
        </div>
      ) : (
        <section className="card flush">
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", padding: "16px 20px", borderBottom: "1px solid var(--line)" }}>
            {WINDOWS.map((w) => (
              <button
                key={w.label}
                type="button"
                className={`btn small ${windowSize === w.blocks ? "" : "secondary"}`}
                aria-pressed={windowSize === w.blocks}
                onClick={() => setWindowSize(w.blocks)}
              >
                {w.label}
              </button>
            ))}
            <select className="field" style={{ flex: "0 1 200px" }} value={kind} onChange={(e) => setKind(e.target.value as KindFilter)} aria-label="Filter by event type">
              {KIND_FILTERS.map((f) => (
                <option key={f.id} value={f.id}>{f.label}</option>
              ))}
            </select>
            <label style={{ display: "inline-flex", gap: 8, alignItems: "center", marginLeft: "auto", fontSize: 14, color: "var(--text-muted)" }}>
              <input type="checkbox" checked={onlyMine} disabled={!address} onChange={(e) => setOnlyMine(e.target.checked)} />
              Only mine
            </label>
            <span className="pill" title="The feed re-reads the chain every 15 seconds">
              <span className="dot" /> Live · 15s
            </span>
          </div>

          {feed.isFetching && !feed.data && (
            <p className="empty" aria-live="polite">Scanning {windowSize.toLocaleString("en-US")} blocks, 1,000 at a time…</p>
          )}

          {feed.error && <p className="empty">Couldn&apos;t read events: {(feed.error as Error).message}</p>}

          {feed.data && visible.length === 0 && (
            <p className="empty">
              No events match in blocks {feed.data.from.toString()}–{feed.data.head.toString()}.{" "}
              <Link href="/invoices/new">Create an invoice</Link> and pay it.
            </p>
          )}

          {visible.length > 0 && (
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
                  {visible.map((r) => (
                    <tr key={`${r.transactionHash}-${r.logIndex}`}>
                      <td>{KIND_LABEL[r.kind]}</td>
                      <td className="mono">{r.invoiceId ? invoiceLabel(r.invoiceId) : "—"}</td>
                      <td className="mono">{r.actor ? short(r.actor) : "—"}</td>
                      <td className="right num">{r.amount !== null ? `${formatUnits(r.amount, token.decimals)} ${token.symbol}` : "—"}</td>
                      <td className="right num">{r.blockNumber.toString()}</td>
                      <td style={{ display: "flex", gap: 14 }}>
                        {r.invoiceId && <Link href={`/receipts/${r.invoiceId}?tx=${r.transactionHash}&chain=${appChain.id}`}>Receipt</Link>}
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
          {feed.data && (
            <p className="fine" style={{ padding: "14px 20px" }}>
              Showing {visible.length} of {rows.length} events · blocks {feed.data.from.toString()}–{feed.data.head.toString()} · refreshes
              automatically.
            </p>
          )}
        </section>
      )}
    </main>
  );
}
