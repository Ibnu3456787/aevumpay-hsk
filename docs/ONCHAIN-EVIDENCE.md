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

### A.2 — Second instance (MockUSDC, Route C fallback — 1 Dec 2026 ~06:5x WIB)

The official testnet USDC has no distribution channel (see §B), and every
Sepolia faucet for the bridge route (Route A) is captcha- or login-gated
(pk910 PoW: `INVALID_CAPTCHA` without a Turnstile token; Chainlink: Turnstile;
Circle faucet: reCAPTCHA; QuickNode: requires a mainnet balance on the claiming
wallet; faucet.sepolia.dev unreachable). So a second instance was deployed
backed by **MockUSDC** — the repo's full EIP-3009 stand-in (name "USD Coin",
symbol "USDC", 6 decimals, EIP-712 domain ("USD Coin","2"),
`transferWithAuthorization` / `receiveWithAuthorization`) — ONLY so the live
payment flows could be executed and filmed on-chain. It is labelled MOCK
everywhere and never presented as the official token.

| Item | Value |
|---|---|
| Contract | `AevumPayHSK` (same bytecode as §A) |
| Address | `0x1Ae9cd3551C516D7bBfE19C1e1eE0595Fb3c6754` |
| Deploy tx | `0x61a25df07157d646db94fe5a59174e27ab6d7b05428acbdea4a980e0be0a76a5` (block 36,446,820) |
| Token | MockUSDC `0x4DA7243Bc6C9ABC23275bEDBd287ea9E342F70db` (deploy tx `0xf78f74bc45d2530b6c8b4377ef0b1a224828111fa3fdb98d938c04413cb4df59`, block 36,446,820) |
| Token supply | 3,000 mock USDC minted (1,000 each to deployer / buyer / judge; mint txs `0x40009d35…`, `0xd7119ada…`, `0x57a3edbd…`, block 36,446,820) |
| `token()` | returns the MockUSDC address (verified on-chain) |
| Source verification | ✅ **Pass - Verified** on `https://testnet-explorer.hskchain.net/address/0x1Ae9cd3551C516D7bBfE19C1e1eE0595Fb3c6754` (compiler v0.8.24+commit.e11b9ed9, optimizer on, EVM shanghai). MockUSDC source verification was rejected by the explorer gateway (HTTP 413) — the mock itself is unverified; it is test scaffolding, not the product contract. |
| Deploy script | `contracts/script/DeployMock.s.sol` (new file; the original `Deploy.s.sol` untouched) |
| Flow wallets (throwaway, testnet-only) | buyer `0x59b684FfF7cd66073cC83685C91Fe2C767329901`, judge `0x9887fdcD0687ef1Db4e12D706D663B28218Ea9c9`, agent `0x718EA92E0B28fa3cF450584de6Cb47F75782DD76` — keys only in `flows/keys/flow-wallets.json` (mode 600). Each funded 0.005 HSK by the deployer (txs `0xbdf1d133…`, `0x600176f2…`, `0xaebe0ead…`). |
| Primary instance | **UNTOUCHED** — no new txs to `0x5baa…A698` in this run. |

### A.3 — Third instance (bridged USDC, Route A — 1 Dec 2026 ~06:3x WIB)

Habib claimed ~0.05 Sepolia ETH + 20 Sepolia USDC from his phone (Circle
faucet + a Sepolia ETH faucet), unblocking the bridge route. 10 of the 20
Sepolia USDC were bridged to HSK testnet via the official OP-Stack
L1StandardBridge; the other 10 stay in reserve on Sepolia. This is **real
USDC** (locked 1:1 on Sepolia) — NOT the official HSK testnet USDC `0x8FE3…`
(which has no distribution channel) and NOT a mock. It is labelled BRIDGED
everywhere and never presented as the official token.

| Item | Value |
|---|---|
| L1 funding | Sepolia ETH 0.05 (faucet tx `0xdd0f8dc36c07b9418862fc23f3aa6e852f4bb76b22cfba08cd655c8b988d8bea`, block 12,246,537) + Sepolia USDC 20.00 (Circle faucet); deployer Sepolia balances re-verified before bridging: ETH 0.05, USDC 20.00 |
| L2 token deploy | OptimismMintableERC20Factory predeploy `0x4200…0012`, tx `0xf5e1d7f5ab39bf84fe134db66ec64bfb337f6da7d2dac9784bfa3590c4953c4d` (block 36,447,339); event `OptimismMintableERC20Created` → L2 token `0xE5859Ffc78F08B4e02217077E7BFA7a54d767a48` |
| L2 token | Bridged USDC `0xE5859Ffc78F08B4e02217077E7BFA7a54d767a48` — name "USDC", symbol "USDC", `decimals()` = 18 (standard OptimismMintableERC20 reporting; raw amounts are 1:1 with 6-decimal Sepolia USDC), `l1Token()` = Sepolia USDC `0x1c7D4B…7238`, `bridge()` = L2StandardBridge `0x4200…0010` (all verified on-chain) |
| L1 approve | `approve(L1StandardBridge, 10,000,000)` tx `0x6054689dad4b8901a23196a43b3a80f46ec247227276f1f844cb391889648ea6` (Sepolia block 12,246,569); allowance verified 10,000,000 afterwards |
| L1 deposit | `depositERC20To(Sepolia USDC, bridged USDC, deployer, 10,000,000, minGasLimit 200000, 0x)` tx `0x7b76d3a53c7e3e67d0eae57304ce96c1647b896d7a41312845d8a8a6f675dff1` (Sepolia block 12,246,571, status 1; logs include the USDC Transfer to the bridge + the L1CrossDomainMessenger message) |
| L2 relay (mint) | Transfer 10,000,000 (0x0 → deployer) tx `0x889958c8873d7dab…` (block 36,447,410); deployer balance polled: 0 at 23:30:34 UTC, 10,000,000 at 23:31:35 UTC (~1–2 min relay). Total supply after mint: 10,000,000 |
| Contract | `AevumPayHSK` (same bytecode as §A) |
| Address | `0xFB77b01cBa416cf5e69B0C774F6C5Dd8C578205c` |
| Deploy tx | `0xcde97abe89d1fe9022311d7ed761d50b79992bf2a8f008baed2dc65f65473315` (block 36,447,468) |
| `token()` | returns the bridged USDC address (verified on-chain); code 13,460 bytes (same as §A/§A.2) |
| Source verification | ✅ **Pass - Verified** on `https://testnet-explorer.hskchain.net/address/0xfb77b01cba416cf5e69b0c774f6c5dd8c578205c` (compiler v0.8.24+commit.e11b9ed9, optimizer on, EVM shanghai; GUID `fb77b01cba416cf5e69b0c774f6c5dd8c578205c6b0e07d1`) |
| Funding | Deployer transferred 5,000,000 to buyer + 1,000,000 to judge at deploy (txs `0xef6aa5e7…`, `0xc09bf936…`, block 36,447,468); deployer kept 4,000,000 |
| Deploy script | `contracts/script/DeployBridged.s.sol` (new file; `Deploy.s.sol` / `DeployMock.s.sol` untouched) |
| Flow wallets (throwaway, testnet-only) | Same as §A.2: buyer `0x59b6…9901`, judge `0x9887…9c9`, agent `0x718E…D76` — keys only in `~/workspace/hsk-hackathon/flows/keys/flow-wallets.json` (mode 600) |
| Honest limitation | The standard OptimismMintableERC20 does **NOT implement EIP-3009** (verified: `receiveWithAuthorization` `0xef55bec6`, `transferWithAuthorization` `0xe3ee160e`, `DOMAIN_SEPARATOR`, `nonces` are all ABSENT from its bytecode; control check on MockUSDC finds both EIP-3009 selectors present). So the gasless flows B.2/B.4 **cannot** run on this instance — they stay live-proven on the mock instance (§B.9) and by fork tests. The token also reports 18 decimals while Sepolia USDC has 6 — amounts below are RAW units (1,000,000 = 1 USDC). |
| Primary + mock instances | **UNTOUCHED** — no new txs to `0x5baa…A698` or `0x1Ae9…6754` in this run. |

## B. Live flows on testnet

**UPDATE 1 Dec 2026 ~21:5x WIB — flows B.1–B.8 are now LIVE-PROVEN on ALL
THREE instances: MockUSDC (§A.2, §B.9), bridged USDC (§A.3, §B.10, except
gasless B.2/B.4 which its token cannot do), and the PRIMARY instance with
the OFFICIAL testnet USDC (§A, §B.12) — including the gasless EIP-3009
flows B.2/B.4 against the real Circle FiatToken.** HashKey sent 100.00
official testnet USDC to the deployer on 1 Dec 2026 20:51 WIB (tx
`0xc99d2da064df109d5d97ca898cf3b3409f97dfc5502bdb727d92d674fe798d34`,
block 36,473,150, sender `0x3797E35C26eB23432b62BBb209f4076f180d5605`,
receipt status 1, Transfer log 100,000,000 raw — cast-verified), unblocking
the primary run. B.7 `executeRuling` was time-locked on ALL THREE live
instances. **Mock and bridged were EXECUTED on Thu 3 Dec 2026 morning,
ahead of the 11:00 WIB submission deadline** (follow-up cron
`hsk-b7-execute-ruling-dec3`, 06:45 WIB): mock tx
`0xd73044b17b39d924492a5ec7575c05cc58299bd917b5efef4cb4b41f81dea156`
(block 36,534,280, 06:46:56 WIB) → Released; bridged tx
`0xa8bb625467f73591ad9f37c9c9d5dda305ecc37c6f9ba5fc562ef5d96a888a29`
(block 36,534,306, 06:47:48 WIB) → Released (see §B.9/§B.10). Correction
to the figures first written here: the on-chain `appealUntil` values are
mock 1796253354 (3 Dec 06:15:54 WIB) and bridged 1796254530 (3 Dec
06:35:30 WIB) — 128 s / 94 s later than the 1796253226 / 1796254436
first recorded; execution waited for the on-chain windows. Primary was
**EXECUTED on Thu 3 Dec 2026 21:53:54 WIB** (post-close follow-up, cron
`hsk-primary-b7-execute-dec3`; `appealUntil` 1796308890 = 21:41:30 WIB):
tx `0xbc008637a1d1e49cd73a400ddade19dd5a4117bf02c926b9300c9fa733432cc4`
(block 36,561,489) → Released (see §B.12). **B.7 is now complete on all
three instances.**

