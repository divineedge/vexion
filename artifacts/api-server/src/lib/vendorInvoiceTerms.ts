export type VendorInvoiceTerms = {
  terms: string | null;
  paymentTermsDays: number | null;
  dueDate: string | null;
  overdue: boolean;
};

export type DueFilter = {
  dueFrom?: string;
  dueTo?: string;
  overdue?: boolean;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function readDueFilter(input: Record<string, unknown> | undefined): DueFilter {
  const dueFrom = typeof input?.dueFrom === "string" && DATE.test(input.dueFrom) ? input.dueFrom : undefined;
  const dueTo = typeof input?.dueTo === "string" && DATE.test(input.dueTo) ? input.dueTo : undefined;
  const overdue = input?.overdue === true || input?.overdue === "true" || input?.overdue === "1";
  return { dueFrom, dueTo, overdue: overdue || undefined };
}

export function wantsDueFilter(input: Record<string, unknown> | undefined): boolean {
  const filter = readDueFilter(input);
  return Boolean(filter.dueFrom || filter.dueTo || filter.overdue);
}

export function parseTermsDays(terms: unknown): number | null {
  if (typeof terms === "number" && Number.isInteger(terms) && terms >= 0) return terms;
  if (typeof terms !== "string") return null;
  const text = terms.trim().toLowerCase();
  if (!text) return null;
  if (/^(due on receipt|due upon receipt|cod|cash on delivery|receipt)$/.test(text)) return 0;
  const net = text.match(/^(?:net|n)\s*(\d{1,3})$/);
  if (net) return Number(net[1]);
  const days = text.match(/^(\d{1,3})\s*days?$/);
  if (days) return Number(days[1]);
  return null;
}

export function normalizeTerms(terms: unknown, days: number | null): string | null {
  if (typeof terms === "string" && terms.trim()) return terms.trim().slice(0, 40);
  if (days == null) return null;
  return days === 0 ? "Due on receipt" : `Net ${days}`;
}

export function addDays(isoDate: string, days: number): string | null {
  if (!DATE.test(isoDate) || !Number.isInteger(days) || days < 0) return null;
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function todayIso(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function resolveVendorTerms(input: {
  terms?: unknown;
  paymentTerms?: unknown;
  paymentTermsDays?: unknown;
  dueDate?: unknown;
  invoiceDate?: string | null;
  currentTerms?: string | null;
  currentDays?: number | null;
  currentDueDate?: string | null;
  dueDateProvided?: boolean;
}): { terms: string | null; paymentTermsDays: number | null; dueDate: string | null } {
  const rawTerms = input.terms ?? input.paymentTerms;
  const daysFromField = input.paymentTermsDays == null || input.paymentTermsDays === ""
    ? null
    : Number(input.paymentTermsDays);
  const parsedDays = daysFromField != null && Number.isInteger(daysFromField) && daysFromField >= 0
    ? daysFromField
    : parseTermsDays(rawTerms);
  const termsChanged = rawTerms !== undefined || input.paymentTermsDays !== undefined;
  const days = termsChanged ? parsedDays : (input.currentDays ?? parseTermsDays(input.currentTerms));
  const terms = termsChanged
    ? normalizeTerms(rawTerms, days)
    : (input.currentTerms ?? normalizeTerms(null, days));
  const explicitDue = typeof input.dueDate === "string" && DATE.test(input.dueDate) ? input.dueDate : null;
  let dueDate = input.dueDateProvided || explicitDue
    ? (explicitDue ?? input.currentDueDate ?? null)
    : (input.currentDueDate ?? null);
  if (!explicitDue && input.invoiceDate && days != null && (!dueDate || termsChanged || !input.currentDueDate)) {
    dueDate = addDays(input.invoiceDate, days);
  }
  if (!dueDate && input.invoiceDate && days != null) dueDate = addDays(input.invoiceDate, days);
  return { terms: terms ?? null, paymentTermsDays: days ?? null, dueDate };
}

export function invoiceTermsView(row: {
  terms?: string | null;
  paymentTerms?: string | null;
  paymentTermsDays?: number | null;
  dueDate?: string | null;
  invoiceDate?: string | null;
  paymentStatus?: string | null;
}, today = todayIso()): VendorInvoiceTerms {
  const days = row.paymentTermsDays ?? parseTermsDays(row.terms ?? row.paymentTerms);
  const terms = normalizeTerms(row.terms ?? row.paymentTerms, days);
  const dueDate = row.dueDate && DATE.test(String(row.dueDate).slice(0, 10))
    ? String(row.dueDate).slice(0, 10)
    : (row.invoiceDate && days != null ? addDays(String(row.invoiceDate).slice(0, 10), days) : null);
  const unpaid = row.paymentStatus !== "paid";
  return {
    terms,
    paymentTermsDays: days,
    dueDate,
    overdue: Boolean(unpaid && dueDate && dueDate < today),
  };
}

export function matchesDueFilter(row: { dueDate: string | null; overdue: boolean }, filter: DueFilter): boolean {
  if (filter.overdue && !row.overdue) return false;
  if (filter.dueFrom && (!row.dueDate || row.dueDate < filter.dueFrom)) return false;
  if (filter.dueTo && (!row.dueDate || row.dueDate > filter.dueTo)) return false;
  return true;
}
