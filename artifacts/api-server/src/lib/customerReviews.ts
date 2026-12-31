import { and, desc, eq } from "drizzle-orm";
import { customersTable, db, reviewRequestsTable } from "@workspace/db";

export type ReviewRequestChannel = "email" | "sms" | "both";

export type CustomerReviewFields = {
  googleReviewLeft: boolean;
  googleReviewLeftAt: string | null;
  facebookReviewLeft: boolean;
  facebookReviewLeftAt: string | null;
  lastReviewRequestSentAt: string | null;
  lastReviewRequestChannel: ReviewRequestChannel | null;
};

const CHANNELS = new Set<ReviewRequestChannel>(["email", "sms", "both"]);

export const CUSTOMER_REVIEW_EDIT_KEYS = [
  "googleReviewLeft",
  "googleReviewLeftAt",
  "facebookReviewLeft",
  "facebookReviewLeftAt",
  "lastReviewRequestSentAt",
  "lastReviewRequestChannel",
] as const;

const REVIEW_EDIT_KEY_SET = new Set<string>(CUSTOMER_REVIEW_EDIT_KEYS);

/** Keep only the review fields. Any other customer field is rejected. */
export function reviewEditChange(
  change: Record<string, unknown> | undefined,
): { ok: true; change: Record<string, unknown> } | { ok: false; error: string } {
  const input = change ?? {};
  const extra = Object.keys(input).filter((key) => !REVIEW_EDIT_KEY_SET.has(key));
  if (extra.length > 0) {
    return { ok: false, error: "This permission can only change the customer review fields" };
  }
  if (!CUSTOMER_REVIEW_EDIT_KEYS.some((key) => input[key] !== undefined)) {
    return { ok: false, error: "Choose a customer review field to change" };
  }
  const next: Record<string, unknown> = {};
  for (const key of CUSTOMER_REVIEW_EDIT_KEYS) {
    if (input[key] !== undefined) next[key] = input[key];
  }
  return { ok: true, change: next };
}

export function parseReviewChannel(value: unknown): ReviewRequestChannel | null {
  return typeof value === "string" && CHANNELS.has(value as ReviewRequestChannel)
    ? value as ReviewRequestChannel
    : null;
}

export function parseReviewTimestamp(value: unknown): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string" && !(value instanceof Date)) return undefined;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export function reviewFieldsFromCustomer(customer: typeof customersTable.$inferSelect): CustomerReviewFields {
  return {
    googleReviewLeft: customer.googleReviewLeft === true,
    googleReviewLeftAt: iso(customer.googleReviewLeftAt),
    facebookReviewLeft: customer.facebookReviewLeft === true,
    facebookReviewLeftAt: iso(customer.facebookReviewLeftAt),
    lastReviewRequestSentAt: iso(customer.lastReviewRequestSentAt),
    lastReviewRequestChannel: parseReviewChannel(customer.lastReviewRequestChannel),
  };
}

/** Prefer the later of the customer stamp and the latest existing review request. */
export function mergeCustomerReviews(
  customer: typeof customersTable.$inferSelect,
  latest: { sentAt: Date; channel: string } | null | undefined,
): CustomerReviewFields {
  const stored = reviewFieldsFromCustomer(customer);
  if (!latest) return stored;
  const latestAt = latest.sentAt;
  const storedAt = customer.lastReviewRequestSentAt;
  if (storedAt && storedAt.getTime() >= latestAt.getTime()) return stored;
  return {
    ...stored,
    lastReviewRequestSentAt: latestAt.toISOString(),
    lastReviewRequestChannel: parseReviewChannel(latest.channel) ?? stored.lastReviewRequestChannel,
  };
}

/** Prefer the later of the customer stamp and the latest existing review request. */
export async function presentCustomerReviews(
  tenantId: number,
  customer: typeof customersTable.$inferSelect,
): Promise<CustomerReviewFields> {
  const [latest] = await db.select({
    sentAt: reviewRequestsTable.sentAt,
    channel: reviewRequestsTable.channel,
  }).from(reviewRequestsTable).where(and(
    eq(reviewRequestsTable.tenantId, tenantId),
    eq(reviewRequestsTable.customerId, customer.id),
  )).orderBy(desc(reviewRequestsTable.sentAt)).limit(1);
  return mergeCustomerReviews(customer, latest);
}