The deployer initially held HSK (gas) but **0 official testnet USDC**. The real USDC is a
Circle FiatToken (masterMinter `0x869b62692DED4119393De31f96114eA0088783C4`); the
deployer is NOT a minter (`minterAllowance(deployer) = 0`, `mint()` reverts
"FiatToken: caller is not a minter" — verified by read-only `eth_call`
probe). The DoraHacks page's claim that the faucet dispenses testnet
USDT/USDC/WETH is FALSE for the live faucet (HSK only, verified in-browser).
**Resolution 1 Dec 2026 20:51 WIB:** after the DoraHacks Q&A post + direct
Telegram asks, HashKey (Frances) sent **100.00 official testnet USDC** to
the deployer — tx
`0xc99d2da064df109d5d97ca898cf3b3409f97dfc5502bdb727d92d674fe798d34`,
block 36,473,150, sender `0x3797E35C26eB23432b62BBb209f4076f180d5605`
(receipt status 1; deployer balance 100,000,000 raw cast-verified at block
~36,474,505). The primary-instance flow suite (§B.12) and the primary x402
production settlement (§D.5) ran the same evening.
**Route A (Sepolia bridge) — EXECUTED 1 Dec 2026 ~06:3x WIB (see §A.3):**
L1StandardBridge `0xC8331F01f556b342C960CaaAABB94924FD4c9d5F` on Sepolia
(proven via `otherBridge()` on the HSK L2StandardBridge predeploy
`0x4200…0010`, cross-checked on Sepolia: `messenger()` =
`0x4c90888DBe6277160CC5846e605C121C1B12e0eE`, `otherBridge()` =
`0x4200…0010`); OptimismMintableERC20Factory predeploy `0x4200…0012` live;
Sepolia USDC `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238` (name "USDC",
6 decimals, verified on-chain). Habib claimed the L1 funding from his phone
(0.05 Sepolia ETH + 20 Sepolia USDC); 10 USDC were bridged — approve tx
`0x6054689d…`, deposit tx `0x7b76d3a5…`, L2 mint 10,000,000 at block
36,447,410, third instance `0xFB77…205c` live with flows in §B.10. The other
10 Sepolia USDC remain in reserve on Sepolia. The official-USDC ask
(DoraHacks Q&A + Telegram DMs to the HashKey team, drafted in
`~/workspace/hsk-hackathon/usdc-ask-drafts.md`) was answered 1 Dec 20:51 WIB
with the 100 USDC transfer above.

`createInvoice` needs no USDC (gas only) and is **live-proven below** on all
three instances. Pay / release / dispute flows are live-proven on the MockUSDC
instance (§B.9), on the bridged instance (§B.10, except gasless B.2/B.4),
and on the **primary instance with official testnet USDC (§B.12, all 8
flows incl. gasless B.2/B.4)**.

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

| # | Flow | Result (MockUSDC instance §A.2 — see §B.9 for tx hashes) | Result (Bridged-USDC instance §A.3 — see §B.10) | Primary instance (§A, official USDC — see §B.12) |
|---|---|---|---|---|
| B.1 | Standard pay (create → pay → confirm release) | ✅ Released (status 3), 1.00 mock USDC | ✅ Released (status 3), 1.00 bridged USDC | ✅ Released (status 3), 1.00 official USDC |
| B.2 | Gasless pay (`payWithAuthorization` via relayer) | ✅ Released (status 3), 0.50 mock USDC | ⛔ IMPOSSIBLE — bridged token has no EIP-3009 (see §A.3) | ✅ Released (status 3), 0.50 official USDC; `authorizationState(buyer, nonce)` = true |
| B.3 | Agent pay (`payAsAgent` from allowance) | ✅ Released (status 3), 0.75 mock USDC; agent spent 750,000 | ✅ Released (status 3), 0.75 bridged USDC; agent spent 750,000 | ✅ Released (status 3), 0.75 official USDC; agent spent 750,000 |
| B.4 | Agent gasless (`payAsAgentWithAuthorization`) | ✅ Released (status 3), 0.60 mock USDC; agent spent 1,350,000 total | ⛔ IMPOSSIBLE — bridged token has no EIP-3009 (see §A.3) | ✅ Released (status 3), 0.60 official USDC; agent spent 1,350,000 total |
| B.5 | Refund (creator refunds from escrow) | ✅ Refunded (status 4), 0.40 mock USDC | ✅ Refunded (status 4), 0.40 bridged USDC | ✅ Refunded (status 4), 0.40 official USDC |
| B.6 | Cancel (creator cancels open invoice) | ✅ Cancelled (status 5), 0.30 mock USDC | ✅ Cancelled (status 5), 0.30 bridged USDC | ✅ Cancelled (status 5), 0.30 official USDC |
| B.7 | Dispute path (open → rule + bond → execute) | ✅ **Released (status 3)** — ruled Release, bond 100,000; `executeRuling` executed 3 Dec 06:46:56 WIB, tx `0xd73044b1…` (block 36,534,280) | ✅ **Released (status 3)** — ruled Release, bond 100,000; `executeRuling` executed 3 Dec 06:47:48 WIB, tx `0xa8bb6254…` (block 36,534,306) | ✅ **Released (status 3)** — ruled Release, bond 100,000; `executeRuling` executed 3 Dec 21:53:54 WIB, tx `0xbc008637…` (block 36,561,489) |
| B.8 | Appeal path (appeal slashes judge bond) | ✅ Refunded (status 4), 1.00 + bond/2 to payer, bond−bond/2 to creator | ✅ Refunded (status 4), 1.00 + bond/2 to payer, bond−bond/2 to creator | ✅ Refunded (status 4), 1.00 + bond/2 to payer, bond−bond/2 to creator |

### B.9 — Live flows on the MockUSDC instance (Route C, 1 Dec 2026 ~06:5x WIB)

Run by `contracts/script/LiveFlowsMock.s.sol` (30 txs, blocks 36,446,904–
36,446,957). Statuses verified twice: by the script's on-chain asserts
during execution, and by an independent `statusOf` re-read afterwards.
Status codes: 0 Open, 1 Paid, 2 Disputed, 3 Released, 4 Refunded,
5 Cancelled. All amounts are mock USDC (6 decimals).

| Flow | Invoice | Tx | Block |
|---|---|---|---|
| B.1 create (1.00) | `0x2a9e0a07…` | `0xc0aa76136ee0c0141327f6127290f6e48b0eff93f134c03491bf277ff0413e72` | 36,446,910 |
| B.1 pay | | `0x9b1cad4ce907b6f5368b6211d6e5a19a605c9bf0d2ab3b9c604406619427a5f7` | 36,446,911 |
| B.1 confirmDelivery → Released | | `0xc7459ce852a4c005497acd7d32c057de3d72ccf9b37d937f1837ba7425bdc4ad` | 36,446,913 |
| B.2 create (0.50) | `0x0138e03e…` | `0x7cfd5dd90abe6a1eca36d0ede85eb5b4dca861d58b5152bdf807e399dff3abaf` | 36,446,915 |
| B.2 payWithAuthorization → Paid | | `0xe1525d86d1a4d7f5eab97fcc8a00fd9e7c0809ee39659cbf746ef644c12d70dc` | 36,446,917 |
| B.2 confirmDelivery → Released | | `0xc381a736ab51b6d1d26457708b265645a7b87b2814abb4e0873ea35e6dc7e873` | 36,446,919 |
| B.3 registerAgent ("demo-agent", limit 5.00, 30d) | | `0x4e18df5ba8e2275af60f671c1425f61a190f3a3d0d89a84f42f35aee7623378e` | 36,446,921 |
| B.3 create (0.75) | `0x72e9ae82…` | `0x93e75bb5bcb0c4890646f019dfa10499ad56035d275bd6740e41bec4bb27d136` | 36,446,923 |
| B.3 payAsAgent → Paid | | `0x82c4512c4a58c660c120c22af9526be42dc60c019f96871cb91a9c4e95c0a5d5` | 36,446,924 |
| B.3 confirmDelivery → Released | | `0x781e46ebc26ee326aea9507d63cbfe6281b9adf8d95e9bbebfe1893baa6e0055` | 36,446,926 |
| B.4 create (0.60) | `0x6db76fbf…` | `0xaa5c4a72e541b96b08a45fac0afb53a5787cddec62f10f19cbc05b47c090ac37` | 36,446,928 |
| B.4 payAsAgentWithAuthorization → Paid | | `0x2b3f7c988c994eaa640ce93cb42bd88d7536ee85df717b146f7d30409fba7243` | 36,446,930 |
| B.4 confirmDelivery → Released | | `0x740ec76756f043dfd91aa9974563fec2c17e2bc5877c72445c3607731c120361` | 36,446,932 |
| B.5 create (0.40) | `0x46a62840…` | `0x3336b574e473d1231b11ee25fc821801fc0ea0fb21d33d7eed2d15146483af90` | 36,446,934 |
| B.5 pay | | `0x4373f2ec747da96874db5f1cd5f8bcc94c7004c3c6c1f8b8f8e6d77d99fcf806` | 36,446,935 |
| B.5 refund → Refunded | | `0x944565eae613385b611cb242e9cc76a713d818796b8cae5e3ef2d4e7f5326bf3` | 36,446,937 |
| B.6 create (0.30) | `0xf36dbf0e…` | `0x62f464bc510813948f18f5ae6a07b4f71b7f9d307a7879e56b4b9b6f9300c810` | 36,446,939 |
| B.6 cancelInvoice → Cancelled | | `0xd9d9ec26a4fa1b52a57f011b119bfbb0e7b728e648460fb604597f3b5f678ecd` | 36,446,941 |
| B.7 create (1.00) | `0x2d29bf09…` | `0xfa30d6a4f8b00c8992bf3e5a4ba865ce378f65ccf25beb7b45db16aee728519e` | 36,446,943 |
| B.7 pay | | `0x85bd22f1f1dea1e2a27b4013411a7d4a259afda28074fad9be245c76f95d7757` | 36,446,945 |
| B.7 openDispute → Disputed | | `0x198c1c522836c9ff2d8b108ba77202230baf6b2d120f083b3992dc05312f25f8` | 36,446,947 |
| B.7 ruleDispute (Release, bond 100,000) | | `0xdb906cfdc6a713ccd1ac1fe7f51a09c7431cceee9c0567ac90f4544b0187f436` | 36,446,949 |
| B.7 executeRuling → Released | | `0xd73044b17b39d924492a5ec7575c05cc58299bd917b5efef4cb4b41f81dea156` | 36,534,280 |
| B.8 create (1.00) | `0xe1ee98d4…` | `0x512e659f7b88eb44d8d9cf298bf962a9111e7663253e34fc158f12b9c3341e13` | 36,446,951 |
| B.8 pay | | `0x044696c9e25f4d7ce3c298739ecf506c79f0f80dad06e25a4b4ed2b56978fc6d` | 36,446,952 |
| B.8 openDispute → Disputed | | `0xcb33e087f80a8c278e0364976642f1b2eae0eaa1c1e8a1fbf0fcab64b1a6f31d` | 36,446,954 |
| B.8 ruleDispute (Refund, bond 100,000) | | `0x1e8f54de37f37b268ecb44e2217624920544eaea00c6ffdf466d38a32296ddd0` | 36,446,955 |
| B.8 appeal → Refunded (bond slashed) | | `0xb33611cd97dd7fc2b6cd1fc00c9dad7f0cbfa9865935da0972a8fb4f8c1a2fb5` | 36,446,957 |

