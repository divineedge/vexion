import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  blueprintsTable,
  communicationsLogTable,
  customerCreditsTable,
  customerPlansTable,
  customersTable,
  db,
  estimatesTable,
  invoicesTable,
  jobsTable,
  pool,
  portalMessagesTable,
  propertiesTable,
  staffNotesTable,
  usersTable,
  visitsTable,
} from "@workspace/db";
import { aiEmployeeMay } from "./aiEmployeeAccess";
import { presentCustomerBilling } from "./bookkeeperLists";
import { presentAutopay, readCustomersAutopay, type AutopayPublic } from "./autopayStore";
import {
  accountKindOf,
  contactsForCustomers,
  readAccountKind,
  readContacts,
  replaceCustomerContacts,
  type ContactDraft,
  type StoredContact,
} from "./customerContacts";
import { customerPreferenceUpdates } from "./deliveryFee";
import { applyReviewUpdates, loadCustomerReviews, mergeCustomerReviews, type CustomerReviewFields } from "./customerReviews";
import { saveAcquisitionAttribution } from "./acquisitionRewards";
import { staffVisibleRecord } from "./staffVisibleRecord";
import { listCallDispatchNotes, staffVisibleCallDispatchNote } from "./callDispatchNotes";
import { storedPhone, storedPhoneOrNull } from "@workspace/phone-format";

const TEXT_FIELDS = {
  name: 120,
  email: 200,
  phone: 40,
  secondaryPhone: 40,
  company: 120,
  customerType: 80,
  referralSource: 80,
  billingAddress: 200,
  billingCity: 80,
  billingState: 40,
  billingZip: 20,
  physicalAddress: 200,
  physicalCity: 80,
  physicalState: 40,
  physicalZip: 20,
  notes: 4000,
} as const;

const BOOL_FIELDS = [
  "smsOptOut",
  "emailOptOut",
  "receiveTexts",
  "receiveEmails",
  "autoInvoiceOnCompletion",
  "requirePrepayment",
  "noCardAlertSilenced",
] as const;

const REVIEW_FIELDS = [
  "googleReviewLeft",
  "googleReviewLeftAt",
  "facebookReviewLeft",
  "facebookReviewLeftAt",
  "lastReviewRequestSentAt",
  "lastReviewRequestChannel",
] as const;

const DOLLAR_KEYS = ["prepaidBalance", "totalSpend", "thisYearSpend", "lastYearSpend", "overdueAmount"] as const;

export type CustomerChange = {
  updates: Record<string, unknown>;
  contacts?: ContactDraft[];
  staffNote?: string;
  acquiredByEmployeeId?: number | null;
  doorHangerVisitId?: number | null;
};

