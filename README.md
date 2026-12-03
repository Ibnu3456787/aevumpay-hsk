# AevumPay HSK — HSK Chain Horizon Hackathon · Seoul, Track 2

**Agent Payments & A2A Settlement.** On-chain invoices + AI-agent payments with
escrow and bonded-judge disputes on HSK Chain testnet (chain 133), plus an HSP
(HashKey Smart Payment) hosted-checkout integration and an MCP server.

- **Deadline to submit: 3 Dec 2026 11:00 WIB.** Demo Day Seoul 5 Dec, winners 6 Dec.
- **Live contract:** `0x5baa7c0495692c3b44b0376Bc788C27be029A698` (deployed + source-verified 30 Nov 2026,
  deploy tx `0x655d4520baa8cda52d7c76f8ae342c33a378330d423061e63437c0427233daf7`, block 36,432,493).
  Explorer: https://testnet-explorer.hskchain.net/address/0x5baa7c0495692c3b44b0376Bc788C27be029A698
- **Token:** testnet USDC `0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6` (6 decimals, EIP-3009).
- **Tests:** 68/68 unit + 3/3 fork pass. Evidence: `docs/ONCHAIN-EVIDENCE.md` (real tx hashes only).

## What it is

1. **Invoice** — exact-amount, single payment, due date, fixed dispute judge.
2. **Escrow** — payment is held in the contract; payer confirms delivery, creator claims after a 7-day timeout, creator refunds any time while paid. `solvencyOk()` proves the contract holds exactly what it owes.
3. **Bonded-judge disputes** — either side disputes; the judge rules and stakes max(10% of amount, 0.10 USDC); 48h appeal slashes the bond; 7 days of judge silence forces a full refund; 1% judge fee on executed rulings.
4. **Agent payments** — ERC-8004-style registry, per-agent spend limit + expiry, instant revoke; human + agent gasless EIP-3009 (relayer submits, payer only signs).
5. **HSP checkout** — hosted x402 Cart Mandate (ES256K JWT + HMAC-SHA256 QA API). Code-complete and offline-tested (standalone `hsp/` 16/16 + web adapter 37/37); **not live** until merchant onboarding completes. Readiness status: `GET /api/hsp`.
6. **MCP server** — 10 tools (`create_invoice`, `pay_invoice`, `pay_as_agent`, `get_invoice`, `list_invoices`, `register_agent`, `dispute_invoice`, `get_reputation`, `get_risk`, `get_hsp_status`) for AI agents to use the contract directly.
7. **x402 agent payments** — `GET /api/x402/invoice/<invoiceId>` answers HTTP 402 with payment requirements; an agent signs an EIP-3009 authorization and retries with an `X-PAYMENT` header; the server settles into escrow and returns the settlement receipt. Live-proven on testnet (see below).
8. **Pay-per-call x402 services** — `GET /api/x402/call/<service>` sells per-call services (`chain-report` 0.05 USDC, `address-report` 0.10 USDC) over the same rail: 402 → pay → escrow → result + receipt. Escrow-protected, unlike plain facilitators that pay the seller directly. Proven on primary (§E.1).
9. **Counterparty risk screening** — deterministic allow/warn/block rules over on-chain history + operator blocklist, enforced before every x402/pay-per-call settlement: block → HTTP 403, no transaction sent. Rulebook at `GET /api/risk`; proven block/warn/allow (§E.2).
10. **Settlement-backed reputation** — 0–1000 scores per merchant/payer/agent/judge folded only from contract events (primary-scoped headlines, per-instance stats reported). `GET /api/reputation[/<address>]`, cross-checked against direct contract reads (§E.3).
11. **Agent Commerce Console** — `/console` shows the full loop live: solvency, step-by-step released invoice with tx links, pay-per-call catalog + settlements, interactive risk checker, reputation leaderboards, approval queue, event feed (§E.4).
12. **Evidence bundles** — `GET /api/evidence/<invoiceId>` exports a checksummed JSON audit bundle (timeline with block timestamps, solvency snapshot, cast commands); `/verify` + `web/scripts/verify-bundle.mjs` re-read the chain and check every field (§E.7).
13. **Approval queue** — x402 payments above a soft limit (default 2.00 USDC) verify fully, then hold for owner approval (agent owner, else payer; EIP-191 signature). Rejection sends no tx (§E.8).

## x402 agent payments

An AI agent with a wallet but no gas can pay any AevumPay invoice over plain HTTP:

```
agent ── GET /api/x402/invoice/<invoiceId> ──────────────▶ AevumPay (web)
      ◀── 402 + accepts[] (exact amount, asset, payTo = escrow contract,
      │        EIP-712 domain + invoice-bound nonce in `extra`)
agent signs ReceiveWithAuthorization (EIP-3009 typed data from `extra`)
agent ── GET … with X-PAYMENT: base64({signature, authorization}) ──▶
server verifies signature + invoice binding + unused nonce, simulates,
       submits payWithAuthorization (relayer pays gas) ──▶ HSK testnet
      ◀── 200 + X-PAYMENT-RESPONSE (settlement tx) — invoice is Paid (escrow)
payer confirms delivery ──▶ Released to the merchant (same as every AevumPay payment)
```