One-time approvals (to the MockUSDC contract, blocks 36,446,904–908):
buyer 10.00 `0x503e396b…`, judge 1.00 `0xbcc89f33…`, deployer 5.00 `0x2df6fe03…`.

Full invoice IDs: B.1 `0x2a9e0a07fdd85aac116c03649045d335fef31587e48eda1c722fa1f3815e5d17`,
B.2 `0x0138e03eca3d4f451bbe8816bcc0d1b567547d3ab8d994e5eb657a0d0e4f092b`,
B.3 `0x72e9ae82e46d975061c8c6c44a524582a623a5f4d2900ce9ba727c2508c2037c`,
B.4 `0x6db76fbf1e232f363e9d9077a1ea15fa1f37422ff003e2b7a64a619b43d4f91c`,
B.5 `0x46a6284085e3abb6116db35a738da6321953554d1497c005d1ad4eb972690155`,
B.6 `0xf36dbf0e9d73866bcb29c97c02540efed368733e0cf93445a231230ff386cc9a`,
B.7 `0x2d29bf09a61fd15d68ec032f44e7003d1f37610965ec70d1dc1260e4ade22190`,
B.8 `0xe1ee98d494be758a94f1c49167cb1636f98237583f5ef5debf3aaf7c064495c1`.
(Note: B.1/B.2 invoice IDs coincide with the primary instance's demo invoices
— `invoiceId = keccak256(creator, nonce)` with the same creator and nonces;
they are different invoices on a different contract.)

Final state at flow-suite end (independent re-read): `escrowTotal` = 1,000,000 (B.7),
`bondTotal` = 100,000 (B.7), `escrowBalance` = 1,100,000, `solvencyOk()` = true.
Final mock balances (independent re-read): deployer 1,001,550,000, buyer
997,550,000, judge 999,800,000, agent 0 — sums with the contract's 1,100,000
to exactly the 3,000,000,000 total supply (money-in == money-out on every
path).

**B.7 `executeRuling` — EXECUTED 3 Dec 2026 06:46:56 WIB** (block
timestamp 1796255216; on-chain `appealUntil` 1796253354 = 06:15:54 WIB —
the 1796253226 first recorded above was 128 s early vs chain; execution
waited for the on-chain window). Called by the judge
`0x9887fdcD0687ef1Db4e12D706D663B28218Ea9c9` after an `eth_call`
simulation passed; tx
`0xd73044b17b39d924492a5ec7575c05cc58299bd917b5efef4cb4b41f81dea156`,
block 36,534,280, receipt status 1 (success), gasUsed 76,178 @
1,000,000,001 wei. Logs: `RulingExecuted` (release = true, fee 10,000,
bond 100,000) + Transfer contract → creator 990,000 + Transfer contract →
judge 110,000. Verified final state (independent re-read): B.7
`statusOf` = 3 (Released), ruling Release; creator 1,005,800,000 →
1,006,790,000 (+990,000 = amount − 1% fee), judge 999,700,000 →
999,810,000 (+110,000 = bond + fee), payer unchanged 991,400,000;
contract `escrowTotal` 2,900,000 → 1,900,000, `bondTotal` 200,000 →
100,000, `escrowBalance` 3,100,000 → 2,000,000, `solvencyOk()` = true
(the remaining 1,900,000 + 100,000 belongs to later demo/x402 invoices
§B.11/§D, untouched). Balances sum with the contract's 2,000,000 to
exactly the 3,000,000,000 total supply. **B.7 is complete on the mock
instance: all 8 flows now end in a final state.**

### B.10 — Live flows on the bridged-USDC instance (Route A, 1 Dec 2026 ~06:3x WIB)

Run by `contracts/script/LiveFlowsBridged.s.sol` (24 txs, blocks 36,447,506–
36,447,546). Statuses verified twice: by the script's on-chain asserts
during execution, and by an independent `statusOf` re-read afterwards.
Status codes: 0 Open, 1 Paid, 2 Disputed, 3 Released, 4 Refunded,
5 Cancelled. All amounts are bridged USDC in RAW units (1,000,000 = 1 USDC;
the token reports 18 decimals but raw amounts are 1:1 with Sepolia USDC).
B.2/B.4 are SKIPPED by design — the bridged token has no EIP-3009 (see
§A.3); they remain live-proven on the mock instance (§B.9).

| Flow | Invoice | Tx | Block |
|---|---|---|---|
| B.1 create (1.00) | `0x2a9e0a07…` | `0xbfb3eeaaec5ca2f0ab6a4cb56e5e4b5ff80471de34229ca9eb708f760bc39da9` | 36,447,511 |
| B.1 pay | | `0xc9180f153b39c039c51135514f30801bc1af0430d1f04e33465792917eed3e6c` | 36,447,512 |
| B.1 confirmDelivery → Released | | `0x145167530c57e6fb7632e2f778c17462b36223259c2801365d4fa576dec35198` | 36,447,514 |
| B.2 gasless pay | | **SKIPPED — no EIP-3009 on bridged token** | — |
| B.3 registerAgent ("demo-agent", limit 5.00, 30d) | | `0xdd0990e9fdd4765bea54f1e75f109d31f77e487ca9734d33c777f26f53c6c711` | 36,447,516 |
| B.3 create (0.75) | `0x0138e03e…` | `0x870d997bc39e65379f5b9b9bd8025d7e21abc899908abfb28272ef69c5201413` | 36,447,518 |
| B.3 payAsAgent → Paid | | `0x17726cc503e590b783fceb349a492d42b0ef0bdecfe8f275d0017c2e8734e2cb` | 36,447,520 |
| B.3 confirmDelivery → Released | | `0x16ff6012d3b533b6e51f3d4a8bcc89e432b906802e22ca0269af5a3c214c6a9f` | 36,447,522 |
| B.4 agent gasless | | **SKIPPED — no EIP-3009 on bridged token** | — |
| B.5 create (0.40) | `0x72e9ae82…` | `0x26fd925b29467421b0044830888c06865ef435f0168deba3eb0d4db2dd6bc697` | 36,447,524 |
| B.5 pay | | `0xcb188d0e6b0df9f885cd74bd5d26c6e172ddc1d5a9dc8bd142d071dd17ac2524` | 36,447,526 |
| B.5 refund → Refunded | | `0x9ccd860e40879fd46a0cabdd60a7499eda6e3a32aabc5bcf7c5595ee8cf06787` | 36,447,528 |
| B.6 create (0.30) | `0x6db76fbf…` | `0x1b5f4ecd86d43faf4fece0db76ddb9cbb0ba2a0a7516a8904b157e81c9ff9d4a` | 36,447,529 |
| B.6 cancelInvoice → Cancelled | | `0xfff41ceeddac89ae1aee01efce1f3556ee98bba8985931a11c259ddd52c80959` | 36,447,531 |
| B.7 create (1.00) | `0x46a62840…` | `0x0459e9a67712418bd7519bd0edde9285e52e29a3c4bed69ad1198c39c2ae2bc1` | 36,447,532 |
| B.7 pay | | `0xb8d0778f1a5ab739c112e4b228b9fcb5d5cc80c22b33979c3f9ba29154165787` | 36,447,534 |
| B.7 openDispute → Disputed | | `0x7412b010929408f9f263881ccdf1b9c25d2c9b27ba1f1cbde1954bd2a6207ecf` | 36,447,536 |
| B.7 ruleDispute (Release, bond 100,000) | | `0xe6214d69cbe1df0fc28248d897b4370522a7956033e94c266356a5dea309f9b1` | 36,447,537 |
| B.7 executeRuling → Released | | `0xa8bb625467f73591ad9f37c9c9d5dda305ecc37c6f9ba5fc562ef5d96a888a29` | 36,534,306 |
| B.8 create (1.00) | `0xf36dbf0e…` | `0x421c89484de3a4fd67e80aadadcd8ff516ad40f2d61caae7a4c3c9895e26c8f4` | 36,447,539 |
| B.8 pay | | `0x42ddaa97087638a57beef659ae6b0620e5ab5c8c12f96bb35b4ce4e508005818` | 36,447,540 |
| B.8 openDispute → Disputed | | `0xb5e8068ca429a40c023b35cb8bcea75ff2e489688a9a5c1ffd3c73fa8b34fed7` | 36,447,542 |
| B.8 ruleDispute (Refund, bond 100,000) | | `0x09364579e7b0f86e778ae406edfa73f510cc22000d2921e000a82ba9b37dce03` | 36,447,544 |
| B.8 appeal → Refunded (bond slashed) | | `0xf516bf88a754ba5729920ce9f071b5251030fde29b9a06527253edbc188ce0d8` | 36,447,546 |

One-time approvals (to the bridged instance, blocks 36,447,506–509):
buyer 5.00 `0xb17a85a2…`, judge 1.00 `0x0bd81c05…`, deployer 5.00 `0x03b1f440…`.

Full invoice IDs: B.1 `0x2a9e0a07fdd85aac116c03649045d335fef31587e48eda1c722fa1f3815e5d17`,
B.3 `0x0138e03eca3d4f451bbe8816bcc0d1b567547d3ab8d994e5eb657a0d0e4f092b`,
B.5 `0x72e9ae82e46d975061c8c6c44a524582a623a5f4d2900ce9ba727c2508c2037c`,
B.6 `0x6db76fbf1e232f363e9d9077a1ea15fa1f37422ff003e2b7a64a619b43d4f91c`,
B.7 `0x46a6284085e3abb6116db35a738da6321953554d1497c005d1ad4eb972690155`,
B.8 `0xf36dbf0e9d73866bcb29c97c02540efed368733e0cf93445a231230ff386cc9a`.
(Note: B.1/B.3 invoice IDs coincide with the primary instance's demo invoices
— `invoiceId = keccak256(creator, nonce)` with the same creator and nonces;
they are different invoices on a different contract.)

