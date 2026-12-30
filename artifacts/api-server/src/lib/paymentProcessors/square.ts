import crypto from "node:crypto";
import { last4Only } from "../autopayConsent";
import { processorFetch } from "./http";
import type { ChargeRequest, CheckoutRequest, CheckoutSession, PaymentProcessor, ProcessorCredentials, SavedMethod } from "./types";

const SQUARE_VERSION = "2026-12-16";

function squareBase(credentials: ProcessorCredentials): string {
  return credentials.environment === "sandbox" ? "https://connect.squareupsandbox.com" : "https://connect.squareup.com";
}

function accessToken(credentials: ProcessorCredentials): string {
  const value = credentials.accessToken?.trim();
  if (!value) throw new Error("Square access token is missing");
  return value;
}

async function squareJson(credentials: ProcessorCredentials, path: string, body?: unknown, method = "POST"): Promise<Record<string, unknown>> {
  const response = await processorFetch()(`${squareBase(credentials)}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken(credentials)}`,
      "Content-Type": "application/json",
      "Square-Version": SQUARE_VERSION,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(`Square request failed (${response.status})`);
  }
  return payload;
}

export async function ensureSquareCustomer(credentials: ProcessorCredentials, request: CheckoutRequest): Promise<string> {
  if (request.existingCustomerRef) return request.existingCustomerRef;
  const created = await squareJson(credentials, "/v2/customers", {
    idempotency_key: `vx-${request.tenantId}-${request.customerId}`,
    given_name: request.customerName || "Customer",
    email_address: request.customerEmail || undefined,
    reference_id: `vx-${request.tenantId}-${request.customerId}`,
  });
  const customer = created.customer as { id?: string } | undefined;
  if (!customer?.id) throw new Error("Square did not return a customer id");
  return customer.id;
}

export function verifySquareWebhook(credentials: ProcessorCredentials, rawBody: Buffer, headers: Record<string, string | string[] | undefined>, notificationUrl: string): boolean {
  const key = credentials.webhookSignatureKey?.trim();
  if (!key || !notificationUrl) return false;
  const headerValue = headers["x-square-hmacsha256-signature"];
  const signature = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!signature) return false;
  const expected = crypto.createHmac("sha256", key).update(notificationUrl + rawBody.toString("utf8")).digest("base64");
  const left = Buffer.from(expected);
  const right = Buffer.from(signature);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function parseSquareSavedMethod(payment: Record<string, unknown>, customerRef: string): SavedMethod | null {
  const card = payment.card_details as { card?: { last_4?: string; id?: string } } | undefined;
  const bank = payment.bank_account_details as { last_4?: string } | undefined;
  const sourceType = typeof payment.source_type === "string" ? payment.source_type : "";
  if (sourceType === "BANK_ACCOUNT" || bank?.last_4) {
    const last4 = last4Only(bank?.last_4);
    const token = typeof payment.id === "string" ? payment.id : null;
    if (!last4 || !token) return null;
    return { customerRef, paymentToken: token, methodType: "bank", last4 };
  }
  const last4 = last4Only(card?.card?.last_4);
  const token = card?.card?.id ?? (typeof payment.id === "string" ? payment.id : null);
  if (!last4 || !token) return null;
  return { customerRef, paymentToken: token, methodType: "card", last4 };
}

export const squareProcessor: PaymentProcessor = {
  id: "square",
  async createCheckout(credentials, request: CheckoutRequest): Promise<CheckoutSession> {
    const locationId = credentials.locationId?.trim();
    if (!locationId) throw new Error("Square location id is missing");
    const customerRef = await ensureSquareCustomer(credentials, request);
    const amount = Math.max(request.amountCents, request.purpose === "prepay" ? request.amountCents : 100);
    const created = await squareJson(credentials, "/v2/online-checkout/payment-links", {
      idempotency_key: request.sessionId.slice(0, 45),
      quick_pay: {
        name: request.purpose === "prepay" ? "Prepay" : "Save payment method",
        price_money: { amount: Math.max(amount, 100), currency: request.currency || "USD" },
        location_id: locationId,
      },
      checkout_options: {
        redirect_url: request.returnUrl,
        accepted_payment_methods: { bank: true },
      },
      pre_populated_data: request.customerEmail ? { buyer_email: request.customerEmail } : undefined,
      payment_note: `vx-session:${request.sessionId};customer:${customerRef}`,
    });
    const link = created.payment_link as { id?: string; url?: string; order_id?: string } | undefined;
    if (!link?.url) throw new Error("Square did not return a payment link");
    return {
      processor: "square",
      sessionId: request.sessionId,
      checkoutUrl: link.url,
      checkoutToken: null,
      secretToken: null,
      processorCheckoutId: link.id ?? link.order_id ?? null,
      hosted: "redirect",
    };
  },
  verifyWebhook(credentials, rawBody, headers, notificationUrl) {
    return verifySquareWebhook(credentials, rawBody, headers, notificationUrl);
  },
  async chargeSavedMethod(credentials, request: ChargeRequest) {
    const paid = await squareJson(credentials, "/v2/payments", {
      idempotency_key: request.idempotencyKey.slice(0, 45),
      source_id: request.paymentToken,
      customer_id: request.customerRef,
      amount_money: { amount: request.amountCents, currency: request.currency || "USD" },
      autocomplete: true,
    });
    const payment = paid.payment as { id?: string; status?: string } | undefined;
    return { ok: payment?.status === "COMPLETED" || payment?.status === "APPROVED", reference: payment?.id };
  },
};
