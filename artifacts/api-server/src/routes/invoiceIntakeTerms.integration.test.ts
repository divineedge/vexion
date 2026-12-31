import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

const holder = vi.hoisted(() => ({ connection: null as any }));
vi.mock("@workspace/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@workspace/db")>();
  return {
    ...original,
    db: new Proxy(original.db, { get(target, key) {
      const current = holder.connection ?? target;
      const value = current[key];
      return typeof value === "function" ? value.bind(current) : value;
    } }),
  };
});

import { db, pool, tenantsTable, usersTable, vendorsTable } from "@workspace/db";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";
import vendorDocumentsRouter from "./vendorDocuments";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("vendor invoice terms and due dates", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  let vendorId = 0;
  let invoiceId = "";
  let laterId = "";
  let otherInvoice = "";
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: owner });
    next();
  });
  app.use(aiRouter);
  app.use(apiRouter);
  app.use(vendorDocumentsRouter);

  const asEmployee = (apiCode: string, accessCode: string) => ({
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  async function insertInvoice(companyId: number, vendor: number | null, number: string, invoiceDate: string) {
    const documentId = randomUUID();
    const id = randomUUID();
    await db.execute(sql`INSERT INTO document_uploads (id, company_id, file_url, file_name, file_type, processed_status)
      VALUES (${documentId}, ${companyId}, ${"data:application/pdf;base64,JVBERi0xLjQKCiUlRU9G"}, ${"invoice.pdf"}, ${"pdf"}, ${"pending"})`);
    await db.execute(sql`INSERT INTO vendor_invoice_records (id, company_id, document_id, vendor_id, invoice_number, invoice_date, total_amount, payment_status, vendor_confirmed)
      VALUES (${id}, ${companyId}, ${documentId}, ${vendor}, ${number}, ${invoiceDate}, ${40}, ${"unpaid"}, ${false})`);
    await db.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type)
      VALUES (${randomUUID()}, ${id}, ${"Fuel"}, ${1}, ${40}, ${40}, ${"overhead"})`);
    return id;
  }

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `invoice_terms_${++savepoint}`;
        await client.query(`SAVEPOINT ${name}`);
        try {
          const result = await fn(holder.connection);
          await client.query(`RELEASE SAVEPOINT ${name}`);
          return result;
        } catch (error) {
          await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
          await client.query(`RELEASE SAVEPOINT ${name}`);
          throw error;
        }
      };
      const value = (target as unknown as Record<PropertyKey, unknown>)[key];
      return typeof value === "function" ? value.bind(target) : value;
    } });

    tenant = (await db.insert(tenantsTable).values({ name: `Terms ${suffix}`, timezone: "America/Denver" }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Other terms ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-terms-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    vendorId = (await db.insert(vendorsTable).values({ tenantId: tenant, name: "Acme Fuel" }).returning())[0].id;
    const otherVendor = (await db.insert(vendorsTable).values({ tenantId: otherTenant, name: "Other Fuel" }).returning())[0].id;
    invoiceId = await insertInvoice(tenant, vendorId, "T-1", "2026-11-01");
    laterId = await insertInvoice(tenant, vendorId, "T-2", "2026-12-20");
    otherInvoice = await insertInvoice(otherTenant, otherVendor, "Z-9", "2026-11-01");
  });

  afterAll(async () => {
    if (client) {
      try { await client.query("ROLLBACK"); } finally {
        holder.connection = null;
        client.release();
        await pool.end();
      }
    }
  });

  it("derives due dates, filters overdue bills, and keeps draft write pending", async () => {
    const reader = await request(app).post("/ai-employees").send({ name: "Terms Reader" });
    const writer = await request(app).post("/ai-employees").send({ name: "Terms Writer" });
    const drafter = await request(app).post("/ai-employees").send({ name: "Terms Drafter" });
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ areas: { invoiceIntake: "view" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${writer.body.id}`).send({ areas: { invoiceIntake: "edit" }, reportAmounts: true })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${drafter.body.id}`).send({ areas: { invoiceIntake: "draft" } })).status).toBe(200);

    const write = asEmployee(writer.body.apiCode, writer.body.accessCode);
    const saved = await write.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId, terms: "Net 30" },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.record.terms).toBe("Net 30");
    expect(saved.body.record.dueDate).toBe("2026-12-01");
    expect(saved.body.record.overdue).toBe(true);

    const later = await write.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId: laterId, terms: "Net 15", dueDate: "2027-01-10" },
    });
    expect(later.status).toBe(200);
    expect(later.body.record.dueDate).toBe("2027-01-10");

    const read = asEmployee(reader.body.apiCode, reader.body.accessCode);
    const listed = await read.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view" });
    expect(listed.status).toBe(200);
    const row = listed.body.record.records.find((item: { id: string }) => item.id === invoiceId);
    expect(row.terms).toBe("Net 30");
    expect(row.dueDate).toBe("2026-12-01");
    expect(row.overdue).toBe(true);
    expect(row.totalAmount).toBeUndefined();
    expect(listed.body.record.records.some((item: { id: string }) => item.id === otherInvoice)).toBe(false);

    const overdue = await read.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view", change: { overdue: true } });
    expect(overdue.body.record.records.map((item: { id: string }) => item.id)).toEqual([invoiceId]);

    const ranged = await read.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { page: 1, limit: 10, dueFrom: "2027-01-01", dueTo: "2027-01-31" },
    });
    expect(ranged.body.record.records.map((item: { id: string }) => item.id)).toEqual([laterId]);

    const opened = await read.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view", change: { invoiceId } });
    expect(opened.body.record.dueDate).toBe("2026-12-01");

    const office = await request(app).get("/vendor-documents?overdue=true");
    expect(office.status).toBe(200);
    expect(office.body.records.map((item: { id: string }) => item.id)).toEqual([invoiceId]);
    const detail = await request(app).get(`/vendor-documents/${invoiceId}`);
    expect(detail.body.terms).toBe("Net 30");
    expect(detail.body.dueDate).toBe("2026-12-01");

    const draft = asEmployee(drafter.body.apiCode, drafter.body.accessCode);
    const pending = await draft.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId, terms: "Net 45" },
    });
    expect(pending.status).toBe(200);
    expect(pending.body.record.status).toBe("pending");
    const still = await read.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view", change: { invoiceId } });
    expect(still.body.record.terms).toBe("Net 30");

    const foreign = await read.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view", change: { invoiceId: otherInvoice } });
    expect(foreign.status).toBe(404);
  });
});