Final state at flow-suite end (independent re-read): `escrowTotal` = 1,000,000 (B.7),
`bondTotal` = 100,000 (B.7), `escrowBalance` = 1,100,000, `solvencyOk()` = true.
Final bridged balances (independent re-read): deployer 5,050,000, buyer
3,050,000, judge 800,000, agent 0 — sums with the contract's 1,100,000 to
exactly the 10,000,000 total supply (money-in == money-out on every path).
The slashed B.8 bond (100,000) splits 50,000 to the payer and 50,000 to the
creator, matching the mock run's accounting.

**B.7 `executeRuling` — EXECUTED 3 Dec 2026 06:47:48 WIB** (block
timestamp 1796255268; on-chain `appealUntil` 1796254530 = 06:35:30 WIB —
the 1796254436 first recorded above was 94 s early vs chain; execution
waited for the on-chain window). Called by the judge
`0x9887fdcD0687ef1Db4e12D706D663B28218Ea9c9` after an `eth_call`
simulation passed; tx
`0xa8bb625467f73591ad9f37c9c9d5dda305ecc37c6f9ba5fc562ef5d96a888a29`,
block 36,534,306, receipt status 1 (success), gasUsed 63,093 @
1,000,000,001 wei. Logs: `RulingExecuted` (release = true, fee 10,000,
bond 100,000) + Transfer contract → creator 990,000 + Transfer contract →
judge 110,000. Verified final state (independent re-read): B.7
`statusOf` = 3 (Released), ruling Release; creator 5,050,000 → 6,040,000
(+990,000 = amount − 1% fee), judge 800,000 → 910,000 (+110,000 = bond +
fee), payer unchanged 3,050,000; contract `escrowTotal` = 0, `bondTotal`
= 0, `escrowBalance` = 0, `solvencyOk()` = true. Balances sum to exactly
the 10,000,000 total supply (6,040,000 + 3,050,000 + 910,000).
**B.7 is complete on the bridged instance: all 6 executable flows now end
in a final state (B.2/B.4 remain impossible on this token — no EIP-3009).**

### B.11 — Demo-video shoot (1 Dec 2026 ~00:5x WIB, mock instance)

Filmed on the mock instance `0x1Ae9…6754` (the video at `demo/aevumpay-hsk-demo.mp4`, 134.6 s, 1280×720). Three invoices, all real on-chain transactions:

| Invoice | Amount / memo | Final state |
|---|---|---|
| V1 `0x6831d0456e60b75ed35bcfcfb6283b5c4e55fcf3ac89688c5b6014a1d20be561` | 0.50 USDC, "Demo video — Web design", judge `0x11A114…` | Paid by buyer `0x59b6…9901`, then Released via `confirmDelivery` |
| V3 `0x811a0b57f976fd22c1e04da51b4a54058214e4b78a26415853d8fbd56f86c764` | 0.50 USDC, "Demo video — Agent pay", judge `0x11A114…` | Paid by agent demo-bot-2 `0x271a…b021` (owner deployer, limit 2.00, spent 0.50), then agent revoked |
| V4 `0x3dfd5febf01f81598e7339cd81d4db4ac36879d454675c35525481e4aee3939c` | 0.30 USDC, "Demo video — Dispute", judge `0x9887…Ea9c9` | Paid by buyer, disputed ("Delivery never arrived"), ruled **Release**, judge bond 0.10 USDC, appeal window until 3 Dec 2026 ~00:55 WIB |

Agent used on camera: demo-bot-2 `0x271aca6354C601e66b065e351Ea6E99DF828b021` (limit 2.00 USDC, 7-day expiry; registered, paid, revoked). A first agent, demo-bot `0xE7EE…6a8`, was registered and revoked during filming setup; the agents list shows two demo-bot-2 cards because the name was freed on revoke and re-registered (two `AgentRegistered` events for the same address).

**Why the mock instance, not the bridged one:** the bridged USDC (`0xE585…a48`, OptimismMintableERC20) reports `decimals() = 18` but its raw amounts are 6-decimal scale. The web UI therefore parsed a 0.50-USDC bridged invoice as 5e17 raw units; `approve` succeeded, but `pay` simulation reverted (buyer holds 3,050,000 raw). That bridged invoice (`0x2d29bf09a61fd15d68ec032f44e7003d1f37610965ec70d1dc1260e4ade22190`, "Demo video — Web design") is junk and unpayable through the UI — left as-is, harmless. The mock instance exists precisely so every flow can be executed and filmed end-to-end; the video's evidence card labels all three instances honestly.

### B.12 — Live flows on the PRIMARY instance (official USDC, 1 Dec 2026 ~21:4x WIB)

Run by `contracts/script/LiveFlowsPrimary.s.sol` (30 txs, blocks
36,474,675–36,474,726), mirroring `LiveFlowsMock.s.sol` exactly, after
HashKey's 100 USDC transfer (see §B intro). A full forge simulation against
live state passed first (all 8 flows, final-state asserts green), then the
broadcast run. Statuses verified twice: by the script's on-chain asserts
during execution, and by an independent `statusOf` re-read afterwards.
Status codes: 0 Open, 1 Paid, 2 Disputed, 3 Released, 4 Refunded,
5 Cancelled. All amounts are official testnet USDC (6 decimals).

Funding (from deployer, each simulated via `eth_call` first): buyer 5.00
USDC tx `0xacb046605ef8ae8bef3c4931b214925648f5e36560e1394bbda9b75c62822b90`
(block 36,474,614), judge 0.50 USDC tx
`0xe3483f0335d9a7957c27e48b6789fee1c7ab291cb0360b9dce7b393ab27c51e6`
(block 36,474,617), buyer 0.002 HSK gas tx
`0x55d507076141152cb68d6c63e263c7743750c9c4fd4b985de9c89d5f4a9cae95`
(block 36,474,620). One-time approvals (to the primary instance): buyer
10.00 `0xc8746d3e…` (36,474,675), judge 1.00 `0x8a137b5a…` (36,474,677),
deployer 5.00 `0x953ded3f…` (36,474,679).

| Flow | Invoice | Tx | Block |
|---|---|---|---|
| B.1 create (1.00) | `0x6db76fbf…` | `0x8109ffe82d8611d0e4d7a490ef9b0890c7d63e342ff94332b7249d7dbeec7aff` | 36,474,681 |
| B.1 pay | | `0x5a3aebe6736ed70bf2703f69ec393c80745c4ce279406ba0a12aee9fa0036730` | 36,474,683 |
| B.1 confirmDelivery → Released | | `0xdef3c435f42f94af202ca2e5543b29bd04fbc20db115a9d3bb4afd5d81757648` | 36,474,684 |
| B.2 create (0.50) | `0x46a62840…` | `0x1e9fa9a0ed46d5e7bae722da432d2c64ee0e1ba102a91c53bc3e4bbd4fe2567b` | 36,474,686 |
| B.2 payWithAuthorization → Paid | | `0x11b8d41a8d530a78a57ea5da5b8fbad2ccc5cbcf8bb3cfc1e5251dc0ac31f762` | 36,474,687 |
| B.2 confirmDelivery → Released | | `0xea253c02e36275fcf4552263e71e83137811d856a24f7fb6806f0cff2c91c85d` | 36,474,689 |
| B.3 registerAgent ("demo-agent", limit 5.00, 30d) | | `0xdbbfdd65d9f9ee24a9cc9bd518d392b15868fc5df54f942d274e6d1a0826fbcc` | 36,474,690 |
| B.3 create (0.75) | `0xf36dbf0e…` | `0x761c6069a181915e2dc4e26fd7e39f2301f8d564d8fcafe36311fde263657ef7` | 36,474,692 |
| B.3 payAsAgent → Paid | | `0x03f524fe64ec943848a7779d919fc8c055303b3bf0128143067d76accd3e65ed` | 36,474,693 |
| B.3 confirmDelivery → Released | | `0x1cf622a82b50db223363aabc4f3b11cede1a60bb7dbe800c763b8d0099cad8b0` | 36,474,695 |
| B.4 create (0.60) | `0x2d29bf09…` | `0x9a00516c9f35866812d73b2868ac91cce85784c6cba9ed21a083266031eea749` | 36,474,697 |
| B.4 payAsAgentWithAuthorization → Paid | | `0x01f244d1ff7c01aea7a2ed3ef614f7c6410fb544b181f4f08f078a3aced7c2f4` | 36,474,699 |
| B.4 confirmDelivery → Released | | `0x457a54a86d83cba2b55d764b2c8461d89e5ba26a8e2baaeba9631e683e976f74` | 36,474,701 |
| B.5 create (0.40) | `0xe1ee98d4…` | `0xa392e5e59cea90ceecb873e0e2870c3b3adc0ec63d6ec5325dcf519e34e8641e` | 36,474,702 |
| B.5 pay | | `0xe7c6320396a959a5316bbd0c84ead51e82fe0695c90af2493d6ceeef95a1c8ef` | 36,474,704 |
| B.5 refund → Refunded | | `0x950265de2d64edd9d751cd4f270b23ff88e7d489536020129b9271bba0e31a33` | 36,474,705 |
| B.6 create (0.30) | `0x099cb230…` | `0x67a426ed961f1c276f3ea0186831c4ad7a2e3199c91fc92e6ea660abf223e6fa` | 36,474,707 |
| B.6 cancelInvoice → Cancelled | | `0xe1932a76ac50f509e27b18abb9b2968d0439ea193c52c088dd927888f112f7df` | 36,474,709 |
| B.7 create (1.00) | `0x425e291e…` | `0xdf445761070c384eb2f90efd7b00f9d8a9de3cf3089298aeab751eadddeee575` | 36,474,711 |
| B.7 pay | | `0x0e42e21880d0c243ea5c93f17b14b760aa682a833348e7d2e0101befcf795ed6` | 36,474,713 |
| B.7 openDispute → Disputed | | `0xccb44a5288fd10143ccacb6517a98c85d2e43956e02896ad378cbe017f4bc33a` | 36,474,715 |
| B.7 ruleDispute (Release, bond 100,000) | | `0x6fdbfb817a680b6c1e03b3f12dd1b93f2d11b5d5fc3bbb310aba58ea65edec43` | 36,474,717 |
| B.7 executeRuling → Released | | `0xbc008637a1d1e49cd73a400ddade19dd5a4117bf02c926b9300c9fa733432cc4` | 36,561,489 |
| B.8 create (1.00) | `0x9498231e…` | `0xf37e17d4460603d1e36c602f035e9d8c8576b93228e7844bcb81354a7c42d55a` | 36,474,719 |
| B.8 pay | | `0x3964c4993576d3c4d3da8a60345741a0bcd79575c7d88f3010d212c493e8399a` | 36,474,721 |
| B.8 openDispute → Disputed | | `0x1cad7fc8d5988ffa3356ae1af7ac1fea2d88531d656a709e7df0df04ef6316a9` | 36,474,723 |
| B.8 ruleDispute (Refund, bond 100,000) | | `0x5d863c5bd8b7b5558acd297e9e82f39e740620ae099165fca565a5d54c80e3c8` | 36,474,724 |
| B.8 appeal → Refunded (bond slashed) | | `0x5caa1e2cc7f341086a62cf2702b0a6c2f2471ffd26614431b433c74623ce07f9` | 36,474,726 |

