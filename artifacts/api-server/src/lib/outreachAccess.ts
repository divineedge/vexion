/**
 * Who may send mass messages, and who is included.
 * Schedule notices are not sent by themselves. A person sends them.
 */

export const MANAGER_OR_ABOVE_ROLES = new Set([
  "company_owner",
  "office_manager",
  "department_manager",
  "crew_manager",
]);

export type OutreachPurpose = "marketing" | "schedule_change";
export type OutreachAudience =
  | "customers"
  | "active_customers"
  | "past_customers"
  | "leads"
  | "customers_and_leads"
  | "prospective";

const AUDIENCE_ALIASES: Record<string, OutreachAudience> = {
  customers: "customers",
  customer: "customers",
  all: "customers",
  all_customers: "customers",
  interested: "prospective",
  interested_people: "prospective",
  active_customers: "active_customers",
  active_customer: "active_customers",
  active: "active_customers",
  past_customers: "past_customers",
  past_customer: "past_customers",
  past: "past_customers",
  leads: "leads",
  lead: "leads",
  customers_and_leads: "customers_and_leads",
  prospective: "prospective",
};

/** Returns a known audience, or null when the value is present and not recognized. */
export function readOutreachAudience(value: unknown): OutreachAudience | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return AUDIENCE_ALIASES[key] ?? null;
}

export function parseOutreachAudience(value: unknown): OutreachAudience {
  return readOutreachAudience(value) ?? "customers";
}

export function isCustomerAudience(audience: OutreachAudience): boolean {
  return audience === "customers" || audience === "active_customers" || audience === "past_customers";
}
export type OutreachChannel = "sms" | "email";

const TECHNICIAN_BLOCK = "Technicians cannot send mass email, mass text, or schedule notices.";

export function decideOutreachSend(role: string, purpose: OutreachPurpose): { ok: true } | { ok: false; status: 403; error: string } {
  if (role === "technician") return { ok: false, status: 403, error: TECHNICIAN_BLOCK };
  if (!MANAGER_OR_ABOVE_ROLES.has(role)) {
    return {
      ok: false,
      status: 403,
      error: purpose === "schedule_change"
        ? "A manager or above must send schedule-change notices."
        : "A manager or above must send mass email and mass text.",
    };
  }
  return { ok: true };
}

type ProviderTenant = {
  phonePlatform?: string | null;
  phonePlatformConfig?: unknown;
  marketingPhoneNumber?: string | null;
  mainPhoneNumber?: string | null;
  emailProvider?: string | null;
  emailProviderConfig?: unknown;
};

function configOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  return value as Record<string, string>;
}

/** True only when this company already has a real text or email provider. */
export function messagingProviderReady(tenant: ProviderTenant | null | undefined, channel: OutreachChannel): boolean {
  if (!tenant) return false;
  if (channel === "sms") {
    const platform = tenant.phonePlatform;
    const from = tenant.marketingPhoneNumber || tenant.mainPhoneNumber;
    const config = configOf(tenant.phonePlatformConfig);
    if (!platform || !from) return false;
    if (platform === "twilio" || platform === "grasshopper") return Boolean(config.accountSid && config.authToken);
    if (platform === "openphone" || platform === "quo") return Boolean(config.apiKey);
    return false;
  }
  const provider = tenant.emailProvider;
  const config = configOf(tenant.emailProviderConfig);
  if (!provider) return false;
  if (provider === "gmail") return Boolean(config.gmailRefreshToken);
  if (provider === "smtp") return Boolean(config.smtpHost);
  if (provider === "mailgun") return Boolean(config.apiKey && config.domain);
  if (provider === "sendgrid" || provider === "resend") return Boolean(config.apiKey);
  return false;
}

export function hasContact(channel: OutreachChannel, phone: string | null | undefined, email: string | null | undefined): boolean {
  if (channel === "sms") return Boolean(phone && phone.trim());
  return Boolean(email && email.trim());
}

/** Marketing sends use the receive-texts / receive-emails choice. */
export function includeInMarketing(
  channel: OutreachChannel,
  person: { receiveTexts: boolean; receiveEmails: boolean; phone?: string | null; email?: string | null; smsOptOut?: boolean; emailOptOut?: boolean },
): boolean {
  if (!hasContact(channel, person.phone, person.email)) return false;
  if (channel === "sms") return person.receiveTexts === true && person.smsOptOut !== true;
  return person.receiveEmails === true && person.emailOptOut !== true;
}

/** Schedule notices use a phone or email already on file. Marketing choices do not apply. */
export function includeInScheduleNotice(
  channel: OutreachChannel,
  person: { phone?: string | null; email?: string | null },
): boolean {
  return hasContact(channel, person.phone, person.email);
}