function textValue(value: unknown, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

function idValue(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function hideDollars(data: Record<string, unknown>, dollars: boolean): Record<string, unknown> {
  if (dollars) return data;
  const next = { ...data };
  for (const key of DOLLAR_KEYS) delete next[key];
  if (next.prepaid === true) next.prepaid = true;
  return next;
}

async function relatedTabs(
  tenantId: number,
  customerId: number,
  grants: Record<string, boolean> | undefined,
  dollars: boolean,
): Promise<Record<string, unknown>> {
  const related: Record<string, unknown> = {};
  const notes = await db.select({
    note: staffNotesTable,
    authorName: usersTable.name,
  }).from(staffNotesTable)
    .leftJoin(usersTable, eq(staffNotesTable.authorId, usersTable.id))
    .where(and(
      eq(staffNotesTable.tenantId, tenantId),
      eq(staffNotesTable.entityType, "customer"),
      eq(staffNotesTable.entityId, customerId),
      isNull(staffNotesTable.deletedAt),
    ))
    .orderBy(desc(staffNotesTable.createdAt));
  related.staffNotes = notes.map((row) => staffVisibleRecord({
    ...(row.note as unknown as Record<string, unknown>),
    authorName: row.authorName,
  }, dollars));

  if (aiEmployeeMay(grants, "callDispatchNotes", "view")) {
    const callDispatchNotes = await listCallDispatchNotes(tenantId, { customerId });
    related.callDispatchNotes = callDispatchNotes.map(staffVisibleCallDispatchNote);
  }

  const messages = await db.select().from(communicationsLogTable).where(and(
    eq(communicationsLogTable.tenantId, tenantId),
    eq(communicationsLogTable.customerId, customerId),
  )).orderBy(desc(communicationsLogTable.createdAt));
  const portal = await db.select().from(portalMessagesTable).where(and(
    eq(portalMessagesTable.tenantId, tenantId),
    eq(portalMessagesTable.customerId, customerId),
  )).orderBy(desc(portalMessagesTable.createdAt));
  related.messages = [
    ...messages.map((row) => staffVisibleRecord({
      ...(row as unknown as Record<string, unknown>),
      source: "communications",
    }, dollars)),
    ...portal.map((row) => staffVisibleRecord({
      ...(row as unknown as Record<string, unknown>),
      source: "portal",
      channel: "portal",
    }, dollars)),
  ];

  if (aiEmployeeMay(grants, "properties", "view")) {
    const properties = await db.select().from(propertiesTable).where(and(
      eq(propertiesTable.tenantId, tenantId),
      eq(propertiesTable.customerId, customerId),
    )).orderBy(propertiesTable.id);
    related.properties = properties.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars));
  }

  if (aiEmployeeMay(grants, "jobs", "view")) {
    const jobs = await db.select().from(jobsTable).where(and(
      eq(jobsTable.tenantId, tenantId),
      eq(jobsTable.customerId, customerId),
      isNull(jobsTable.archivedAt),
    )).orderBy(desc(jobsTable.scheduledAt));
    related.jobs = jobs.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars));
  }

  if (aiEmployeeMay(grants, "visits", "view")) {
    const visits = await db.select().from(visitsTable).where(and(
      eq(visitsTable.tenantId, tenantId),
      eq(visitsTable.customerId, customerId),
    )).orderBy(desc(visitsTable.scheduledAt));
    related.visits = visits.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars));
  }

  if (aiEmployeeMay(grants, "billing", "view")) {
    const invoices = await db.select().from(invoicesTable).where(and(
      eq(invoicesTable.tenantId, tenantId),
      eq(invoicesTable.customerId, customerId),
    )).orderBy(desc(invoicesTable.createdAt));
    related.invoices = invoices.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars));
  }

  if (aiEmployeeMay(grants, "estimates", "view")) {
    const estimates = await db.select().from(estimatesTable).where(and(
      eq(estimatesTable.tenantId, tenantId),
      eq(estimatesTable.customerId, customerId),
    )).orderBy(desc(estimatesTable.createdAt));
    related.estimates = estimates.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars));
  }

  if (aiEmployeeMay(grants, "plans", "view")) {
    const plans = await db.select().from(customerPlansTable).where(and(
      eq(customerPlansTable.tenantId, tenantId),
      eq(customerPlansTable.customerId, customerId),
    )).orderBy(desc(customerPlansTable.startDate));
    related.plans = plans.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars));
  }

  if (aiEmployeeMay(grants, "blueprints", "view")) {
    const propertyIds = (await db.select({ id: propertiesTable.id }).from(propertiesTable).where(and(
      eq(propertiesTable.tenantId, tenantId),
      eq(propertiesTable.customerId, customerId),
    ))).map((row) => row.id);
    const blueprints = propertyIds.length === 0 ? [] : await db.select().from(blueprintsTable).where(and(
      eq(blueprintsTable.tenantId, tenantId),
      inArray(blueprintsTable.propertyId, propertyIds),
    )).orderBy(blueprintsTable.id);
    related.blueprints = blueprints.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars));
  }

  const timeline: Array<Record<string, unknown>> = [];
  if (Array.isArray(related.jobs)) {
    for (const job of related.jobs as Array<Record<string, unknown>>) {
      timeline.push({ kind: "job", id: job.id, title: job.title, status: job.status, date: job.scheduledAt, ...(dollars && job.totalAmount !== undefined ? { amount: job.totalAmount } : {}) });
    }
  }
  if (Array.isArray(related.invoices)) {
    for (const invoice of related.invoices as Array<Record<string, unknown>>) {
      timeline.push({ kind: "invoice", id: invoice.id, invoiceNumber: invoice.invoiceNumber, status: invoice.status, date: invoice.createdAt, ...(dollars && invoice.total !== undefined ? { total: invoice.total } : {}) });
    }
  }
  if (Array.isArray(related.estimates)) {
    for (const estimate of related.estimates as Array<Record<string, unknown>>) {
      timeline.push({ kind: "estimate", id: estimate.id, status: estimate.status, date: estimate.createdAt, ...(dollars && estimate.total !== undefined ? { total: estimate.total } : {}) });
    }
  }
  if (Array.isArray(related.visits)) {
    for (const visit of related.visits as Array<Record<string, unknown>>) {
      timeline.push({ kind: "visit", id: visit.id, purpose: visit.purpose, date: visit.scheduledAt ?? visit.completedAt });
    }
  }
  related.timeline = timeline;
  return related;
}