Full invoice IDs: B.1 `0x6db76fbf1e232f363e9d9077a1ea15fa1f37422ff003e2b7a64a619b43d4f91c`,
B.2 `0x46a6284085e3abb6116db35a738da6321953554d1497c005d1ad4eb972690155`,
B.3 `0xf36dbf0e9d73866bcb29c97c02540efed368733e0cf93445a231230ff386cc9a`,
B.4 `0x2d29bf09a61fd15d68ec032f44e7003d1f37610965ec70d1dc1260e4ade22190`,
B.5 `0xe1ee98d494be758a94f1c49167cb1636f98237583f5ef5debf3aaf7c064495c1`,
B.6 `0x099cb230bcecb36a58cfa8a58f74f81b8d29ca6fcd0fde42fed091342cec85e3`,
B.7 `0x425e291e89aa31f9f65e38095153ca63cd7374e4f7b9730ae507d8ee38da1769`,
B.8 `0x9498231ebfffbae46bbafe61fd7c092b303db31c7147d06dd59d5f0f59eaa195`.
(IDs are `keccak256(creator, nonce)`; the primary creator nonces 0–2 were
already used by §B.0 + the §D.3 live-proof invoice, so the primary flow IDs
are the mock IDs shifted by three nonces — same derivation, different
contract.)

Independent re-read after the run: statuses B.1–B.8 = 3, 3, 3, 3, 4, 5, 2, 4;
`escrowTotal` = 1,000,000 (B.7), `bondTotal` = 100,000 (B.7),
`escrowBalance` = 1,100,000, `solvencyOk()` = true; `spentOf(agent)` =
1,350,000; `authorizationState(buyer, B.2 nonce)` = true and
`authorizationState(deployer, B.4 nonce)` = true (gasless authorizations
consumed on the real FiatToken); B.7 `invoiceOf`: status Disputed, ruling
Release, `judgeBond` 100,000, `appealUntil` 1796308890. Balances:
deployer 96,050,000, buyer 2,550,000, judge 300,000, agent 0, primary
contract 1,100,000 — sums to exactly the 100,000,000 received from HashKey
(money-in == money-out on every path). The slashed B.8 bond (100,000)
splits 50,000 to the payer and 50,000 to the creator, matching the mock
and bridged accounting. **B.7 `executeRuling` became callable after
3 Dec 2026 21:41:30 WIB — after the 11:00 WIB submission close — so it
was recorded here as pending at submission time; it has since been
executed (below).**

**B.7 `executeRuling` — EXECUTED 3 Dec 2026 21:53:54 WIB** (block
timestamp 1796309634; on-chain `appealUntil` 1796308890 = 21:41:30 WIB —
execution ran 12 min 24 s after the window closed, via the post-close
cron `hsk-primary-b7-execute-dec3`). Pre-state re-verified on-chain
immediately before broadcast: `statusOf` = 2 (Disputed), ruling Release,
amount 1,000,000, `judgeBond` 100,000, `escrowTotal` 1,000,000,
`bondTotal` 100,000, `escrowBalance` 1,100,000, `solvencyOk()` = true.
Called by the judge `0x9887fdcD0687ef1Db4e12D706D663B28218Ea9c9` after an
`eth_call` simulation passed (gas estimate 94,219); tx
`0xbc008637a1d1e49cd73a400ddade19dd5a4117bf02c926b9300c9fa733432cc4`,
block 36,561,489, receipt status 1 (success), gasUsed 74,540 @
1,001,000,000 wei. Logs: `RulingExecuted` (release = true, fee 10,000,
bond 100,000) + Transfer contract → creator 990,000 + Transfer contract →
judge 110,000. Verified final state (independent cast re-read; balances
are execution-time, after the §D.5/§E activity): B.7 `statusOf` = 3
(Released), ruling Release; creator 93,600,000 → 94,590,000 (+990,000 =
amount − 1% fee), judge 100,000 → 210,000 (+110,000 = bond + fee), payer
unchanged 3,250,000; contract `escrowTotal` = 0, `bondTotal` = 0,
`escrowBalance` = 0, `solvencyOk()` = true. All known holders sum to
exactly the 100,000,000 received from HashKey (creator 94,590,000 +
payer 3,250,000 + judge 210,000 + relayer/service-merchant 250,000 +
fresh payer 500,000 + bad merchant 100,000 + demo-blocklisted payer
100,000 + agent 1,000,000; contract 0). **B.7 is complete on the primary
instance: all 8 flows now end in a final state, on all three
instances.**

## C. HSP integration status

| Piece | Status |
|---|---|
| On-chain EIP-3009 USDC settlement (the HSP rail) | ✅ Live contract (see §A) |
| Cart Mandate builder + ES256K JWT | ✅ Code-complete, offline-tested (see `hsp/`; 16/16 checks pass, crypto cross-checked vs `openssl`) |
| HSP QA API client (HMAC signing) | ✅ Code-complete (see `hsp/src/client.mjs`) — UNTESTABLE without `app_key`/`app_secret` |
| Webhook verification | ✅ Code-complete + tested (see `hsp/src/webhook.mjs`) |
| Merchant keypair (ES256K) | ✅ Generated 30 Nov; public key in `hsp-onboarding-draft.md`, private key mode 600 at `hsp/keys/merchant_private_key.pem` (never committed) |
| HSP onboarding request | ✅ Registration details + public key emailed to HashKey 30 Nov 2026 (org invite requested); Frances (HashKey) sent the 100 testnet USDC 1 Dec; HSP QA invite reply pending as of 2 Dec 2026 |
| MCP server (10 tools) | ✅ Built + tested (see `mcp/`); read tools live-verified (`list_invoices` total = 2, `get_invoice` live read); write tools UNTESTED via MCP (the same write paths are live-proven via the Foundry flow suite §B.12 and x402 §D.5, not through MCP); `get_hsp_status` added 2 Dec (readiness only, §F) |
| Web dashboard (Next.js) | ✅ Ported + built (see `web/`); `npm run build` passes; live at https://aevumpay-hsk.vercel.app; `/api/relay` + `/api/x402/invoice/<id>` routes included (production relayer configured 1 Dec 2026; production x402 settlement live-proven on mock §D.4 and on primary with official USDC §D.5) |
| Live HSP QA payment | ❌ UNTESTED — needs merchant onboarding invite (see `hsp-onboarding-draft.md`); NOT claimed |

## D. x402 agent payments (1 Dec 2026)

`GET /api/x402/invoice/<invoiceId>` implements the x402 pattern for invoice payment:
402 + `accepts[]` requirements (scheme `exact`, network `hsk-testnet`, asset read from the
instance's own `token()`, `payTo` = the AevumPayHSK escrow contract, EIP-712 domain +
invoice-bound nonce in `extra`); the agent retries with a base64 `X-PAYMENT` header
carrying a signed EIP-3009 `ReceiveWithAuthorization`; the server verifies the signature
against the token domain, checks the invoice binding + unused nonce, simulates, settles
via `payWithAuthorization` (relayer `0x8080274Ecf4B287C47b7928349799BD4C334b8D1` pays gas),
and answers 200 with an `X-PAYMENT-RESPONSE` settlement receipt. No contract changes.
Reproduce with `web/scripts/x402-e2e.mjs` (full proof) or `web/scripts/x402-pay.mjs`
(example agent client).

### D.1 — End-to-end proof (mock instance, 0.75 MockUSDC)

Invoice `0x10303ce22bb1b1486c75de61cc8d7e956ebba19ca26103d0b161d8fafb4411c7`, payer = buyer
`0x59b684FfF7cd66073cC83685C91Fe2C767329901`:

| Step | Tx | Block | Verified |
|---|---|---|---|
| createInvoice | `0xadebef15f7c2863a67b5a83961cc16d07d57eebb7d02c2d5d56d8ae527fbebe2` | 36,468,079 | statusOf = 0 (Open) |
| GET (no header) | — | — | HTTP 402, `maxAmountRequired` 750000, asset MockUSDC, nonce `0x154aa5aa…` |
| GET discovery (no `?instance=`) | — | — | HTTP 402, instance resolved to `mock` |
| GET + X-PAYMENT → settlement (`payWithAuthorization`, sent by relayer) | `0xfc8d1e59aeda262c21908a06fd8983abdf60d99a25c5f3f69137f62b2dc83e3b` | 36,468,086 | HTTP 200 + `X-PAYMENT-RESPONSE`; statusOf = 1 (Paid); buyer −750,000, escrow +750,000 (cast-verified); `authorizationState(buyer, nonce)` = true |
| Replay same X-PAYMENT | — | — | HTTP 200 paid-state body; buyer balance unchanged (no second settlement) |
| confirmDelivery | `0xe216ca12e9d1f234eba7e0a637b083df59463ca4a354f7b01670f5e18a8e633a` | 36,468,091 | statusOf = 3 (Released); creator +750,000 |

### D.2 — Bad signature rejected, example client settles (mock instance)

Invoice `0xa7a32b5180a8be2ac195438b3121fc584b7fdde09e5afda83d02d81b40158316` (create
`0xe2d33ec4cec598146ac3b6239532ddbc1a0b67c99db28c1a890ea664e792256b`, block 36,468,094):

| Step | Result |
|---|---|
| X-PAYMENT signed by judge key claiming buyer as `from` | HTTP 402 re-issued ("Signature does not verify…"); **no transaction sent**; statusOf still 0; buyer balance unchanged |
| `web/scripts/x402-pay.mjs` (buyer key) | HTTP 200, settlement `0x685d01834f9e931790a6328a8aaa345489f3842348de80a24bbc5f0db47507ba` (block 36,468,115) → Paid |
| confirmDelivery | `0x435f3773bdbe204810fc43797de5bc11415ad296b668b9ad084b3d946cc3f37e` (block 36,468,139) → Released |

