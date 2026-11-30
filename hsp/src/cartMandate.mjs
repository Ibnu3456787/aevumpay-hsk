// Cart Mandate builder for HSP (docs/en/cart-mandate.md), targeting
// hashkey-testnet (chain 133) + testnet USDC.
//
// Pipeline (per docs): build contents -> Canonical JSON -> SHA-256 ->
// cart_hash -> ES256K JWT claims -> merchant_authorization -> body.
//
// Amount validation (enforced here, same rules as the gateway — a violation
// returns HTTP 400 / code 10001):
//   1. sum(display_items[].amount.value) == details.total.amount.value
//   2. when a modifier total is present: modifier.total == details.total
//      + sum(additional_display_items), and > 0.
// All money values are decimal strings in USD ("10.00" == "10.0").

import { canonicalStringify } from "./canonicalJson.mjs";
import { signES256K, sha256Hex } from "./jwt.mjs";

export const HSK_TESTNET = {
  network: "hashkey-testnet",
  chainId: 133,
  usdc: "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6",
  usdt: "0x372325443233fEbaC1F6998aC750276468c83CC6",
};

export const X402_METHOD = "https://www.x402.org/";

/** Decimal-string addition with exact 2-dp rounding (money values). */
export function decAdd(a, b) {
  const toCents = (s) => {
    const [whole, frac = ""] = String(s).split(".");
    return BigInt(whole) * 100n + BigInt((frac + "00").slice(0, 2).padEnd(2, "0"));
  };
  const sum = toCents(a) + toCents(b);
  return (sum / 100n).toString() + "." + (sum % 100n).toString().padStart(2, "0");
}

export function decSum(values) {
  return values.reduce((acc, v) => decAdd(acc, v), "0.00");
}

/** Compare two decimal strings numerically ("10.0" == "10.00"). */
export function decEq(a, b) {
  return decAdd(a, "0.00") === decAdd(b, "0.00");
}

function validateAmounts(details) {
  const items = details.display_items ?? [];
  if (items.length > 0) {
    const sum = decSum(items.map((i) => i.amount.value));
    if (!decEq(sum, details.total.amount.value)) {
      throw new Error(
        `HSP cart: sum(display_items)=${sum} != total=${details.total.amount.value}`,
      );
    }
  }
  for (const mod of details.modifiers ?? []) {
    const add = mod.additional_display_items ?? [];
    if (add.length === 0) throw new Error("HSP cart: modifier additional_display_items must be non-empty");
    if (mod.total) {
      const expected = decAdd(details.total.amount.value, decSum(add.map((i) => i.amount.value)));
      if (!decEq(mod.total.amount.value, expected)) {
        throw new Error(
          `HSP cart: modifier total=${mod.total.amount.value} != details.total + additional=${expected}`,
        );
      }
      if (decEq(mod.total.amount.value, "0.00")) {
        throw new Error("HSP cart: modifier total must be > 0");
      }
    }
  }
}

/**
 * Build an HSP Cart Mandate for one AevumPay HSK invoice.
 *
 * `opts`:
 *   - orderId (string, required): cart_mandate_id, e.g. "APHSK-<invoiceId short>"
 *   - payTo (address, required): payee (the invoice creator)
 *   - items: [{ label, value }] — line items in USD decimal strings
 *   - total (string, required): merchandise total, must equal sum(items)
 *   - merchantName (string, required): e.g. "ModtDoctor Team"
 *   - privateKeyPem (string, required): merchant ES256K key (never log it)
 *   - expiryHours (default 2): cart_expiry window
 *   - redirectUrl (optional)
 *   - serviceFee (optional decimal string): added as a modifier (x402, index 0)
 *   - now (optional, for tests): { iat: seconds, jti: string }
 *
 * Returns { body, cartHash, jwt, contents } where `body` is the exact
 * POST /merchant/orders payload: { cart_mandate: { contents, merchant_authorization }, redirect_url? }.
 */
export function buildCartMandate(opts) {
  const {
    orderId,
    payTo,
    items,
    total,
    merchantName,
    privateKeyPem,
    expiryHours = 2,
    redirectUrl,
    serviceFee,
    now,
  } = opts;
  if (!orderId) throw new Error("HSP cart: orderId is required");
  if (!/^0x[0-9a-fA-F]{40}$/.test(payTo ?? "")) throw new Error("HSP cart: payTo must be an address");
  if (!merchantName) throw new Error("HSP cart: merchantName is required");
  if (!privateKeyPem) throw new Error("HSP cart: privateKeyPem is required");
  if (!items || items.length === 0) throw new Error("HSP cart: at least one line item is required");

  const displayItems = items.map((it) => ({
    label: it.label,
    amount: { currency: "USD", value: String(it.value) },
  }));
  const details = {
    id: `PAY-REQ-${orderId}`,
    display_items: displayItems,
    total: { label: "Total", amount: { currency: "USD", value: String(total) } },
  };
  if (serviceFee !== undefined) {
    const due = decAdd(total, serviceFee);
    details.modifiers = [
      {
        supported_methods: X402_METHOD,
        data: { method_data_indexes: [0] },
        additional_display_items: [
          { label: "Service fee", amount: { currency: "USD", value: String(serviceFee) } },
        ],
        total: { label: "Amount due", amount: { currency: "USD", value: due } },
      },
    ];
  }
  validateAmounts(details);

  const iat = now?.iat ?? Math.floor(Date.now() / 1000);
  const expiry = new Date((iat + expiryHours * 3600) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const contents = {
    id: orderId,
    user_cart_confirmation_required: true,
    payment_request: {
      method_data: [
        {
          supported_methods: X402_METHOD,
          data: {
            x402Version: 2,
            network: HSK_TESTNET.network,
            chain_id: HSK_TESTNET.chainId,
            contract_address: HSK_TESTNET.usdc,
            pay_to: payTo,
            coin: "USDC",
          },
        },
      ],
      details,
    },
    cart_expiry: expiry,
    merchant_name: merchantName,
  };

  const cartHash = sha256Hex(canonicalStringify(contents));
  const jwt = signES256K(
    {
      iss: merchantName,
      sub: merchantName,
      aud: "HashkeyMerchant",
      iat,
      exp: iat + 3600,
      jti: now?.jti ?? `JWT-${iat}-${Math.random().toString(36).slice(2, 10)}`,
      cart_hash: cartHash,
    },
    privateKeyPem,
  );

  const body = { cart_mandate: { contents, merchant_authorization: jwt } };
  if (redirectUrl) body.redirect_url = redirectUrl;
  return { body, cartHash, jwt, contents };
}
