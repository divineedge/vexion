import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { customersTable, db, pool, tenantsTable, usersTable } from "@workspace/db";
import { applyAreaLevels } from "./aiEmployeeAccess";
import { presentAiCustomer } from "./aiCustomerRecord";
import { prepareAiWork } from "./aiEmployeeWork";
import { installAutopaySchema } from "./autopaySchema";
import { ensureCustomerContactSchema } from "./customerContacts";
import { installAdditiveSettingsSchema } from "./schemaSafety";

const RUN = !!process.env.DATABASE_URL;

const LIST_FIELDS = [
  "id", "name", "email", "phone", "secondaryPhone", "company", "accountKind", "contacts", "customerType", "referralSource", "referringCustomerId",
  "billingAddress", "billingCity", "billingState", "billingZip", "billingPropertyId",
  "physicalAddress", "physicalCity", "physicalState", "physicalZip",
  "notes", "tags", "customFieldValues",
  "smsOptOut", "emailOptOut", "receiveTexts", "receiveEmails",
  "preferredInvoiceDelivery", "preferredEstimateDelivery", "preferredContactMethod",
  "autoInvoiceOnCompletion", "requirePrepayment", "paymentTermsDays", "paymentTerms", "noCardAlertSilenced", "cardOnFile",
  "prepaid", "servicePlanStatus", "servicePlanName", "servicePlanStart", "servicePlanEnd",
  "engagement", "recordKind", "acquiredFromCampaignId", "acquiredByEmployeeId", "doorHangerVisitId",
  "quoteLinkId", "quoteLinkChannel", "quoteLinkName", "archivedAt", "hiddenAt",
  "googleReviewLeft", "googleReviewLeftAt", "facebookReviewLeft", "facebookReviewLeftAt", "lastReviewRequestSentAt", "lastReviewRequestChannel",
  "createdAt", "updatedAt",
  "autopayOnFile", "autopayMethodType", "autopayLast4", "autopayProcessor", "autopayConsentAt", "autopayFailed",
] as const;

