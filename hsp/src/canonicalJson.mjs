// Canonical JSON per RFC 8785 (as used by the HSP docs for `cart_hash` and
// the HMAC `bodyHash`): sort object keys recursively (lexicographic, by UTF-16
// code unit — the same order as the docs' JavaScript `Object.keys().sort()`),
// compact serialization (no whitespace).
//
// LIMITATION (documented): true RFC 8785 (JCS) also normalizes numbers via
// ES6 Number::toString and escapes strings per its rules. Our payloads use
// only strings, integers, and booleans, and all money values are decimal
// strings — for those, `JSON.stringify` of the key-sorted structure is
// byte-identical to JCS. Do not pass floats with fractional exponents here.

export function sortKeys(val) {
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(sortKeys);
  const sorted = {};
  for (const key of Object.keys(val).sort()) {
    sorted[key] = sortKeys(val[key]);
  }
  return sorted;
}

/** Compact canonical JSON string of a value. */
export function canonicalStringify(val) {
  return JSON.stringify(sortKeys(val));
}
