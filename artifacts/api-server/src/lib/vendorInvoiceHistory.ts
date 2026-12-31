import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { bytesFromDataUrl, detectInvoiceFile, normalizeVendorName, sanitizeUploadName } from "./vendorInvoiceIntake";
import { isMissingColumnError } from "./settingsFallback";
import { invoiceTermsView, matchesDueFilter, readDueFilter, resolveVendorTerms, type DueFilter } from "./vendorInvoiceTerms";
import { invoiceMatchesLinkedInventory, type InventoryCatalogRef } from "./invoiceIntakeInventory";
import { lineIsClassified } from "./inventoryReceipts";

const INVOICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const destinations = new Set(["inventory", "bulk_fuel", "equipment", "job_direct_expense", "overhead"]);
const inventoryDestinations = new Set(["inventory", "bulk_fuel", "job_direct_expense"]);

export class InvoiceHistoryError extends Error {
  status: number;
  extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function isInvoiceId(value: unknown): value is string {
  return typeof value === "string" && INVOICE_ID.test(value.trim());
}

export function invoiceIdFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return INVOICE_ID.test(trimmed) ? trimmed : null;
}

type InvoiceRow = {
  id: string;
  documentId: string;
  vendorId: number | null;
  vendorName: string | null;
  draftVendorName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  totalAmount: number;
  taxAmount: number;
  shippingAmount: number;
  paymentStatus: string;
  terms: string | null;
  paymentTermsDays: number | null;
  dueDate: string | null;
  vendorConfirmed: boolean;
  uploadedAt: string;
  fileName: string;
  fileType: string;
  processedStatus: string;
  expenseId: number | null;
};

type LineRow = {
  id: string;
  invoiceId?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  destinationType: string;
  destinationId: string | null;
  fillDate: string | null;
  sku: string;
  unit: string;
  inventoryItemId: number | null;
  classified: boolean;
};

export type InvoiceQueue = "all" | "history" | "intake";

export type DuplicateMatch = {
  vendorId: number | null;
  vendorName: string;
  invoiceNumber: string;
  totalAmount: number;
};

function money(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
}

function vendorLabel(row: { vendorName?: string | null; draftVendorName?: string | null }): string {
  return String(row.vendorName || row.draftVendorName || "").trim();
}

export function duplicateFingerprint(input: DuplicateMatch): string | null {
  const invoiceNumber = input.invoiceNumber.trim().toLowerCase();
  if (!invoiceNumber) return null;
  const vendor = input.vendorId != null && input.vendorId > 0
    ? `id:${input.vendorId}`
    : normalizeVendorName(input.vendorName);
  if (!vendor) return null;
  return `${vendor}|${invoiceNumber}|${money(input.totalAmount).toFixed(2)}`;
}

export function sameInvoiceDuplicate(left: DuplicateMatch, right: DuplicateMatch): boolean {
  const a = duplicateFingerprint(left);
  const b = duplicateFingerprint(right);
  if (a && b && a === b) return true;
  const leftNumber = left.invoiceNumber.trim().toLowerCase();
  const rightNumber = right.invoiceNumber.trim().toLowerCase();
  if (!leftNumber || leftNumber !== rightNumber) return false;
  if (money(left.totalAmount) !== money(right.totalAmount)) return false;
  if (left.vendorId && right.vendorId && left.vendorId === right.vendorId) return true;
  const leftName = normalizeVendorName(left.vendorName);
  const rightName = normalizeVendorName(right.vendorName);
  return Boolean(leftName && rightName && leftName === rightName);
}