function billingFromCustomer(
  customer: typeof customersTable.$inferSelect,
  prepaidBalance: number,
  plan: { status: string; startDate: Date; endDate: Date; templateName: string } | undefined,
  autopay: AutopayPublic,
): Record<string, unknown> {
  return {
    id: customer.id,
    name: customer.name,
    customerType: customer.customerType,
    company: customer.company,
    email: customer.email,
    paymentTermsDays: customer.paymentTermsDays ?? 7,
    paymentTerms: `Net ${customer.paymentTermsDays ?? 7}`,
    prepaid: prepaidBalance > 0 || customer.requirePrepayment === true,
    prepaidBalance,
    servicePlanStatus: plan?.status ?? null,
    servicePlanName: plan?.templateName ?? null,
    servicePlanStart: plan?.startDate ? plan.startDate.toISOString() : null,
    servicePlanEnd: plan?.endDate ? plan.endDate.toISOString() : null,
    billingAddress: customer.billingAddress,
    billingCity: customer.billingCity,
    billingState: customer.billingState,
    billingZip: customer.billingZip,
    cardOnFile: Boolean(customer.stripeDefaultPaymentMethodId),
    ...presentAutopay(autopay),
  };
}

function assembleAiCustomer(
  customer: typeof customersTable.$inferSelect,
  billing: Record<string, unknown> | null,
  reviews: CustomerReviewFields | null,
  contacts: StoredContact[],
  dollars: boolean,
): Record<string, unknown> {
  const stored = { ...(customer as unknown as Record<string, unknown>) };
  const data: Record<string, unknown> = {
    ...stored,
    ...(billing ?? {}),
    ...(reviews ?? {}),
    id: customer.id,
    name: customer.name,
    email: customer.email,
    phone: customer.phone,
    secondaryPhone: customer.secondaryPhone ?? null,
    company: customer.company ?? null,
    accountKind: accountKindOf(customer.accountKind),
    contacts: contacts.map((contact) => ({
      id: contact.id,
      name: contact.name,
      phone: contact.phone,
      email: contact.email,
      role: contact.role,
      isCallContact: contact.isCallContact,
    })),
    customerType: customer.customerType ?? null,
    referralSource: customer.referralSource ?? null,
    referringCustomerId: customer.referringCustomerId ?? null,
    billingAddress: customer.billingAddress ?? null,
    billingCity: customer.billingCity ?? null,
    billingState: customer.billingState ?? null,
    billingZip: customer.billingZip ?? null,
    billingPropertyId: customer.billingPropertyId ?? null,
    physicalAddress: customer.physicalAddress ?? null,
    physicalCity: customer.physicalCity ?? null,
    physicalState: customer.physicalState ?? null,
    physicalZip: customer.physicalZip ?? null,
    notes: customer.notes ?? null,
    tags: customer.tags ?? [],
    customFieldValues: (customer.customFieldValues as Record<string, unknown>) ?? {},
    smsOptOut: customer.smsOptOut === true,
    emailOptOut: customer.emailOptOut === true,
    receiveTexts: customer.receiveTexts !== false,
    receiveEmails: customer.receiveEmails !== false,
    preferredInvoiceDelivery: customer.preferredInvoiceDelivery ?? null,
    preferredEstimateDelivery: customer.preferredEstimateDelivery ?? null,
    preferredContactMethod: customer.preferredContactMethod ?? null,
    autoInvoiceOnCompletion: customer.autoInvoiceOnCompletion === true,
    requirePrepayment: customer.requirePrepayment === true,
    paymentTermsDays: customer.paymentTermsDays ?? 7,
    noCardAlertSilenced: customer.noCardAlertSilenced === true,
    cardRequirementBypassed: customer.cardRequirementBypassed === true,
    cardOnFile: Boolean(customer.stripeDefaultPaymentMethodId),
    engagement: customer.engagement,
    recordKind: customer.recordKind,
    acquiredFromCampaignId: customer.acquiredFromCampaignId ?? null,
    acquiredByEmployeeId: customer.acquiredByEmployeeId ?? null,
    doorHangerVisitId: customer.doorHangerVisitId ?? null,
    quoteLinkId: customer.quoteLinkId ?? null,
    quoteLinkChannel: customer.quoteLinkChannel ?? null,
    quoteLinkName: customer.quoteLinkName ?? null,
    archivedAt: customer.archivedAt?.toISOString() ?? null,
    hiddenAt: customer.hiddenAt?.toISOString() ?? null,
    createdAt: customer.createdAt.toISOString(),
    updatedAt: customer.updatedAt.toISOString(),
  };
  if (dollars) data.totalSpend = customer.totalSpend;
  return staffVisibleRecord(hideDollars(data, dollars), dollars);
}

