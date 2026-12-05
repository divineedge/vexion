/**
 * Who may send mass messages, and who is included.
 * Schedule notices are not sent by themselves. A person sends them.
 */

export const OFFICE_SEND_ROLES = new Set(["company_owner", "office_manager", "department_manager"]);
export const MANAGER_OR_ABOVE_ROLES = new Set([
  "company_owner",
  "office_manager",
  "department_manager",
  "crew_manager",
]);

export type OutreachPurpose = "marketing" | "schedule_change";
export type OutreachAudience = "customers" | "prospective";
export type OutreachChannel = "sms" | "email";

const TECHNICIAN_BLOCK = "Technicians cannot send mass email, mass text, or schedule notices.";

export function decideOutreachSend(role: string, purpose: OutreachPurpose): { ok: true } | { ok: false; status: 403; error: string } {
  if (role === "technician") return { ok: false, status: 403, error: TECHNICIAN_BLOCK };
  if (purpose === "schedule_change") {
    if (!MANAGER_OR_ABOVE_ROLES.has(role)) {
      return { ok: false, status: 403, error: "A manager or above must send schedule-change notices." };
    }
    return { ok: true };
  }
  if (!OFFICE_SEND_ROLES.has(role)) {
    return { ok: false, status: 403, error: "Mass email and mass text are limited to office managers and above." };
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
