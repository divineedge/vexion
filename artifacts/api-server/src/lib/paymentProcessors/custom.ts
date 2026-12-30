import type { CheckoutRequest, CheckoutSession, PaymentProcessor, ProcessorCredentials } from "./types";
import { processorFetch } from "./http";

/**
 * Generic processor. The business supplies an API base and key at its own risk.
 * This adapter can open a checkout URL the remote API returns. It cannot
 * guarantee tokenization, webhook signatures, refunds, or saved-method charges
 * unless that remote API happens to match the fields below.
 */
export const customProcessor: PaymentProcessor = {
  id: "custom",
  async createCheckout(credentials: ProcessorCredentials, request: CheckoutRequest): Promise<CheckoutSession> {
    const base = credentials.apiBase?.replace(/\/+$/, "");
    const apiKey = credentials.apiKey?.trim();
    if (!base || !apiKey) throw new Error("Custom processor API base and key are required");
    const response = await processorFetch()(`${base}/checkout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        amountCents: request.amountCents,
        currency: request.currency,
        customerName: request.customerName,
        customerEmail: request.customerEmail,
        returnUrl: request.returnUrl,
        sessionId: request.sessionId,
        methodPreference: request.methodPreference,
      }),
    });
    const payload = await response.json().catch(() => ({})) as { checkoutUrl?: string; id?: string };
    if (!response.ok || !payload.checkoutUrl) throw new Error("Custom processor did not return a checkout URL");
    return {
      processor: "custom",
      sessionId: request.sessionId,
      checkoutUrl: payload.checkoutUrl,
      checkoutToken: null,
      secretToken: null,
      processorCheckoutId: payload.id ?? null,
      hosted: "redirect",
    };
  },
  verifyWebhook() {
    return false;
  },
};
