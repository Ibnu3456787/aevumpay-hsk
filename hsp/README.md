# HSP integration — AevumPay HSK

HashKey Smart Payment (HSP) integration: Cart Mandate builder (ES256K JWT),
HMAC-SHA256 QA API client, webhook verification. Pure Node.js, zero
dependencies. Docs mirrored from the official HSP docs repo
(`hashkey-merchant/hashkey-merchant.github.io`, branch `page`) in `docs/`.

## Status

- **Code-complete and offline-tested: 16/16 checks pass** (`npm test`).
  Crypto cross-checked against the system `openssl` CLI (canonical-JSON
  hash, ES256K JWT verify via R||S→DER, HMAC signature).
- **LIVE HSP: UNTESTED.** No `app_key` / `app_secret` yet — registration
  details + public key were emailed to HashKey ops 30 Nov 2026 (org invite
  requested); Frances (HashKey) sent the 100 testnet USDC 1 Dec, HSP QA
  invite reply pending as of 2 Dec. `HSPClient` throws
  `HspNotConfiguredError` until credentials exist.
  **Never claim a live HSP checkout/payment unless a real QA payment
  actually happened through this client.**
- **Execution script:** `scripts/run-qa-payment.mjs` — `--dry-run` builds +
  signs a mandate offline (verified 2 Dec); live mode creates the order and
  polls to `payment-safe`/`payment-finalized`. Web adapter + `/api/hsp`
  routes live in `web/` (evidence §F).

## Modules (`src/`)

| File | Purpose |
|---|---|
| `canonicalJson.mjs` | RFC 8785 canonical JSON (sorted keys, compact) — used for `cart_hash` and HMAC `bodyHash` |
| `jwt.mjs` | ES256K (secp256k1 + SHA-256) JWT sign/verify; merchant keypair generation |
| `cartMandate.mjs` | `buildCartMandate()` — builds a full `POST /merchant/orders` body for hashkey-testnet (chain 133, USDC `0x8FE3…`), with gateway amount validation enforced locally (item sum == total; modifier total == total + additional) |
| `hmac.mjs` | HMAC-SHA256 request signing (`METHOD\nPATH\nQUERY\nbodyHash\ntimestamp\nnonce`) + `X-App-Key`/`X-Signature`/`X-Timestamp`/`X-Nonce` headers |
| `client.mjs` | `HSPClient` — `createOrder`, `createReusableOrder`, `queryPayments`, `queryReusablePayments` (QA base `https://merchant-qa.hashkeymerchant.com/api/v1`) |
| `webhook.mjs` | Webhook signature verification (`t=…,v1=…`, ±300s, constant-time compare) |

## Keys

- `keys/merchant_private_key.pem` — mode 600, **never commit, never share**. Signs Cart Mandate JWTs.
- `keys/merchant_public_key.pem` — public, submitted with the onboarding request.
- `.gitignore` excludes `keys/` (except the public key, which is also kept in the onboarding draft).

## Usage

```js
import { buildCartMandate } from "./src/cartMandate.mjs";
import { HSPClient } from "./src/client.mjs";
import { readFileSync } from "node:fs";

const privateKeyPem = readFileSync("./keys/merchant_private_key.pem", "utf8");
const { body } = buildCartMandate({
  orderId: "APHSK-1",
  payTo: "0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271",
  items: [{ label: "Invoice #1", value: "10.00" }],
  total: "10.00",
  merchantName: "ModtDoctor Team",
  privateKeyPem,
  serviceFee: "0.10", // optional modifier
});

const client = new HSPClient(); // reads HSP_APP_KEY / HSP_APP_SECRET from env
const order = await client.createOrder(body); // { payment_request_id, payment_url, multi_pay }
```

## Tests

```bash
npm test   # node test/run-tests.mjs — 16 checks, offline, no credentials
```