function schemaNotReady(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if (isMissingColumnError(current)) return true;
    if ("code" in current && (current as { code?: unknown }).code === "42P01") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

async function hasExpenseColumn(): Promise<boolean> {
  const found = await db.execute(sql`SELECT 1 AS present FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'vendor_invoice_records' AND column_name = 'expense_id'`);
  return found.rows.length > 0;
}

function asInvoice(row: Record<string, unknown>): InvoiceRow {
  return {
    id: String(row.id),
    documentId: String(row.documentId ?? row.document_id ?? ""),
    vendorId: row.vendorId == null && row.vendor_id == null ? null : Number(row.vendorId ?? row.vendor_id),
    vendorName: row.vendorName == null && row.vendor_name == null ? null : String(row.vendorName ?? row.vendor_name),
    draftVendorName: row.draftVendorName == null && row.draft_vendor_name == null ? null : String(row.draftVendorName ?? row.draft_vendor_name),
    invoiceNumber: row.invoiceNumber == null && row.invoice_number == null ? null : String(row.invoiceNumber ?? row.invoice_number),
    invoiceDate: row.invoiceDate == null && row.invoice_date == null ? null : String(row.invoiceDate ?? row.invoice_date).slice(0, 10),
    totalAmount: money(row.totalAmount ?? row.total_amount),
    taxAmount: money(row.taxAmount ?? row.tax_amount),
    shippingAmount: money(row.shippingAmount ?? row.shipping_amount),
    paymentStatus: String(row.paymentStatus ?? row.payment_status ?? "unpaid"),
    terms: row.terms == null && row.paymentTerms == null && row.payment_terms == null ? null : String(row.terms ?? row.paymentTerms ?? row.payment_terms),
    paymentTermsDays: row.paymentTermsDays == null && row.payment_terms_days == null ? null : Number(row.paymentTermsDays ?? row.payment_terms_days),
    dueDate: row.dueDate == null && row.due_date == null ? null : String(row.dueDate ?? row.due_date).slice(0, 10),
    vendorConfirmed: row.vendorConfirmed === true || row.vendor_confirmed === true,
    uploadedAt: String(row.uploadedAt ?? row.uploaded_at ?? row.createdAt ?? row.created_at ?? ""),
    fileName: String(row.fileName ?? row.file_name ?? "invoice"),
    fileType: String(row.fileType ?? row.file_type ?? "pdf"),
    processedStatus: String(row.processedStatus ?? row.processed_status ?? "pending"),
    expenseId: row.expenseId == null && row.expense_id == null ? null : Number(row.expenseId ?? row.expense_id),
  };
}

function asLine(row: Record<string, unknown>): LineRow {
  const bbox = row.bbox && typeof row.bbox === "object" ? row.bbox as { sku?: unknown; unit?: unknown } : {};
  return {
    id: String(row.id),
    invoiceId: row.invoiceId == null && row.invoice_id == null ? undefined : String(row.invoiceId ?? row.invoice_id),
    description: String(row.description ?? ""),
    quantity: Number(row.quantity ?? 0),
    unitPrice: Number(row.unitPrice ?? row.unit_price ?? 0),
    totalPrice: Number(row.totalPrice ?? row.total_price ?? 0),
    destinationType: String(row.destinationType ?? row.destination_type ?? "overhead"),
    destinationId: row.destinationId == null && row.destination_id == null ? null : String(row.destinationId ?? row.destination_id),
    fillDate: row.fillDate == null && row.fill_date == null ? null : String(row.fillDate ?? row.fill_date).slice(0, 10),
    sku: typeof row.sku === "string" ? row.sku : typeof bbox.sku === "string" ? bbox.sku : "",
    unit: typeof row.unit === "string" ? row.unit : typeof bbox.unit === "string" ? bbox.unit : "",
    inventoryItemId: row.inventoryItemId == null && row.inventory_item_id == null
      ? (String(row.destinationType ?? row.destination_type ?? "") === "inventory" && Number(row.destinationId ?? row.destination_id) > 0
        ? Number(row.destinationId ?? row.destination_id)
        : null)
      : Number(row.inventoryItemId ?? row.inventory_item_id),
    classified: lineIsClassified(row.classified),
  };
}

export function invoiceClassificationComplete(invoice: { vendorConfirmed: boolean }, lines: Array<{ classified: boolean }>): boolean {
  if (invoice.vendorConfirmed) return true;
  if (!lines.length) return false;
  return lines.every((line) => line.classified);
}

export function readInvoiceQueue(query: Record<string, unknown> | undefined): InvoiceQueue {
  const value = String(query?.queue ?? "").trim().toLowerCase();
  if (value === "intake" || value === "history" || value === "all") return value;
  return "all";
}

function importedIntoInventory(invoice: InvoiceRow, lines: LineRow[]): boolean {
  return invoice.vendorConfirmed && lines.some((line) => inventoryDestinations.has(line.destinationType));
}

async function loadInvoiceRows(companyId: number): Promise<InvoiceRow[]> {
  const expense = await hasExpenseColumn();
  const select = (terms: boolean) => sql`
    SELECT r.id, r.document_id AS "documentId", r.vendor_id AS "vendorId", v.name AS "vendorName",
      r.draft_vendor_name AS "draftVendorName", r.invoice_number AS "invoiceNumber", r.invoice_date AS "invoiceDate",
      r.total_amount AS "totalAmount", r.tax_amount AS "taxAmount", r.shipping_amount AS "shippingAmount",
      r.payment_status AS "paymentStatus", r.vendor_confirmed AS "vendorConfirmed",
      COALESCE(d.uploaded_at, r.created_at) AS "uploadedAt", d.file_name AS "fileName", d.file_type AS "fileType",
      d.processed_status AS "processedStatus"
      ${expense ? sql`, r.expense_id AS "expenseId"` : sql``}
      ${terms ? sql`, r.payment_terms AS "terms", r.payment_terms_days AS "paymentTermsDays", r.due_date AS "dueDate"` : sql``}
    FROM vendor_invoice_records r
    JOIN document_uploads d ON d.id = r.document_id
    LEFT JOIN vendors v ON v.id = r.vendor_id
    WHERE r.company_id = ${companyId}
    ORDER BY COALESCE(d.uploaded_at, r.created_at) DESC, r.created_at DESC
  `;
  let result;
  try {
    result = await db.execute(select(true));
  } catch (error) {
    if (!schemaNotReady(error)) throw error;
    result = await db.execute(select(false));
  }
  return result.rows.map((row) => asInvoice(row as Record<string, unknown>));
}

async function loadLines(invoiceIds: string[]): Promise<Map<string, LineRow[]>> {
  const grouped = new Map<string, LineRow[]>();
  if (!invoiceIds.length) return grouped;
  let result;
  try {
    result = await db.execute(sql`
      SELECT id, invoice_id AS "invoiceId", description, quantity, unit_price AS "unitPrice", total_price AS "totalPrice",
        destination_type AS "destinationType", destination_id AS "destinationId", fill_date AS "fillDate", bbox,
        inventory_item_id AS "inventoryItemId", classified
      FROM vendor_invoice_line_items
      WHERE invoice_id IN (${sql.join(invoiceIds.map((id) => sql`${id}`), sql`, `)})
      ORDER BY description
    `);
  } catch (error) {
    if (!schemaNotReady(error)) throw error;
    try {
      result = await db.execute(sql`
        SELECT id, invoice_id AS "invoiceId", description, quantity, unit_price AS "unitPrice", total_price AS "totalPrice",
          destination_type AS "destinationType", destination_id AS "destinationId", fill_date AS "fillDate", bbox,
          inventory_item_id AS "inventoryItemId"
        FROM vendor_invoice_line_items
        WHERE invoice_id IN (${sql.join(invoiceIds.map((id) => sql`${id}`), sql`, `)})
        ORDER BY description
      `);
    } catch (inner) {
      if (!schemaNotReady(inner)) throw inner;
      result = await db.execute(sql`
        SELECT id, invoice_id AS "invoiceId", description, quantity, unit_price AS "unitPrice", total_price AS "totalPrice",
          destination_type AS "destinationType", destination_id AS "destinationId", fill_date AS "fillDate", bbox
        FROM vendor_invoice_line_items
        WHERE invoice_id IN (${sql.join(invoiceIds.map((id) => sql`${id}`), sql`, `)})
        ORDER BY description
      `);
    }
  }
  for (const row of result.rows) {
    const line = asLine(row as Record<string, unknown>);
    const key = String(line.invoiceId ?? "");
    grouped.set(key, [...(grouped.get(key) ?? []), line]);
  }
  return grouped;
}

async function inventoryNames(companyId: number): Promise<Map<number, InventoryCatalogRef>> {
  try {
    const result = await db.execute(sql`SELECT id, name, sku FROM inventory_items WHERE tenant_id=${companyId}`);
    return new Map(result.rows.map((row) => {
      const item = row as { id: unknown; name?: unknown; sku?: unknown };
      return [Number(item.id), { name: String(item.name ?? ""), sku: String(item.sku ?? "") }];
    }));
  } catch (error) {
    if (schemaNotReady(error)) return new Map();
    throw error;
  }
}

async function receiptsByInvoice(companyId: number): Promise<Map<string, { status: string; stockApplied: boolean }>> {
  try {
    const result = await db.execute(sql`
      SELECT invoice_id AS "invoiceId", status, stock_applied AS "stockApplied"
      FROM inventory_receipts WHERE company_id=${companyId}
    `);
    return new Map(result.rows.map((row) => {
      const record = row as { invoiceId: string; status: string; stockApplied: boolean };
      return [String(record.invoiceId), { status: String(record.status), stockApplied: record.stockApplied === true }];
    }));
  } catch (error) {
    if (schemaNotReady(error)) return new Map();
    throw error;
  }
}

function matchOf(invoice: InvoiceRow): DuplicateMatch {
  return {
    vendorId: invoice.vendorId,
    vendorName: vendorLabel(invoice),
    invoiceNumber: String(invoice.invoiceNumber ?? ""),
    totalAmount: invoice.totalAmount,
  };
}

function flagDuplicates(invoices: InvoiceRow[]): Map<string, string[]> {
  const flags = new Map<string, string[]>();
  for (let i = 0; i < invoices.length; i++) {
    const left = matchOf(invoices[i]);
    const others: string[] = [];
    for (let j = 0; j < invoices.length; j++) {
      if (i === j) continue;
      if (sameInvoiceDuplicate(left, matchOf(invoices[j]))) others.push(invoices[j].id);
    }
    flags.set(invoices[i].id, others);
  }
  return flags;
}

export async function findDuplicateInvoices(companyId: number, candidate: DuplicateMatch, exceptId?: string): Promise<InvoiceRow[]> {
  const invoices = await loadInvoiceRows(companyId);
  return invoices.filter((invoice) => invoice.id !== exceptId && sameInvoiceDuplicate(candidate, matchOf(invoice)));
}

function stockAlreadyIn(invoice: InvoiceRow, lines: LineRow[], receipt?: { stockApplied: boolean } | null): boolean {
  return importedIntoInventory(invoice, lines) || receipt?.stockApplied === true;
}

function publicListRow(
  invoice: InvoiceRow,
  lines: LineRow[],
  duplicates: string[],
  dollars: boolean,
  names: Map<number, InventoryCatalogRef>,
  receipt?: { status: string; stockApplied: boolean } | null,
) {
  const imported = stockAlreadyIn(invoice, lines, receipt);
  const terms = invoiceTermsView(invoice);
  return {
    id: invoice.id,
    uploadedAt: invoice.uploadedAt,
    vendorId: invoice.vendorId,
    vendorName: vendorLabel(invoice) || null,
    invoiceNumber: invoice.invoiceNumber,
    invoiceDate: invoice.invoiceDate,
    paymentStatus: invoice.paymentStatus,
    terms: terms.terms,
    paymentTermsDays: terms.paymentTermsDays,
    dueDate: terms.dueDate,
    overdue: terms.overdue,
    importedIntoInventory: imported,
    vendorConfirmed: invoice.vendorConfirmed,
    classificationComplete: invoiceClassificationComplete(invoice, lines),
    duplicate: duplicates.length > 0,
    duplicateOf: duplicates,
    fileName: invoice.fileName,
    receiptStatus: receipt?.status ?? null,
    lines: lines.map((line) => publicLine(line, dollars, names)),
    ...(dollars ? { totalAmount: invoice.totalAmount, taxAmount: invoice.taxAmount, shippingAmount: invoice.shippingAmount } : {}),
  };
}

function publicLine(line: LineRow, dollars: boolean, names: Map<number, InventoryCatalogRef>) {
  const inventoryItemId = line.inventoryItemId;
  const linked = inventoryItemId ? names.get(inventoryItemId) : undefined;
  return {
    id: line.id,
    item: line.description,
    description: line.description,
    quantity: line.quantity,
    destinationType: line.destinationType,
    destinationId: line.destinationId,
    fillDate: line.fillDate,
    sku: line.sku,
    unit: line.unit,
    inventoryItemId,
    inventoryItemName: linked?.name ?? null,
    inventoryItemSku: linked?.sku ?? null,
    classified: line.classified,
    ...(dollars ? { unitCost: line.unitPrice, unitPrice: line.unitPrice, totalPrice: line.totalPrice } : {}),
  };
}

export async function invoiceIntakeLines(companyId: number, invoiceIds: string[], dollars: boolean) {
  const grouped = new Map<string, ReturnType<typeof publicLine>[]>();
  if (!invoiceIds.length) return grouped;
  const lines = await loadLines(invoiceIds);
  const names = await inventoryNames(companyId);
  for (const invoiceId of invoiceIds) {
    grouped.set(invoiceId, (lines.get(invoiceId) ?? []).map((line) => publicLine(line, dollars, names)));
  }
  return grouped;
}

export async function listVendorInvoices(companyId: number, options: { dollars?: boolean; fileBase?: string; filter?: DueFilter; inventory?: string; queue?: InvoiceQueue } = {}) {
  const dollars = options.dollars !== false;
  const filter = options.filter ?? {};
  const inventory = options.inventory?.trim() ?? "";
  const queue = options.queue ?? "all";
  try {
    const invoices = await loadInvoiceRows(companyId);
    const lines = await loadLines(invoices.map((invoice) => invoice.id));
    const duplicates = flagDuplicates(invoices);
    const names = await inventoryNames(companyId);
    const receipts = await receiptsByInvoice(companyId);
    const records = invoices
      .map((invoice) => publicListRow(invoice, lines.get(invoice.id) ?? [], duplicates.get(invoice.id) ?? [], dollars, names, receipts.get(invoice.id)))
      .filter((row) => matchesDueFilter(row, filter))
      .filter((row) => !inventory || invoiceMatchesLinkedInventory(row.lines, inventory))
      .filter((row) => queue === "all" || (queue === "history" ? row.classificationComplete : !row.classificationComplete));
    return { records };
  } catch (error) {
    if (schemaNotReady(error)) return { records: [] };
    throw error;
  }
}

async function loadChoices(companyId: number) {
  const hasDraftColumn = (await db.execute(sql`SELECT 1 AS present FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'vendors' AND column_name = 'is_draft'`)).rows.length > 0;
  const vendors = hasDraftColumn
    ? await db.execute(sql`SELECT id, name, is_draft AS "isDraft" FROM vendors WHERE tenant_id=${companyId} ORDER BY is_draft, name`)
    : await db.execute(sql`SELECT id, name, false AS "isDraft" FROM vendors WHERE tenant_id=${companyId} ORDER BY name`);
  const tanks = await db.execute(sql`SELECT id, name, COALESCE(current_gallons, available_thousandths / 1000.0) AS "currentGallons", COALESCE(max_capacity, capacity_thousandths / 1000.0) AS "maxCapacity" FROM bulk_fuel_tanks WHERE tenant_id=${companyId} AND is_active=true ORDER BY name`);
  const jobs = await db.execute(sql`SELECT id, title, status FROM jobs WHERE tenant_id=${companyId} AND status IN ('scheduled', 'in_progress', 'pending', 'on_hold') ORDER BY scheduled_at LIMIT 100`);
  const items = await db.execute(sql`SELECT id, name, sku, quantity, unit, unit_price AS "unitPrice" FROM inventory_items WHERE tenant_id=${companyId} ORDER BY name`);
  return { vendors: vendors.rows, tanks: tanks.rows, jobs: jobs.rows, items: items.rows };
}

export async function viewVendorInvoice(companyId: number, invoiceId: string, options: { dollars?: boolean; fileBase?: string; includeChoices?: boolean } = {}) {
  if (!isInvoiceId(invoiceId)) throw new InvoiceHistoryError(400, "Choose an uploaded invoice");
  const dollars = options.dollars !== false;
  const invoices = await loadInvoiceRows(companyId);
  const invoice = invoices.find((row) => row.id === invoiceId);
  if (!invoice) throw new InvoiceHistoryError(404, "Invoice not found");
  const lines = (await loadLines([invoiceId])).get(invoiceId) ?? [];
  const duplicates = flagDuplicates(invoices).get(invoiceId) ?? [];
  const names = await inventoryNames(companyId);
  const receipts = await receiptsByInvoice(companyId);
  const receipt = receipts.get(invoiceId) ?? null;
  const fileBase = options.fileBase ?? `/api/vendor-documents/${invoice.id}/file`;
  const { receiptForInvoice } = await import("./inventoryReceipts");
  const detail = {
    ...publicListRow(invoice, lines, duplicates, dollars, names, receipt),
    fileUrl: fileBase,
    fileType: invoice.fileType,
    processedStatus: invoice.processedStatus,
    draftVendorName: invoice.draftVendorName,
    lines: lines.map((line) => publicLine(line, dollars, names)),
    receipt: await receiptForInvoice(companyId, invoiceId, dollars),
    inventoryWarning: stockAlreadyIn(invoice, lines, receipt)
      ? "Costs from this invoice were already pulled into inventory."
      : null,
  };
  if (!options.includeChoices) return detail;
  return { ...detail, ...(await loadChoices(companyId)) };
}

export async function vendorInvoiceFile(companyId: number, invoiceId: string) {
  if (!isInvoiceId(invoiceId)) return null;
  const stored = await db.execute(sql`SELECT d.file_url, d.file_name, d.file_type FROM vendor_invoice_records r JOIN document_uploads d ON d.id=r.document_id WHERE r.id=${invoiceId} AND r.company_id=${companyId}`);
  const row = stored.rows[0];
  const decoded = row ? bytesFromDataUrl(String(row.file_url ?? "")) : null;
  const detected = decoded ? detectInvoiceFile(decoded.bytes) : null;
  if (!row || !decoded || !detected) return null;
  return {
    bytes: decoded.bytes,
    contentType: detected.contentType,
    fileName: sanitizeUploadName(String(row.file_name ?? "invoice")).replace(/["\r\n]/g, ""),
  };
}

function editedLine(stored: LineRow | null, line: Record<string, unknown>): LineRow {
  const description = typeof line.description === "string" && line.description.trim() ? line.description.trim().slice(0, 500) : String(stored?.description ?? "");
  const quantity = line.quantity == null || line.quantity === "" ? Number(stored?.quantity ?? 0) : Number(line.quantity);
  const unitPrice = line.unitPrice == null || line.unitPrice === "" ? Number(stored?.unitPrice ?? 0) : Number(line.unitPrice);
  const totalPrice = line.totalPrice == null || line.totalPrice === "" ? Number(stored?.totalPrice ?? quantity * unitPrice) : Number(line.totalPrice);
  if (!description) throw new InvoiceHistoryError(400, "Enter a description for every line.");
  if (!Number.isFinite(quantity) || quantity < 0) throw new InvoiceHistoryError(400, "Enter a quantity for every line.");
  if (!Number.isFinite(unitPrice) || unitPrice < 0 || !Number.isFinite(totalPrice) || totalPrice < 0) throw new InvoiceHistoryError(400, "Enter a price for every line.");
  let destinationType = destinations.has(String(line.destinationType ?? stored?.destinationType ?? "overhead"))
    ? String(line.destinationType ?? stored?.destinationType ?? "overhead")
    : "overhead";
  let destinationId = line.destinationId == null || line.destinationId === "" ? (stored?.destinationId ?? null) : String(line.destinationId);
  const fillDate = typeof line.fillDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(line.fillDate) ? line.fillDate : stored?.fillDate ?? null;
  const sku = typeof line.sku === "string" ? line.sku.trim().slice(0, 80) : stored?.sku ?? "";
  const unit = typeof line.unit === "string" ? line.unit.trim().slice(0, 40) : stored?.unit ?? "";
  const inventoryItemId = resolveEditedInventoryItemId(line, stored, destinationType, destinationId);
  const clearingLink = Object.prototype.hasOwnProperty.call(line, "inventoryItemId")
    && (line.inventoryItemId == null || line.inventoryItemId === "")
    && stored?.inventoryItemId != null;
  if (clearingLink && destinationType === "inventory") {
    destinationType = "overhead";
    destinationId = null;
  }
  return {
    id: stored?.id ?? (typeof line.id === "string" && isInvoiceId(line.id) ? line.id : randomUUID()),
    description, quantity, unitPrice, totalPrice, destinationType, destinationId, fillDate, sku, unit, inventoryItemId,
    classified: true,
  };
}

/** A blank inventoryItemId clears a stored link. An omitted field keeps the stored link. */
export function resolveEditedInventoryItemId(
  line: Record<string, unknown>,
  stored: { inventoryItemId: number | null } | null,
  destinationType: string,
  destinationId: string | null,
): number | null {
  const hasLink = Object.prototype.hasOwnProperty.call(line, "inventoryItemId");
  if (hasLink && (line.inventoryItemId == null || line.inventoryItemId === "")) return null;
  const requested = hasLink ? Number(line.inventoryItemId) : stored?.inventoryItemId ?? null;
  if (requested != null && Number.isInteger(requested) && requested > 0) return requested;
  if (!hasLink && destinationType === "inventory" && Number(destinationId) > 0) return Number(destinationId);
  if (!hasLink) return stored?.inventoryItemId ?? null;
  return null;
}

async function resolveVendor(companyId: number, vendorId: unknown, vendorName: unknown, current: InvoiceRow) {
  if (vendorId != null && vendorId !== "") {
    const id = Number(vendorId);
    if (!Number.isInteger(id) || id <= 0) throw new InvoiceHistoryError(400, "Choose a vendor from this company.");
    const vendor = await db.execute(sql`SELECT id, name FROM vendors WHERE id=${id} AND tenant_id=${companyId}`);
    if (!vendor.rows.length) throw new InvoiceHistoryError(400, "Choose a vendor from this company.");
    return { vendorId: id, vendorName: String(vendor.rows[0].name), draftVendorName: null as string | null };
  }
  const typed = typeof vendorName === "string" ? vendorName.trim().slice(0, 200) : "";
  if (typed) {
    const hasDraftColumn = (await db.execute(sql`SELECT 1 AS present FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'vendors' AND column_name = 'is_draft'`)).rows.length > 0;
    const vendors = hasDraftColumn
      ? await db.execute(sql`SELECT id, name FROM vendors WHERE tenant_id=${companyId} AND is_draft=false ORDER BY name`)
      : await db.execute(sql`SELECT id, name FROM vendors WHERE tenant_id=${companyId} ORDER BY name`);
    const match = vendors.rows.find((row) => normalizeVendorName(String(row.name)) === normalizeVendorName(typed));
    if (match) return { vendorId: Number(match.id), vendorName: typed, draftVendorName: null as string | null };
    return { vendorId: current.vendorId, vendorName: typed, draftVendorName: typed };
  }
  return { vendorId: current.vendorId, vendorName: vendorLabel(current), draftVendorName: current.draftVendorName };
}

export async function updateVendorInvoice(companyId: number, invoiceId: string, change: Record<string, unknown>) {
  if (!isInvoiceId(invoiceId)) throw new InvoiceHistoryError(400, "Choose an uploaded invoice");
  const invoices = await loadInvoiceRows(companyId);
  const current = invoices.find((row) => row.id === invoiceId);
  if (!current) throw new InvoiceHistoryError(404, "Invoice not found");
  const currentLines = (await loadLines([invoiceId])).get(invoiceId) ?? [];
  const vendor = await resolveVendor(companyId, change.vendorId, change.vendorName, current);
  const invoiceNumber = change.invoiceNumber == null ? String(current.invoiceNumber ?? "") : String(change.invoiceNumber).trim().slice(0, 80);
  const invoiceDate = typeof change.invoiceDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(change.invoiceDate) ? change.invoiceDate : current.invoiceDate;
  const totalAmount = change.totalAmount == null || change.totalAmount === "" ? current.totalAmount : money(change.totalAmount);
  const taxAmount = change.taxAmount == null || change.taxAmount === "" ? current.taxAmount : money(change.taxAmount);
  const shippingAmount = change.shippingAmount == null || change.shippingAmount === "" ? current.shippingAmount : money(change.shippingAmount);
  const paymentStatus = change.paymentStatus === "paid" || change.paymentStatus === "partially_paid" || change.paymentStatus === "unpaid"
    ? change.paymentStatus
    : current.paymentStatus;
  const terms = resolveVendorTerms({
    terms: change.terms,
    paymentTerms: change.paymentTerms,
    paymentTermsDays: change.paymentTermsDays,
    dueDate: change.dueDate,
    invoiceDate,
    currentTerms: current.terms,
    currentDays: current.paymentTermsDays,
    currentDueDate: current.dueDate,
    dueDateProvided: change.dueDate !== undefined,
  });
  const previousMatches = await findDuplicateInvoices(companyId, matchOf(current), invoiceId);
  const duplicates = await findDuplicateInvoices(companyId, {
    vendorId: vendor.vendorId,
    vendorName: vendor.vendorName,
    invoiceNumber,
    totalAmount,
  }, invoiceId);
  const newlyMatched = duplicates.filter((row) => !previousMatches.some((prior) => prior.id === row.id));
  if (newlyMatched.length) {
    throw new InvoiceHistoryError(409, "This vendor, invoice number, and amount match another uploaded invoice.", {
      duplicate: true,
      duplicateOf: newlyMatched.map((row) => row.id),
    });
  }
  const incoming = Array.isArray(change.lines) ? change.lines as Record<string, unknown>[] : null;
  await db.transaction(async (tx) => {
    await tx.execute(sql`UPDATE vendor_invoice_records SET vendor_id=${vendor.vendorId}, draft_vendor_name=${vendor.draftVendorName}, invoice_number=${invoiceNumber}, invoice_date=${invoiceDate}, total_amount=${totalAmount}, tax_amount=${taxAmount}, shipping_amount=${shippingAmount}, payment_status=${paymentStatus} WHERE id=${invoiceId} AND company_id=${companyId}`);
    try {
      await tx.execute(sql`UPDATE vendor_invoice_records SET payment_terms=${terms.terms}, payment_terms_days=${terms.paymentTermsDays}, due_date=${terms.dueDate} WHERE id=${invoiceId} AND company_id=${companyId}`);
    } catch (error) {
      if (!schemaNotReady(error)) throw error;
    }
    if (incoming) {
      const kept = new Set<string>();
      for (const line of incoming) {
        const stored = currentLines.find((row) => row.id === String(line.id ?? "")) ?? null;
        const priced = editedLine(stored, line);
        kept.add(priced.id);
        const bbox = JSON.stringify({ sku: priced.sku, unit: priced.unit });
        if (stored) {
          try {
            await tx.execute(sql`UPDATE vendor_invoice_line_items SET description=${priced.description}, quantity=${priced.quantity}, unit_price=${priced.unitPrice}, total_price=${priced.totalPrice}, destination_type=${priced.destinationType}, destination_id=${priced.destinationId}, fill_date=${priced.fillDate}, bbox=${bbox}::jsonb, inventory_item_id=${priced.inventoryItemId}, classified=${true} WHERE id=${priced.id} AND invoice_id=${invoiceId}`);
          } catch (error) {
            if (!schemaNotReady(error)) throw error;
            await tx.execute(sql`UPDATE vendor_invoice_line_items SET description=${priced.description}, quantity=${priced.quantity}, unit_price=${priced.unitPrice}, total_price=${priced.totalPrice}, destination_type=${priced.destinationType}, destination_id=${priced.destinationId}, fill_date=${priced.fillDate}, bbox=${bbox}::jsonb, inventory_item_id=${priced.inventoryItemId} WHERE id=${priced.id} AND invoice_id=${invoiceId}`);
          }
        } else {
          try {
            await tx.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type, destination_id, fill_date, bbox, inventory_item_id, classified) VALUES (${priced.id}, ${invoiceId}, ${priced.description}, ${priced.quantity}, ${priced.unitPrice}, ${priced.totalPrice}, ${priced.destinationType}, ${priced.destinationId}, ${priced.fillDate}, ${bbox}::jsonb, ${priced.inventoryItemId}, ${true})`);
          } catch (error) {
            if (!schemaNotReady(error)) throw error;
            await tx.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type, destination_id, fill_date, bbox, inventory_item_id) VALUES (${priced.id}, ${invoiceId}, ${priced.description}, ${priced.quantity}, ${priced.unitPrice}, ${priced.totalPrice}, ${priced.destinationType}, ${priced.destinationId}, ${priced.fillDate}, ${bbox}::jsonb, ${priced.inventoryItemId})`);
          }
        }
      }
      for (const line of currentLines) {
        if (!kept.has(line.id)) await tx.execute(sql`DELETE FROM vendor_invoice_line_items WHERE id=${line.id} AND invoice_id=${invoiceId}`);
      }
    }
    if (current.vendorConfirmed && current.expenseId) {
      await tx.execute(sql`UPDATE expense_entries SET vendor_id=${vendor.vendorId}, amount=${totalAmount}, date=${invoiceDate}, description=${`Vendor invoice ${invoiceNumber}`} WHERE id=${current.expenseId} AND tenant_id=${companyId}`);
    }
  });
  const { pushVendorBillAlerts } = await import("./vendorBillAlerts");
  void pushVendorBillAlerts(companyId).catch(() => undefined);
  return viewVendorInvoice(companyId, invoiceId, { includeChoices: true });
}

async function reverseInventory(tx: { execute: typeof db.execute }, companyId: number, lines: LineRow[]) {
  for (const line of lines) {
    if (line.destinationType === "inventory" || line.destinationType === "job_direct_expense") {
      const quantity = Math.max(0, Math.round(Number(line.quantity)));
      const itemId = Number(line.destinationId);
      if (quantity > 0 && Number.isInteger(itemId) && itemId > 0) {
        await tx.execute(sql`UPDATE inventory_items AS stock SET quantity=GREATEST(0, stock.quantity-${quantity}) FROM inventory_items AS chosen WHERE chosen.id=${itemId} AND chosen.tenant_id=${companyId} AND stock.id=COALESCE(chosen.stock_item_id, chosen.id) AND stock.tenant_id=${companyId}`);
      }
      await tx.execute(sql`DELETE FROM inventory_reservations WHERE company_id=${companyId} AND invoice_line_id=${line.id} AND status='reserved'`);
    }
    if (line.destinationType === "bulk_fuel") {
      const tankId = Number(line.destinationId);
      const gallons = Math.max(0, Number(line.quantity));
      if (Number.isInteger(tankId) && tankId > 0 && gallons > 0) {
        await tx.execute(sql`UPDATE bulk_fuel_tanks SET current_gallons=GREATEST(0, COALESCE(current_gallons, available_thousandths / 1000.0)-${gallons}), available_thousandths=GREATEST(0, available_thousandths-${Math.round(gallons * 1000)}) WHERE id=${tankId} AND tenant_id=${companyId}`);
      }
    }
  }
}

export async function deleteVendorInvoice(companyId: number, invoiceId: string, confirm: { confirm?: unknown; confirmInventory?: unknown }) {
  if (!isInvoiceId(invoiceId)) throw new InvoiceHistoryError(400, "Choose an uploaded invoice");
  if (confirm.confirm !== true) throw new InvoiceHistoryError(400, "Confirm that you want to delete this invoice.");
  const invoices = await loadInvoiceRows(companyId);
  const current = invoices.find((row) => row.id === invoiceId);
  if (!current) throw new InvoiceHistoryError(404, "Invoice not found");
  const lines = (await loadLines([invoiceId])).get(invoiceId) ?? [];
  const { receiptAppliedStock, reverseReceiptStock } = await import("./inventoryReceipts");
  const imported = importedIntoInventory(current, lines) || await receiptAppliedStock(companyId, invoiceId);
  if (imported && confirm.confirmInventory !== true) {
    throw new InvoiceHistoryError(409, "Costs from this invoice were already pulled into inventory. Confirm again to delete it.", {
      importedIntoInventory: true,
      inventoryWarning: "Costs from this invoice were already pulled into inventory.",
    });
  }
  await db.transaction(async (tx) => {
    if (importedIntoInventory(current, lines)) await reverseInventory(tx, companyId, lines);
    else if (imported) await reverseReceiptStock(tx, companyId, invoiceId);
    if (current.expenseId) {
      await tx.execute(sql`DELETE FROM expense_entries WHERE id=${current.expenseId} AND tenant_id=${companyId}`);
    } else if (current.vendorConfirmed) {
      await tx.execute(sql`DELETE FROM expense_entries WHERE tenant_id=${companyId} AND vendor_id=${current.vendorId} AND description=${`Vendor invoice ${String(current.invoiceNumber ?? "")}`}`);
    }
    await tx.execute(sql`DELETE FROM vendor_invoice_records WHERE id=${invoiceId} AND company_id=${companyId}`);
    await tx.execute(sql`DELETE FROM document_uploads WHERE id=${current.documentId} AND company_id=${companyId}`);
  });
  return { id: invoiceId, deleted: true, importedIntoInventory: imported };
}

export async function rememberInvoiceExpense(companyId: number, invoiceId: string, expenseId: number) {
  if (!await hasExpenseColumn()) return;
  await db.execute(sql`UPDATE vendor_invoice_records SET expense_id=${expenseId} WHERE id=${invoiceId} AND company_id=${companyId}`);
}

export async function invoiceIsArchived(companyId: number, invoiceId: string): Promise<boolean | null> {
  if (!isInvoiceId(invoiceId)) return null;
  try {
    const found = await db.execute(sql`
      SELECT archived_at AS "archivedAt" FROM vendor_invoice_records
      WHERE id = ${invoiceId} AND company_id = ${companyId}
      LIMIT 1
    `);
    const row = found.rows[0] as { archivedAt?: unknown } | undefined;
    if (!row) return null;
    return row.archivedAt != null;
  } catch (error) {
    if (schemaNotReady(error)) return null;
    throw error;
  }
}

export async function archiveVendorInvoice(companyId: number, invoiceId: string) {
  if (!isInvoiceId(invoiceId)) throw new InvoiceHistoryError(400, "Choose an uploaded invoice");
  const updated = await db.execute(sql`
    UPDATE vendor_invoice_records SET archived_at = now()
    WHERE id = ${invoiceId} AND company_id = ${companyId} AND archived_at IS NULL
    RETURNING id
  `);
  if (!updated.rows[0]) throw new InvoiceHistoryError(404, "Invoice not found");
  return { id: invoiceId, archived: true };
}

export function invoiceIdFromChange(change: Record<string, unknown> | undefined, recordId?: unknown): string | null {
  return invoiceIdFrom(change?.invoiceId) ?? invoiceIdFrom(change?.id) ?? invoiceIdFrom(recordId);
}
