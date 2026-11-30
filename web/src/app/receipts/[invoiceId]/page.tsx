"use client";

import { addressUrl, txUrl } from "@/lib/hsk";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { formatUnits, isHash, isHex, parseEventLogs, type Hex } from "viem";
import { useReadContract, useTransactionReceipt } from "wagmi";
import { useToken } from "@/components/useToken";
import { useToast } from "@/components/Toast";
import { aevumPayAbi } from "@/lib/aevumPayAbi";
import { networkByChainId } from "@/lib/env";
import { deriveStatus, formatDue, invoiceLabel, RULING_LABEL, STATUS_LABEL, STATUS_TONE } from "@/lib/invoice";
import { useNetwork } from "@/lib/network";

const ZERO = "0x0000000000000000000000000000000000000000";

// Next.js 16: a statically prerendered page that calls useSearchParams must be
// wrapped in a Suspense boundary, or the production build fails.
export default function ReceiptPage() {
  return (
    <Suspense
      fallback={
        <main className="shell" style={{ maxWidth: 760 }}>
          <p className="empty">Loading receipt…</p>
        </main>
      }
    >
      <ReceiptContent />
    </Suspense>
  );
}

function ReceiptContent() {
  const { net: appNet } = useNetwork();
  const params = useParams<{ invoiceId: string }>();
  const search = useSearchParams();
  // Receipt links carry their chain, so they still work after you switch networks.
  const net = networkByChainId(Number(search.get("chain"))) ?? appNet;
  const appChain = net.chain;
  const aevumPayAddress = net.checkout;
  const hasExplorer = net.hasExplorer;
  const invoiceId = params.invoiceId;
  const rawTx = search.get("tx");
  // Anything else in ?tx= is ignored, never shown: a receipt must not display text from the URL.
  const tx = rawTx && isHash(rawTx) ? rawTx : undefined;
  const validId = isHex(invoiceId) && invoiceId.length === 66;
  const token = useToken();
  const { toast } = useToast();
  const receiptUrl = typeof window !== "undefined" ? window.location.href : "";

  const invoice = useReadContract({
    address: aevumPayAddress,
    abi: aevumPayAbi,
    functionName: "invoiceOf",
    args: validId ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validId && Boolean(aevumPayAddress) },
  });
  const status = useReadContract({
    address: aevumPayAddress,
    abi: aevumPayAbi,
    functionName: "statusOf",
    args: validId ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validId && Boolean(aevumPayAddress) },
  });
  const receipt = useTransactionReceipt({ hash: tx, chainId: appChain.id, query: { enabled: Boolean(tx) } });

  if (!validId) {
    return (
      <main className="shell">
        <h1>Receipt not found</h1>
        <p className="lede">That invoice id isn&apos;t valid. Invoice ids are 32-byte hex values (0x + 64 characters).</p>
      </main>
    );
  }

  const inv = invoice.data;
  const found = Boolean(inv && inv.creator !== ZERO);
  const derived = inv ? deriveStatus(Number(status.data ?? inv.status), inv.dueAt) : 0;
  const paid = derived >= 1 && derived <= 4;
  // Only show transaction details if that transaction really emitted Paid for this invoice.
  const paidLog =
    receipt.data && aevumPayAddress
      ? parseEventLogs({ abi: aevumPayAbi, logs: receipt.data.logs, eventName: "Paid" }).find(
          (l) => l.address.toLowerCase() === aevumPayAddress.toLowerCase() && l.args.invoiceId.toLowerCase() === invoiceId.toLowerCase(),
        )
      : undefined;
  const txMatches = Boolean(paidLog);

  return (
    <main className="shell" style={{ maxWidth: 760 }}>
      <div>
        <p className="eyebrow">Receipt · read from {appChain.name}</p>
        <h1>Invoice {invoiceLabel(invoiceId as Hex)}</h1>
      </div>

      <section className="card stack">
        {!aevumPayAddress ? (
          <div className="stack">
            <span className="status-pill warn">Can&apos;t check</span>
            <p style={{ color: "var(--text-muted)" }}>No AevumPayHSK is configured for {appChain.name} in this app.</p>
          </div>
        ) : invoice.isLoading ? (
          <p className="empty">Reading the invoice from {appChain.name}…</p>
        ) : invoice.isError ? (
          <div className="stack">
            <span className="status-pill warn">Can&apos;t check</span>
            <p style={{ color: "var(--text-muted)" }}>
              Couldn&apos;t read the invoice from {appChain.name}. The RPC may be busy.{" "}
              <button type="button" className="btn small" onClick={() => invoice.refetch()}>
                Try again
              </button>
            </p>
          </div>
        ) : !inv ? (
          <div className="stack">
            <span className="status-pill warn">Not found</span>
            <p style={{ color: "var(--text-muted)" }}>No invoice with this id exists on {appChain.name}.</p>
          </div>
        ) : (
          <>
            <div className="check-top" style={{ alignItems: "center" }}>
              <span className={`status-pill ${STATUS_TONE[derived]}`}>{STATUS_LABEL[derived]}</span>
              {paid && inv.paidAt !== 0n && <span className="fine">{new Date(Number(inv.paidAt) * 1000).toLocaleString()}</span>}
            </div>
            <div className="receipt-amount">
              {formatUnits(inv.amount, token.decimals)} <small style={{ fontSize: "0.4em", color: "var(--text-muted)" }}>{token.symbol}</small>
            </div>
            {inv.memo && <p style={{ color: "var(--text-2)" }}>“{inv.memo}”</p>}
            <dl className="kv">
              <dt>Invoice id</dt>
              <dd>{invoiceId}</dd>
              <dt>Seller</dt>
              <dd>{hasExplorer ? <a href={addressUrl(inv.creator)} target="_blank" rel="noreferrer">{inv.creator}</a> : inv.creator}</dd>
              {inv.payer !== ZERO && (
                <>
                  <dt>Paid by</dt>
                  <dd>{hasExplorer ? <a href={addressUrl(inv.payer)} target="_blank" rel="noreferrer">{inv.payer}</a> : inv.payer}</dd>
                </>
              )}
              <dt>Due</dt>
              <dd>{formatDue(inv.dueAt)}</dd>
              <dt>Judge</dt>
              <dd>{hasExplorer ? <a href={addressUrl(inv.judge)} target="_blank" rel="noreferrer">{inv.judge}</a> : inv.judge}</dd>
              {derived === 2 && (
                <>
                  <dt>Dispute reason</dt>
                  <dd>{inv.reason || "—"}</dd>
                  <dt>Ruling</dt>
                  <dd>{RULING_LABEL[inv.ruling as 0 | 1 | 2]}</dd>
                  <dt>Judge bond</dt>
                  <dd>
                    {formatUnits(inv.judgeBond, token.decimals)} {token.symbol}
                  </dd>
                </>
              )}
              <dt>AevumPayHSK</dt>
              <dd>{aevumPayAddress}</dd>
              {txMatches && receipt.data && (
                <>
                  <dt>Block</dt>
                  <dd>{receipt.data.blockNumber.toString()}</dd>
                  <dt>Gas used</dt>
                  <dd>{receipt.data.gasUsed.toString()}</dd>
                  <dt>Submitted by</dt>
                  <dd>{receipt.data.from}</dd>
                  <dt>Transaction</dt>
                  <dd>{hasExplorer ? <a href={txUrl(tx!)} target="_blank" rel="noreferrer">{tx}</a> : tx}</dd>
                </>
              )}
            </dl>
            {tx && receipt.data && !txMatches && (
              <p className="fine">The transaction in this link isn&apos;t the payment for this invoice, so it isn&apos;t shown.</p>
            )}
            {txMatches && receipt.data && inv.payer !== ZERO && receipt.data.from.toLowerCase() !== inv.payer.toLowerCase() && (
              <p className="fine">The payer didn&apos;t send this transaction: a relayer submitted the payer&apos;s signature (gasless mode).</p>
            )}
            {derived === 0 && (
              <Link href={`/pay/${invoiceId}`} className="btn" style={{ alignSelf: "flex-start" }}>
                Pay this invoice
              </Link>
            )}
            {(derived === 1 || derived === 2) && (
              <Link href={`/pay/${invoiceId}`} className="btn secondary" style={{ alignSelf: "flex-start" }}>
                {derived === 1 ? "Confirm delivery / open a dispute" : "See the dispute — rule, appeal, or execute"}
              </Link>
            )}
            <div className="no-print" style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              <button
                type="button"
                className="btn secondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(receiptUrl);
                    toast("Receipt link copied.");
                  } catch {
                    toast("Copy didn't work — copy the URL from the address bar.", "bad");
                  }
                }}
              >
                Copy receipt link
              </button>
              <button type="button" className="btn ghost" onClick={() => window.print()}>
                Print / save as PDF
              </button>
            </div>
          </>
        )}
      </section>

      <p className="fine no-print">
        This page trusts nothing but the chain: it calls <code>AevumPayHSK.invoiceOf(invoiceId)</code> and <code>statusOf(invoiceId)</code>, and
        only shows a transaction if it really emitted <code>Paid</code> for this invoice. <Link href="/activity">All activity</Link>
      </p>
    </main>
  );
}
