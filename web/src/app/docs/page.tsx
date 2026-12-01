import { addressUrl } from "@/lib/hsk";
import Link from "next/link";

export default function DocsPage() {
  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">How AevumPay HSK works</p>
          <h1>Docs</h1>
          <p className="lede">Everything a user — or a judge — needs to try the demo end to end.</p>
        </div>
      </div>

      <div className="docs-body" style={{ maxWidth: 780 }}>
        <section>
          <h2>Try it in 2 minutes</h2>
          <ol style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 8, color: "var(--text-2)", lineHeight: 1.65 }}>
            <li>
              Get test tokens: claim HSK from the HSK Chain faucet ({" "}
              <a href="https://faucet.hskchain.net/faucet" target="_blank" rel="noreferrer">faucet.hskchain.net</a>) — and testnet USDC from the
              faucet if it offers one, or from a teammate who already has some.
            </li>
            <li>
              Connect your wallet (header, top right) and switch to <strong>HSK testnet</strong> (chain 133).
            </li>
            <li>
              <Link href="/invoices/new">Create an invoice</Link> — amount, memo, optional due date, and a dispute judge — and copy the
              payment link.
            </li>
            <li>Open the link in another wallet (or incognito) and pay — gasless with one signature, or standard approve + pay.</li>
            <li>
              Open the receipt: it reads the chain and links to the explorer. See every payment on <Link href="/activity">Activity</Link>.
            </li>
          </ol>
        </section>

        <section>
          <h2>Escrow, then release — or dispute</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            Payment is <strong>escrowed in the contract</strong>, not sent straight to the seller. The payer confirms delivery
            (<code>confirmDelivery</code>), or the creator claims it after the 7-day release timeout (<code>claimRelease</code>). The
            creator can also refund from escrow at any time while it is paid. The contract&apos;s solvency is checkable on-chain at any
            moment: <code>solvencyOk()</code> must be true, and the dashboard shows escrow, judge bonds, and the contract&apos;s actual
            USDC balance side by side.
          </p>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            If either side is unhappy, they open a dispute (<code>openDispute</code>). The judge named on the invoice rules and stakes a
            bond of max(10% of the amount, 0.10 USDC) in the same call (<code>ruleDispute</code>). A 48-hour appeal window follows: an
            appeal slashes the judge&apos;s whole bond and splits it between the parties. After the window, anyone can execute the ruling
            (<code>executeRuling</code>) — the winner gets the amount minus a 1% judge fee, the judge gets the bond back plus the fee. If
            the judge never rules within 7 days, either party can force a full refund (<code>resolveExpiredDispute</code>).
          </p>
        </section>

        <section>
          <h2>Paying as an AI agent</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            On <Link href="/agents">Agents</Link>, register an agent wallet with a spending limit and an expiry. Then approve AevumPayHSK from
            your (owner) wallet for up to that limit — the agent can never spend more, even if its key leaks. The agent pays with{" "}
            <code>payAsAgent</code> using its own key, or gaslessly: you (the owner) sign an EIP-3009 authorization and the relayer submits{" "}
            <code>payAsAgentWithAuthorization</code>. Revoke the agent any time and every later payment reverts.
          </p>
        </section>

        <section>
          <h2>The contract</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            One contract, <code>AevumPayHSK.sol</code> — escrow + bonded-judge disputes, no owner backdoor over anyone&apos;s funds. Amounts
            must match the invoice exactly; an invoice pays once; EIP-3009 signatures are bound to one invoice via{" "}
            <code>authorizationNonce(invoiceId)</code>.
          </p>
          <div className="card">
            <dl className="kv" style={{ fontSize: 14 }}>
              <dt>Network</dt>
              <dd>HSK Chain Testnet · chain 133</dd>
              <dt>AevumPayHSK</dt>
              <dd>
                <a href={addressUrl("0x5baa7c0495692c3b44b0376Bc788C27be029A698")} target="_blank" rel="noreferrer">
                  0x5baa7c0495692c3b44b0376Bc788C27be029A698
                </a>
              </dd>
              <dt>Deploy tx</dt>
              <dd>
                <a href="https://testnet-explorer.hskchain.net/tx/0x655d4520baa8cda52d7c76f8ae342c33a378330d423061e63437c0427233daf7" target="_blank" rel="noreferrer">
                  0x655d45…23daf7
                </a>{" "}
                · block 36,432,493 · 30 Nov 2026
              </dd>
              <dt>Token</dt>
              <dd>USDC · 0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6 · 6 decimals · EIP-3009</dd>
              <dt>Source</dt>
              <dd>Verified on the HSK explorer (solc 0.8.24, optimizer 200 runs, Shanghai)</dd>
            </dl>
          </div>
        </section>

        <section>
          <h2>The relayer (gasless mode)</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            <code>POST /api/relay</code> accepts a signed EIP-3009 authorization and submits it. Its rails: only this AevumPayHSK contract,
            only <code>payWithAuthorization</code> / <code>payAsAgentWithAuthorization</code>; the amount is read from the invoice on-chain
            (never trusted from the request); paid, cancelled or expired invoices are refused; every call is simulated first; per-IP and
            per-payer rate limits plus a daily cap apply. The relayer never holds funds and never sees a private key — it only submits
            signatures the payer already made.
          </p>
        </section>

        <section>
          <h2>x402 agent payments (HTTP 402)</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            An AI agent with a wallet but no gas can pay an invoice over plain HTTP: <code>GET /api/x402/invoice/&lt;invoiceId&gt;</code>{" "}
            answers <strong>HTTP 402</strong> with payment requirements (exact amount, asset, escrow contract as <code>payTo</code>, and the
            EIP-712 domain + invoice-bound nonce in <code>extra</code>). The agent signs an EIP-3009 <code>ReceiveWithAuthorization</code>{" "}
            and retries with an <code>X-PAYMENT</code> header; the server verifies the signature and invoice binding, simulates, settles
            into escrow via <code>payWithAuthorization</code>, and returns 200 with an <code>X-PAYMENT-RESPONSE</code> settlement receipt.
            Replays settle nothing twice (the nonce is consumed on-chain), and a bad signature re-issues the 402 without sending anything.
            Try it:{" "}
            <code>curl -i "https://aevumpay-hsk.vercel.app/api/x402/invoice/0x69bbb3eb600e9ab1d61a1be9717b8229282915ff258f2ad40b36bd67b4607a97?instance=mock"</code>{" "}
            — or pay it with the example agent client, <code>web/scripts/x402-pay.mjs</code> in the repo. Settlement is live-proven on
            this production deployment (settlement tx <code>0x4f147a53…</code> → Paid → Released; full tx table in{" "}
            <code>ONCHAIN-EVIDENCE.md</code> §D), and on the primary instance with official testnet USDC (settlement tx{" "}
            <code>0x85fae06d…</code> → Paid → Released; try the live primary invoice{" "}
            <code>0xb9e214f34a74766fcbe2c0d132d3c572b3d4cc825392de46d85c45197257d71d?instance=primary</code>).
          </p>
        </section>

        <section>
          <h2>Pay-per-call x402 services</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            The same x402 rail sells per-call services: <code>GET /api/x402/call/&lt;service&gt;</code> with no payment creates a
            primary-instance invoice and answers 402; the agent pays with <code>X-PAYMENT</code>, the server settles into escrow and
            returns the result plus the settlement receipt. Two services are live: <code>chain-report</code> (0.05 USDC — block,
            gas price, and the primary contract&apos;s live solvency read) and <code>address-report</code> (0.10 USDC — balances,
            reputation, and risk profile for any address). Unlike plain x402 facilitators that pay the seller directly, the money
            stays in escrow until the buyer confirms delivery — pay-per-call <em>with</em> dispute protection. Example client:{" "}
            <code>node scripts/x402-call.mjs chain-report</code> (in <code>web/scripts/</code>). Proven on primary with official
            USDC: settlement <code>0x13aaa8de…</code> → Released, and a fresh payer&apos;s address-report settlement{" "}
            <code>0xb70a2223…</code> → Released (evidence §E.1). Catalog: <code>GET /api/x402/call</code>.
          </p>
        </section>

        <section>
          <h2>Counterparty risk screening + allowlist</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            Before any x402 or pay-per-call settlement, the server screens both counterparties against deterministic rules over
            on-chain history, scoped to the settling instance: disputes lost/opened, pending adverse rulings, voluntary refunds,
            refund rate, amount-vs-history anomalies, revoked/expired agents, and an operator blocklist. <strong>Block</strong> →
            HTTP 403 and <strong>no transaction is sent</strong> (the signed authorization stays unused on-chain);{" "}
            <strong>warn</strong> → settlement proceeds with the warning attached; <strong>allow</strong> → settles clean. Proven
            live: a merchant that lost 2 disputes is blocked (403, invoice stays Open, authorization unused), a blocklisted payer
            is blocked, a payer with dispute history settles with a warning (tx <code>0xa67989bf…</code>), and a fresh payer
            settles clean (tx <code>0xb70a2223…</code>) — evidence §E.2. The full rulebook is machine-readable at{" "}
            <code>GET /api/risk</code>; check any address at <code>GET /api/risk/&lt;address&gt;?role=payer|merchant&amp;amount=&lt;raw&gt;</code>,
            via the MCP <code>get_risk</code> tool, or in the <Link href="/console">Agent Commerce Console</Link>.
          </p>
        </section>

        <section>
          <h2>Settlement-backed reputation</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            Every merchant, payer, agent, and judge gets a 0–1000 score (baseline 500) computed <em>only</em> from contract
            events — releases, dispute outcomes, settled volume, rulings, slashed bonds. Headline scores use the primary
            instance; mock/bridged scaffolding is reported separately and never inflates a score. A merchant that lost 2
            disputes scores 380 (grade D); the demo merchant with 6 releases and 1 lost dispute scores 501 (grade C) — the full
            breakdown ships in every response. Read it at <code>GET /api/reputation/&lt;address&gt;</code>, the leaderboard at{" "}
            <code>GET /api/reputation</code>, via the MCP <code>get_reputation</code> tool, or in the{" "}
            <Link href="/console">console</Link>. Evidence §E.3 cross-checks the API counts against direct contract reads.
          </p>
        </section>

        <section>
          <h2>Agent Commerce Console</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            One page shows the whole loop live: solvency, the latest released invoice step-by-step with explorer links, the
            pay-per-call catalog with recent settlements, an interactive risk checker with the risk badge, reputation
            leaderboards, and the recent event feed — all folded from contract events. Open <Link href="/console">/console</Link>.
          </p>
        </section>

        <section>
          <h2>Evidence bundles + verification</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            Every invoice exports a self-contained JSON audit bundle: invoice fields, the full event timeline with block
            timestamps, a solvency snapshot, reputation/risk snapshots, <code>cast</code> verification commands, and a
            SHA-256 checksum over the bundle&apos;s canonical JSON. <code>GET /api/evidence/&lt;invoiceId&gt;</code> serves it; the{" "}
            <Link href="/verify">/verify</Link> page (or <code>web/scripts/verify-bundle.mjs</code>) re-reads the chain
            independently and checks every field — checksum, <code>invoiceOf</code>/<code>statusOf</code>, the solvency
            invariant, and a successful receipt at the stated block for each timeline transaction. Tampering with the
            exported file fails the checksum before chain checks even start (evidence §E.7).
          </p>
        </section>

        <section>
          <h2>Approval queue (owner approval above a soft limit)</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            x402 payments above a soft limit (default 2.00 USDC, <code>APPROVAL_SOFT_LIMIT_USDC</code>) pause for owner
            approval: the signed authorization is fully verified first (signature, binding, replay, simulation), then held
            with HTTP 202 — nothing settles and the invoice stays Open. The approver is the agent&apos;s owner when the payer
            is a registered agent, otherwise the payer; approval is an EIP-191 signature over{" "}
            <code>AevumPay approval &lt;id&gt; &lt;invoiceId&gt; &lt;amount&gt;</code> posted to{" "}
            <code>/api/approvals/&lt;id&gt;/approve</code> (or clicked in the <Link href="/console">console</Link> approval
            panel). Rejection sends no transaction. Proven: a 2.50 USDC agent payment held → wrong signer refused (403) →
            owner approved → settled (<code>0x1d62219b…</code>) → Released; a second held payment rejected with the
            authorization left unused on-chain (evidence §E.8).
          </p>
        </section>

        <section>
          <h2>HSP checkout (coming after onboarding)</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            AevumPay HSK also integrates HashKey Smart Payment (HSP): the same invoice can be checked out through a hosted x402 Cart
            Mandate on hashkey-testnet (ES256K-signed JWT + HMAC-SHA256 API). That path is code-complete and offline-tested, but{" "}
            <strong>not live yet</strong> — merchant onboarding with HashKey ops is pending, so no live HSP payment has happened. The
            on-chain flow above is the live demo today.
          </p>
        </section>

        <section>
          <h2>How it compares</h2>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            AevumPay HSK covers the whole payment flow — not one step of it. The table below compares it neutrally with the two narrower
            shapes a payment app can take.
          </p>
          <div className="table-wrap">
            <table className="data docs-table">
              <thead>
                <tr>
                  <th>Feature</th>
                  <th>AevumPay HSK</th>
                  <th>Escrow-only</th>
                  <th>Payment-gate-only</th>
                </tr>
              </thead>
              <tbody>
                <tr><th scope="row">Invoices (amount, memo, due date)</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Payment link + QR code</th><td>Yes</td><td>—</td><td>Link only</td></tr>
                <tr><th scope="row">Exact-amount + single-payment enforcement</th><td>Yes</td><td>—</td><td>Yes</td></tr>
                <tr><th scope="row">Escrow with release timeout</th><td>Yes (7 days)</td><td>Yes</td><td>—</td></tr>
                <tr><th scope="row">Bonded-judge disputes + appeal</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">On-chain receipt per payment</th><td>Yes</td><td>Partial</td><td>Yes</td></tr>
                <tr><th scope="row">Dashboard + invoice management + CSV</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">AI agent registry (ERC-8004-style)</th><td>Yes</td><td>Partial</td><td>—</td></tr>
                <tr><th scope="row">Agent spend limit + expiry + instant revoke</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Gasless EIP-3009 (human + agent)</th><td>Yes</td><td>—</td><td>Yes</td></tr>
                <tr><th scope="row">x402 HTTP 402 agent payments</th><td>Yes</td><td>—</td><td>Yes</td></tr>
                <tr><th scope="row">Pay-per-call x402 services (escrow-protected)</th><td>Yes</td><td>—</td><td>Direct-pay only</td></tr>
                <tr><th scope="row">Counterparty risk screening + blocklist (403, no tx)</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Settlement-backed reputation scores</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Agent Commerce Console (live loop view)</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Per-invoice evidence bundle + independent verify</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Owner approval queue above a soft limit</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Live activity feed from contract events</th><td>Yes</td><td>—</td><td>—</td></tr>
                <tr><th scope="row">Solvency checkable on-chain</th><td>Yes</td><td>—</td><td>—</td></tr>
              </tbody>
            </table>
          </div>
          <p style={{ color: "var(--text-2)", lineHeight: 1.65 }}>
            On-chain proof for every claim above lives in <code>ONCHAIN-EVIDENCE.md</code> in the repo: the verified testnet deployment,
            68/68 unit tests + 3/3 fork tests, and the live-flow evidence with real tx hashes.
          </p>
        </section>

        <section>
          <h2>FAQ</h2>
          <dl className="faq">
            <dt>Is USDC real money?</dt>
            <dd>No. This is a testnet demo token with no real value.</dd>
            <dt>Can an invoice be paid twice?</dt>
            <dd>No — the contract reverts with AlreadyPaid, and the app checks the status before you sign anything.</dd>
            <dt>What if I pay the wrong amount?</dt>
            <dd>You can&apos;t: the contract reverts with AmountMismatch unless the amount equals the invoice exactly.</dd>
            <dt>Can a revoked agent still pay?</dt>
            <dd>No. Revocation takes effect immediately for every later payment, on-chain.</dd>
            <dt>Where does the money sit between payment and receipt?</dt>
            <dd>In the contract&apos;s escrow — that&apos;s the point. The payer confirms delivery or the 7-day timeout passes before the seller can claim it, and either side can dispute in between. <code>solvencyOk()</code> proves the contract always holds exactly what it owes.</dd>
            <dt>What stops a judge from ruling unfairly?</dt>
            <dd>The bond. Ruling costs the judge max(10% of the amount, 0.10 USDC), and an appeal inside 48 hours slashes the whole bond and splits it between the parties. A judge who never rules loses nothing — but after 7 days either party can force a full refund.</dd>
          </dl>
        </section>
      </div>
    </main>
  );
}