export async function presentAiCustomer(
  tenantId: number,
  customerId: number,
  options: { grants?: Record<string, boolean>; dollars?: boolean; related?: boolean; recordKind?: "customer" | "lead" } = {},
): Promise<Record<string, unknown> | null> {
  const [customer] = await db.select().from(customersTable).where(and(
    eq(customersTable.id, customerId),
    eq(customersTable.tenantId, tenantId),
  )).limit(1);
  if (!customer) return null;
  if (options.recordKind && customer.recordKind !== options.recordKind) return null;
  const billing = await presentCustomerBilling(tenantId, customerId);
  const reviews = await loadCustomerReviews(tenantId, customerId);
  const contacts = (await contactsForCustomers(tenantId, [customerId])).get(customerId) ?? [];
  const safe = assembleAiCustomer(customer, billing, reviews, contacts, options.dollars === true);
  if (options.related) {
    Object.assign(safe, staffVisibleRecord(await relatedTabs(tenantId, customerId, options.grants, options.dollars === true), options.dollars === true));
  }
  return safe;
}

/** Present one page of customers with a fixed set of lookups, not one lookup chain per row. */
export async function presentAiCustomerRows(
  tenantId: number,
  customers: Array<typeof customersTable.$inferSelect>,
  options: { dollars?: boolean } = {},
): Promise<Array<Record<string, unknown>>> {
  if (customers.length === 0) return [];
  const ids = customers.map((customer) => customer.id);
  const dollars = options.dollars === true;
  const [creditRows, planRows, latestReviews, contacts, autopay] = await Promise.all([
    db.select({
      customerId: customerCreditsTable.customerId,
      balance: sql<number>`coalesce(sum(${customerCreditsTable.amount}),0)`,
    }).from(customerCreditsTable).where(and(
      eq(customerCreditsTable.tenantId, tenantId),
      inArray(customerCreditsTable.customerId, ids),
    )).groupBy(customerCreditsTable.customerId),
    pool.query<{
      customer_id: number;
      status: string;
      start_date: Date;
      end_date: Date;
      template_name: string;
    }>(
      `SELECT DISTINCT ON (customer_id) customer_id, status, start_date, end_date, template_name
       FROM customer_plans
       WHERE tenant_id = $1 AND customer_id = ANY($2::int[])
       ORDER BY customer_id, start_date DESC`,
      [tenantId, ids],
    ),
    pool.query<{ customer_id: number; sent_at: Date; channel: string }>(
      `SELECT DISTINCT ON (customer_id) customer_id, sent_at, channel
       FROM review_requests
       WHERE tenant_id = $1 AND customer_id = ANY($2::int[])
       ORDER BY customer_id, sent_at DESC`,
      [tenantId, ids],
    ),
    contactsForCustomers(tenantId, ids),
    readCustomersAutopay(tenantId, ids),
  ]);
  const credits = new Map(creditRows.map((row) => [row.customerId, Number(row.balance ?? 0)]));
  const plans = new Map(planRows.rows.map((row) => [row.customer_id, {
    status: row.status,
    startDate: row.start_date,
    endDate: row.end_date,
    templateName: row.template_name,
  }]));
  const reviews = new Map(latestReviews.rows.map((row) => [row.customer_id, { sentAt: row.sent_at, channel: row.channel }]));
  return customers.map((customer) => assembleAiCustomer(
    customer,
    billingFromCustomer(
      customer,
      credits.get(customer.id) ?? 0,
      plans.get(customer.id),
      autopay.get(customer.id) ?? {
        autopayOnFile: false,
        autopayMethodType: null,
        autopayLast4: null,
        autopayProcessor: null,
        autopayConsentAt: null,
        autopayFailed: false,
      },
    ),
    mergeCustomerReviews(customer, reviews.get(customer.id)),
    contacts.get(customer.id) ?? [],
    dollars,
  ));
}

