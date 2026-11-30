"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { formatUnits, type Hex, type PublicClient } from "viem";
import { useAccount, useConfig, usePublicClient, useReadContracts } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { useToast } from "@/components/Toast";
import { aevumPayAbi } from "@/lib/aevumPayAbi";
import { downloadCsv, fetchActivity } from "@/lib/activity";
import { explain } from "@/lib/errors";
import { deriveStatus, formatDue, invoiceLabel, relativeDue, STATUS_LABEL, STATUS_TONE, type InvoiceStatus } from "@/lib/invoice";
import { useNetwork } from "@/lib/network";

type Filter = "all" | InvoiceStatus;
type Sort = "newest" | "oldest" | "amount-desc" | "amount-asc";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: 0, label: "Open" },
  { id: 1, label: "Paid" },
  { id: 2, label: "Disputed" },
  { id: 3, label: "Released" },
  { id: 4, label: "Refunded" },
  { id: 5, label: "Cancelled" },
  { id: 6, label: "Expired" },
];

export default function InvoicesPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const aevumPayAddress = net.checkout;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;
  const { toast } = useToast();

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("newest");
  const [busyId, setBusyId] = useState<Hex | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const events = useQuery({
    queryKey: ["my-invoices", appChain.id, aevumPayAddress, address],
    enabled: Boolean(client && aevumPayAddress && address),
    refetchInterval: 30_000,
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      const from = net.deployBlock ?? 0n;
      const rows = await fetchActivity(client!, aevumPayAddress!, from, head, ["InvoiceCreated"]);
      return rows.filter((r) => r.actor?.toLowerCase() === address!.toLowerCase() && r.invoiceId);
    },
  });

  const ids = useMemo(() => (events.data ?? []).map((r) => r.invoiceId as Hex), [events.data]);
  const details = useReadContracts({
    contracts: ids.flatMap((id) => [
      { address: aevumPayAddress!, abi: aevumPayAbi, functionName: "invoiceOf", args: [id], chainId: appChain.id },
      { address: aevumPayAddress!, abi: aevumPayAbi, functionName: "statusOf", args: [id], chainId: appChain.id },
    ]),
    query: { enabled: Boolean(aevumPayAddress) && ids.length > 0, refetchInterval: 30_000 },
  });

  const invoices = useMemo(() => {
    const data = details.data ?? [];
    return ids
      .map((id, i) => {
        const inv = data[i * 2]?.result as
          | {
              creator: Hex; payer: Hex; agent: Hex; amount: bigint; dueAt: bigint; paidAt: bigint;
              releaseAfter: bigint; disputedAt: bigint; ruledAt: bigint; appealUntil: bigint;
              judgeBond: bigint; judge: Hex; status: number; ruling: number; memo: string; reason: string;
            }
          | undefined;
        const st = data[i * 2 + 1]?.result as number | undefined;
        if (!inv || st === undefined) return null;
        const createdBlock = (events.data ?? [])[i]?.blockNumber ?? 0n;
        return { id, ...inv, status: deriveStatus(st, inv.dueAt, now), createdBlock };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [ids, details.data, events.data, now]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = invoices.filter((inv) => {
      if (filter !== "all" && inv.status !== filter) return false;
      if (!q) return true;
      return inv.memo.toLowerCase().includes(q) || inv.id.toLowerCase().includes(q) || invoiceLabel(inv.id).toLowerCase().includes(q);
    });
    list = [...list].sort((a, b) => {
      if (sort === "newest") return Number(b.createdBlock - a.createdBlock);
      if (sort === "oldest") return Number(a.createdBlock - b.createdBlock);
      if (sort === "amount-desc") return Number(b.amount - a.amount);
      return Number(a.amount - b.amount);
    });
    return list;
  }, [invoices, query, filter, sort]);

  async function onAction(id: Hex, action: "refund" | "cancelInvoice" | "claimRelease") {
    if (!address || !aevumPayAddress) return;
    setBusyId(id);
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: aevumPayAddress,
        abi: aevumPayAbi,
        functionName: action,
        args: [id],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      toast(
        action === "refund"
          ? "Refund sent — the buyer got their USDC back."
          : action === "claimRelease"
            ? "Escrow released to you — the USDC is in your wallet."
            : "Invoice cancelled.",
      );
      events.refetch();
      details.refetch();
    } catch (e) {
      toast(explain(e), "bad");
    } finally {
      setBusyId(null);
    }
  }

  function exportCsv() {
    downloadCsv(`aevumpay-hsk-invoices-${new Date().toISOString().slice(0, 10)}.csv`,
      ["invoiceId", "label", "memo", "amount", "token", "status", "dueAt", "creator", "payer", "blockNumber"],
      filtered.map((inv) => ({
        invoiceId: inv.id,
        label: invoiceLabel(inv.id),
        memo: inv.memo,
        amount: formatUnits(inv.amount, token.decimals),
        token: token.symbol,
        status: STATUS_LABEL[inv.status],
        dueAt: inv.dueAt === 0n ? "" : new Date(Number(inv.dueAt) * 1000).toISOString(),
        creator: inv.creator,
        payer: inv.payer,
        blockNumber: inv.createdBlock.toString(),
      })),
    );
    toast(`Exported ${filtered.length} invoice${filtered.length === 1 ? "" : "s"} to CSV.`);
  }

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Invoices · yours</p>
          <h1>My invoices</h1>
          <p className="lede">Every invoice you created, with live status. Search, filter, sort — or export the lot as CSV.</p>
        </div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <button type="button" className="btn secondary" disabled={filtered.length === 0} onClick={exportCsv}>
            Export CSV
          </button>
          <Link href="/invoices/new" className="btn">
            New invoice
          </Link>
        </div>
      </div>

      {!aevumPayAddress ? (
        <div className="card empty">
          No AevumPayHSK configured for {net.label}. Set <code>NEXT_PUBLIC_CHECKOUT_{net.key.toUpperCase()}</code> in <code>web/.env.local</code>.
        </div>
      ) : !isConnected ? (
        <div className="card empty">Connect your wallet to see the invoices you created.</div>
      ) : events.isLoading ? (
        <div className="card empty">Reading your invoices from {net.chain.name}…</div>
      ) : events.isError ? (
        <div className="card empty">Couldn&apos;t read events: {(events.error as Error).message}</div>
      ) : invoices.length === 0 ? (
        <div className="card empty">
          You haven&apos;t created any invoices yet. <Link href="/invoices/new">Create your first one</Link>.
        </div>
      ) : (
        <section className="card stack">
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
            <input
              className="field"
              style={{ flex: "1 1 220px", fontFamily: "var(--font-body)" }}
              placeholder="Search memo or invoice id…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search invoices"
            />
            <select className="field" style={{ flex: "0 1 160px" }} value={String(filter)} onChange={(e) => setFilter(e.target.value === "all" ? "all" : (Number(e.target.value) as InvoiceStatus))} aria-label="Filter by status">
              {FILTERS.map((f) => (
                <option key={f.label} value={String(f.id)}>{f.label}</option>
              ))}
            </select>
            <select className="field" style={{ flex: "0 1 180px" }} value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort invoices">
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="amount-desc">Amount: high to low</option>
              <option value="amount-asc">Amount: low to high</option>
            </select>
          </div>

          {filtered.length === 0 ? (
            <p className="empty">No invoices match that search.</p>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>Memo</th>
                    <th className="right">Amount</th>
                    <th>Status</th>
                    <th>Due</th>
                    <th>Links</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((inv) => (
                    <tr key={inv.id}>
                      <td className="mono">{invoiceLabel(inv.id)}</td>
                      <td style={{ whiteSpace: "normal", maxWidth: 220 }}>{inv.memo || "—"}</td>
                      <td className="right num">
                        {formatUnits(inv.amount, token.decimals)} {token.symbol}
                      </td>
                      <td>
                        <span className={`status-pill ${STATUS_TONE[inv.status]}`}>{STATUS_LABEL[inv.status]}</span>
                      </td>
                      <td style={{ whiteSpace: "normal" }}>
                        {inv.dueAt === 0n ? "No expiry" : `${formatDue(inv.dueAt)} (${relativeDue(inv.dueAt, now)})`}
                      </td>
                      <td style={{ display: "flex", gap: 12 }}>
                        <Link href={`/pay/${inv.id}`}>Pay</Link>
                        <Link href={`/receipts/${inv.id}`}>Receipt</Link>
                      </td>
                      <td>
                        {inv.status === 0 && (
                          <button type="button" className="btn ghost small" disabled={!onChain || busyId === inv.id} onClick={() => onAction(inv.id, "cancelInvoice")}>
                            {busyId === inv.id ? "Working…" : "Cancel"}
                          </button>
                        )}
                        {inv.status === 1 && (
                          <>
                            <button type="button" className="btn secondary small" disabled={!onChain || busyId === inv.id} onClick={() => onAction(inv.id, "refund")}>
                              {busyId === inv.id ? "Working…" : "Refund"}
                            </button>{" "}
                            {inv.releaseAfter !== 0n && now >= Number(inv.releaseAfter) && (
                              <button type="button" className="btn small" disabled={!onChain || busyId === inv.id} onClick={() => onAction(inv.id, "claimRelease")}>
                                {busyId === inv.id ? "Working…" : "Claim release"}
                              </button>
                            )}
                          </>
                        )}
                        {inv.status === 2 && (
                          <Link href={`/pay/${inv.id}`} className="btn ghost small">
                            Dispute
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="fine">
            {filtered.length} of {invoices.length} invoice{invoices.length === 1 ? "" : "s"} · statuses refresh every 30 seconds.
          </p>
        </section>
      )}
    </main>
  );
}