Try it against the live proof invoice (mock instance, 0.25 MockUSDC, open until 8 Dec):

```bash
curl -i "https://aevumpay-hsk.vercel.app/api/x402/invoice/0x69bbb3eb600e9ab1d61a1be9717b8229282915ff258f2ad40b36bd67b4607a97?instance=mock"
# → HTTP 402 with the payment requirements

# pay it with the example agent client (needs MockUSDC, no gas):
PAYER_PRIVATE_KEY=0x… node web/scripts/x402-pay.mjs \
  0x69bbb3eb600e9ab1d61a1be9717b8229282915ff258f2ad40b36bd67b4607a97 \
  --base https://aevumpay-hsk.vercel.app --instance mock
```

Or against the live proof invoice on the **primary instance (official testnet USDC, 0.50 USDC, open until 8 Dec)**:

```bash
curl -i "https://aevumpay-hsk.vercel.app/api/x402/invoice/0xb9e214f34a74766fcbe2c0d132d3c572b3d4cc825392de46d85c45197257d71d?instance=primary"
# → HTTP 402 with the payment requirements (asset = official USDC 0x8FE3…53c6)

# pay it with the example agent client (needs official testnet USDC, no gas):
PAYER_PRIVATE_KEY=0x… node web/scripts/x402-pay.mjs \
  0xb9e214f34a74766fcbe2c0d132d3c572b3d4cc825392de46d85c45197257d71d \
  --base https://aevumpay-hsk.vercel.app --instance primary
```

Details:

- **Instances.** `?instance=mock|primary|bridged` pins one deployment; without it the endpoint discovers which instance holds the invoice. The settlement token is always read from that instance's own `token()`. The primary instance (official testnet USDC) is live-proven end-to-end: HashKey funded the deployer with 100 testnet USDC on 1 Dec 2026, all 8 contract flows ran on primary (§B.12), and x402 settlement on primary is production-proven (§D.5: settlement tx `0x85fae06d…` → Paid → Released). The bridged-USDC token has no EIP-3009, so the endpoint says so plainly instead of failing obscurely.
- **Two documented differences from vanilla x402 exact-EVM**, both forced by invoice escrow: the authorization type is `ReceiveWithAuthorization` (only the payee contract can submit it), and `payTo` is the escrow contract, not the merchant. The signed nonce must be `authorizationNonce(invoiceId)`, binding each authorization to one invoice on one instance.
- **Safety rails** mirror the gasless relay: amount read from chain, invoice must be Open, signature verified against the token's EIP-712 domain before anything is sent, nonce must be unused (replay-proof on-chain), simulated first, rate limits + daily cap. A bad signature re-issues the 402 and sends nothing.
- **Proof:** `web/scripts/x402-e2e.mjs` runs the whole flow against testnet; tx hashes in `docs/ONCHAIN-EVIDENCE.md` §D. Settlement is live-proven on the production deployment itself, on mock (§D.4: settlement tx `0x4f147a53…` → Paid → Released) and on primary with official USDC (§D.5: settlement tx `0x85fae06d…` → Paid → Released), both cast-verified. Settlement requires `RELAYER_PRIVATE_KEY` on the server (same env contract as `/api/relay`) — configured on production 1 Dec 2026; without it the endpoint still serves 402 requirements and declines settlement honestly.

## Pay-per-call, risk screening, reputation, console

