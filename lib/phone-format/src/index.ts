const EXTENSION_SUFFIX = /(?:\s*(?:ext\.?|x|extension)\s*[:.#]?\s*(\d{1,8}))\s*$/i;
const PHONE_PUNCTUATION = /^[\d\s().+-]+$/;

export function phoneDigits(value: unknown): string {
  return typeof value === "string" ? value.replace(/\D/g, "") : "";
}

/** Digits used for matching. A leading US country code 1 is ignored on 11-digit numbers. */
export function phoneMatchKey(value: unknown): string {
  const digits = phoneDigits(value);
  return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
}

export function phonesMatch(left: unknown, right: unknown): boolean {
  const a = phoneMatchKey(left);
  const b = phoneMatchKey(right);
  return a.length >= 7 && a === b;
}

function splitExtension(value: string): { body: string; extension: string | null } {
  const match = value.match(EXTENSION_SUFFIX);
  if (!match || match.index == null) return { body: value, extension: null };
  const body = value.slice(0, match.index).trim();
  if (!body) return { body: value, extension: null };
  return { body, extension: match[1] };
}

function nanpLocalDigits(digits: string): string | null {
  if (digits.length === 10) return digits;
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  return null;
}

function dashedNanp(local: string): string {
  return `${local.slice(0, 3)}-${local.slice(3, 6)}-${local.slice(6)}`;
}

function looksInternational(body: string, digits: string): boolean {
  if (body.startsWith("+") && !(digits.length === 11 && digits.startsWith("1")) && digits.length !== 10) {
    return true;
  }
  if (body.startsWith("00") && digits.length > 11) return true;
  return false;
}

/**
 * Store US numbers as 555-123-4567. Leave international, short, long, and
 * otherwise unclear values unchanged. Extensions stay attached as ` x123`.
 */
export function formatStoredPhone(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";

  const { body, extension } = splitExtension(trimmed);
  const digits = phoneDigits(body);
  if (looksInternational(body, digits)) return trimmed;
  if (!PHONE_PUNCTUATION.test(body)) return trimmed;

  const local = nanpLocalDigits(digits);
  if (!local) return trimmed;

  const formatted = dashedNanp(local);
  return extension ? `${formatted} x${extension}` : formatted;
}

export function storedPhone(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  return formatStoredPhone(trimmed);
}

export function storedPhoneOrNull(value: unknown): string | null {
  const formatted = storedPhone(value);
  return formatted || null;
}

/** Progressive 555-123-4567 formatting while a person types a US number. */
export function formatPhoneInput(value: string): string {
  if (!value) return "";
  if (/[A-Za-z]/.test(value)) return value;
  const trimmed = value.trim();
  if (trimmed.startsWith("+") && !phoneDigits(trimmed).startsWith("1")) return value;
  if (trimmed.startsWith("00")) return value;

  const digits = phoneDigits(value);
  let local = digits;
  if (local.startsWith("1") && local.length > 10) local = local.slice(1);
  if (local.length > 10) return value;
  if (local.length <= 3) return local;
  if (local.length <= 6) return `${local.slice(0, 3)}-${local.slice(3)}`;
  return dashedNanp(local);
}

/** Provider-facing address. US numbers go out as +1XXXXXXXXXX. */
export function toSmsAddress(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const { body } = splitExtension(trimmed);
  const local = nanpLocalDigits(phoneDigits(body));
  if (local && !looksInternational(body, phoneDigits(body))) return `+1${local}`;
  return trimmed;
}
