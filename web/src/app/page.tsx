"use client";

import { addressUrl } from "@/lib/hsk";
import Link from "next/link";
import { useState } from "react";
import { useAccount } from "wagmi";
import { ArrowIcon, BoltIcon, BotIcon, CopyIcon, InvoiceIcon, ShieldIcon } from "@/components/Icons";
import { useToast } from "@/components/Toast";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { short } from "@/lib/invoice";

export default function HomePage() {
  const { net } = useNetwork();
  const { isConnected } = useAccount();
  const token = useToken();
  const [copied, setCopied] = useState(false);
  const { toast } = useToast();
  const aevumPay = net.checkout;

  async function copyAddress() {
    if (!aevumPay) return;
    try {
      await navigator.clipboard.writeText(aevumPay);
      setCopied(true);
      toast("Contract address copied.");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast("Copy didn't work — select the address instead.", "bad");
    }
  }

  return (
    <main className="shell">
      <section className="hero">
        <p className="eyebrow">HSK Chain Horizon Hackathon · Seoul · Track 2: Agent Payments &amp; A2A Settlement</p>
        <h1>
          Get paid in stablecoin. <span className="grad">Let your AI agent pay, too.</span>
        </h1>
        <p className="lede">
          AevumPay HSK turns a USDC payment into one link: create an invoice, share it, get paid — on-chain receipt included. Payment is
          escrowed until delivery is confirmed, and a bonded judge settles disputes. And when an AI agent pays for you, it can never spend
          more than the limit you set. Revoke it any time.
        </p>
        <div className="hero-cta">
          <Link href="/invoices/new" className="btn big">
            Create an invoice <ArrowIcon />
          </Link>
          <Link href="/agents" className="btn big secondary">
            Register an agent
          </Link>
          <Link href="/dashboard" className="btn big ghost">
            View dashboard
          </Link>
          <Link href="/console" className="btn big ghost">
            Agent Commerce Console
          </Link>
        </div>
        <div className="hero-stats">
          <div className="hero-stat">
            <b>{token.symbol}</b>
            <span>Stablecoin · 6 decimals</span>
          </div>
          <div className="hero-stat">
            <b>Escrowed</b>
            <span>Funds held until delivery is confirmed</span>
          </div>
          <div className="hero-stat">
            <b>Gasless</b>
            <span>EIP-3009 · sign, a relayer submits</span>
          </div>
          <div className="hero-stat">
            <b>{net.chain.name}</b>
            <span>Chain {net.chain.id}</span>
          </div>
        </div>
      </section>

      <section className="features" aria-label="What AevumPay HSK does">
        <div className="feature">
          <div className="feature-icon">
            <InvoiceIcon />
          </div>
          <h3>Invoices in one link</h3>
          <p>
            Amount, memo, due date — stored on-chain. The buyer pays the exact amount, once. No gateway, no manual matching, no
            over- or under-payment: AevumPayHSK rejects any other amount.
          </p>
        </div>
        <div className="feature">
          <div className="feature-icon">
            <BotIcon />
          </div>
          <h3>Agents with a leash</h3>
          <p>
            Register an AI agent with a spending limit and an expiry. The agent pays invoices on your behalf from your approval — capped
            on-chain, never more. One click revokes it, instantly.
          </p>
        </div>
        <div className="feature">
          <div className="feature-icon">
            <BoltIcon />
          </div>
          <h3>Gasless by default</h3>
          <p>
            Payers sign an EIP-3009 authorization off-chain; a relayer submits it and pays the gas. No HSK in the buyer&apos;s wallet,
            no problem. Standard approve + pay works too.
          </p>
        </div>
        <div className="feature">
          <div className="feature-icon">
            <ShieldIcon />
          </div>
          <h3>Receipts anyone can verify</h3>
          <p>
            Every payment emits a <code>Paid</code> event. The receipt page reads the chain — not a database — and links straight to the
            HSK explorer.
          </p>
        </div>
        <div className="feature">
          <div className="feature-icon">
            <BoltIcon />
          </div>
          <h3>Pay-per-call x402, escrow-protected</h3>
          <p>
            Agents buy per-call services over HTTP 402 — chain reports, address reports — and the payment escrows until delivery is
            confirmed, unlike plain facilitators that pay the seller instantly. <Link href="/console">See it live</Link>.
          </p>
        </div>
        <div className="feature">
          <div className="feature-icon">
            <ShieldIcon />
          </div>
          <h3>Risk screening + reputation</h3>
          <p>
            Every settlement is screened against on-chain history: blocked counterparties get HTTP 403 and no transaction is sent.
            Merchants, payers, agents, and judges carry settlement-backed reputation scores folded from contract events.
          </p>
        </div>
      </section>

      <section className="stack" aria-label="How it works">
        <div>
          <h2 className="section-title">From invoice to receipt in three steps</h2>
          <p className="section-sub">No account, no signup — just a wallet on HSK testnet.</p>
        </div>
        <div className="flow">
          <div className="flow-step">
            <h3>Create</h3>
            <p>
              Set an amount in {token.symbol}, a memo like “Logo design — final”, and an optional due date. You get a shareable payment
              link: <code>/pay/&lt;invoiceId&gt;</code>.
            </p>
          </div>
          <div className="flow-step">
            <h3>Pay — human or agent</h3>
            <p>
              A human pays with one signature (gasless) or approve + pay. An agent pays with its own key via{" "}
              <code>payAsAgent</code>, inside the limit you set.
            </p>
          </div>
          <div className="flow-step">
            <h3>Settled, verifiable</h3>
            <p>
              USDC is escrowed in the contract: the payer confirms delivery, or the seller claims it after 7 days. If anything goes wrong,
              either side opens a dispute and the named judge rules — staking a bond. The <code>Paid</code> event is the receipt.
            </p>
          </div>
        </div>
      </section>

      <section className="stack" aria-label="More than an escrow">
        <div>
          <h2 className="section-title">More than an escrow</h2>
          <p className="section-sub">
            Holding funds between two parties is only one piece of a payment. AevumPay HSK is the whole stack — invoice, payment, receipt,
            and the agent controls around it.
          </p>
        </div>
        <div className="grid-2">
          <div className="card stack">
            <h3 style={{ fontSize: 16, fontWeight: 600, color: "var(--text-muted)" }}>Escrow-only tools</h3>
            <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text-muted)", fontSize: 14, display: "flex", flexDirection: "column", gap: 8 }}>
              <li>Hold funds, release on completion</li>
              <li>No invoice, no receipt, no payment link</li>
              <li>No agent spending controls</li>
            </ul>
          </div>
          <div className="card stack" style={{ borderColor: "var(--line-info)", background: "var(--surface-info)" }}>
            <h3 style={{ fontSize: 16, fontWeight: 600 }}>AevumPay HSK — the full payment stack</h3>
            <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text-2)", fontSize: 14, display: "flex", flexDirection: "column", gap: 8 }}>
              <li>
                <strong>Invoices:</strong> exact-amount enforcement, single payment, due dates, refund &amp; cancel
              </li>
              <li>
                <strong>Escrow:</strong> payment is held in the contract; released on delivery confirmation or after the 7-day timeout —
                never straight to the seller
              </li>
              <li>
                <strong>Bonded-judge disputes:</strong> either side disputes, the named judge rules and stakes max(10% of the amount,
                0.10 USDC); a 48-hour appeal slashes the bond, 7 days of judge silence forces a refund
              </li>
              <li>
                <strong>Receipts:</strong> every payment is a verifiable <code>Paid</code> event on the explorer
              </li>
              <li>
                <strong>Agent session keys:</strong> ERC-8004-style registry, per-agent spend limit + expiry, instant revoke
              </li>
              <li>
                <strong>Gasless EIP-3009:</strong> sign once, a relayer submits — for humans and agents alike
              </li>
              <li>
                <strong>Activity dashboard:</strong> every invoice and payment, readable from the chain
              </li>
            </ul>
          </div>
        </div>
      </section>

      <section className="card stack" aria-label="Live contract">
        <div className="check-top" style={{ alignItems: "baseline" }}>
          <h2>Live on HSK testnet</h2>
          <span className="pill">
            <span className="dot" /> Chain {net.chain.id}
          </span>
        </div>
        <p className="sub">The contract is deployed and its source is verified on the HSK explorer.</p>
        {aevumPay ? (
          <dl className="kv">
            <dt>AevumPayHSK</dt>
            <dd>
              {net.hasExplorer ? <a href={addressUrl(aevumPay)} target="_blank" rel="noreferrer">{aevumPay}</a> : aevumPay}{" "}
              <button type="button" className="copy-btn" onClick={copyAddress}>
                <CopyIcon /> {copied ? "Copied" : "Copy"}
              </button>
            </dd>
            <dt>Token</dt>
            <dd>{token.address ? short(token.address) + ` · ${token.symbol}` : "—"}</dd>
            <dt>Network</dt>
            <dd>
              {net.chain.name} · RPC {net.chain.rpcUrls.default.http[0]}
            </dd>
          </dl>
        ) : (
          <div className="notice warn" role="status">
            <strong>No AevumPayHSK configured for {net.label}.</strong>
            <span>
              Switch to HSK testnet in the header, or set <code>NEXT_PUBLIC_CHECKOUT_{net.key.toUpperCase()}</code> in{" "}
              <code>web/.env.local</code>.
            </span>
          </div>
        )}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
          <Link href="/invoices/new" className="btn">
            Create your first invoice
          </Link>
          {!isConnected && <span className="fine" style={{ alignSelf: "center" }}>Connect a wallet in the header to start.</span>}
        </div>
      </section>

      <footer className="footer">
        <div className="shell" style={{ padding: 0 }}>
          <span>AevumPay HSK · built by ModtDoctor Team for HSK Chain Horizon Hackathon</span>
          <span>
            Built on the Aevum starter kit (MIT) · Contract source verified on the HSK explorer · Testnet only — USDC has no real value
          </span>
        </div>
      </footer>
    </main>
  );
}