export async function readCustomerChange(
  tenantId: number,
  customerId: number,
  change: Record<string, unknown> | undefined,
): Promise<{ ok: true; change: CustomerChange } | { ok: false; status: number; error: string }> {
  const input = change ?? {};
  const [existing] = await db.select().from(customersTable).where(and(
    eq(customersTable.id, customerId),
    eq(customersTable.tenantId, tenantId),
  )).limit(1);
  if (!existing) return { ok: false, status: 404, error: "Record not found" };

  const blocked = ["stripeCustomerId", "stripeDefaultPaymentMethodId", "paymentAuthorizationMethodId", "referralShareToken", "password", "portalPassword", "accessCode", "token"];
  for (const key of blocked) {
    if (input[key] !== undefined) return { ok: false, status: 403, error: "Payment credentials, portal secrets, and tokens stay with office staff" };
  }
  const billingAction = typeof input.action === "string" ? input.action : "";
  if (["send", "send_invoice", "charge", "charge_card", "refund", "charge_autopay", "attach_payment_method"].includes(billingAction)) {
    return { ok: false, status: 403, error: "Sending invoices, charging cards, and refunds stay with office staff" };
  }

  const updates: Record<string, unknown> = {};
  for (const [key, max] of Object.entries(TEXT_FIELDS)) {
    if (input[key] === undefined) continue;
    const value = textValue(input[key], max);
    if (value === undefined && input[key] !== null && input[key] !== "") {
      return { ok: false, status: 400, error: `${key} must be text` };
    }
    if ((key === "name" || key === "email" || key === "phone") && !value) {
      return { ok: false, status: 400, error: `${key} is required` };
    }
    updates[key] = (key === "phone" || key === "secondaryPhone") && typeof value === "string"
      ? (key === "phone" ? storedPhone(value) : storedPhoneOrNull(value))
      : value;
  }
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.some((tag) => typeof tag !== "string")) {
      return { ok: false, status: 400, error: "tags must be a list of names" };
    }
    updates.tags = [...new Set(input.tags.map((tag) => tag.trim()).filter(Boolean))];
  }
  if (input.customFieldValues !== undefined) {
    if (!input.customFieldValues || typeof input.customFieldValues !== "object" || Array.isArray(input.customFieldValues)) {
      return { ok: false, status: 400, error: "customFieldValues must be an object" };
    }
    updates.customFieldValues = input.customFieldValues;
  }
  for (const key of BOOL_FIELDS) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "boolean") return { ok: false, status: 400, error: `${key} must be true or false` };
    updates[key] = input[key];
  }
  if (typeof input.receiveTexts === "boolean") updates.smsOptOut = !input.receiveTexts;
  if (typeof input.receiveEmails === "boolean") updates.emailOptOut = !input.receiveEmails;
  if (input.paymentTermsDays !== undefined) {
    const days = Number(input.paymentTermsDays);
    if (!Number.isInteger(days) || days < 0 || days > 365) {
      return { ok: false, status: 400, error: "paymentTermsDays must be a whole number of days" };
    }
    updates.paymentTermsDays = days;
  }
  if (input.engagement !== undefined) {
    if (input.engagement !== "cold" && input.engagement !== "warm" && input.engagement !== "active") {
      return { ok: false, status: 400, error: "engagement must be cold, warm, or active" };
    }
    updates.engagement = input.engagement;
  }
  const account = readAccountKind(input.accountKind);
  if (!account.ok) return { ok: false, status: 400, error: account.error };
  if (account.kind) updates.accountKind = account.kind;
  const contacts = readContacts(input.contacts);
  if (!contacts.ok) return { ok: false, status: 400, error: contacts.error };
  const nextKind = account.kind ?? accountKindOf(existing.accountKind);
  if (nextKind !== "business" && (contacts.contacts?.length ?? 0) > 0) {
    return { ok: false, status: 400, error: "A person keeps one name, phone, and email" };
  }
  if (input.referringCustomerId !== undefined) {
    const referringCustomerId = idValue(input.referringCustomerId);
    if (referringCustomerId === undefined && input.referringCustomerId !== null && input.referringCustomerId !== "") {
      return { ok: false, status: 400, error: "referringCustomerId must be a customer id" };
    }
    if (referringCustomerId) {
      const [referrer] = await db.select({ id: customersTable.id }).from(customersTable).where(and(
        eq(customersTable.id, referringCustomerId),
        eq(customersTable.tenantId, tenantId),
      )).limit(1);
      if (!referrer) return { ok: false, status: 400, error: "Referring customer must belong to this business" };
    }
    updates.referringCustomerId = referringCustomerId ?? null;
  }
  if (input.billingPropertyId !== undefined) {
    const billingPropertyId = idValue(input.billingPropertyId);
    if (billingPropertyId === undefined && input.billingPropertyId !== null && input.billingPropertyId !== "") {
      return { ok: false, status: 400, error: "billingPropertyId must be a property id" };
    }
    if (billingPropertyId) {
      const [property] = await db.select({ id: propertiesTable.id }).from(propertiesTable).where(and(
        eq(propertiesTable.id, billingPropertyId),
        eq(propertiesTable.tenantId, tenantId),
        eq(propertiesTable.customerId, customerId),
      )).limit(1);
      if (!property) return { ok: false, status: 400, error: "Mailing property must belong to this customer" };
    }
    updates.billingPropertyId = billingPropertyId ?? null;
  }
  if (input.acquiredFromCampaignId !== undefined) {
    const campaignId = idValue(input.acquiredFromCampaignId);
    if (campaignId === undefined && input.acquiredFromCampaignId !== null && input.acquiredFromCampaignId !== "") {
      return { ok: false, status: 400, error: "acquiredFromCampaignId must be a campaign id" };
    }
    updates.acquiredFromCampaignId = campaignId ?? null;
  }
  let acquiredByEmployeeId: number | null | undefined;
  let doorHangerVisitId: number | null | undefined;
  if (input.acquiredByEmployeeId !== undefined) {
    acquiredByEmployeeId = idValue(input.acquiredByEmployeeId);
    if (acquiredByEmployeeId === undefined && input.acquiredByEmployeeId !== null && input.acquiredByEmployeeId !== "") {
      return { ok: false, status: 400, error: "acquiredByEmployeeId must be an employee id" };
    }
    acquiredByEmployeeId = acquiredByEmployeeId ?? null;
  }
  if (input.doorHangerVisitId !== undefined) {
    doorHangerVisitId = idValue(input.doorHangerVisitId);
    if (doorHangerVisitId === undefined && input.doorHangerVisitId !== null && input.doorHangerVisitId !== "") {
      return { ok: false, status: 400, error: "doorHangerVisitId must be a visit id" };
    }
    doorHangerVisitId = doorHangerVisitId ?? null;
  }
  try {
    Object.assign(updates, await customerPreferenceUpdates(tenantId, input));
  } catch (error) {
    return { ok: false, status: (error as { status?: number }).status ?? 400, error: (error as Error).message };
  }
  if (REVIEW_FIELDS.some((key) => input[key] !== undefined)) {
    const reviews = applyReviewUpdates(input, existing);
    if (!reviews.ok) return { ok: false, status: 400, error: reviews.error };
    Object.assign(updates, reviews.updates);
  }
  const staffNote = typeof input.staffNote === "string" ? input.staffNote.trim().slice(0, 4000) : "";
  if (Object.keys(updates).length === 0 && !contacts.contacts && !staffNote && acquiredByEmployeeId === undefined && doorHangerVisitId === undefined) {
    return { ok: false, status: 400, error: "Choose a customer field to change" };
  }
  return {
    ok: true,
    change: {
      updates,
      ...(contacts.contacts ? { contacts: contacts.contacts } : {}),
      ...(staffNote ? { staffNote } : {}),
      ...(acquiredByEmployeeId !== undefined ? { acquiredByEmployeeId } : {}),
      ...(doorHangerVisitId !== undefined ? { doorHangerVisitId } : {}),
    },
  };
}

