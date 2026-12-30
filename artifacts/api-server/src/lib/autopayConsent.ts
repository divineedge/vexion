export const AUTOPAY_AGREEMENT_VERSION = "autopay-v1";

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

export function buildAutopayWording(input: AutopayWordingInput): string {
  const discount = input.bankDiscountText
    ? ` Bank account is the preferred option and receives ${input.bankDiscountText}.`
    : " Bank account is the preferred option.";
  return [
    `I authorize ${input.businessName} to charge my card or bank account for ${input.planOrService}.`,
    `The amount is ${input.amountText}.`,
    `Charges occur ${input.frequency}.`,
    `I may pay by card or bank account.${discount}`,
    `I can cancel or update autopay in my customer portal, or by contacting ${input.businessName}.`,
    `I enter my own card or bank details on the payment processor page. Staff never type my payment information.`,
    `Full card and bank numbers are not stored in this software.`,
  ].join(" ");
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
