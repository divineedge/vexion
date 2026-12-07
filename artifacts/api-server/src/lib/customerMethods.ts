export type FeeKind = "none" | "percent" | "flat";
export type DeliveryChannel = "email" | "sms" | "mail" | "portal";

export type DeliveryMethod = {
  id: string;
  label: string;
  enabled: boolean;
  feeKind: FeeKind;
  feeAmount: number;
  channel: DeliveryChannel;
};

export type ContactMethod = {
  id: string;
  label: string;
  enabled: boolean;
};

export type CustomerMethodOptions = {
  deliveryMethods: DeliveryMethod[];
  contactMethods: ContactMethod[];
};

export const DEFAULT_DELIVERY_METHODS: DeliveryMethod[] = [
  { id: "email", label: "Email", enabled: true, feeKind: "none", feeAmount: 0, channel: "email" },
  { id: "text", label: "Text message", enabled: true, feeKind: "none", feeAmount: 0, channel: "sms" },
  { id: "mail", label: "Printed mail", enabled: true, feeKind: "none", feeAmount: 0, channel: "mail" },
  { id: "portal", label: "Customer portal link", enabled: true, feeKind: "none", feeAmount: 0, channel: "portal" },
];

export const DEFAULT_CONTACT_METHODS: ContactMethod[] = [
  { id: "phone", label: "Phone call", enabled: true },
  { id: "text", label: "Text message", enabled: true },
  { id: "email", label: "Email", enabled: true },
];

const CHANNELS = new Set<DeliveryChannel>(["email", "sms", "mail", "portal"]);

function slug(value: string, fallback: string): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  return cleaned || fallback;
}

function money(value: unknown): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return 0;
  return Math.round(amount * 100) / 100;
}

export function normalizeMethodOptions(raw: unknown): CustomerMethodOptions {
  const source = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const delivery = Array.isArray(source.deliveryMethods) ? source.deliveryMethods : DEFAULT_DELIVERY_METHODS;
  const contact = Array.isArray(source.contactMethods) ? source.contactMethods : DEFAULT_CONTACT_METHODS;
  const seen = new Set<string>();
  const deliveryMethods = delivery.slice(0, 20).map((item, index) => {
    const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
    let id = slug(String(row.id ?? row.label ?? ""), `delivery-${index + 1}`);
    while (seen.has(id)) id = `${id}-${index + 1}`;
    seen.add(id);
    const feeKind: FeeKind = row.feeKind === "percent" || row.feeKind === "flat" ? row.feeKind : "none";
    const channel = CHANNELS.has(row.channel as DeliveryChannel) ? row.channel as DeliveryChannel : "email";
    return {
      id,
      label: String(row.label ?? "Delivery").trim().slice(0, 80) || "Delivery",
      enabled: row.enabled !== false,
      feeKind,
      feeAmount: feeKind === "none" ? 0 : money(row.feeAmount),
      channel,
    };
  });
  const contactSeen = new Set<string>();
  const contactMethods = contact.slice(0, 20).map((item, index) => {
    const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
    let id = slug(String(row.id ?? row.label ?? ""), `contact-${index + 1}`);
    while (contactSeen.has(id)) id = `${id}-${index + 1}`;
    contactSeen.add(id);
    return {
      id,
      label: String(row.label ?? "Contact").trim().slice(0, 80) || "Contact",
      enabled: row.enabled !== false,
    };
  });
  return {
    deliveryMethods: deliveryMethods.length ? deliveryMethods : DEFAULT_DELIVERY_METHODS,
    contactMethods: contactMethods.length ? contactMethods : DEFAULT_CONTACT_METHODS,
  };
}

export function readMethodOptions(customFields: unknown): CustomerMethodOptions {
  const root = customFields && typeof customFields === "object" ? customFields as Record<string, unknown> : {};
  if (!root.customerMethodOptions) return normalizeMethodOptions({});
  return normalizeMethodOptions(root.customerMethodOptions);
}

export function enabledDelivery(options: CustomerMethodOptions): DeliveryMethod[] {
  return options.deliveryMethods.filter(method => method.enabled);
}

export function enabledContact(options: CustomerMethodOptions): ContactMethod[] {
  return options.contactMethods.filter(method => method.enabled);
}

