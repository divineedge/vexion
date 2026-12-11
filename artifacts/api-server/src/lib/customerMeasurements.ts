import { and, eq, inArray, or } from "drizzle-orm";
import { db, jobsTable, propertiesTable, tenantsTable } from "@workspace/db";
import { measurementNote, usableMeasuredZones, type MeasuredPropertyRef, type MeasurementNote } from "./measurementNote";

export { measurementNote, parseMeasurementSizeOpinion, usableMeasuredZones, MEASUREMENT_NOTE_TEXT } from "./measurementNote";
export type { MeasuredPropertyRef, MeasurementNote } from "./measurementNote";

type InvoiceLike = {
  id: number;
  tenantId: number;
  customerId: number | null;
  jobId?: number | null;
  lineItems?: unknown;
};

/** Address-only invoice note. Map coordinates stay on the signed-in property request. */
export async function invoiceMeasurementNote(invoice: InvoiceLike): Promise<MeasurementNote | null> {
  const properties = await measuredPropertiesForInvoice(invoice);
  if (!properties.length) return null;
  const [tenant] = await db
    .select({ slug: tenantsTable.slug })
    .from(tenantsTable)
    .where(eq(tenantsTable.id, invoice.tenantId));
  return measurementNote(properties, tenant?.slug ?? null);
}

/**
 * Properties billed on this invoice that have a real measurement.
 * Returns addresses only. Callers must not attach vertices to an invoice or a signed-out page.
 */
export async function measuredPropertiesForInvoice(invoice: InvoiceLike): Promise<MeasuredPropertyRef[]> {
  if (!invoice.customerId) return [];
  const [tenant] = await db
    .select({ portalShowMeasurements: tenantsTable.portalShowMeasurements })
    .from(tenantsTable)
    .where(eq(tenantsTable.id, invoice.tenantId));
  if (tenant?.portalShowMeasurements === false) return [];

  const ids = new Set<number>();
  const jobId = invoice.jobId ?? null;
  const jobs = await db
    .select({ propertyId: jobsTable.propertyId })
    .from(jobsTable)
    .where(and(
      eq(jobsTable.tenantId, invoice.tenantId),
      eq(jobsTable.customerId, invoice.customerId),
      jobId ? or(eq(jobsTable.invoiceId, invoice.id), eq(jobsTable.id, jobId)) : eq(jobsTable.invoiceId, invoice.id),
    ));
  for (const job of jobs) if (job.propertyId) ids.add(job.propertyId);

  const items = Array.isArray(invoice.lineItems) ? invoice.lineItems : [];
  for (const item of items) {
    if (!item || typeof item !== "object" || !("propertyId" in item)) continue;
    const id = Number((item as { propertyId?: unknown }).propertyId);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  if (!ids.size) return [];

  const rows = await db
    .select({
      id: propertiesTable.id,
      address: propertiesTable.address,
      city: propertiesTable.city,
      state: propertiesTable.state,
      zip: propertiesTable.zip,
      measurementPolygons: propertiesTable.measurementPolygons,
    })
    .from(propertiesTable)
    .where(and(
      eq(propertiesTable.tenantId, invoice.tenantId),
      eq(propertiesTable.customerId, invoice.customerId),
      inArray(propertiesTable.id, [...ids]),
    ));

  return rows
    .filter(row => usableMeasuredZones(row.measurementPolygons).length > 0)
    .map(row => ({
      id: row.id,
      address: [row.address, row.city, row.state, row.zip].filter(Boolean).join(", "),
    }));
}