- **Pay-per-call:** `GET /api/x402/call` lists services; `GET /api/x402/call/chain-report` (0.05 USDC) or `…/address-report?address=0x…` (0.10 USDC) without payment creates a primary invoice and answers 402; pay with `X-PAYMENT` and the server settles into escrow, runs the service, and returns the result + settlement receipt. Example client: `node web/scripts/x402-call.mjs chain-report`. Proof: settlements `0x13aaa8de…` and `0xb70a2223…` → Released (§E.1).
- **Risk screening:** before settlement, both counterparties are screened against deterministic rules over contract-event history (disputes lost/opened, pending adverse rulings, refund rate, amount-vs-history anomalies, revoked/expired agents) plus an operator blocklist, scoped to the settling instance. Block → HTTP 403 and no transaction; warn → settles with reasons; allow → settles. Rulebook: `GET /api/risk`; check: `GET /api/risk/<address>?role=payer|merchant&amount=<raw>`. Proof: blocklisted payer blocked, 2-dispute-loss merchant blocked (authorization left unused on-chain), warned payer settled (`0xa67989bf…`), fresh payer allowed (§E.2). If the chain index is unreadable, screening degrades to blocklist-only and says so — never silently unscreened.
- **Reputation:** `GET /api/reputation/<address>` returns per-role scores with full breakdowns; `GET /api/reputation` returns totals, leaderboards, recent events, and the live solvency read. Scores fold only from contract events; headline = primary instance. A merchant that lost 2 disputes scores 380/D; the demo merchant scores 501/C (§E.3).
- **Console:** `/console` on the live demo shows the loop end-to-end with real tx links (§E.4). The MCP server mirrors risk + reputation as `get_risk` / `get_reputation` with identical decisions and scores (§E.5, smoke 24/24).
- **Evidence bundles:** `GET /api/evidence/<invoiceId>?instance=primary` → checksummed JSON audit export; verify at `/verify` or `node web/scripts/verify-bundle.mjs <invoiceId>` (re-reads chain: checksum, invoiceOf/statusOf, solvency, per-tx receipts; tampering fails the checksum — §E.7).
- **HSP readiness:** `GET /api/hsp` reports merchant-onboarding state honestly (`liveHspPaymentClaimed: false` until a real QA payment settles); `POST /api/hsp/orders` + `GET /api/hsp/payments` + `POST /api/hsp/webhook` activate when the console credentials are set (evidence §F). MCP mirrors the status as `get_hsp_status`.
- **Approval queue:** payments above `APPROVAL_SOFT_LIMIT_USDC` (default 2,000,000 raw = 2.00 USDC) return HTTP 202 with an approval id after full verification; the approver (agent owner, else payer) signs `AevumPay approval <id> <invoiceId> <amount>` and POSTs to `/api/approvals/<id>/approve` (or uses the console panel). Holds expire after 10 min; rejection sends no tx (§E.8). Storage is in-memory per server instance, like the relayer rate limits — production operators should back it with a shared store.

## Layout

| Path | What |
|---|---|
| `contracts/` | Foundry project — `AevumPayHSK.sol` + tests (68 unit + 3 fork) |
| `docs/ONCHAIN-EVIDENCE.md` | Deployment + live-flow evidence (real hashes only) |
| `hsp/` | HSP integration — Cart Mandate builder, ES256K JWT, HMAC QA client, webhook verify (16/16 offline tests) + `scripts/run-qa-payment.mjs` execution script (dry-run verified) |
| `mcp/` | MCP server (Node + TypeScript, ethers v6, stdio) |
| `web/` | Next.js dashboard (port of the QDay Aevum Pay web app) |

## Status (1 Dec 2026)

- ✅ Contract deployed + verified on three instances (primary official-USDC, mock, bridged — see `docs/ONCHAIN-EVIDENCE.md` §A).
- ✅ Live flows: **primary instance 8/8 with official testnet USDC** (incl. gasless EIP-3009 B.2/B.4 — §B.12), mock instance 8/8, bridged instance 6/8 (its token has no EIP-3009). B.7 `executeRuling` executed on all three instances 3 Dec 2026 (mock + bridged in the morning, primary 21:53:54 WIB — all → Released; txs in §B.9/§B.10/§B.12).
- ✅ x402 agent payments: endpoint live-proven end-to-end on testnet (402 → settle → Paid → Released; bad signature rejected with no tx; replay settles nothing twice) on mock **and on primary with official USDC** — §D of the evidence doc.
- ✅ Agent-commerce layer: pay-per-call x402 services, counterparty risk screening (block/warn/allow proven, blocked payments send no tx), settlement-backed reputation, Agent Commerce Console — §E of the evidence doc.
- ✅ HSP modules: 16/16 offline tests (crypto cross-checked vs `openssl`); web adapter + `/api/hsp` routes pre-built 2 Dec (37/37 tests, parity-checked vs `hsp/`) — inert until onboarding credentials are set (evidence §F).
- ✅ MCP: 10 tools, builds, live smoke (read tools + `get_risk`/`get_reputation` parity with the web API; `get_hsp_status` mirrors `/api/hsp`).
- ✅ Web: `npm run build` passes; live demo at https://aevumpay-hsk.vercel.app.
- ❌ Live HSP QA payment: UNTESTED — registration details + public key emailed to HashKey 30 Nov 2026; Frances sent the 100 testnet USDC 1 Dec; HSP QA invite reply pending. Execution script ready (`hsp/scripts/run-qa-payment.mjs --dry-run` verified); NOT claimed until a real QA payment settles on hashkey-testnet.

## Secrets

- Deployer key: ONLY in `~/workspace/hsk-hackathon/keys/deployer.json` (mode 600). Never printed, never committed.
- Merchant (HSP) key: ONLY in `hsp/keys/merchant_private_key.pem` (mode 600). Never printed, never committed.
- No keys, mnemonics, or app secrets anywhere in this tree.