describe.sequential.skipIf(!RUN)("paged customer list query cost", () => {
  let tenantId = 0;
  let employeeId = 0;
  const grants = (() => {
    const applied = applyAreaLevels({}, { customers: "view" });
    if (!applied.ok) throw new Error(applied.error);
    return applied.grants;
  })();

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    await installAutopaySchema();
    await ensureCustomerContactSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: `__cust_page_${randomUUID()}` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [employee] = await db.insert(usersTable).values({
      tenantId, name: "List Bot", email: `bot-${randomUUID()}@example.test`, passwordHash: "mock", role: "ai_employee",
    }).returning({ id: usersTable.id });
    employeeId = employee.id;
    await insertCustomers(80, "active");
    await insertCustomers(20, "cold");
    await insertLeads(12);
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(customersTable).where(eq(customersTable.tenantId, tenantId));
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId));
    await db.delete(tenantsTable).where(eq(tenantsTable.id, tenantId));
  });

  async function insertCustomers(count: number, engagement: "active" | "cold") {
    const stamp = randomUUID();
    await db.insert(customersTable).values(Array.from({ length: count }, (_, index) => ({
      tenantId,
      name: `${engagement} ${stamp} ${index + 1}`,
      email: `${engagement}-${stamp}-${index + 1}@example.test`,
      phone: "555-0100",
      recordKind: "customer" as const,
      engagement,
      notes: "Gate code",
      tags: ["route-a"],
    })));
  }

  async function insertLeads(count: number) {
    const stamp = randomUUID();
    await db.insert(customersTable).values(Array.from({ length: count }, (_, index) => ({
      tenantId,
      name: `lead ${stamp} ${index + 1}`,
      email: `lead-${stamp}-${index + 1}@example.test`,
      phone: "555-0101",
      recordKind: "lead" as const,
      engagement: "warm",
    })));
  }

  async function countQueries<T>(work: () => Promise<T>): Promise<{ result: T; queries: number; ms: number }> {
    const original = pool.query.bind(pool);
    let queries = 0;
    (pool as unknown as { query: typeof pool.query }).query = ((...args: unknown[]) => {
      queries += 1;
      return original(...(args as Parameters<typeof pool.query>));
    }) as typeof pool.query;
    const started = Date.now();
    try {
      const result = await work();
      return { result, queries, ms: Date.now() - started };
    } finally {
      (pool as unknown as { query: typeof pool.query }).query = original;
    }
  }

  async function list(change: Record<string, unknown>) {
    return prepareAiWork({ tenantId, employeeId, area: "customers", mode: "view", grants, change });
  }

  it("returns a 50-row all page and page 2 without per-row work that grows with the full customer count", async () => {
    const firstAll = await countQueries(() => list({ page: 1, limit: 50, filter: "all" }));
    expect(firstAll.result.ok).toBe(true);
    if (!firstAll.result.ok) return;
    expect((firstAll.result.data.records as unknown[]).length).toBe(50);
    expect(firstAll.result.data.filter).toBe("all");
    expect(firstAll.result.data.nextPage).toBe(2);

    await insertCustomers(200, "active");
    await insertCustomers(40, "cold");
    await insertLeads(30);

    const grownAll = await countQueries(() => list({ page: 1, limit: 50, filter: "all" }));
    const grownPageTwo = await countQueries(() => list({ page: 2, limit: 50, filter: "all" }));
    expect(grownAll.result.ok).toBe(true);
    expect(grownPageTwo.result.ok).toBe(true);
    if (!grownAll.result.ok || !grownPageTwo.result.ok) return;

    expect((grownAll.result.data.records as unknown[]).length).toBe(50);
    expect((grownPageTwo.result.data.records as unknown[]).length).toBe(50);
    expect(grownAll.result.data.nextPage).toBe(2);
    expect(grownPageTwo.result.data.page).toBe(2);
    expect(Number(grownAll.result.data.total)).toBeGreaterThan(300);

    // A 50-row page must stay a handful of lookups. Per-row presentation used
    // about eight queries per customer, and work that scanned every customer
    // would climb again after the extra rows were inserted.
    expect(firstAll.queries).toBeLessThan(20);
    expect(grownAll.queries).toBe(firstAll.queries);
    expect(grownPageTwo.queries).toBe(firstAll.queries);
    expect(grownAll.ms).toBeLessThan(2000);
    expect(grownPageTwo.ms).toBeLessThan(2000);

    const sample = (grownAll.result.data.records as Array<Record<string, unknown>>)[0];
    for (const field of LIST_FIELDS) expect(sample).toHaveProperty(field);
    const viewed = await presentAiCustomer(tenantId, Number(sample.id), { grants, dollars: false, related: false, recordKind: "customer" });
    expect(viewed).toMatchObject({
      id: sample.id,
      name: sample.name,
      notes: sample.notes,
      tags: sample.tags,
      paymentTerms: sample.paymentTerms,
      prepaid: sample.prepaid,
      googleReviewLeft: sample.googleReviewLeft,
      smsOptOut: sample.smsOptOut,
    });
    expect(Object.keys(sample).sort()).toEqual(Object.keys(viewed ?? {}).sort());
  });

  it("pages active, past, and lead filters with the same bounded work", async () => {
    for (const filter of ["active", "past", "leads"] as const) {
      const pageOne = await countQueries(() => list({ page: 1, limit: 50, filter }));
      expect(pageOne.result.ok).toBe(true);
      if (!pageOne.result.ok) return;
      const records = pageOne.result.data.records as Array<Record<string, unknown>>;
      expect(records.length).toBeGreaterThan(0);
      expect(records.length).toBeLessThanOrEqual(50);
      expect(pageOne.result.data.filter).toBe(filter);
      expect(pageOne.queries).toBeLessThan(20);
      if (filter === "leads") expect(records.every((row) => row.recordKind === "lead")).toBe(true);
      else expect(records.every((row) => row.recordKind === "customer")).toBe(true);
      if (filter === "past") expect(records.every((row) => row.engagement === "cold" || row.engagement === "warm")).toBe(true);
      if (filter === "active") expect(records.every((row) => row.engagement !== "cold" && row.engagement !== "warm")).toBe(true);
      for (const field of LIST_FIELDS) expect(records[0]).toHaveProperty(field);
    }

    const activeFive = await countQueries(() => list({ page: 1, limit: 5, filter: "active" }));
    expect(activeFive.result.ok).toBe(true);
    if (!activeFive.result.ok) return;
    expect((activeFive.result.data.records as unknown[]).length).toBe(5);
    expect(activeFive.queries).toBeLessThan(20);
  });
});
