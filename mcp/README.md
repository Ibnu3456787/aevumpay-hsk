# AevumPayHSK — MCP server

MCP server for **AevumPayHSK** — stablecoin (testnet USDC) invoice payments for
humans and AI agents on **HSK Chain testnet (chain 133)**.
HSK Chain Horizon Hackathon · Seoul, Track 2. Built by ModtDoctor Team.

- **Contract:** `0x5baa7c0495692c3b44b0376Bc788C27be029A698`
  (deployed + source-verified;
  [explorer](https://testnet-explorer.hskchain.net/address/0x5baa7c0495692c3b44b0376Bc788C27be029A698))
- **Deploy tx:** `0x655d4520baa8cda52d7c76f8ae342c33a378330d423061e63437c0427233daf7`
  (block 36,432,493, status success)
- **RPC:** `https://testnet.hsk.xyz` (chain 133, gas ~1 gwei)
- **USDC (testnet):** `0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6` (6 decimals, EIP-3009)
- **ABI:** copied from `../contracts/out/AevumPayHSK.sol/AevumPayHSK.json`
  into `src/abi.ts` (same artifact as the deployed contract)

How it works (contract): a human creates an invoice (amount in USDC, memo, due
date, fixed judge). A buyer pays the **exact** amount via `pay()` (approve +
call) — funds are **escrowed** in the contract, not sent to the creator — until
release / refund / dispute resolution. An owner registers an AI agent with a
spend limit + expiry; the agent pays on the owner's behalf (`payAsAgent`),
bounded by the on-chain limit. Either party can dispute a paid invoice
(`openDispute`); the fixed judge rules and stakes a bond.

> **Testnet only. No mainnet, no real money.**

## Install

```bash
cd mcp
npm install
npm run build
```

Requires Node.js ≥ 20.

## Run

```bash
# Reads only (no key needed):
npm start

# With writes enabled (read the key from the deployer key file, never paste it
# into chat or commit it):
PRIVATE_KEY=$(python3 -c "import json;print(json.load(open('../keys/deployer.json'))['data'][0]['private_key'])") \
  npm start
```

## Environment variables

| Variable | Required | Default |
|---|---|---|
| `HSK_RPC_URL` | No | `https://testnet.hsk.xyz` |
| `CONTRACT_ADDRESS` | No | `0x5baa7c0495692c3b44b0376Bc788C27be029A698` |
| `USDC_ADDRESS` | No | `0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6` |
| `PRIVATE_KEY` | Only for write tools | — (unset = reads only) |

Read tools (`get_invoice`, `list_invoices`, `get_reputation`, `get_risk`) work with no key. Write tools fail
with a clear `PRIVATE_KEY is not set` error when it is missing — no transaction
is ever attempted without it. The server also refuses to transact if the RPC
reports a chain other than 133.

## Claude Desktop config

```json
{
  "mcpServers": {
    "aevumpay-hsk": {
      "command": "node",
      "args": ["/absolute/path/to/aevumpay-hsk/mcp/dist/index.js"],
      "env": {
        "HSK_RPC_URL": "https://testnet.hsk.xyz",
        "CONTRACT_ADDRESS": "0x5baa7c0495692c3b44b0376Bc788C27be029A698",
        "PRIVATE_KEY": "<your testnet private key — only if you want write tools>"
      }
    }
  }
}
```

## Tools (9)

All amounts are **USDC decimal strings** (e.g. `"10.00"`, max 6 decimal places),
converted to 6-decimal raw units with exact `BigInt` math — never floats.
Outputs return both `amountRaw` and human-readable `amountUsdc`.
Addresses must be `0x` + 40 hex chars; `invoiceId` must be `0x` + 64 hex chars.
Due dates / expiries accept unix seconds (number or numeric string) or an
ISO 8601 string; `0` / omitted = no expiry (create_invoice only).

| Tool | What it does | Key needed |
|---|---|---|
| `create_invoice` | `createInvoice(amount, memo, dueAt, judge)` — creator = signer; judge cannot be the creator. Returns `invoiceId` (bytes32, parsed from the `InvoiceCreated` event) + tx hash. Gas-only, no USDC moves. | Yes |
| `pay_invoice` | Pays the exact invoice amount: approves USDC first if allowance is insufficient, then `pay()`. `amount` optional, defaults to the invoice amount (anything else reverts on-chain with `AmountMismatch`). Returns approve tx hash (null if not needed) + pay tx hash. Funds go into escrow. | Yes + USDC |
| `pay_as_agent` | `payAsAgent(invoiceId, agentAddress)` — the `PRIVATE_KEY` wallet **must be the agent address itself** (contract requires `msg.sender == agentAddress`); USDC is pulled from the owner's wallet via `transferFrom`, bounded by the agent's spend limit / expiry / revoke checks. | Yes (agent key) + owner USDC + owner approval |
| `get_invoice` | `invoiceOf` + `statusOf`. Full invoice JSON: amount (USDC + raw), creator, payer, agent, judge, status (+ name), due/paid/release dates (unix + ISO), judge bond, ruling, memo, dispute reason. Errors cleanly with `Invoice not found` for unknown ids. | No |
| `list_invoices` | `limit` (default 20, max 100). The contract has **no on-chain enumeration**, so this scans `InvoiceCreated` events via `eth_getLogs` from the deployment block **36,432,493** to latest in 5,000-block chunks, then enriches each id with `invoiceOf` + `statusOf`. Newest first. | No |
| `register_agent` | `registerAgent(name, agentAddress, spendLimit, expiry)` — owner = signer; name unique among active agents; expiry must be in the future. Gas-only, no USDC moves. | Yes |
| `dispute_invoice` | `openDispute(invoiceId, reason)` — only the payer or creator, only while the invoice is `Paid` (both checked up front, with a clear error otherwise). | Yes (payer/creator key) |
| `get_reputation` | Settlement-backed reputation for an address: 0–1000 scores per role (merchant/payer/agent/judge) folded only from contract events (releases, dispute outcomes, settled volume, rulings, slashed bonds), primary-instance headline + per-instance/aggregate stats. Mirrors the web `GET /api/reputation/<address>` exactly. | No |
| `get_risk` | Pre-settlement counterparty screening for a prospective payment (`payer`, `merchant`, `amount`, optional `instance`): deterministic allow/warn/block from on-chain history + operator blocklist, scoped to the settling instance. Block = the web x402 rail refuses with HTTP 403 and sends no transaction. Mirrors `GET /api/risk`. | No |

## Tests

```bash
npm test   # builds (tsc, strict) then runs test/smoke.mjs over stdio
```

The smoke test spawns the server with **no** `PRIVATE_KEY`, lists the tools,
calls `list_invoices`, `get_invoice`, `get_reputation`, and `get_risk` against
the **live** HSK testnet (asserting the bad-merchant score 380 and the
block/warn risk decisions from evidence §E.2–E.3), and
checks input validation rejects a bad invoice id and a 7-decimal amount
before any transaction is attempted. Write tools are deliberately not called
by the smoke test (see blocker below).

## Live test status

Measured 30 Nov 2026 (evening WIB) against `https://testnet.hsk.xyz`:

| Check | Result |
|---|---|
| `npm run build` (`tsc`, strict) | ✅ Pass, no errors |
| `npm test` (smoke, stdio MCP) | ✅ All checks passed (see below) |
| Chain / latest block | chain 133 (`0x85`); latest block **36,432,880** at smoke time |
| Contract `token()` | ✅ `0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6` (testnet USDC) |
| Deploy receipt | block 36,432,493, status `0x1`, contract address matches |
| Deployer HSK balance (`0x376ec49B…76271`) | **0.09701079878484382 HSK** (enough for gas) |
| Deployer testnet USDC balance | **0 USDC** at 30 Nov measurement — funded with 100 USDC by HashKey on 1 Dec 2026 (see below) |
| Contract USDC balance (escrow) | 0 USDC |
| `list_invoices` (live) | ✅ Re-checked 30 Nov ~23:40 WIB after 2 demo invoices were created: `{ total: 2, returned: 2, fromBlock: 36432493, toBlock: 36433165, invoices: [...] }` — invoiceIds `0x2a9e0a07…e5d17` (block 36,433,035) and `0x0138e03e…f092b` (block 36,433,042) |
| `get_invoice` `0x00…00` (live) | ✅ Clean error: `Invoice not found: 0x0000…0000 (no invoice with that id exists on-chain)` |
| `get_invoice("not-a-hash")` | ✅ Validation error before any RPC call |
| `create_invoice` amount `"10.1234567"` | ✅ Validation error (max 6 decimals), no tx sent |
| Write tools without `PRIVATE_KEY` | ✅ Clean error: `PRIVATE_KEY is not set — write tools need it…` (verified separately for `create_invoice` and `pay_invoice`; no tx sent) |

### ✅ Live-tested: `get_invoice`, `list_invoices`, `get_reputation`, `get_risk` (read tools)

Re-measured 1 Dec 2026 after HashKey funded the deployer with 100 testnet
USDC (evidence §B intro): `npm test` passes 24/24, including
`get_reputation` (bad merchant `disputesLost` 2, score 380) and `get_risk`
(blocklisted payer → block, bad merchant → block, buyer → deployer → warn),
matching the web API exactly (§E.5).

### ⛔ MCP write tools not yet exercised live: `pay_invoice`, `pay_as_agent`, `dispute_invoice`, `create_invoice`, `register_agent`

The USDC blocker above is gone (deployer funded 1 Dec), and the underlying
contract write paths are live-proven through the Foundry flow suites (§B.12)
and the x402 rails (§D, §E) — but the MCP write tools themselves have not
been run against testnet yet, so they stay listed as untested here rather
than claimed. **No transaction hash, balance, or test result in this README
is invented — every value above was measured.**

## Security notes

- Never commit a private key, seed phrase, or `.env` file — `.gitignore`
  blocks `dist/`, `node_modules/`, `.env*`, `*.key`, `*.pem`, `keys/` and
  `deployer.json`. The key file lives outside this repo
  (`../../keys/deployer.json`, mode 600) and is only read inside commands.
- The server checks the connected chain id is 133 before any write, validates
  all addresses / ids / amounts before signing, and `pay_invoice` verifies
  the USDC balance and allowance before sending anything.
- Amounts are parsed as exact decimal strings (`BigInt`); floats are never used.
