import type { CheckoutRequest, CheckoutSession, PaymentProcessor, ProcessorId } from "./types";

export function mockCheckout(processor: ProcessorId, request: CheckoutRequest, origin: string): CheckoutSession {
  return {
    processor,
    sessionId: request.sessionId,
    checkoutUrl: `${origin}/api/public/payments/mock-checkout/${request.sessionId}`,
    checkoutToken: processor === "helcim" ? `mock-helcim-${request.sessionId}` : null,
    secretToken: processor === "helcim" ? `mock-secret-${request.sessionId}` : null,
    processorCheckoutId: `mock-${request.sessionId}`,
    hosted: "mock",
  };
}

export function mockProcessor(id: ProcessorId): PaymentProcessor {
  return {
    id,
    async createCheckout(_credentials, request) {
      return mockCheckout(id, request, "");
    },
    verifyWebhook() {
      return true;
    },
    async chargeSavedMethod() {
      return { ok: true, reference: "mock-charge" };
    },
  };
}
