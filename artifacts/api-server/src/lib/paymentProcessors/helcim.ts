import crypto from "node:crypto";
import { last4Only } from "../autopayConsent";
import { processorFetch } from "./http";
import type { ChargeRequest, CheckoutRequest, CheckoutSession, PaymentProcessor, ProcessorCredentials, SavedMethod } from "./types";

const HELCIM_API = "https://api.helcim.com/v2";

function token(credentials: ProcessorCredentials): string {
  const value = credentials.apiToken?.trim();
  if (!value) throw new Error("Helcim API token is missing");
  return value;
}

async function helcimJson(credentials: ProcessorCredentials, path: string, body?: unknown, method = "POST", extraHeaders: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const response = await processorFetch()(`${HELCIM_API}${path}`, {
    method,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "api-token": token(credentials),
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof payload.errors === "string" ? payload.errors : `Helcim request failed (${response.status})`;
    throw new Error(message);
  }
  return payload;
}

export async function ensureHelcimCustomer(credentials: ProcessorCredentials, request: CheckoutRequest): Promise<string> {
  if (request.existingCustomerRef) return request.existingCustomerRef;
  const created = await helcimJson(credentials, "/customers", {
    contactName: request.customerName || "Customer",
    customerCode: `VX${request.tenantId}C${request.customerId}`,
  });
  const code = typeof created.customerCode === "string" ? created.customerCode : null;
  if (!code) throw new Error("Helcim did not return a customer code");
  return code;
}

function cleanedHelcimJson(data: unknown): string {
  if (typeof data === "string") {
    try {
      return JSON.stringify(JSON.parse(data));
    } catch {
      return data;
    }
  }
  return JSON.stringify(data);
}

/** SHA-256 of compact JSON transaction data plus the HelcimPay.js secretToken. */
export function helcimPayHash(data: unknown, secretToken: string): string {
  return crypto.createHash("sha256").update(`${cleanedHelcimJson(data)}${secretToken}`).digest("hex");
}

export function verifyHelcimPayResponse(data: unknown, hash: unknown, secretToken: string): boolean {
  if (typeof hash !== "string" || !secretToken) return false;
  const expected = helcimPayHash(data, secretToken);
  const left = Buffer.from(expected);
  const right = Buffer.from(hash);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export async function getHelcimCardTransaction(credentials: ProcessorCredentials, transactionId: string): Promise<Record<string, unknown>> {
  return helcimJson(credentials, `/card-transactions/${encodeURIComponent(transactionId)}`, undefined, "GET");
}

export function parseHelcimSavedMethod(data: Record<string, unknown>, fallbackCustomer: string): SavedMethod | null {
  const customerRef = typeof data.customerCode === "string" && data.customerCode ? data.customerCode : fallbackCustomer;
  if (typeof data.bankToken === "string" && data.bankToken) {
    const last4 = last4Only(data.bankAccountNumber) ?? last4Only(data.bankAccountNumberL4);
    if (!last4) return null;
    return { customerRef, paymentToken: data.bankToken, methodType: "bank", last4 };
  }
  if (typeof data.cardToken === "string" && data.cardToken) {
    const last4 = last4Only(data.cardNumber);
    if (!last4) return null;
    return { customerRef, paymentToken: data.cardToken, methodType: "card", last4 };
  }
  return null;
}

export function verifyHelcimWebhook(credentials: ProcessorCredentials, rawBody: Buffer, headers: Record<string, string | string[] | undefined>): boolean {
  const secret = credentials.verifierToken?.trim();
  if (!secret) return false;
  const id = header(headers, "webhook-id");
  const timestamp = header(headers, "webhook-timestamp");
  const signature = header(headers, "webhook-signature");
  if (!id || !timestamp || !signature) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  if (!key.length) return false;
  const expected = crypto.createHmac("sha256", key).update(`${id}.${timestamp}.`).update(rawBody).digest();
  return signature.split(/\s+/).some((entry) => {
    if (!entry.startsWith("v1,")) return false;
    const received = Buffer.from(entry.slice(3), "base64");
    return received.length === expected.length && crypto.timingSafeEqual(received, expected);
  });
}

function header(headers: Record<string, string | string[] | undefined>, name: string): string | null {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0] ?? null;
  return typeof value === "string" ? value : null;
}

export const helcimProcessor: PaymentProcessor = {
  id: "helcim",
  async createCheckout(credentials, request: CheckoutRequest): Promise<CheckoutSession> {
    const customerCode = await ensureHelcimCustomer(credentials, request);
    const amount = Math.max(0, request.amountCents) / 100;
    const paymentType = request.purpose === "prepay" && amount > 0 ? "purchase" : amount > 0 && request.purpose === "autopay" ? "purchase" : "verify";
    const initialized = await helcimJson(credentials, "/helcim-pay/initialize", {
      paymentType: paymentType === "verify" ? "verify" : "purchase",
      amount: paymentType === "verify" ? 0 : amount,
      currency: request.currency || "USD",
      customerCode,
      paymentMethod: "cc-ach",
      setAsDefaultPaymentMethod: 1,
      confirmationScreen: true,
    });
    const checkoutToken = typeof initialized.checkoutToken === "string" ? initialized.checkoutToken : null;
    const secretToken = typeof initialized.secretToken === "string" ? initialized.secretToken : null;
    if (!checkoutToken || !secretToken) throw new Error("Helcim did not return a checkout token");
    return {
      processor: "helcim",
      sessionId: request.sessionId,
      checkoutUrl: null,
      checkoutToken,
      secretToken,
      processorCheckoutId: checkoutToken,
      hosted: "helcim-pay",
    };
  },
  verifyWebhook(credentials, rawBody, headers) {
    return verifyHelcimWebhook(credentials, rawBody, headers);
  },
  async chargeSavedMethod(credentials, request: ChargeRequest) {
    const idempotency = request.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 36) || crypto.randomUUID();
    if (request.methodType === "bank") {
      const withdrawn = await helcimJson(credentials, "/payment/withdraw", {
        ipAddress: request.ipAddress || "127.0.0.1",
        ecommerce: true,
        currency: request.currency || "USD",
        amount: request.amountCents / 100,
        customerCode: request.customerRef,
        bankData: { bankToken: request.paymentToken },
      }, "POST", { "idempotency-key": idempotency });
      const status = String(withdrawn.statusAuth ?? withdrawn.status ?? "");
      return { ok: status === "" || /APPROV|PENDING|SUCCESS/i.test(status), reference: String(withdrawn.transactionId ?? "") };
    }
    const purchased = await helcimJson(credentials, "/payment/purchase", {
      ipAddress: request.ipAddress || "127.0.0.1",
      ecommerce: true,
      currency: request.currency || "USD",
      amount: request.amountCents / 100,
      customerCode: request.customerRef,
      cardData: { cardToken: request.paymentToken },
    }, "POST", { "idempotency-key": idempotency });
    return { ok: purchased.status === "APPROVED" || purchased.status == null, reference: String(purchased.transactionId ?? "") };
  },
};