### D.3 — Live-proof invoices (left Open for judges)

| Instance | Invoice | Amount | Create tx | Endpoint behavior |
|---|---|---|---|---|
| mock | `0x6adbf0d2831caed59e3a3cdb5d3f6ad5fe27c00e38b05ac912074dea62015eeb` | 0.25 MockUSDC | `0x59d4129b13450a13bfccd0e35e97195356078282806fe07e22d743b4e84c1f57` (36,468,121) | **Settled on the production deployment 1 Dec 2026** (see §D.4) → Released; replaced by the fresh invoice below |
| mock | `0x69bbb3eb600e9ab1d61a1be9717b8229282915ff258f2ad40b36bd67b4607a97` | 0.25 MockUSDC | `0xe18f385eb9b77a78b385c464629d4d8c23d32856bf7f02e226ad8078f03fd3c3` (36,471,919) | 402 with MockUSDC requirements on production (verified 1 Dec 2026); settles end-to-end (D.1/D.2/D.4 path); open until 8 Dec 2026 |
| primary | `0x72e9ae82e46d975061c8c6c44a524582a623a5f4d2900ce9ba727c2508c2037c` | 0.50 USDC | `0x30f687af3b7ff0088c1b1552d486e4480870e9e574b8b05168b37f3d9cf25fe4` (36,468,123) | **Settled on the production deployment 1 Dec 2026** (see §D.5) → Released; replaced by the fresh invoice below |
| primary | `0xb9e214f34a74766fcbe2c0d132d3c572b3d4cc825392de46d85c45197257d71d` | 0.50 USDC | `0x3a0181165620eaba033534fd85f343af0f6815e43cab30632a0e019166a7595e` (36,474,812) | 402 with official-USDC requirements on production (verified 1 Dec 2026); settles end-to-end (§D.5 path); open until 8 Dec 2026 |

Honest limits: the production deployment's relayer is configured
(`RELAYER_PRIVATE_KEY`, set 1 Dec 2026) and production settlement is live-proven
on the mock instance (§D.4) **and on the primary instance with official
testnet USDC (§D.5)**; §D.1/§D.2 were produced against the identical build running locally.
The bridged instance's token has no EIP-3009 — the endpoint reports that in the
402 body (`extra.eip3009: false`) and refuses settlement. No HSP live payment
is claimed anywhere in this section.

### D.4 — Production settlement (live deployment, 1 Dec 2026)

After `RELAYER_PRIVATE_KEY` was configured on the Vercel production deployment
(redeploy Ready, commit `d0dd1ed`), the D.3 mock live-proof invoice
`0x6adbf0d2831caed59e3a3cdb5d3f6ad5fe27c00e38b05ac912074dea62015eeb`
(0.25 MockUSDC, payer = buyer `0x59b684FfF7cd66073cC83685C91Fe2C767329901`) was
paid through the **production** endpoint `https://aevumpay-hsk.vercel.app`
(`web/scripts/x402-pay.mjs` against production). Pre-state (cast): `statusOf` = 0
(Open), `authorizationState(buyer, nonce)` = false, buyer 993,150,000,
escrow 3,100,000.

| Step | Tx | Block | Verified |
|---|---|---|---|
| GET (no header) on production | — | — | HTTP 402, `maxAmountRequired` 250000, asset MockUSDC, nonce `0x6772629f…` |
| GET + X-PAYMENT → settlement (`payWithAuthorization`, sent by relayer `0x8080274E…`) | `0x4f147a53c8fc79ba78d3c94eccc4c95181ff1fb8f6f44f66032e66ae2e4b97b0` | 36,471,890 | HTTP 200 + `X-PAYMENT-RESPONSE`; receipt status 1 (success), gasUsed 118,490; logs: InvoicePaid + AuthorizationUsed + Transfer buyer→escrow 250,000; `statusOf` = 1 (Paid); buyer 992,900,000 (−250,000), escrow 3,350,000 (+250,000) — cast-verified; `authorizationState(buyer, nonce)` = true |
| confirmDelivery (by buyer) | `0x34b6635791a88713d874ff8b82cab71245c064ad352043dd8fff711142058c6f` | 36,471,916 | receipt status 1 (success), gasUsed 59,057; `statusOf` = 3 (Released); creator (deployer) 1,004,050,000 → 1,004,300,000 (+250,000), escrow 3,350,000 → 3,100,000 |
| GET settled invoice on production | — | — | HTTP 200 paid-state body (`status` 3, `statusLabel` "Released", `paid` true) |
| Fresh judges' invoice created (0.25 MockUSDC, due 8 Dec 2026 22:00 WIB) | `0xe18f385eb9b77a78b385c464629d4d8c23d32856bf7f02e226ad8078f03fd3c3` | 36,471,919 | receipt status 1 (success); invoice `0x69bbb3eb600e9ab1d61a1be9717b8229282915ff258f2ad40b36bd67b4607a97`, `statusOf` = 0 (Open); production endpoint returns HTTP 402 with correct requirements (250000, MockUSDC, nonce `0xc120fa1d…`) |
| Primary invoice re-check (read-only) | — | — | HTTP 402 with official-USDC requirements (500000, asset `0x8FE3…53c6`, `eip3009` true); no settlement attempted on primary (superseded by §D.5) |

### D.5 — Production settlement on PRIMARY (official USDC, 1 Dec 2026 ~21:4x WIB)

After HashKey's 100 USDC arrived (§B intro) and the primary flow suite ran
(§B.12), the §D.3 primary live-proof invoice
`0x72e9ae82e46d975061c8c6c44a524582a623a5f4d2900ce9ba727c2508c2037c`
(0.50 official USDC, payer = buyer `0x59b684FfF7cd66073cC83685C91Fe2C767329901`)
was paid through the **production** endpoint
`https://aevumpay-hsk.vercel.app/api/x402/invoice/…?instance=primary`
(`web/scripts/x402-pay.mjs` against production; finish steps by
`web/scripts/x402-primary-finish.mjs`). Pre-state (cast): `statusOf` = 0
(Open), `authorizationState(buyer, nonce 0x4a236b52…)` = false, buyer
2,550,000, escrow 1,100,000 (the §B.12 B.7 escrow + bond).

| Step | Tx | Block | Verified |
|---|---|---|---|
| GET (no header) on production | — | — | HTTP 402, `maxAmountRequired` 500000, asset official USDC `0x8FE3…53c6`, payTo primary `0x5baa…A698`, nonce `0x4a236b52…` (= on-chain `authorizationNonce`), `eip3009` true, domain ("USD Coin","2",133) |
| GET + X-PAYMENT → settlement (`payWithAuthorization`, sent by relayer `0x8080274E…`) | `0x85fae06defb08bf29d9cadf54792ec15d5bdac8061173c9005748ec2ba9624f3` | 36,474,795 | HTTP 200 + `X-PAYMENT-RESPONSE`; receipt status 1 (success), gasUsed 138,654; logs: InvoicePaid + AuthorizationUsed + Transfer buyer→escrow 500,000; `statusOf` = 1 (Paid); buyer 2,050,000 (−500,000), escrow 1,600,000 (+500,000), `escrowTotal` 1,500,000 — cast-verified; `authorizationState(buyer, nonce)` = true |
| confirmDelivery (by buyer) | `0x3f73221f74b4c0e6bbc2e0246650fb8fe80cc6ef5f28ea0f791969217a82d728` | 36,474,810 | receipt status 1 (success), gasUsed 69,682; `statusOf` = 3 (Released); creator (deployer) +500,000, escrow −500,000 |
| GET settled invoice on production | — | — | HTTP 200 paid-state body (`status` 3, `statusLabel` "Released", `paid` true) |
| Fresh judges' invoice created (0.50 USDC, due 8 Dec 2026 22:00 WIB) | `0x3a0181165620eaba033534fd85f343af0f6815e43cab30632a0e019166a7595e` | 36,474,812 | receipt status 1 (success); invoice `0xb9e214f34a74766fcbe2c0d132d3c572b3d4cc825392de46d85c45197257d71d`, `statusOf` = 0 (Open); production endpoint returns HTTP 402 with correct requirements (500000, official USDC, payTo primary, nonce `0xe4171790…`, `eip3009` true) |

Final primary balances (cast): deployer 96,550,000, buyer 2,050,000, judge
300,000, primary contract 1,100,000 (B.7 escrow + bond) — sums to exactly
the 100,000,000 received from HashKey. Total official USDC spent across
§B.12 + §D.5: 5.50 funded to flow wallets (5.00 buyer + 0.50 judge); of
that, 1.10 remains locked as B.7 escrow + bond until `executeRuling`
(after 3 Dec 21:41:30 WIB; executed 3 Dec 21:53:54 WIB — see §B.12), the
rest returned to the deployer through
releases/refunds or remains with the flow wallets (buyer 2.05, judge 0.30).
The primary instance now settles x402 payments in official testnet USDC
through the identical code path proven on mock in §D.4 — no longer
"activates once funded", but live-proven.

---

## §E — Agent-commerce layer: pay-per-call x402, risk screening, reputation, console (1 Dec 2026)

Web-layer features built on the unchanged contracts (no contract changes in
this section). Everything below ran against the **primary** instance
`0x5baa7c0495692c3b44b0376Bc788C27be029A698` with official testnet USDC
`0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6`, through the same x402 code path
proven in §D. Local proofs ran against the production build served locally
(`web/scripts/run-local-server.mjs`, relayer key loaded from the existing key
file); production proofs follow in §E.6. Scripts:
`web/scripts/x402-call.mjs` (pay-per-call client) and
`web/scripts/gap-proofs.mjs` (risk + reputation proofs; full run log kept with
the build notes). Every transaction was simulated before broadcast. Total
official USDC moved by §E proofs: deployer 96,550,000 → 96,100,000 (0.45
funding throwaway proof wallets, all still accounted below); the B.7 escrow +
bond (1,100,000) is untouched and `solvencyOk()` remains true.

Wallets used (testnet throwaways, keys in mode-600 files outside the repo):
deployer/merchant `0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271`, flow buyer
`0x59b684FfF7cd66073cC83685C91Fe2C767329901`, flow judge
`0x9887fdcD0687ef1Db4e12D706D663B28218Ea9c9`, service merchant = x402 relayer
`0x8080274Ecf4B287C47b7928349799BD4C334b8D1`, fresh payer
`0x5473195D17341f52F7aC83d034E0eA430BFAd2ee`, "bad merchant"
`0xDa10dA913D33e3523F8E23e1B259cA44012339Bf`, demo-blocklisted payer
`0x22645C846Be438b60aBEa2e784aab1F58651f32c`.