export async function applyCustomerChange(
  tenantId: number,
  customerId: number,
  employeeId: number,
  change: CustomerChange,
): Promise<void> {
  if (Object.keys(change.updates).length > 0) {
    const [updated] = await db.update(customersTable).set(change.updates as Partial<typeof customersTable.$inferInsert>).where(and(
      eq(customersTable.id, customerId),
      eq(customersTable.tenantId, tenantId),
    )).returning({ id: customersTable.id });
    if (!updated) throw Object.assign(new Error("Record not found"), { status: 404 });
  }
  if (change.contacts) {
    await db.transaction(async (tx) => {
      await replaceCustomerContacts(tx, tenantId, customerId, change.contacts ?? []);
    });
  }
  if (change.staffNote) {
    await db.insert(staffNotesTable).values({
      tenantId,
      authorId: employeeId,
      entityType: "customer",
      entityId: customerId,
      body: change.staffNote,
    });
  }
  if (change.acquiredByEmployeeId !== undefined || change.doorHangerVisitId !== undefined) {
    try {
      await saveAcquisitionAttribution(tenantId, customerId, {
        ...(change.acquiredByEmployeeId !== undefined ? { acquiredByEmployeeId: change.acquiredByEmployeeId } : {}),
        ...(change.doorHangerVisitId !== undefined ? { doorHangerVisitId: change.doorHangerVisitId } : {}),
      });
    } catch (error) {
      throw Object.assign(new Error((error as Error).message), { status: 400 });
    }
  }
}

