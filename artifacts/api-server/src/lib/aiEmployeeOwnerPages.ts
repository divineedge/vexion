import { and, count, desc, eq } from "drizzle-orm";
import {
  aiEmployeeGrantsTable,
  companyExperienceTable,
  customersTable,
  db,
  operationsAlertsTable,
  skipReasonsTable,
  softwareBillingAccountsTable,
  tenantKpiSettingsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { areasSnapshot, reportAmountsOn } from "./aiEmployeeAccess";
import { AI_EMPLOYEE_ROLE } from "./roles";
import { staffVisibleRecord } from "./staffVisibleRecord";

export const OWNER_PAGE_AREAS = ["settings", "gettingStarted", "aiEmployees"] as const;
export type OwnerPageAreaId = (typeof OWNER_PAGE_AREAS)[number];

type CatalogResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; error: string };

export function isOwnerPageArea(area: string): area is OwnerPageAreaId {
  return (OWNER_PAGE_AREAS as readonly string[]).includes(area);
}

async function optionalRow<T>(load: () => Promise<T[]>): Promise<T | undefined> {
  try {
    const rows = await load();
    return rows[0];
  } catch {
    return undefined;
  }
}

async function optionalRows<T>(load: () => Promise<T[]>): Promise<T[]> {
  try {
    return await load();
  } catch {
    return [];
  }
}

async function settingsRecord(tenantId: number, dollars: boolean): Promise<Record<string, unknown> | null> {
  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId)).limit(1);
  if (!tenant) return null;
  const [skipReasons, kpi] = await Promise.all([
    db.select().from(skipReasonsTable).where(eq(skipReasonsTable.tenantId, tenantId)),
    db.select().from(tenantKpiSettingsTable).where(eq(tenantKpiSettingsTable.tenantId, tenantId)).limit(1),
  ]);
  return {
    ...staffVisibleRecord(tenant as unknown as Record<string, unknown>, dollars),
    skipReasons: skipReasons.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars)),
    kpiSettings: kpi[0] ? staffVisibleRecord(kpi[0] as unknown as Record<string, unknown>, dollars) : null,
  };
}

async function gettingStartedRecord(tenantId: number): Promise<Record<string, unknown>> {
  const [tenant] = await db.select({
    name: tenantsTable.name,
    timezone: tenantsTable.timezone,
    emailProvider: tenantsTable.emailProvider,
  }).from(tenantsTable).where(eq(tenantsTable.id, tenantId)).limit(1);
  const [customerCount] = await db.select({ n: count() }).from(customersTable).where(eq(customersTable.tenantId, tenantId));
  const [staffCount] = await db.select({ n: count() }).from(usersTable).where(and(
    eq(usersTable.tenantId, tenantId),
    eq(usersTable.isActive, true),
  ));
  const company = await optionalRow(() => db.select().from(companyExperienceTable).where(eq(companyExperienceTable.tenantId, tenantId)).limit(1));
  const account = await optionalRow(() => db.select({ connectReady: softwareBillingAccountsTable.connectReady }).from(softwareBillingAccountsTable).where(eq(softwareBillingAccountsTable.tenantId, tenantId)).limit(1));
  const alerts = await optionalRows(() => db.select().from(operationsAlertsTable).where(eq(operationsAlertsTable.tenantId, tenantId)).orderBy(desc(operationsAlertsTable.updatedAt)));
  const checks = [
    { key: "company", label: "Company name and timezone configured", complete: Boolean(tenant?.name && tenant.timezone), href: "/settings" },
    { key: "employees", label: "A team member has been added", complete: Number(staffCount?.n ?? 0) > 1, href: "/employees" },
    { key: "customers", label: "Your first customer has been added", complete: Number(customerCount?.n ?? 0) > 0, href: "/customers" },
    { key: "email", label: "Email provider configured", complete: Boolean(tenant?.emailProvider), href: "/settings" },
    { key: "payments", label: "Stripe business payout setup confirmed", complete: Boolean(account?.connectReady), href: "/software-billing" },
    { key: "services", label: "Review services and pricing", complete: false, href: "/services" },
    { key: "test_estimate", label: "Create and review a test estimate", complete: false, href: "/estimates" },
    { key: "test_invoice", label: "Create and review a test invoice", complete: false, href: "/invoices" },
    { key: "test_payment", label: "Verify a test-mode payment", complete: false, href: "/software-billing" },
    { key: "data_recovery", label: "Review exports and the recovery procedure", complete: false, href: "/getting-started" },
  ];
  return {
    companyName: tenant?.name ?? null,
    timezone: tenant?.timezone ?? null,
    emailProvider: tenant?.emailProvider ?? null,
    customerCount: Number(customerCount?.n ?? 0),
    staffCount: Number(staffCount?.n ?? 0),
    completedSteps: company?.completedSteps ?? [],
    checks,
    alerts: alerts.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, true)),
  };
}

async function aiEmployeeRecords(tenantId: number): Promise<Array<Record<string, unknown>>> {
  const rows = await db.select().from(usersTable).where(and(
    eq(usersTable.tenantId, tenantId),
    eq(usersTable.role, AI_EMPLOYEE_ROLE),
  ));
  const grantRows = await db.select().from(aiEmployeeGrantsTable).where(eq(aiEmployeeGrantsTable.tenantId, tenantId));
  const byUser = new Map<number, { grants: unknown; jobRole: string | null }>(
    grantRows.map((row) => [row.userId, { grants: row.grants, jobRole: row.jobRole ?? null }]),
  );
  return rows.map((row) => {
    const visible = staffVisibleRecord(row as unknown as Record<string, unknown>, true);
    const grant = byUser.get(row.id);
    const map = grant?.grants && typeof grant.grants === "object" && !Array.isArray(grant.grants)
      ? grant.grants as Record<string, boolean>
      : {};
    return {
      ...visible,
      jobRole: grant?.jobRole ?? null,
      areas: areasSnapshot(map),
      reportAmounts: reportAmountsOn(map),
    };
  });
}

export async function ownerPageWork(input: {
  tenantId: number;
  area: OwnerPageAreaId;
  mode: "view" | "edit";
  recordId?: number;
  change?: Record<string, unknown>;
  reportAmounts?: boolean;
}): Promise<CatalogResult> {
  if (input.mode === "edit") return { ok: false, status: 403, error: "This area can only be viewed" };
  const dollars = input.reportAmounts === true;
  if (input.area === "settings") {
    const data = await settingsRecord(input.tenantId, dollars);
    if (!data) return { ok: false, status: 404, error: "Record not found" };
    return { ok: true, data };
  }
  if (input.area === "gettingStarted") {
    return { ok: true, data: await gettingStartedRecord(input.tenantId) };
  }
  const records = await aiEmployeeRecords(input.tenantId);
  if (Number.isInteger(input.recordId) && (input.recordId ?? 0) > 0) {
    const row = records.find((item) => item.id === input.recordId);
    if (!row) return { ok: false, status: 404, error: "Record not found" };
    return { ok: true, data: row };
  }
  return { ok: true, data: { records, total: records.length } };
}
