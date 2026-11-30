# AevumPay HSK — web dashboard

Next.js dashboard for AevumPayHSK on HSK Chain testnet (chain 133), ported from
the QDay Aevum Pay web app (`~/workspace/qday-aevum/aevum-pay/web`, MIT starter
kit). Re-skinned and extended: escrow + bonded-judge disputes, HSK chain /
testnet USDC, HSP checkout note.

## Live contract

- **AevumPayHSK:** `0x5baa7c0495692c3b44b0376Bc788C27be029A698` (deployed 30 Nov 2026,
  deploy tx `0x655d4520baa8cda52d7c76f8ae342c33a378330d423061e63437c0427233daf7`,
  block 36,432,493, source verified on
  https://testnet-explorer.hskchain.net)
- **Token:** testnet USDC `0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6` (6 decimals, EIP-3009)
- **RPC:** https://testnet.hsk.xyz (chain 133, ~1 gwei)
- **Faucet:** https://faucet.hskchain.net/faucet (0.1 HSK per claim, 24h cooldown)

## Run

```bash
cp .env.example .env.local   # public values only; never put a private key here
npm install
npm run dev                  # http://localhost:3000
npm run build && npm start   # production
npm run typecheck            # tsc --noEmit
```

Env vars (`.env.local`):

| Var | Value |
|---|---|
| `NEXT_PUBLIC_CHECKOUT_HSK` | `0x5baa7c0495692c3b44b0376Bc788C27be029A698` |
| `NEXT_PUBLIC_DEPLOY_BLOCK_HSK` | `36432493` |
| `NEXT_PUBLIC_NETWORKS` | `hsk` |
| `NEXT_PUBLIC_REPO_URL` | `https://github.com/Ibnu3456787/aevumpay-hsk` |
| `NEXT_PUBLIC_WC_PROJECT_ID` | (optional) WalletConnect project id for QR / mobile wallets |
| `RELAYER_PRIVATE_KEY` | (server-only, never commit) enables Gasless mode via `POST /api/relay` |

## What it does

- **Invoices:** create (amount, memo, due date, dispute judge — required), pay link + QR, exact-amount enforcement.
- **Escrow:** payment is held in the contract; payer confirms delivery, creator claims after the 7-day timeout, creator refunds any time while paid.
- **Disputes (bonded judge):** either side disputes; the named judge rules and stakes max(10% of amount, 0.10 USDC); 48h appeal slashes the bond; 7 days of judge silence forces a full refund; anyone executes a ruling after the appeal window.
- **Agents:** ERC-8004-style registry, per-agent spend limit + expiry, instant revoke; human + agent gasless EIP-3009 via the relayer route.
- **Dashboard / Activity / Receipts:** all read from the chain (events + `invoiceOf`/`statusOf`); dashboard shows live escrow, judge bonds, and `solvencyOk()`.
- **HSP checkout:** documented on the Docs page — code-complete in `../hsp/`, but **UNTESTED / not live** until merchant onboarding completes. Never claim a live HSP payment.

## Live demo data (real testnet txs, 30 Nov 2026)

| Invoice | Amount | Tx | Block |
|---|---|---|---|
| `0x2a9e0a07…e5d17` "Demo invoice 1 — HSK hackathon" | 1.00 USDC | `0x79e327881032dfc4179b5adf8f97a166151b3087128f8cf14e7a4261203e978c` | 36,433,035 |
| `0x0138e03e…f092b` "Demo invoice 2 — HSK hackathon" | 0.50 USDC | `0x8b440d07582eebf52da5473127d5e38854f1210ee5e056ba01e774f1ce23f85a` | 36,433,042 |

Both created by the deployer `0x376ec49B…76271`, judge `0x11A114D6b2eee6f52101984369F34815866C2f18`, status Open. **Pay / release / dispute flows are UNTESTED live** — the deployer holds 0 testnet USDC, so no payment can be made until USDC is funded (faucet USDC option or another source). See `docs/ONCHAIN-EVIDENCE.md` for the full status.

## Structure

- `src/lib/hsk.ts` — HSK chain, USDC, EIP-3009 helpers, `getLogsChunked` (replaces the QDay `@aevum-kit/aevum` package; no workspace deps)
- `src/lib/aevumPayAbi.ts` — generated from `contracts/out/AevumPayHSK.sol/AevumPayHSK.json` (81 entries; regenerate with `python3 /tmp/gen-abi.py` after contract changes)
- `src/lib/env.ts`, `src/lib/wagmi.ts`, `src/lib/network.tsx` — single-network (HSK testnet) config
- `src/app/api/relay/route.ts` — gasless relayer (EIP-3009, rate-limited, simulated first)
