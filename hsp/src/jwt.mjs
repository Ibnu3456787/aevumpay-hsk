// ES256K JWT (ECDSA secp256k1 + SHA-256) — the `merchant_authorization`
// field of the HSP Cart Mandate. Header is always {"alg":"ES256K","typ":"JWT"}.
// The JWT signature is the raw 64-byte R||S (IEEE P1363) encoding, base64url.
// Node's crypto.sign with dsaEncoding 'ieee-p1363' produces exactly that;
// crypto.verify with the same encoding checks it.

import { createSign, createVerify, generateKeyPairSync, createHash } from "node:crypto";

function base64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

function base64urlDecode(str) {
  return Buffer.from(str, "base64url");
}

/**
 * Generate a merchant secp256k1 keypair (same as `openssl ecparam -name
 * secp256k1 -genkey`). Returns { privateKeyPem, publicKeyPem }.
 * The private key MUST be stored mode 600 and never committed.
 */
export function generateMerchantKeypair() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "secp256k1" });
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
  };
}

/**
 * Sign ES256K JWT claims. `claims` is a plain object (iss, sub, aud, iat,
 * exp, jti, cart_hash). Returns the compact JWT string.
 */
export function signES256K(claims, privateKeyPem) {
  const header = { alg: "ES256K", typ: "JWT" };
  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(claims));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const sig = createSign("SHA256")
    .update(signingInput)
    .sign({ key: privateKeyPem, dsaEncoding: "ieee-p1363" });
  return `${signingInput}.${base64url(sig)}`;
}

/**
 * Verify an ES256K JWT against a public key PEM. Returns { valid, header,
 * claims } — `valid` is false on any parse/signature failure (never throws).
 */
export function verifyES256K(token, publicKeyPem) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return { valid: false, header: null, claims: null };
    const [h, p, s] = parts;
    const header = JSON.parse(base64urlDecode(h).toString("utf8"));
    const claims = JSON.parse(base64urlDecode(p).toString("utf8"));
    if (header.alg !== "ES256K") return { valid: false, header, claims };
    const ok = createVerify("SHA256")
      .update(`${h}.${p}`)
      .verify({ key: publicKeyPem, dsaEncoding: "ieee-p1363" }, base64urlDecode(s));
    return { valid: ok, header, claims };
  } catch {
    return { valid: false, header: null, claims: null };
  }
}

/** SHA-256 hex of a UTF-8 string. */
export function sha256Hex(str) {
  return createHash("sha256").update(str, "utf8").digest("hex");
}
