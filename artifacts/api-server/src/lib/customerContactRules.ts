import { storedPhoneOrNull } from "@workspace/phone-format";

export type AccountKind = "person" | "business";

export type ContactDraft = {
  name: string;
  phone: string | null;
  email: string | null;
  role: string | null;
  isCallContact: boolean;
};

export type CallContactFields = {
  callContactName: string | null;
  callContactPhone: string | null;
  callContactEmail: string | null;
  callContactRole: string | null;
};

export const emptyCallContact: CallContactFields = {
  callContactName: null,
  callContactPhone: null,
  callContactEmail: null,
  callContactRole: null,
};

export function accountKindOf(value: unknown): AccountKind {
  return value === "business" ? "business" : "person";
}

export function readAccountKind(value: unknown): { ok: true; kind?: AccountKind } | { ok: false; error: string } {
  if (value === undefined || value === null || value === "") return { ok: true };
  if (value === "person" || value === "business") return { ok: true, kind: value };
  return { ok: false, error: "accountKind must be person or business" };
}

function textOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * Contacts are explicit people. A customer name is never turned into a contact.
 * An empty list is valid: a business can be a name with no separate person.
 */
export function readContacts(value: unknown): { ok: true; contacts?: ContactDraft[] } | { ok: false; error: string } {
  if (value === undefined) return { ok: true };
  if (!Array.isArray(value)) return { ok: false, error: "contacts must be a list" };
  if (value.length > 30) return { ok: false, error: "A business can have at most 30 contacts" };
  const contacts: ContactDraft[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return { ok: false, error: "Each contact needs a name" };
    const row = item as Record<string, unknown>;
    const name = textOrNull(row.name);
    const phone = storedPhoneOrNull(row.phone);
    const email = textOrNull(row.email);
    const role = textOrNull(row.role);
    if (!name && !phone && !email && !role && row.isCallContact !== true) continue;
    if (!name) return { ok: false, error: "Each contact needs a name" };
    contacts.push({
      name,
      phone,
      email,
      role,
      isCallContact: row.isCallContact === true,
    });
  }
  const marked = contacts.filter(contact => contact.isCallContact);
  if (marked.length > 1) return { ok: false, error: "Mark one person as who to call" };
  if (contacts.length > 0 && marked.length === 0) return { ok: false, error: "Mark who to call" };
  return { ok: true, contacts };
}

/** The customer slot stays the account name. A call contact is returned only when a business marked one. */
export function officeCallContact(accountKind: unknown, contacts: ContactDraft[]): CallContactFields {
  if (accountKindOf(accountKind) !== "business") return { ...emptyCallContact };
  const marked = contacts.find(contact => contact.isCallContact && contact.name.trim());
  if (!marked) return { ...emptyCallContact };
  return {
    callContactName: marked.name,
    callContactPhone: marked.phone,
    callContactEmail: marked.email,
    callContactRole: marked.role,
  };
}
