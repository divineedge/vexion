import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { addDays, invoiceTermsView } from "./vendorInvoiceTerms";
import { logger } from "./logger";

export const DEFAULT_VENDOR_BILL_ALERT_DAYS = 3;

export type VendorBillAlert = {
  id: string;
  invoiceNumber: string | null;
  vendorName: string | null;
  dueDate: string;
  overdue: boolean;
  paymentStatus: string;
  totalAmount: number;
};

export function readVendorBillAlertDays(value: unknown): number | null {
  const days = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isInteger(days) || days < 0 || days > 90) return null;
  return days;
}

export function companyToday(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${read("year")}-${read("month")}-${read("day")}`;
}

export function vendorBillNeedsAlert(input: {
  paymentStatus?: string | null;
  archivedAt?: unknown;
  dueDate?: string | null;
  today: string;
  alertDays: number;
}): boolean {
  if (input.archivedAt) return false;
  if (input.paymentStatus === "paid") return false;
  if (!input.dueDate) return false;
  const horizon = addDays(input.today, input.alertDays);
  return Boolean(horizon && input.dueDate <= horizon);
}

export function vendorBillAlertKey(invoiceId: string, dueDate: string, overdue: boolean): string {
  return `${invoiceId}:${dueDate}:${overdue ? "overdue" : "soon"}`;
}

async function tenantAlertSettings(tenantId: number): Promise<{ days: number; timeZone: string }> {
  try {
    const result = await db.execute(sql`
      SELECT vendor_bill_alert_days AS days, timezone
      FROM tenants WHERE id = ${tenantId}
    `);
    const row = result.rows[0] as { days?: unknown; timezone?: unknown } | undefined;
    return {
      days: readVendorBillAlertDays(row?.days) ?? DEFAULT_VENDOR_BILL_ALERT_DAYS,
      timeZone: typeof row?.timezone === "string" && row.timezone ? row.timezone : "America/Denver",
    };
  } catch {
    return { days: DEFAULT_VENDOR_BILL_ALERT_DAYS, timeZone: "America/Denver" };
  }
}

export async function listVendorBillAlerts(tenantId: number, now = new Date()): Promise<VendorBillAlert[]> {
  const settings = await tenantAlertSettings(tenantId);
  const today = companyToday(settings.timeZone, now);
  let rows: Array<Record<string, unknown>> = [];
  try {
    const result = await db.execute(sql`
      SELECT r.id, r.invoice_number AS "invoiceNumber", r.invoice_date AS "invoiceDate",
        r.payment_status AS "paymentStatus", r.payment_terms AS terms, r.payment_terms_days AS "paymentTermsDays",
        r.due_date AS "dueDate", r.total_amount AS "totalAmount", r.archived_at AS "archivedAt",
        COALESCE(v.name, r.draft_vendor_name) AS "vendorName"
      FROM vendor_invoice_records r
      LEFT JOIN vendors v ON v.id = r.vendor_id AND v.tenant_id = r.company_id
      WHERE r.company_id = ${tenantId}
        AND r.archived_at IS NULL
        AND r.payment_status IN ('unpaid', 'partially_paid')
      ORDER BY r.due_date NULLS LAST, r.created_at DESC
      LIMIT 100
    `);
    rows = result.rows as Array<Record<string, unknown>>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/does not exist/i.test(message)) return [];
    throw error;
  }
  const alerts: VendorBillAlert[] = [];
  for (const row of rows) {
    const view = invoiceTermsView({
      terms: row.terms == null ? null : String(row.terms),
      paymentTermsDays: row.paymentTermsDays == null ? null : Number(row.paymentTermsDays),
      dueDate: row.dueDate == null ? null : String(row.dueDate).slice(0, 10),
      invoiceDate: row.invoiceDate == null ? null : String(row.invoiceDate).slice(0, 10),
      paymentStatus: row.paymentStatus == null ? null : String(row.paymentStatus),
    }, today);
    if (!vendorBillNeedsAlert({
      paymentStatus: row.paymentStatus == null ? null : String(row.paymentStatus),
      archivedAt: row.archivedAt,
      dueDate: view.dueDate,
      today,
      alertDays: settings.days,
    }) || !view.dueDate) continue;
    alerts.push({
      id: String(row.id),
      invoiceNumber: row.invoiceNumber == null ? null : String(row.invoiceNumber),
      vendorName: row.vendorName == null ? null : String(row.vendorName),
      dueDate: view.dueDate,
      overdue: view.overdue,
      paymentStatus: String(row.paymentStatus ?? "unpaid"),
      totalAmount: Number(row.totalAmount ?? 0),
    });
  }
  return alerts.sort((left, right) => left.dueDate.localeCompare(right.dueDate));
}

export async function pushVendorBillAlerts(tenantId: number, now = new Date()): Promise<number> {
  const alerts = await listVendorBillAlerts(tenantId, now);
  if (!alerts.length) return 0;
  const { notifyStaffAlertPhones, officeAlertRecipientIds } = await import("./staffWebPush");
  const recipientUserIds = await officeAlertRecipientIds(tenantId);
  let pushed = 0;
  for (const alert of alerts) {
    const key = vendorBillAlertKey(alert.id, alert.dueDate, alert.overdue);
    let claimed = false;
    try {
      const updated = await db.execute(sql`
        UPDATE vendor_invoice_records
        SET due_alert_pushed = ${key}
        WHERE id = ${alert.id} AND company_id = ${tenantId}
          AND archived_at IS NULL
          AND payment_status IN ('unpaid', 'partially_paid')
          AND due_alert_pushed IS DISTINCT FROM ${key}
        RETURNING id
      `);
      claimed = updated.rows.length > 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/does not exist/i.test(message)) return pushed;
      throw error;
    }
    if (!claimed || !recipientUserIds.length) continue;
    const label = alert.invoiceNumber || "Vendor bill";
    const vendor = alert.vendorName || "a vendor";
    void notifyStaffAlertPhones({
      tenantId,
      recipientUserIds,
      eventKey: `vendor-bill-due:${key}`,
      title: alert.overdue ? `${label} is overdue` : `${label} is due soon`,
      body: `${vendor} · due ${alert.dueDate}`,
      url: `/vendors/documents/${alert.id}`,
      data: { type: "vendor_bill_due", invoiceId: alert.id },
    });
    pushed += 1;
  }
  return pushed;
}

async function processAllTenants() {
  const tenants = await db.execute(sql`SELECT id FROM tenants`);
  for (const row of tenants.rows) {
    const tenantId = Number(row.id);
    if (!Number.isInteger(tenantId)) continue;
    try {
      await pushVendorBillAlerts(tenantId);
    } catch (error) {
      logger.error({ err: error, tenantId }, "Vendor bill alert scheduler error for tenant");
    }
  }
}

export function startVendorBillAlertScheduler() {
  logger.info("Starting vendor bill alert scheduler (runs once on startup, then every 24 hours)");
  void processAllTenants().catch((error) => logger.error({ err: error }, "Vendor bill alert scheduler error"));
  const interval = setInterval(() => {
    void processAllTenants().catch((error) => logger.error({ err: error }, "Vendor bill alert scheduler error"));
  }, 24 * 60 * 60 * 1000);
  interval.unref();
}
