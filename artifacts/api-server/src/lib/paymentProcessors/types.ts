export type ProcessorId = "stripe" | "helcim" | "square" | "custom";
export type MethodType = "card" | "bank";

export type ProcessorCredentials = Record<string, string>;

export type CheckoutRequest = {
  tenantId: number;
  customerId: number;
  customerName: string;
  customerEmail: string | null;
  amountCents: number;
  currency: string;
  purpose: "autopay" | "prepay" | "update";
  methodPreference: MethodType;
  returnUrl: string;
  sessionId: string;
  existingCustomerRef?: string | null;
};

export type CheckoutSession = {
  processor: ProcessorId;
  sessionId: string;
  checkoutUrl: string | null;
  checkoutToken: string | null;
  secretToken: string | null;
  processorCheckoutId: string | null;
  hosted: "redirect" | "helcim-pay" | "mock";
};

export type SavedMethod = {
  customerRef: string;
  paymentToken: string;
  methodType: MethodType;
  last4: string;
};

export type ChargeRequest = {
  customerRef: string;
  paymentToken: string;
  methodType: MethodType;
  amountCents: number;
  currency: string;
  ipAddress: string;
  idempotencyKey: string;
};

export interface PaymentProcessor {
  id: ProcessorId;
  createCheckout(credentials: ProcessorCredentials, request: CheckoutRequest): Promise<CheckoutSession>;
  verifyWebhook(credentials: ProcessorCredentials, rawBody: Buffer, headers: Record<string, string | string[] | undefined>, notificationUrl: string): boolean;
  chargeSavedMethod?(credentials: ProcessorCredentials, request: ChargeRequest): Promise<{ ok: boolean; reference?: string; error?: string }>;
}
