# ONCHAIN-EVIDENCE.md — AevumPay HSK (HSK Chain Horizon Hackathon · Seoul, Track 2)

> Evidence discipline: ONLY real tx hashes, block heights, and measured
> results appear here. Anything untested is marked UNTESTED. Never invent a hash.

## A. Deployment (verified live 30 Nov 2026 ~22:3x WIB)

| Item | Value |
|---|---|
| Network | HSK Chain testnet, chain 133 (`0x85`), RPC `https://testnet.hsk.xyz` |
| Contract | `AevumPayHSK` (Solidity 0.8.24, optimizer 200 runs, EVM Shanghai) |
| Address | `0x5baa7c0495692c3b44b0376Bc788C27be029A698` |
| Deploy tx | `0x655d4520baa8cda52d7c76f8ae342c33a378330d423061e63437c0427233daf7` |
| Deploy block | 36,432,493 |
| Deploy gas used | 2,986,215 @ ~1.001 gwei (~0.003 HSK) |
| Deployer | `0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271` (fresh, testnet-only) |
| Deployer funded | 0.1 HSK via faucet, drip tx `0x1e978748cfb986e80425f95f5ad90bc0e30bcde6b306c96c018b5f628b22056a` |
| Deployer balance after deploy | 0.097010798784843831 HSK |
| Settlement token | testnet USDC `0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6` (name "USD Coin", symbol "USDC", 6 decimals, EIP-3009, version "2"; `token()` on the contract returns this address) |
| Source verification | ✅ **Pass - Verified** on `https://testnet-explorer.hskchain.net/address/0x5baa7c0495692c3b44b0376Bc788C27be029A698` (compiler v0.8.24+commit.e11b9ed9, optimizer on, EVM shanghai) |
| Post-deploy state | `escrowTotal` = 0, `bondTotal` = 0, `solvencyOk()` = true |

### Tests (local + fork, run 30 Nov 2026)

| Suite | Result |
|---|---|
| Unit (MockUSDC) | **68/68 pass** (`forge test --no-match-path 'test/fork/*'`) |
| Fork vs real testnet USDC | **3/3 pass** (`forge test --match-path 'test/fork/*' --fork-url https://testnet.hsk.xyz`): real domain separator matches EIP712Domain("USD Coin","2",133,USDC); gasless `payWithAuthorization` end-to-end; dispute round-trip end-to-end |
| Shanghai opcode check | ✅ 4 bytecode blobs checked, Shanghai-safe |

## B. Live flows on testnet

**⚠️ PARTIALLY BLOCKED — testnet USDC not yet in hand (30 Nov ~23:3x WIB).**
The deployer holds 0.1 HSK (gas) but **0 testnet USDC**. Live payment flows
(pay → release, agent pay, dispute) all need USDC in the buyer /
owner / judge wallets. The real USDC is a Circle FiatToken
(masterMinter `0x869b62692DED4119393De31f96114eA0088783C4`); the deployer is
NOT a minter (`minterAllowance(deployer) = 0`, `mint()` reverts
"FiatToken: caller is not a minter" — verified by read-only `eth_call`
probe). USDC must come from the faucet (the DoraHacks page claims the
faucet dispenses testnet USDT/USDC/WETH — UNVERIFIED) or another
distribution. **Parent action needed:** check the faucet page
(`https://faucet.hskchain.net/faucet`) for a USDC option, or another
testnet-USDC source, and fund the deployer + flow wallets.

`createInvoice` needs no USDC (gas only) and is **live-proven below**.
Pay / release / dispute flows are UNTESTED until USDC arrives. (Unit + fork
tests above already prove the same flows against the real token logic on a
fork.)

### B.0 — Demo invoices created live (30 Nov ~23:35 WIB)

| Invoice | Amount | Judge | Tx | Block |
|---|---|---|---|---|
| `0x2a9e0a07fdd85aac116c03649045d335fef31587e48eda1c722fa1f3815e5d17` "Demo invoice 1 — HSK hackathon" | 1.00 USDC | `0x11A114D6b2eee6f52101984369F34815866C2f18` | `0x79e327881032dfc4179b5adf8f97a166151b3087128f8cf14e7a4261203e978c` | 36,433,035 |
| `0x0138e03eca3d4f451bbe8816bcc0d1b567547d3ab8d994e5eb657a0d0e4f092b` "Demo invoice 2 — HSK hackathon" | 0.50 USDC | `0x11A114D6b2eee6f52101984369F34815866C2f18` | `0x8b440d07582eebf52da5473127d5e38854f1210ee5e056ba01e774f1ce23f85a` | 36,433,042 |

Creator: deployer `0x376ec49B…76271`. Both verified via `invoiceOf` (creator,
amount 1,000,000 / 500,000 raw, judge, status 0 = Open, memo intact) and
`statusOf` = 0. Deployer HSK after both creates: 0.096676204784839005 HSK.
MCP `list_invoices` re-checked after creation: **total = 2** (toBlock
36,433,165).

| # | Flow | Tx | Block | Result |
|---|---|---|---|---|
| B.1 | Standard pay (create → pay → confirm release) | create ✅ (see B.0) | — | pay/release UNTESTED (no USDC) |
| B.2 | Gasless pay (`payWithAuthorization` via relayer) | create ✅ (see B.0) | — | UNTESTED (no USDC) |
| B.3 | Agent pay (`payAsAgent` from allowance) | create ✅ (see B.0) | — | UNTESTED (no USDC) |
| B.4 | Agent gasless (`payAsAgentWithAuthorization`) | create ✅ (see B.0) | — | UNTESTED (no USDC) |
| B.5 | Refund (creator refunds from escrow) | — | — | UNTESTED (no USDC) |
| B.6 | Cancel (creator cancels open invoice) | — | — | UNTESTED (no USDC) |
| B.7 | Dispute path (open → rule + bond → execute) | — | — | UNTESTED (no USDC) |
| B.8 | Appeal path (appeal slashes judge bond) | — | — | UNTESTED (no USDC) |

## C. HSP integration status

| Piece | Status |
|---|---|
| On-chain EIP-3009 USDC settlement (the HSP rail) | ✅ Live contract (see §A) |
| Cart Mandate builder + ES256K JWT | ✅ Code-complete, offline-tested (see `hsp/`; 16/16 checks pass, crypto cross-checked vs `openssl`) |
| HSP QA API client (HMAC signing) | ✅ Code-complete (see `hsp/src/client.mjs`) — UNTESTABLE without `app_key`/`app_secret` |
| Webhook verification | ✅ Code-complete + tested (see `hsp/src/webhook.mjs`) |
| Merchant keypair (ES256K) | ✅ Generated 30 Nov; public key in `hsp-onboarding-draft.md`, private key mode 600 at `hsp/keys/merchant_private_key.pem` (never committed) |
| HSP onboarding draft | ✅ `~/workspace/hsk-hackathon/hsp-onboarding-draft.md` (DRAFT ONLY, never sent) |
| MCP server (7 tools) | ✅ Built + tested (see `mcp/`); read tools live-verified (`list_invoices` total = 2, `get_invoice` live read); write tools UNTESTED (no USDC, no write attempted) |
| Web dashboard (Next.js) | ✅ Ported + built (see `web/`); `npm run build` passes; all 8 routes return HTTP 200 in production smoke test; relay `GET /api/relay?chainId=133` returns `{"enabled":false}` (no relayer key — expected) |
| Live HSP QA payment | ❌ UNTESTED — needs merchant onboarding invite (see `hsp-onboarding-draft.md`); NOT claimed |