### E.1 Pay-per-call x402 services

`GET /api/x402/call/<service>` sells per-call services over the §D x402 rail:
no payment → the server creates a primary invoice (service merchant = relayer
wallet, judge = flow judge) and answers HTTP 402; retry with `X-PAYMENT` →
risk screening (§E.2) → settlement into escrow → service result + settlement
receipt. Services: `chain-report` (50,000 = 0.05 USDC: block number/hash,
gas price, primary escrow/bond/balance + `solvencyOk`) and `address-report`
(100,000 = 0.10 USDC: USDC/HSK balances, reputation, payer-risk profile for
`?address=`). Paid invoices re-deliver the result idempotently after an
authorization-consumption proof check; disputed/refunded/cancelled invoices
answer 409/410. Catalog: `GET /api/x402/call`.

| Call | Invoice | Create tx (block) | Settlement tx (block) | Confirm tx (block) | Verified |
|---|---|---|---|---|---|
| chain-report, payer = flow buyer (risk: warn) | `0x4108d71cdefb03ce6dce60211a2092439d3533b2113ff96c89e617bcac092eeb` | `0x7e8c7076f2cdeca7d9403970b78431411fa8fe4a2db451316bc30a0631703f97` (36,475,454) | `0x13aaa8de34af098b2536a6f9c06415705fc63b135267b98712c84cbc01f1888b` (36,475,464, gasUsed 138,634) | `0x9147b46be7efa98dd64b6f6976315a4be8edb305a7d4045b1ce68cce82a6b3e9` (36,475,469) | 402 → 200 + `X-PAYMENT-RESPONSE`; result reported block 36,475,464, escrowTotal 1,050,000 (= B.7 1,000,000 + this call 50,000), solvencyOk true; `statusOf` 1 → 3 (Released) |
| address-report (on deployer), payer = fresh payer (risk: allow) | `0x88f6333b120c4e57a30d4793b022ebfcdd4ae3cf0390c8d291fcc45507bd64d7` | `0x2582445e3183b600283f94bfa4bf8a4efb2966c4c838b27b69601766bdef7b05` (36,475,577) | `0xb70a222312e0d1401b80b01ace719e5eb983b9c3b4cac0f9b8f94f34e3ee223e` (36,475,583, gasUsed 138,634) | `0x9c183b2a95f0ac70a02c8a9db59314e6c732eeeb48a403a22cbb9c350dca8d92` (36,475,587) | 402 → 200; result carried the deployer's reputation (overall 495/C at call time); `statusOf` 3 (Released) |

Unlike a plain x402 facilitator, settlement escrows instead of paying the
seller directly: the buyer confirms delivery (or disputes) before release —
pay-per-call with the §B dispute protection. The service merchant (relayer)
earns reputation from these releases (§E.3: merchant score 516/C after the
two calls).

### E.2 Counterparty risk screening + allowlist

Deterministic rules over contract-event history, scoped to the settling
instance (mock/bridged demo history never blocks primary payments), plus an
operator blocklist (`RISK_BLOCKLIST` env + one labelled demo entry,
`0x22645C846Be438b60aBEa2e784aab1F58651f32c`). Merchant BLOCK: blocklisted,
≥2 disputes lost, refund rate ≥50% over ≥4 settled. Merchant WARN: 1 dispute
lost, ≥1 dispute on record, ≥1 voluntary refund, pending adverse refund
ruling. Payer BLOCK: blocklisted, ≥2 disputes lost. Payer WARN: 1 dispute
lost, ≥1 dispute opened, pending adverse release ruling, no settled history
above 1.00 USDC, amount >5× largest settled (≥3 settled), revoked/expired
agent. Block → HTTP 403, **no transaction sent**; warn → settles with reasons
attached; allow → settles. Full machine-readable rulebook: `GET /api/risk`.
Enforced in both the x402 invoice route and the pay-per-call route; 402
responses carry a merchant-risk preview. If the chain index is unreadable,
evaluation degrades to blocklist-only and says so (`degraded: true`) —
settlement is never silently unscreened.

**Staging** (so history-based blocking could fire on real events): the bad
merchant lost two disputes end-to-end — create 0.10 → buyer `pay` → buyer
`openDispute` → judge `ruleDispute(release)` (0.10 bond staked) → buyer
`appeal` → Refunded, judge bond slashed. Invoice 1
`0x0701a28de590bcb229004b03b0833b6d24edcf81c5fc7704685bb63ee4eae276`
(create `0xe635319d…`, pay `0x72e0bbe7…`, dispute `0x7b3e89a0…`, rule
`0x20c3722f…`, appeal `0x88e9ff71…`); invoice 2
`0x8f336419388430e2b2dd3ae4c89e59117f6e39a9492b64f62ef9a6a7c9a22861`
(create `0xc2693217…`, pay `0xf89aa560…`, dispute `0x7ccc57cb…`, rule
`0x0f07a18b…`, appeal `0x36453aee…`). Both `statusOf` = 4 (Refunded); judge
balance 300,000 → 100,000 (two 0.10 bonds slashed 50/50 to the parties).

| Case | Request | Result | On-chain verification |
|---|---|---|---|
| BLOCK (blocklist) | Blocklisted payer (funded 0.10 USDC, tx `0x2877bafd…`) buys chain-report; invoice `0xe4952a4e7f03d4ebadc93622f9d4c0a74fa88b15c8cfa7e4055fa552c1c33ccf` created by server (tx `0xac46d915…`, block 36,475,590) | HTTP 403, reason "Payer is on the operator blocklist." | `statusOf` = 0 (Open); `authorizationState(payer, nonce)` = false (signed authorization never submitted); payer balance unchanged 100,000 |
| BLOCK (history) | Fresh payer pays bad-merchant invoice `0x87e2609c8241b0fa549a9c0792bc09536ea8b88587541475d9441d9755fbd20c` (0.25 USDC, create tx `0xaebe85e4…`, block 36,475,620) via `/api/x402/invoice/<id>?instance=primary` | HTTP 403, reasons "Merchant lost 2 disputes…", "Merchant has 2 dispute(s) on record." | `statusOf` = 0 (Open); `authorizationState` = false; no settlement tx exists |
| WARN | Flow buyer pays deployer invoice `0x5ab067b4edb44f6dee51a1f4a4fba805eafc1176c66f3c62f692d88db721d9cc` (0.25 USDC, create tx `0x2dc1c787…`, block 36,475,625) via x402 | HTTP 200 + risk `warn` (5 reasons: payer opened 4 disputes incl. staging, pending release ruling vs payer, merchant lost 1 dispute, 2 disputes on record, 1 voluntary refund); settlement tx `0xa67989bf…` (block 36,475,630) | `statusOf` 1 → confirm tx `0x2a2a08f4…` (block 36,475,633) → 3 (Released) |
| ALLOW | Fresh payer buys address-report (§E.1 call 2) | HTTP 200 + risk `allow`, no reasons | Settlement `0xb70a2223…` → Released |

### E.3 Settlement-backed reputation

Scores 0–1000 from a 500 baseline, computed only from contract events folded
by `web/src/lib/chainIndex.ts` (13 event types across all three instances;
headline = primary-scoped stats). Merchant: +8/release (cap 240), +1 per 1.00
primary released volume (cap 100), success adjustment
`round((released/settled − 0.5) × 200)` when settled ≥3, −60/dispute lost,
−25/other dispute, −15/voluntary refund. Payer: +5/release-as-payer (cap
150), +1 per 1.00 paid volume (cap 50), −40/dispute lost, −15/dispute opened.
Agent: +10/payment (cap 200), +1 per 1.00 volume (cap 100), −60/dispute lost
on agent payments, revoked → capped at 200. Judge: +15/executed ruling (cap
150), +1 per 0.01 fees (cap 50), −50/bond slashed. Grades A ≥750, B ≥600,
C ≥450, D ≥300, E <300; no settled history = "New". Overall averages active
roles (merchant 50% / payer 30% / agent 20%; judge separate).

Cross-check at index block 36,475,634 (API vs direct contract reads):
bad merchant — score **380/D**, breakdown {base 500, disputesLost −120},
`disputesLost` 2, both staged invoices `statusOf` 4 on-chain. Deployer —
merchant **501/C** {releases +48 (6 released), primaryVolume +3, successRate
+50, disputesLost −60, otherDisputes −25, voluntaryRefunds −15}, overall
**505/C**. Flow buyer — payer **469/C** {releases +25, primaryVolume +4,
disputesOpened −60 (4 disputes incl. 2 staging)}. Service merchant (relayer)
— **516/C** from the two §E.1 releases. Endpoints:
`GET /api/reputation/<address>` (score + breakdown + primary/aggregate/
per-instance stats), `GET /api/reputation` (totals, leaderboards, recent
events, live solvency read: escrowTotal 1,000,000 + bondTotal 100,000 =
escrowBalance 1,100,000, solvencyOk true).

### E.4 Agent Commerce Console

`/console` renders the whole loop from the same live index: network totals +
solvency, the latest released primary invoice step-by-step with explorer tx
links, the pay-per-call catalog with recent settlements (the §E.1 calls), an
interactive risk checker (presets: deployer, flow buyer, bad merchant,
blocklisted payer — the §E.2 decisions reproduce in the UI), reputation
leaderboards (merchants/payers/agents/judges), and the recent event feed.
Every number is folded from contract events; nothing is hard-coded.

### E.5 MCP parity (get_risk / get_reputation)

The MCP server gained `get_risk` and `get_reputation` (9 tools total),
mirroring the web fold/rules/formulas in `mcp/src/reputationIndex.ts`
(ethers, 5,000-block chunks). Live smoke (`mcp/test/smoke.mjs`, 24/24 PASS):
bad merchant `disputesLost` 2 and merchant score **380** (identical to web);
blocklisted payer → `block`; bad merchant → `block`; buyer → deployer →
`warn`. Read-only tools; no private key required.

### E.6 Production verification (Vercel, commit 097e085)

Pushed to `github.com/Ibnu3456787/aevumpay-hsk` (commit
`097e08504dd3c778505ca38e552509a409cb344a`); Vercel redeployed and serves
`/console`, `/api/x402/call`, `/api/risk`, `/api/reputation` (all HTTP 200).
Production proofs (`web/scripts/prod-proofs.mjs`, run twice, both PASS):