export function findDelivery(options: CustomerMethodOptions, id: string | null | undefined): DeliveryMethod | null {
  if (!id) return null;
  return options.deliveryMethods.find(method => method.id === id && method.enabled) ?? null;
}

export function methodForSend(
  options: CustomerMethodOptions,
  channel: DeliveryChannel,
  requestedId: string | null,
  preferredId: string | null,
): { method: DeliveryMethod | null; error: string | null } {
  if (requestedId) {
    const requested = options.deliveryMethods.find(method => method.id === requestedId);
    if (!requested || !requested.enabled) return { method: null, error: "Choose an enabled delivery method" };
    if (requested.channel !== channel) return { method: null, error: "That delivery method does not match this send" };
    return { method: requested, error: null };
  }
  const preferred = findDelivery(options, preferredId);
  if (preferred?.channel === channel) return { method: preferred, error: null };
  return { method: options.deliveryMethods.find(method => method.enabled && method.channel === channel) ?? null, error: null };
}

export function preferenceError(options: CustomerMethodOptions, patch: ReturnType<typeof preferencePatch>): string | null {
  if (patch.preferredInvoiceDelivery && !findDelivery(options, patch.preferredInvoiceDelivery)) return "Choose an enabled invoice delivery method";
  if (patch.preferredEstimateDelivery && !findDelivery(options, patch.preferredEstimateDelivery)) return "Choose an enabled estimate delivery method";
  if (patch.preferredContactMethod && !enabledContact(options).some(method => method.id === patch.preferredContactMethod)) return "Choose an enabled contact method";
  return null;
}

export function deliveryFeeAmount(method: DeliveryMethod | null, base: number): number {
  if (!method || method.feeKind === "none") return 0;
  const basis = Math.max(0, base);
  if (method.feeKind === "percent") return Math.round(basis * (method.feeAmount / 100) * 100) / 100;
  return money(method.feeAmount);
}

export function lineAmount(line: Record<string, unknown>): number {
  if (line.deliveryFee === true) return 0;
  if (line.isOptional === true && line.acceptedByCustomer !== true) return 0;
  const qty = Number(line.quantity ?? line.qty ?? 1);
  const price = Number(line.unitPrice ?? 0);
  if (Number.isFinite(qty) && Number.isFinite(price) && (line.unitPrice != null)) return Math.round(qty * price * 100) / 100;
  const total = Number(line.total ?? 0);
  return Number.isFinite(total) ? Math.round(total * 100) / 100 : 0;
}

export function applyFeeToLines(lines: unknown, method: DeliveryMethod | null): { lines: Record<string, unknown>[]; fee: number; subtotal: number } {
  const source = Array.isArray(lines) ? lines.filter((line): line is Record<string, unknown> => !!line && typeof line === "object") : [];
  const kept = source.filter(line => line.deliveryFee !== true);
  const subtotal = Math.round(kept.reduce((sum, line) => sum + lineAmount(line), 0) * 100) / 100;
  const fee = deliveryFeeAmount(method, subtotal);
  if (!method || fee <= 0) return { lines: kept, fee: 0, subtotal };
  kept.push({
    id: `delivery-fee-${method.id}`,
    description: `${method.label} delivery fee`,
    quantity: 1,
    qty: 1,
    unitPrice: fee,
    total: fee,
    isOptional: false,
    deliveryFee: true,
    deliveryFeeMethodId: method.id,
  });
  return { lines: kept, fee, subtotal };
}

export function preferencePatch(body: unknown): {
  preferredInvoiceDelivery?: string | null;
  preferredEstimateDelivery?: string | null;
  preferredContactMethod?: string | null;
} {
  if (!body || typeof body !== "object") return {};
  const source = body as Record<string, unknown>;
  const updates: {
    preferredInvoiceDelivery?: string | null;
    preferredEstimateDelivery?: string | null;
    preferredContactMethod?: string | null;
  } = {};
  for (const key of ["preferredInvoiceDelivery", "preferredEstimateDelivery", "preferredContactMethod"] as const) {
    if (source[key] === null) updates[key] = null;
    else if (typeof source[key] === "string") updates[key] = source[key].trim().slice(0, 40) || null;
  }
  return updates;
}
