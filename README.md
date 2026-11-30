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
5. **HSP checkout** — hosted x402 Cart Mandate (ES256K JWT + HMAC-SHA256 QA API). Code-complete and offline-tested; **not live** until merchant onboarding completes.
6. **MCP server** — 7 tools (`create_invoice`, `pay_invoice`, `pay_as_agent`, `get_invoice`, `list_invoices`, `register_agent`, `dispute_invoice`) for AI agents to use the contract directly.

## Layout

| Path | What |
|---|---|
| `contracts/` | Foundry project — `AevumPayHSK.sol` + tests (68 unit + 3 fork) |
| `docs/ONCHAIN-EVIDENCE.md` | Deployment + live-flow evidence (real hashes only) |
| `hsp/` | HSP integration — Cart Mandate builder, ES256K JWT, HMAC QA client, webhook verify (16/16 offline tests) |
| `mcp/` | MCP server (Node + TypeScript, ethers v6, stdio) |
| `web/` | Next.js dashboard (port of the QDay Aevum Pay web app) |

## Status (30 Nov ~23:40 WIB)

- ✅ Contract deployed + verified; `createInvoice` live-proven (2 demo invoices on-chain, blocks 36,433,035 / 36,433,042).
- ✅ HSP modules: 16/16 offline tests (crypto cross-checked vs `openssl`).
- ✅ MCP: builds, read tools live-verified (`list_invoices` total = 2).
- ✅ Web: `npm run build` passes, all 8 routes HTTP 200 in production smoke test.
- ⚠️ **BLOCKER: deployer holds 0 testnet USDC** — pay / release / agent-pay / dispute live flows (B.1–B.8) are UNTESTED until USDC is funded. Faucet USDC option unverified; parent to check `https://faucet.hskchain.net/faucet`.
- ❌ Live HSP QA payment: UNTESTED — needs onboarding invite (draft at `~/workspace/hsk-hackathon/hsp-onboarding-draft.md`, DRAFT ONLY, never sent).

## Secrets

- Deployer key: ONLY in `~/workspace/hsk-hackathon/keys/deployer.json` (mode 600). Never printed, never committed.
- Merchant (HSP) key: ONLY in `hsp/keys/merchant_private_key.pem` (mode 600). Never printed, never committed.
- No keys, mnemonics, or app secrets anywhere in this tree.