| Check | Result |
|---|---|
| Pay-per-call on production (buyer → chain-report) | Invoice `0x6ad38362342be083184fa9cbeaab13f80b31077528cba2b2c690738acaaa218a` (create tx `0xdc5f6f70…`); settlement tx `0x9ae142723acde3dc19b6e9205c34caa0ea2545c07404ed89c9bb61748c24c7c4` (block 36,476,132) with risk `warn` attached; result reported block 36,476,132 + solvencyOk true; confirmDelivery tx `0x661a61c5…` (block 36,476,135) → `statusOf` 3 (Released) |
| Block on production (blocklisted payer → chain-report) | Invoice `0x47efc2ede67be63558c313ab922b34aa25c8226d6c1a18aaca9cbfae9c8dbacb` (create tx `0x239dc561…`); HTTP 403 "Payer is on the operator blocklist."; `statusOf` 0 (Open), `authorizationState` false — no settlement tx sent |
| Reputation on production | Bad merchant 380/D (breakdown base 500, disputesLost −120); deployer overall 505/C; solvency escrowTotal 1,000,000 + bondTotal 100,000 = escrowBalance 1,100,000, solvencyOk true; index block 36,476,140; totals 51 invoices / 23 released / 17,300,000 settled volume across instances |

### E.7 Evidence bundles + independent verification

`GET /api/evidence/<invoiceId>?instance=primary|mock|bridged` exports a
self-contained JSON audit bundle: invoice fields, the full event timeline
with block timestamps, a solvency snapshot (`escrowTotal`, `bondTotal`,
token `balanceOf(contract)`, `solvencyOk`, `statusOf` at export), creator /
payer reputation and risk snapshots, `cast` verification commands, and a
SHA-256 checksum over the bundle's canonical JSON (sorted keys, checksum
excluded). Verification re-reads the chain independently — `/verify` page
(browser) and `web/scripts/verify-bundle.mjs` (CLI) run identical checks:
checksum, creator/amount/judge/memo/payer vs `invoiceOf`, status vs
`statusOf`, snapshot internal consistency, live solvency invariant, and a
successful receipt at the stated block for every timeline tx.

Proofs (local production build; production re-verified in §E.9):

| Bundle | Checks | Result |
|---|---|---|
| Warn-path invoice `0x5ab067b4…` (Released) | 12 | All PASS — checksum untampered; timeline InvoiceCreated (36,475,625) → Paid (36,475,630) → Released (36,475,633); solvency 1,000,000 + 100,000 = 1,100,000 |
| Bad-merchant staging invoice `0x0701a28d…` (Refunded via appeal) | 14 | All PASS — 5-event timeline incl. DisputeOpened (36,475,604), DisputeRuled (36,475,606), DisputeAppealed (36,475,608); statusOf 4 |
| Tampered bundle (amount edited 100000 → 999999) | — | Checksum FAIL + amount FAIL — tampering detected before/without trusting the file |

### E.8 Approval queue (owner approval above a soft limit)

x402 payments above the soft limit (`APPROVAL_SOFT_LIMIT_USDC`, default
2,000,000 raw = 2.00 USDC) are fully verified first (signature, binding,
replay, simulation — `verifyX402Payment`), then held: HTTP 202 with an
approval id, approver, expiry (10 min), and the EIP-191 message
`AevumPay approval <id> <invoiceId> <amountRaw>`. The approver is the agent's
owner when the payer is a registered agent (`agentOf` on the settling
instance), otherwise the payer. `POST /api/approvals/<id>/approve` with the
approver's signature settles; `/reject` settles nothing. Holds live in
server memory (same pattern as the relayer rate limits); the held
authorization is unsubmitted, so no funds move while pending. Proof script:
`web/scripts/approval-proofs.mjs`.

| Case | Flow | Verified |
|---|---|---|
| Agent payment held → owner approves → settled | demo-agent `0x718EA92E…` (owner = deployer, funded 3.00 USDC) pays deployer invoice `0x135a4cae…` (2.50 USDC, create tx `0x4e352670…`) via x402 | HTTP 202, `approverKind: agent-owner`, approver = deployer; invoice Open while held; wrong-signer (buyer) approval → HTTP 403; deployer signature → settlement tx `0x1d62219b9f549b1b1c4dc050fda8d582a3a1e86f5694adde9608430573271008` (block 36,476,525) → Paid; agent confirmDelivery tx `0x62b71cba…` (block 36,476,528) → Released |
| Held → rejected → no tx | Buyer pays deployer invoice `0x6831d045…` (2.50 USDC, create tx `0x8a72692f…`) via x402 | HTTP 202, `approverKind: payer`; buyer rejects → HTTP 200; `statusOf` 0 (Open); `authorizationState(buyer, nonce)` false; buyer balance unchanged 3,250,000 |

Balances after §E.8: deployer 94,100,000, buyer 3,250,000, agent 500,000
(deployer funded agent 3.00 + buyer 1.50 for the proofs; the approved 2.50
released back to the deployer). Regression: the §D mock x402 e2e still
passes end-to-end after the verify/settle refactor (bad-signature 402
unchanged).

### E.9 Production verification of §E.7–§E.8 (commit c18eab1)

Pushed (commit `c18eab1175d0bfeca8c3ec2153cf50bfbeaa88f9`); Vercel serves
`/verify`, `/api/approvals`, `/api/evidence/<id>` (HTTP 200).

| Check | Result |
|---|---|
| Bundle verify on production (invoice `0x135a4cae…`, the §E.8 approved agent payment) | All checks PASS against `https://aevumpay-hsk.vercel.app/api/evidence/…`: checksum, invoice fields, solvency 1,000,000 + 100,000 = 1,100,000, timeline InvoiceCreated (36,476,513) → Paid (36,476,525) → Released (36,476,528) |
| Approval queue on production — agent-owner path | Invoice `0x3dfd5febf01f81598e7339cd81d4db4ac36879d454675c35525481e4aee3939c` (create tx `0x20be2b12…`); agent payment 2.50 USDC → HTTP 202 held (approver = deployer, agent-owner); wrong signer → 403; owner approval → settlement tx `0x7808e36674d1acd64bbd7a725af789bd419b6b8451d317a7bf16ed543d0c396e` (block 36,476,792) → confirm tx `0x10c7453b…` (block 36,476,795) → Released |
| Approval queue on production — reject path | Invoice `0x10303ce22bb1b1486c75de61cc8d7e956ebba19ca26103d0b161d8fafb4411c7` (create tx `0xe4c0d0f4…`); buyer payment → 202 held → rejected; `statusOf` 0, `authorizationState` false, buyer balance unchanged 3,250,000 |

Final primary balances after §E: deployer 93,600,000, buyer 3,250,000,
judge 100,000, agent 1,000,000, fresh payer 500,000, bad merchant 100,000,
blocked payer 100,000, service merchant (relayer) 250,000 (four pay-per-call
releases: 0.05 + 0.10 local, 0.05 + 0.05 production), contract 1,100,000
(B.7 escrow + bond, untouched; `solvencyOk()` true) — summing to exactly
the 100,000,000 received from HashKey. The fresh judges' invoices
(`0xb9e214f3…` primary, `0x69bbb3eb…` mock) remain Open and payable.

## §F — HSP readiness + first live QA payment (prepared 2 Dec 2026)

**Claim status: NO live HSP payment yet.** This section records what is
pre-built so the first QA payment can execute within ~1–2 hours of the
merchant-onboarding invite arriving, plus the evidence template to fill in
when it does. Nothing here claims an HSP payment that has not happened.

### F.1 What is pre-built (2 Dec 2026)

| Piece | Where | Verification |
|---|---|---|
| HSP adapter (canonical JSON, cart_hash, ES256K JWT, HMAC signing, Cart Mandate builder, QA client, webhook verify) | `web/src/lib/hsp.ts` | `web/scripts/hsp-tests.mjs` — 37/37 offline checks, incl. cart_hash + JWT parity with the `hsp/` package (itself cross-checked vs `openssl`) |
| Status endpoint | `GET /api/hsp` | Returns onboarding state + missing env names; `liveHspPaymentClaimed: false` |
| Order endpoint | `POST /api/hsp/orders` | 503 pending status until `HSP_APP_KEY`/`HSP_APP_SECRET`/`HSP_MERCHANT_PRIVATE_KEY_PEM` are set; then builds + signs the mandate and creates the QA order (amount capped, QA base URL enforced) |
| Payment poll endpoint | `GET /api/hsp/payments?payment_request_id=<id>` | 503 pending until configured; then returns the gateway payment record |
| Webhook receiver | `POST /api/hsp/webhook` (+ `GET` for latest events) | HMAC-verified, ±300s, idempotent per `request_id` |
| Execution script | `hsp/scripts/run-qa-payment.mjs` | `--dry-run` builds + signs a real mandate offline (verified 2 Dec); live mode creates the order and polls to `payment-safe`/`payment-finalized` |
| MCP parity | `get_hsp_status` tool (10th) | Smoke-covered; mirrors `GET /api/hsp` |

Settlement target for the first QA payment: **hashkey-testnet (chain 133),
official testnet USDC `0x8FE3…53c6`, EIP-3009** — the HSP QA rail settling
on HSK Chain itself (rival QA payments on record settle on Sepolia / Base
Sepolia). Payer wallet holds official testnet USDC from HashKey (1 Dec).

Known egress caveat: `merchant-qa.hashkeymerchant.com` is behind Cloudflare;
probes from datacenter IPs return 403 "Attention Required" (verified 2 Dec
from our VM; a rival build reports the same QA allowlist behavior). Order
creation therefore runs through the deployed web app (`/api/hsp/orders`) or
an ops-allowlisted egress IP — to be confirmed with HashKey ops alongside
the invite.

### F.2 First live QA payment — evidence template (fill in ONLY after it happens)

| Field | Value |
|---|---|
| Invite received (date/time WIB) | _pending_ |
| `app_key` created in console | _pending_ |
| cart_mandate_id | _pending_ |
| payment_request_id | _pending_ |
| payment_url | _pending_ |
| flow_id | _pending_ |
| Payer address | _pending_ |
| Amount (USDC) | _pending_ |
| Final status (`payment-safe` / `payment-finalized`) | _pending_ |
| tx_signature (settlement tx) | _pending_ |
| Explorer verification | _pending — verify on https://testnet-explorer.hskchain.net before claiming_ |
| Balance check (pay_to +amount, payer −amount−fees) | _pending_ |

Verification checklist before any public claim: (1) payment record status is
`payment-safe` or `payment-finalized` with a `tx_signature`; (2) the tx is
found on the HSK testnet explorer with status 1, token = official USDC
`0x8FE3…53c6`, `to_pay_address` = our payee; (3) payee balance increased by
the pay amount; (4) this table + Build 52760 updated with the real hashes.
