// HSP Merchant API client (docs/en/api-reference.md).
// Base URLs: QA (testnet) https://merchant-qa.hashkeymerchant.com
//            staging (mainnet) https://merchant-stg.hashkeymerchant.com
//            production (mainnet) https://hsp.hashkey.com
//
// STATUS: code-complete but UNTESTABLE without app_key / app_secret from
// merchant onboarding. Every method throws a clear error when credentials
// are absent. NEVER claim a live HSP checkout/payment unless a real QA
// payment actually happened through this client.

import { signRequest } from "./hmac.mjs";

export const HSP_BASE_QA = "https://merchant-qa.hashkeymerchant.com";
export const HSP_API_PREFIX = "/api/v1";

export class HspNotConfiguredError extends Error {
  constructor() {
    super(
      "HSP not configured: app_key/app_secret missing. " +
        "Merchant onboarding (HashKey ops) is required before any live HSP call. " +
        "See ~/workspace/hsk-hackathon/hsp-onboarding-draft.md",
    );
    this.name = "HspNotConfiguredError";
  }
}

export class HspApiError extends Error {
  constructor(code, msg, httpStatus) {
    super(`HSP API error code=${code} http=${httpStatus}: ${msg}`);
    this.name = "HspApiError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class HSPClient {
  /**
   * `opts`: { baseUrl = HSP_BASE_QA, appKey, appSecret, fetchImpl = fetch }.
   * appKey/appSecret may be omitted — calls then throw HspNotConfiguredError.
   */
  constructor(opts = {}) {
    this.baseUrl = (opts.baseUrl ?? HSP_BASE_QA).replace(/\/$/, "");
    this.appKey = opts.appKey ?? process.env.HSP_APP_KEY ?? null;
    this.appSecret = opts.appSecret ?? process.env.HSP_APP_SECRET ?? null;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  }

  get configured() {
    return Boolean(this.appKey && this.appSecret);
  }

  async request(method, path, query = "", body) {
    if (!this.configured) throw new HspNotConfiguredError();
    const { headers } = signRequest({
      method,
      path: `${HSP_API_PREFIX}${path}`,
      query,
      body,
      appKey: this.appKey,
      appSecret: this.appSecret,
    });
    const url = `${this.baseUrl}${HSP_API_PREFIX}${path}${query ? `?${query}` : ""}`;
    const res = await this.fetchImpl(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || json.code !== 0) {
      throw new HspApiError(json?.code ?? -1, json?.msg ?? `HTTP ${res.status}`, res.status);
    }
    return json.data;
  }

  /** POST /merchant/orders — one-time order. Returns { payment_request_id, payment_url, multi_pay:false }. */
  createOrder(cartMandateBody) {
    return this.request("POST", "/merchant/orders", "", cartMandateBody);
  }

  /** POST /merchant/orders/reusable — reusable order. Returns multi_pay:true. */
  createReusableOrder(cartMandateBody) {
    return this.request("POST", "/merchant/orders/reusable", "", cartMandateBody);
  }

  /**
   * GET /merchant/payments — exactly one of { cartMandateId, paymentRequestId, flowId }.
   * By cartMandateId returns an array; by the other two a single object.
   */
  queryPayments({ cartMandateId, paymentRequestId, flowId } = {}) {
    const params = new URLSearchParams();
    if (cartMandateId) params.set("cart_mandate_id", cartMandateId);
    else if (paymentRequestId) params.set("payment_request_id", paymentRequestId);
    else if (flowId) params.set("flow_id", flowId);
    else throw new Error("HSP queryPayments: exactly one of cartMandateId/paymentRequestId/flowId is required");
    return this.request("GET", "/merchant/payments", params.toString());
  }

  /** GET /merchant/payments/reusable — paginated; one filter at a time. */
  queryReusablePayments({ cartMandateId, flowId, requestId, page = 1, pageSize = 20 } = {}) {
    const params = new URLSearchParams();
    if (cartMandateId) params.set("cart_mandate_id", cartMandateId);
    else if (flowId) params.set("flow_id", flowId);
    else if (requestId) params.set("request_id", requestId);
    params.set("page", String(page));
    params.set("page_size", String(pageSize));
    return this.request("GET", "/merchant/payments/reusable", params.toString());
  }
}
