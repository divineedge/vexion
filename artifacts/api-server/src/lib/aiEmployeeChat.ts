import { and, desc, eq, isNull } from "drizzle-orm";
import { customersTable, db, jobsTable, staffNotesTable } from "@workspace/db";
import { aiEmployeeMay } from "./aiEmployeeAccess";

/** Read-only answers about jobs, notes, and the schedule. No keys, no source, no writes. */
export async function chatContext(input: {
  tenantId: number;
  grants: Record<string, boolean>;
}): Promise<Record<string, unknown>> {
  const context: Record<string, unknown> = {};
  if (aiEmployeeMay(input.grants, "jobs", "view")) {
    const jobs = await db.select({
      id: jobsTable.id,
      title: jobsTable.title,
      status: jobsTable.status,
      scheduledAt: jobsTable.scheduledAt,
    }).from(jobsTable).where(and(
      eq(jobsTable.tenantId, input.tenantId),
      isNull(jobsTable.archivedAt),
    )).orderBy(jobsTable.scheduledAt).limit(40);
    context.schedule = jobs.map((job) => ({
      id: job.id,
      title: job.title,
      status: job.status,
      scheduledAt: job.scheduledAt.toISOString(),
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
    const customers = await db.select({
      id: customersTable.id, name: customersTable.name, company: customersTable.company,
    }).from(customersTable).where(and(
      eq(customersTable.tenantId, input.tenantId),
      isNull(customersTable.archivedAt),
    )).orderBy(customersTable.name).limit(40);
    context.customers = customers;
  }
  if (!context.schedule && !context.customers) {
    context.note = "This AI employee cannot view jobs or customers yet.";
  }
  return context;
}
