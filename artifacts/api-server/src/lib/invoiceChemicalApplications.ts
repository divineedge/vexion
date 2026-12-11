import { and, eq, inArray, or } from "drizzle-orm";
import { chemicalApplicationsTable, db, jobsTable } from "@workspace/db";
import { jobIdsOnInvoice, recordedChemicalName } from "./invoiceChemicalRecords";

export type InvoiceChemicalRecord = {
  id: number;
  jobId: number;
  chemical: string;
  productName: string | null;
  mixtureName: string | null;
  appliedAt: string;
  reentryUntil: string | null;
  rainfastUntil: string | null;
};

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Chemical applications already recorded on the jobs this invoice bills.
 * Returns an empty list when none exist. Never creates an application.
 */
export async function chemicalRecordsForInvoice(
  tenantId: number,
  invoice: { id: number; customerId: number; jobId?: number | null; lineItems?: unknown },
): Promise<InvoiceChemicalRecord[]> {
  const linkedJobIds = jobIdsOnInvoice(invoice);
  const jobs = await db
    .select({ id: jobsTable.id })
    .from(jobsTable)
    .where(and(
      eq(jobsTable.tenantId, tenantId),
      eq(jobsTable.customerId, invoice.customerId),
      linkedJobIds.length
        ? or(eq(jobsTable.invoiceId, invoice.id), inArray(jobsTable.id, linkedJobIds))
        : eq(jobsTable.invoiceId, invoice.id),
    ));
  if (!jobs.length) return [];

  const rows = await db
    .select({
      id: chemicalApplicationsTable.id,
      jobId: chemicalApplicationsTable.jobId,
      productName: chemicalApplicationsTable.productName,
      mixtureName: chemicalApplicationsTable.mixtureName,
      appliedAt: chemicalApplicationsTable.appliedAt,
      reentryUntil: chemicalApplicationsTable.reentryUntil,
      rainfastUntil: chemicalApplicationsTable.rainfastUntil,
    })
    .from(chemicalApplicationsTable)
    .where(and(
      eq(chemicalApplicationsTable.tenantId, tenantId),
      inArray(chemicalApplicationsTable.jobId, jobs.map(job => job.id)),
    ))
    .orderBy(chemicalApplicationsTable.appliedAt);

  return rows.flatMap(row => {
    if (row.jobId == null) return [];
    const appliedAt = iso(row.appliedAt);
    if (!appliedAt) return [];
    return [{
      id: row.id,
      jobId: row.jobId,
      chemical: recordedChemicalName(row.productName, row.mixtureName),
      productName: row.productName ?? null,
      mixtureName: row.mixtureName ?? null,
      appliedAt,
      reentryUntil: iso(row.reentryUntil),
      rainfastUntil: iso(row.rainfastUntil),
    }];
  });
}
