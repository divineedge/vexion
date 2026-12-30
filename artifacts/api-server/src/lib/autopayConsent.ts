export const AUTOPAY_AGREEMENT_VERSION = "autopay-v1";

export const AUTOPAY_PLACEHOLDERS = ["{{plan}}", "{{amount}}", "{{frequency}}", "{{method}}", "{{bankDiscount}}", "{{company}}"] as const;

/** Default authorization. Companies edit this text; the server fills the placeholders. */
export const DEFAULT_AUTOPAY_TEMPLATE = [
  "I authorize {{company}} to charge my card or bank account for {{plan}}.",
  "The amount is {{amount}}.",
  "Charges occur {{frequency}}.",
  "I may pay by {{method}}.",
  "{{bankDiscount}}",
  "I can cancel or update autopay in my customer portal, or by contacting {{company}}.",
  "I enter my own card or bank details on the payment processor page. Staff never type my payment information.",
  "Full card and bank numbers are not stored in this software.",
].join(" ");

export function agreementVersionLabel(version: number): string {
  return `autopay-v${Math.max(1, Math.floor(version) || 1)}`;
}

export type AutopayPlaceholderValues = {
  plan: string;
  amount: string;
  frequency: string;
  method: string;
  bankDiscount: string;
  company: string;
};

export function renderAutopayTemplate(template: string, values: AutopayPlaceholderValues): string {
  return template
    .replaceAll("{{plan}}", values.plan)
    .replaceAll("{{amount}}", values.amount)
    .replaceAll("{{frequency}}", values.frequency)
    .replaceAll("{{method}}", values.method)
    .replaceAll("{{bankDiscount}}", values.bankDiscount)
    .replaceAll("{{company}}", values.company)
    .replace(/\s+/g, " ")
    .trim();
}

export function bankDiscountSentence(bankDiscountText: string | null): string {
  return bankDiscountText
    ? `Bank account is the preferred option and receives ${bankDiscountText}.`
    : "Bank account is the preferred option.";
}

export type AutopayWordingInput = {
  businessName: string;
  planOrService: string;
  amountText: string;
  frequency: string;
  methodPreference: "bank" | "card";
  bankDiscountText: string | null;
};

export function bankDiscountLabel(type: string | null | undefined, amount: number | null | undefined): string | null {
  const value = Number(amount ?? 0);
  if (!type || type === "none" || !Number.isFinite(value) || value <= 0) return null;
  if (type === "percent") return `${value}% off when you pay by bank account`;
  return `$${value.toFixed(2)} off when you pay by bank account`;
}

export function placeholderValues(input: AutopayWordingInput): AutopayPlaceholderValues {
  return {
    plan: input.planOrService,
    amount: input.amountText,
    frequency: input.frequency,
    method: "card or bank account",
    bankDiscount: bankDiscountSentence(input.bankDiscountText),
    company: input.businessName,
  };
}

export function buildAutopayWording(input: AutopayWordingInput, template = DEFAULT_AUTOPAY_TEMPLATE): string {
  return renderAutopayTemplate(template, placeholderValues(input));
}

export function last4Only(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const digits = String(value).replace(/\D/g, "");
  if (digits.length < 4) return digits.length ? digits : null;
  return digits.slice(-4);
}

export function clientIp(req: { headers: Record<string, unknown>; ip?: string; socket?: { remoteAddress?: string } }): string | null {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) return forwarded.split(",")[0]!.trim().slice(0, 80);
  if (typeof req.ip === "string" && req.ip) return req.ip.slice(0, 80);
  return req.socket?.remoteAddress?.slice(0, 80) ?? null;
}