export function customerChangePayload(customerId: number, change: CustomerChange): Record<string, unknown> {
  return {
    customerId,
    ...change.updates,
    ...(change.contacts ? { contacts: change.contacts } : {}),
    ...(change.staffNote ? { staffNote: change.staffNote } : {}),
    ...(change.acquiredByEmployeeId !== undefined ? { acquiredByEmployeeId: change.acquiredByEmployeeId } : {}),
    ...(change.doorHangerVisitId !== undefined ? { doorHangerVisitId: change.doorHangerVisitId } : {}),
  };
}

export function customerChangeFromPayload(payload: Record<string, unknown>): CustomerChange {
  const {
    customerId: _customerId,
    contacts,
    staffNote,
    previousCompany: _previous,
    before: _before,
    applied: _applied,
    liveId: _liveId,
    acquiredByEmployeeId,
    doorHangerVisitId,
    ...updates
  } = payload;
  return {
    updates,
    ...(Array.isArray(contacts) ? { contacts: contacts as ContactDraft[] } : {}),
    ...(typeof staffNote === "string" && staffNote.trim() ? { staffNote: staffNote.trim() } : {}),
    ...(acquiredByEmployeeId !== undefined ? { acquiredByEmployeeId: typeof acquiredByEmployeeId === "number" ? acquiredByEmployeeId : null } : {}),
    ...(doorHangerVisitId !== undefined ? { doorHangerVisitId: typeof doorHangerVisitId === "number" ? doorHangerVisitId : null } : {}),
  };
}
