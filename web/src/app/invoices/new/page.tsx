"use client";

import { txUrl } from "@/lib/hsk";
import Link from "next/link";
import { useState } from "react";
import { formatUnits, parseEventLogs, parseUnits, type Hash, type Hex } from "viem";
import { useAccount, useConfig } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CopyIcon } from "@/components/Icons";
import { QrCode } from "@/components/QrCode";
import { useToast } from "@/components/Toast";
import { useToken } from "@/components/useToken";
import { aevumPayAbi } from "@/lib/aevumPayAbi";
import { explain } from "@/lib/errors";
import { invoiceLabel, parseDueInput } from "@/lib/invoice";
import { useNetwork } from "@/lib/network";

type Phase = "idle" | "working" | "done" | "error";

export default function NewInvoicePage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const aevumPayAddress = net.checkout;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const { toast } = useToast();

  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [due, setDue] = useState("");
  const [judge, setJudge] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [invoiceId, setInvoiceId] = useState<Hex | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [copied, setCopied] = useState(false);

  const busy = phase === "working";
  const parsedAmount = (() => {
    try {
      return amount.trim() ? parseUnits(amount.trim(), token.decimals) : 0n;
    } catch {
      return 0n;
    }
  })();
  const valid =
    parsedAmount > 0n &&
    memo.trim().length > 0 &&
    /^0x[0-9a-fA-F]{40}$/.test(judge.trim()) &&
    address !== undefined &&
    judge.trim().toLowerCase() !== address.toLowerCase();
  const judgeError =
    judge.trim() === ""
      ? null
      : !/^0x[0-9a-fA-F]{40}$/.test(judge.trim())
        ? "That doesn't look like a wallet address (0x + 40 hex characters)."
        : address !== undefined && judge.trim().toLowerCase() === address.toLowerCase()
          ? "The judge can't be you — pick a neutral third party."
          : null;

  async function onCreate() {
    if (!address || !aevumPayAddress || !valid) return;
    setError(null);
    setPhase("working");
    try {
      const dueAt = parseDueInput(due);
      if (dueAt !== 0n && dueAt <= BigInt(Math.floor(Date.now() / 1000))) {
        throw new Error("The due date must be in the future. Pick a later date or leave it empty.");
      }
      const { request } = await simulateContract(config, {
        account: address,
        address: aevumPayAddress,
        abi: aevumPayAbi,
        functionName: "createInvoice",
        args: [parsedAmount, memo.trim(), dueAt, judge.trim() as Hex],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      setTxHash(hash);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was created.");
      const created = parseEventLogs({ abi: aevumPayAbi, logs: receipt.logs, eventName: "InvoiceCreated" }).find(
        (l) => l.address.toLowerCase() === aevumPayAddress.toLowerCase(),
      );
      if (!created) throw new Error("The invoice was created, but its id couldn't be read from the receipt. Check the explorer.");
      setInvoiceId(created.args.invoiceId);
      setPhase("done");
      toast("Invoice created — share the link or QR code.");
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  function reset() {
    setAmount("");
    setMemo("");
    setDue("");
    setJudge("");
    setPhase("idle");
    setError(null);
    setInvoiceId(null);
    setTxHash(null);
  }

  const payUrl = invoiceId ? `${typeof window !== "undefined" ? window.location.origin : ""}/pay/${invoiceId}` : "";

  async function copyLink() {
    if (!payUrl) return;
    try {
      await navigator.clipboard.writeText(payUrl);
      setCopied(true);
      toast("Payment link copied.");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast("Copy didn't work — select the link instead.", "bad");
    }
  }

  const cta = (() => {
    if (!isConnected) return "Connect a wallet to create";
    if (!onChain) return "Switch network to create";
    if (!aevumPayAddress) return "AevumPayHSK isn't configured on this network";
    if (phase === "done") return "Create another invoice";
    if (busy) return "Check your wallet…";
    if (phase === "error") return "Try again";
    return `Create invoice${parsedAmount > 0n ? ` · ${formatUnits(parsedAmount, token.decimals)} ${token.symbol}` : ""}`;
  })();

  return (
    <main className="shell" style={{ maxWidth: 760 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">Invoice · USDC</p>
          <h1>Create an invoice</h1>
          <p className="lede">Set the amount, say what it&apos;s for, share the link. The buyer pays the exact amount — once — and the chain is the receipt.</p>
        </div>
      </div>

      {!aevumPayAddress ? (
        <div className="card empty">
          No AevumPayHSK configured for {net.label}. Set <code>NEXT_PUBLIC_CHECKOUT_{net.key.toUpperCase()}</code> in <code>web/.env.local</code>.
        </div>
      ) : phase === "done" && invoiceId ? (
        <section className="card stack" aria-label="Invoice created">
          <div className="notice good" role="status">
            <strong>Invoice {invoiceLabel(invoiceId)} is live</strong>
            <span>
              {formatUnits(parsedAmount, token.decimals)} {token.symbol}
              {memo.trim() ? ` · “${memo.trim()}”` : ""} — share the link below. Anyone with it can pay.
            </span>
          </div>
          <div>
            <label className="field-label" htmlFor="pay-link">Payment link</label>
            <input id="pay-link" className="field" readOnly value={payUrl} onFocus={(e) => e.target.select()} />
          </div>
          <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "flex-start" }}>
            <QrCode value={payUrl} size={160} label={`QR code for invoice ${invoiceLabel(invoiceId)}`} />
            <p className="fine" style={{ maxWidth: 280, alignSelf: "center" }}>
              Scan the QR code with any phone camera to open the payment page — or share the link anywhere. No account needed to pay.
            </p>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            <button type="button" className="btn" onClick={copyLink}>
              <CopyIcon /> {copied ? "Copied!" : "Copy link"}
            </button>
            <Link href={`/pay/${invoiceId}`} className="btn secondary">
              Open payment page
            </Link>
            <button type="button" className="btn ghost" onClick={reset}>
              Create another
            </button>
          </div>
          {txHash && hasExplorer && (
            <p className="fine">
              Created in{" "}
              <a href={txUrl(txHash)} target="_blank" rel="noreferrer">
                this transaction
              </a>{" "}
              on the HSK explorer.
            </p>
          )}
        </section>
      ) : (
        <section className="card stack" aria-label="New invoice form">
          <div className="form-grid">
            <div>
              <label className="field-label" htmlFor="amount">Amount ({token.symbol})</label>
              <input
                id="amount"
                className="field"
                inputMode="decimal"
                placeholder="25.00"
                value={amount}
                disabled={busy}
                onChange={(e) => setAmount(e.target.value)}
              />
              <p className="field-hint">The buyer must pay exactly this amount — AevumPayHSK rejects anything else. Payment is escrowed in the contract until the payer confirms delivery, the 7-day release timeout passes, or a dispute resolves it.</p>
            </div>
            <div>
              <label className="field-label" htmlFor="due">Due date (optional)</label>
              <input id="due" className="field" type="datetime-local" value={due} disabled={busy} onChange={(e) => setDue(e.target.value)} />
              <p className="field-hint">After this, the invoice reads as Expired and can&apos;t be paid. Leave empty for no expiry.</p>
            </div>
          </div>
          <div>
            <label className="field-label" htmlFor="memo">What&apos;s it for?</label>
            <textarea
              id="memo"
              className="field"
              rows={2}
              placeholder="Logo design — final delivery"
              value={memo}
              disabled={busy}
              onChange={(e) => setMemo(e.target.value)}
            />
          </div>
          <div>
            <label className="field-label" htmlFor="judge">Dispute judge (wallet address)</label>
            <input
              id="judge"
              className="field mono"
              placeholder="0x…"
              value={judge}
              disabled={busy}
              onChange={(e) => setJudge(e.target.value)}
            />
            <p className="field-hint">
              Fixed at creation and never changeable. If either side disputes, this judge rules — staking a bond of max(10% of the
              amount, 0.10 USDC). The judge can&apos;t be you. Pick someone both sides trust.
            </p>
            {judgeError && (
              <p className="field-hint" style={{ color: "var(--bad)" }}>
                {judgeError}
              </p>
            )}
          </div>

          {error && (
            <div className="notice bad" role="alert">
              <strong>Couldn&apos;t create the invoice</strong>
              <span>{error}</span>
            </div>
          )}

          <button type="button" className="btn big block" disabled={!onChain || !aevumPayAddress || busy || !valid} onClick={onCreate}>
            {busy && <span className="spinner" aria-hidden="true" />}
            {cta}
          </button>
          <p className="fine">
            One transaction, you pay gas in HSK. The invoice id is <code>keccak256(your address, your invoice count)</code> — nobody can
            guess or front-run it.
          </p>
        </section>
      )}
    </main>
  );
}
