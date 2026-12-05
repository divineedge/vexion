import { and, eq } from "drizzle-orm";
import { customersTable, db, estimatesTable, invoicesTable, tenantsTable } from "@workspace/db";
import { deliveryFeeAmount, methodForSend, preferenceError, preferencePatch, readMethodOptions, type DeliveryChannel } from "./customerMethods";

type DocumentKind = "estimate" | "invoice";

export async function customerPreferenceUpdates(tenantId: number, body: unknown) {
  const patch = preferencePatch(body);
  if (!Object.keys(patch).length) return {};
  const [tenant] = await db.select({ customFields: tenantsTable.customFields }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  const message = preferenceError(readMethodOptions(tenant?.customFields), patch);
  if (message) {
    const error = new Error(message) as Error & { status?: number };
    error.status = 400;
    throw error;
  }
  return patch;
}

/** Adds the fee for the delivery method actually used, and removes a fee from a different method. */
export async function chargeDeliveryMethod(
  tenantId: number,
  kind: DocumentKind,
  documentId: number,
  channel: DeliveryChannel,
  requestedId: string | null,
): Promise<{ fee: number; lines: Record<string, unknown>[]; subtotal: number; tax: number; total: number }> {
  const table = kind === "estimate" ? estimatesTable : invoicesTable;
  const [doc] = await db.select().from(table).where(and(eq(table.id, documentId), eq(table.tenantId, tenantId)));
  if (!doc) {
    const error = new Error("Not found") as Error & { status?: number };
    error.status = 404;
    throw error;
  }
  if (kind === "invoice" && ["paid", "void", "cancelled"].includes(String(doc.status))) {
    const lines = Array.isArray(doc.lineItems) ? doc.lineItems as Record<string, unknown>[] : [];
    return { fee: 0, lines, subtotal: Number(doc.subtotal ?? 0), tax: Number(doc.tax ?? 0), total: Number(doc.total ?? 0) };
  }
  const [tenant] = await db.select({ customFields: tenantsTable.customFields }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  const options = readMethodOptions(tenant?.customFields);
  let preferred: string | null = null;
  if (doc.customerId) {
    const [customer] = await db.select({
      preferredInvoiceDelivery: customersTable.preferredInvoiceDelivery,
      preferredEstimateDelivery: customersTable.preferredEstimateDelivery,
    }).from(customersTable).where(and(eq(customersTable.id, doc.customerId), eq(customersTable.tenantId, tenantId)));
    preferred = kind === "estimate" ? customer?.preferredEstimateDelivery ?? null : customer?.preferredInvoiceDelivery ?? null;
  }
  const chosen = methodForSend(options, channel, requestedId, preferred);
  if (chosen.error) {
    const error = new Error(chosen.error) as Error & { status?: number };
    error.status = 400;
    throw error;
  }
  const source = Array.isArray(doc.lineItems) ? doc.lineItems.filter((line): line is Record<string, unknown> => !!line && typeof line === "object") : [];
  if (!chosen.method) {
    return { fee: 0, lines: source, subtotal: Number(doc.subtotal ?? 0), tax: Number(doc.tax ?? 0), total: Number(doc.total ?? 0) };
  }
  const method = chosen.method;
  const oldFee = Math.round(source.reduce((sum, line) => {
    if (line.deliveryFee !== true) return sum;
    const amount = Number(line.total ?? line.unitPrice ?? 0);
    return sum + (Number.isFinite(amount) ? amount : 0);
  }, 0) * 100) / 100;
  const storedSubtotal = Number(doc.subtotal ?? 0);
  const base = Math.max(0, Math.round((storedSubtotal - oldFee) * 100) / 100);
  const fee = deliveryFeeAmount(method, base);
  if (fee <= 0 && oldFee <= 0) {
    return { fee: 0, lines: source, subtotal: storedSubtotal, tax: Number(doc.tax ?? 0), total: Number(doc.total ?? 0) };
  }
  const lines = source.filter(line => line.deliveryFee !== true);
  if (fee > 0) {
    lines.push({
      id: `delivery-fee-${method.id}`,
      description: `${method.label} delivery fee`,
      quantity: 1,
      qty: 1,
      unitPrice: fee,
      total: fee,
      isOptional: false,
      deliveryFee: true,
      deliveryFeeMethodId: method.id,
    });
  }
  const oldTax = Number(doc.tax ?? 0);
  const taxRate = storedSubtotal > 0 ? oldTax / storedSubtotal : 0;
  const subtotal = Math.round((base + fee) * 100) / 100;
  const tax = Math.round(subtotal * taxRate * 100) / 100;
  const total = Math.round((subtotal + tax) * 100) / 100;
  const values = { lineItems: lines, subtotal, tax, total };
  if (kind === "estimate") {
    await db.update(estimatesTable).set(values).where(and(eq(estimatesTable.id, documentId), eq(estimatesTable.tenantId, tenantId)));
  } else {
    await db.update(invoicesTable).set(values).where(and(eq(invoicesTable.id, documentId), eq(invoicesTable.tenantId, tenantId)));
  }
  return { fee, lines, subtotal, tax, total };
}
