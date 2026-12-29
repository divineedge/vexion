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

describe.skipIf(!RUN)("invoice intake paging and archive", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  let vendorId = 0;
  let firstId = "";
  let secondId = "";
  let thirdId = "";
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
    get: (path: string) => request(app).get(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  async function insertInvoice(companyId: number, vendor: number | null, number: string, amount: number) {
    const documentId = randomUUID();
    const id = randomUUID();
    await db.execute(sql`INSERT INTO document_uploads (id, company_id, file_url, file_name, file_type, processed_status)
      VALUES (${documentId}, ${companyId}, ${"data:application/pdf;base64,JVBERi0xLjQKCiUlRU9G"}, ${"invoice.pdf"}, ${"pdf"}, ${"pending"})`);
    await db.execute(sql`INSERT INTO vendor_invoice_records (id, company_id, document_id, vendor_id, invoice_number, invoice_date, total_amount, payment_status, vendor_confirmed)
      VALUES (${id}, ${companyId}, ${documentId}, ${vendor}, ${number}, ${"2026-12-01"}, ${amount}, ${"unpaid"}, ${false})`);
    await db.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type)
      VALUES (${randomUUID()}, ${id}, ${"Diesel"}, ${1}, ${amount}, ${amount}, ${"overhead"})`);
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
        const name = `invoice_paging_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `Paging ${suffix}`, timezone: "America/Denver" }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Other paging ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-paging-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    vendorId = (await db.insert(vendorsTable).values({ tenantId: tenant, name: "Acme Fuel" }).returning())[0].id;
    const otherVendor = (await db.insert(vendorsTable).values({ tenantId: otherTenant, name: "Other Fuel" }).returning())[0].id;
    firstId = await insertInvoice(tenant, vendorId, "P-1", 10);
    secondId = await insertInvoice(tenant, vendorId, "P-2", 20);
    thirdId = await insertInvoice(tenant, vendorId, "P-3", 30);
    otherInvoice = await insertInvoice(otherTenant, otherVendor, "Z-9", 999);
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

  it("keeps the history list and restores paged bookkeeper list plus archive-by-id", async () => {
    const reader = await request(app).post("/ai-employees").send({ name: "Paging Reader" });
    const writer = await request(app).post("/ai-employees").send({ name: "Paging Writer" });
    const drafter = await request(app).post("/ai-employees").send({ name: "Paging Drafter" });
    const closed = await request(app).post("/ai-employees").send({ name: "Paging Closed" });
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ areas: { invoiceIntake: "view" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${writer.body.id}`).send({ areas: { invoiceIntake: "edit" }, reportAmounts: true })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${drafter.body.id}`).send({ areas: { invoiceIntake: "draft" } })).status).toBe(200);

    const api = asEmployee(reader.body.apiCode, reader.body.accessCode);
    const history = await api.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view" });
    expect(history.status).toBe(200);
    expect(history.body.record.records.map((row: { id: string }) => row.id).sort()).toEqual([firstId, secondId, thirdId].sort());
    expect(history.body.record.records.find((row: { id: string }) => row.id === firstId).uploadedAt).toBeTruthy();
    expect(history.body.record.records.find((row: { id: string }) => row.id === firstId).totalAmount).toBeUndefined();
    expect(history.body.record.page).toBeUndefined();
    expect(history.body.record.records.some((row: { id: string }) => row.id === otherInvoice)).toBe(false);

    const opened = await api.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view", change: { invoiceId: firstId } });
    expect(opened.status).toBe(200);
    expect(opened.body.record.lines.length).toBe(1);
    expect((await api.get(`/ai-employee-api/v1/invoice-intake/${firstId}/file`)).status).toBe(200);

    const paged = await api.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view", change: { page: 1, limit: 2 } });
    expect(paged.status).toBe(200);
    expect(paged.body.record.page).toBe(1);
    expect(paged.body.record.limit).toBe(2);
    expect(paged.body.record.total).toBe(3);
    expect(paged.body.record.nextPage).toBe(2);
    expect(paged.body.record.records).toHaveLength(2);
    expect(paged.body.record.records[0].totalAmount).toBeUndefined();
    expect(paged.body.record.records.some((row: { id: string }) => row.id === otherInvoice)).toBe(false);

    const pageTwo = await api.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view", change: { page: 2, limit: 2 } });
    expect(pageTwo.status).toBe(200);
    expect(pageTwo.body.record.records).toHaveLength(1);
    expect(pageTwo.body.record.nextPage).toBeNull();

    expect((await asEmployee(closed.body.apiCode, closed.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { page: 1, limit: 50 },
    })).status).toBe(403);
    expect((await api.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { page: 1, limit: 50 }, tenantId: otherTenant,
    })).status).toBe(403);
    expect((await api.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", recordId: firstId, change: { action: "archive" },
    })).status).toBe(403);

    const writerApi = asEmployee(writer.body.apiCode, writer.body.accessCode);
    const priced = await writerApi.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view", change: { page: 1, limit: 50 } });
    expect(priced.status).toBe(200);
    expect(priced.body.record.records.find((row: { id: string }) => row.id === firstId).totalAmount).toBe(10);

    const drafted = await asEmployee(drafter.body.apiCode, drafter.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", recordId: firstId, change: { action: "archive" },
    });
    expect(drafted.status).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    expect((await writerApi.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { page: 1, limit: 50 },
    })).body.record.records.some((row: { id: string }) => row.id === firstId)).toBe(true);
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`)).status).toBe(200);

    const afterArchive = await writerApi.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { page: 1, limit: 50 },
    });
    expect(afterArchive.body.record.records.some((row: { id: string }) => row.id === firstId)).toBe(false);
    expect(afterArchive.body.record.total).toBe(2);

    const historyAfterArchive = await api.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view" });
    expect(historyAfterArchive.body.record.records.some((row: { id: string }) => row.id === firstId)).toBe(true);
    expect((await api.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { invoiceId: firstId },
    })).status).toBe(200);
    expect((await api.get(`/ai-employee-api/v1/invoice-intake/${firstId}/file`)).status).toBe(200);

    const archived = await writerApi.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", recordId: secondId, change: { action: "archive" },
    });
    expect(archived.status).toBe(200);
    expect(archived.body.record.archived).toBe(true);
    expect((await writerApi.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", recordId: otherInvoice, change: { action: "archive" },
    })).status).toBe(404);

    const edited = await writerApi.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId: thirdId, invoiceNumber: "P-3b", totalAmount: 30 },
    });
    expect(edited.status).toBe(200);
    expect((await request(app).get(`/vendor-documents/${thirdId}`)).body.invoiceNumber).toBe("P-3b");

    expect((await writerApi.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId: thirdId, action: "delete" },
    })).status).toBe(400);
    const deleted = await writerApi.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId: thirdId, action: "delete", confirm: true },
    });
    expect(deleted.status).toBe(200);
    expect(deleted.body.record.deleted).toBe(true);
  });
});