export async function loadCustomerReviews(tenantId: number, customerId: number): Promise<CustomerReviewFields | null> {
  const [customer] = await db.select().from(customersTable).where(and(
    eq(customersTable.id, customerId),
    eq(customersTable.tenantId, tenantId),
  )).limit(1);
  if (!customer) return null;
  return presentCustomerReviews(tenantId, customer);
}

export function applyReviewUpdates(
  body: Record<string, unknown>,
  existing: typeof customersTable.$inferSelect,
): { ok: true; updates: Partial<typeof customersTable.$inferInsert> } | { ok: false; error: string } {
  const updates: Partial<typeof customersTable.$inferInsert> = {};
  const now = new Date();

  if (body.googleReviewLeft !== undefined) {
    if (typeof body.googleReviewLeft !== "boolean") return { ok: false, error: "googleReviewLeft must be true or false" };
    updates.googleReviewLeft = body.googleReviewLeft;
    if (!body.googleReviewLeft) updates.googleReviewLeftAt = null;
    else if (body.googleReviewLeftAt === undefined && !existing.googleReviewLeftAt) updates.googleReviewLeftAt = now;
  }
  if (body.googleReviewLeftAt !== undefined) {
    const parsed = parseReviewTimestamp(body.googleReviewLeftAt);
    if (parsed === undefined && body.googleReviewLeftAt !== null && body.googleReviewLeftAt !== "") {
      return { ok: false, error: "googleReviewLeftAt must be a date or null" };
    }
    updates.googleReviewLeftAt = parsed ?? null;
    if (parsed) updates.googleReviewLeft = true;
  }

  if (body.facebookReviewLeft !== undefined) {
    if (typeof body.facebookReviewLeft !== "boolean") return { ok: false, error: "facebookReviewLeft must be true or false" };
    updates.facebookReviewLeft = body.facebookReviewLeft;
    if (!body.facebookReviewLeft) updates.facebookReviewLeftAt = null;
    else if (body.facebookReviewLeftAt === undefined && !existing.facebookReviewLeftAt) updates.facebookReviewLeftAt = now;
  }
  if (body.facebookReviewLeftAt !== undefined) {
    const parsed = parseReviewTimestamp(body.facebookReviewLeftAt);
    if (parsed === undefined && body.facebookReviewLeftAt !== null && body.facebookReviewLeftAt !== "") {
      return { ok: false, error: "facebookReviewLeftAt must be a date or null" };
    }
    updates.facebookReviewLeftAt = parsed ?? null;
    if (parsed) updates.facebookReviewLeft = true;
  }

  if (body.lastReviewRequestSentAt !== undefined) {
    const parsed = parseReviewTimestamp(body.lastReviewRequestSentAt);
    if (parsed === undefined && body.lastReviewRequestSentAt !== null && body.lastReviewRequestSentAt !== "") {
      return { ok: false, error: "lastReviewRequestSentAt must be a date or null" };
    }
    updates.lastReviewRequestSentAt = parsed ?? null;
    if (!parsed) updates.lastReviewRequestChannel = null;
  }
  if (body.lastReviewRequestChannel !== undefined) {
    if (body.lastReviewRequestChannel === null || body.lastReviewRequestChannel === "") {
      updates.lastReviewRequestChannel = null;
    } else {
      const channel = parseReviewChannel(body.lastReviewRequestChannel);
      if (!channel) return { ok: false, error: "lastReviewRequestChannel must be email, sms, or both" };
      updates.lastReviewRequestChannel = channel;
    }
  }

  return { ok: true, updates };
}

export async function stampCustomerReviewRequest(
  tenantId: number,
  customerId: number,
  sentAt: Date,
  channel: string,
): Promise<void> {
  const parsed = parseReviewChannel(channel) ?? "email";
  await db.update(customersTable).set({
    lastReviewRequestSentAt: sentAt,
    lastReviewRequestChannel: parsed,
  }).where(and(eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId)));
}
