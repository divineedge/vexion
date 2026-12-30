import { and, count, desc, eq, isNull } from "drizzle-orm";
import {
  customersTable,
  db,
  estimatesTable,
  invoicesTable,
  jobsTable,
  marketingCampaignsTable,
  quoteLinksTable,
  servicesTable,
  staffNotesTable,
  broadcastsTable,
  broadcastTemplatesTable,
  communicationTemplatesTable,
} from "@workspace/db";
import { aiEmployeeMay, reportAmountsOn } from "./aiEmployeeAccess";
import { CATALOG_AREAS, listCatalog } from "./aiEmployeeCatalog";
import { listEmployeeDrafts } from "./aiEmployeeDrafts";

/** Read-only answers about the areas this employee can view. No keys, no source, no writes. */
export async function chatContext(input: {
  tenantId: number;
  grants: Record<string, boolean>;
  employeeId?: number;
}): Promise<Record<string, unknown>> {
  const context: Record<string, unknown> = {};
  const dollars = reportAmountsOn(input.grants);
  if (aiEmployeeMay(input.grants, "jobs", "view")) {
    const jobs = await db.select({
      id: jobsTable.id,
      title: jobsTable.title,
      status: jobsTable.status,
      scheduledAt: jobsTable.scheduledAt,
      totalAmount: jobsTable.totalAmount,
    }).from(jobsTable).where(and(
      eq(jobsTable.tenantId, input.tenantId),
      isNull(jobsTable.archivedAt),
    )).orderBy(jobsTable.scheduledAt).limit(40);
    context.schedule = jobs.map((job) => ({
      id: job.id,
      title: job.title,
      status: job.status,
      scheduledAt: job.scheduledAt.toISOString(),
      ...(dollars ? { totalAmount: job.totalAmount } : {}),
    }));
    const notes = await db.select({
      entityType: staffNotesTable.entityType,
      entityId: staffNotesTable.entityId,
      body: staffNotesTable.body,
    }).from(staffNotesTable).where(and(
      eq(staffNotesTable.tenantId, input.tenantId),
      isNull(staffNotesTable.deletedAt),
    )).orderBy(desc(staffNotesTable.createdAt)).limit(40);
    context.notes = notes;
  }
  if (aiEmployeeMay(input.grants, "customers", "view")) {
    const { presentAiCustomer } = await import("./aiCustomerRecord");
    const customers = await db.select({ id: customersTable.id }).from(customersTable).where(and(
      eq(customersTable.tenantId, input.tenantId),
      eq(customersTable.recordKind, "customer"),
      isNull(customersTable.archivedAt),
    )).orderBy(customersTable.name).limit(40);
    const records = [];
    for (const row of customers) {
      const presented = await presentAiCustomer(input.tenantId, row.id, {
        grants: input.grants,
        dollars,
        related: true,
        recordKind: "customer",
      });
      if (presented) records.push(presented);
    }
    context.customers = records;
  }
  if (aiEmployeeMay(input.grants, "leads", "view")) {
    const { presentAiCustomer } = await import("./aiCustomerRecord");
    const leads = await db.select({ id: customersTable.id }).from(customersTable).where(and(
      eq(customersTable.tenantId, input.tenantId),
      eq(customersTable.recordKind, "lead"),
      isNull(customersTable.archivedAt),
    )).orderBy(customersTable.name).limit(40);
    const records: Array<Record<string, unknown>> = [];
    for (const row of leads) {
      const presented = await presentAiCustomer(input.tenantId, row.id, {
        grants: input.grants,
        dollars,
        related: true,
        recordKind: "lead",
      });
      if (presented) records.push(presented);
    }
    context.leads = records;
  }
  if (aiEmployeeMay(input.grants, "estimates", "view")) {
    const estimates = await db.select({
      id: estimatesTable.id, status: estimatesTable.status, customerId: estimatesTable.customerId, total: estimatesTable.total,
    }).from(estimatesTable).where(and(
      eq(estimatesTable.tenantId, input.tenantId),
      isNull(estimatesTable.archivedAt),
    )).limit(40);
    context.estimates = estimates.map((row) => dollars ? row : { id: row.id, status: row.status, customerId: row.customerId });
  }
  if (aiEmployeeMay(input.grants, "services", "view") || aiEmployeeMay(input.grants, "pricing", "view")) {
    const prices = aiEmployeeMay(input.grants, "pricing", "view") && dollars;
    context.services = await db.select(prices
      ? { id: servicesTable.id, name: servicesTable.name, basePrice: servicesTable.basePrice }
      : { id: servicesTable.id, name: servicesTable.name }).from(servicesTable)
      .where(eq(servicesTable.tenantId, input.tenantId)).limit(40);
  }
  if (aiEmployeeMay(input.grants, "campaigns", "view")) {
    context.campaigns = await db.select({
      id: marketingCampaignsTable.id, name: marketingCampaignsTable.name, channel: marketingCampaignsTable.channel,
    }).from(marketingCampaignsTable).where(eq(marketingCampaignsTable.tenantId, input.tenantId)).limit(40);
  }
  if (aiEmployeeMay(input.grants, "broadcast", "view")) {
    const broadcasts = await db.select({
      id: broadcastsTable.id, channel: broadcastsTable.channel, subject: broadcastsTable.subject,
      body: broadcastsTable.body, status: broadcastsTable.status, purpose: broadcastsTable.purpose,
      audience: broadcastsTable.audience,
    }).from(broadcastsTable).where(eq(broadcastsTable.tenantId, input.tenantId)).limit(40);
    context.broadcasts = broadcasts.map((row) => ({
      ...row,
      name: row.subject?.trim() || (row.channel === "sms" ? "Text campaign" : "Email campaign"),
    }));
  }
  if (aiEmployeeMay(input.grants, "templates", "view")) {
    context.broadcastTemplates = await db.select({
      id: broadcastTemplatesTable.id, name: broadcastTemplatesTable.name, channel: broadcastTemplatesTable.channel,
      subject: broadcastTemplatesTable.subject,
    }).from(broadcastTemplatesTable).where(eq(broadcastTemplatesTable.tenantId, input.tenantId)).limit(40);
    context.communicationTemplates = await db.select({
      id: communicationTemplatesTable.id, name: communicationTemplatesTable.name, channel: communicationTemplatesTable.channel,
      category: communicationTemplatesTable.category, subject: communicationTemplatesTable.subject,
    }).from(communicationTemplatesTable).where(eq(communicationTemplatesTable.tenantId, input.tenantId)).limit(40);
  }
  if (aiEmployeeMay(input.grants, "quoteLinks", "view")) {
    context.quoteLinks = await db.select({
      id: quoteLinksTable.id, name: quoteLinksTable.name, channel: quoteLinksTable.channel, purpose: quoteLinksTable.purpose,
    }).from(quoteLinksTable).where(eq(quoteLinksTable.tenantId, input.tenantId)).limit(40);
  }
  if (aiEmployeeMay(input.grants, "reports", "view")) {
    const [jobs] = await db.select({ n: count() }).from(jobsTable).where(eq(jobsTable.tenantId, input.tenantId));
    context.reports = { jobCount: Number(jobs?.n ?? 0) };
    if (dollars) {
      const billed = await db.select({ total: invoicesTable.total }).from(invoicesTable).where(eq(invoicesTable.tenantId, input.tenantId));
      (context.reports as Record<string, unknown>).invoiceTotal = billed.reduce((sum, row) => sum + Number(row.total ?? 0), 0);
    }
  }
  for (const area of CATALOG_AREAS) {
    if (aiEmployeeMay(input.grants, area, "view")) {
      context[area] = await listCatalog(input.tenantId, area, { reportAmounts: dollars, employeeId: input.employeeId });
    }
  }
  if (input.employeeId) {
    const drafts = await listEmployeeDrafts(input.tenantId, input.employeeId);
    context.drafts = drafts.map((draft) => ({
      id: draft.id,
      kind: draft.kind,
      status: draft.status,
      createdAt: draft.createdAt,
      liveId: draft.liveId,
    }));
  }
  if (Object.keys(context).length === 0) {
    context.note = "This AI employee cannot view any granted area yet.";
  }
  return context;
}
