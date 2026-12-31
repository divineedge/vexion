import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

import { db, pool, tenantsTable, usersTable } from "@workspace/db";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import { listPendingDraftRows, groupPendingDraftAlerts } from "../lib/aiDraftAlerts";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";
import hubRouter from "./aiEmployeeHub";

process.env.LOCAL_OBJECT_DIR ??= mkdtempSync(join(tmpdir(), "bulk-draft-photos-"));

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("AI employee bulk drafts", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: owner });
    next();
  });
  app.use(aiRouter);
  app.use(apiRouter);
  app.use(hubRouter);

  const asEmployee = (apiCode: string, accessCode: string) => ({
    get: (path: string) => request(app).get(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `ai_bulk_draft_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `Bulk drafts ${suffix}` }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Other bulk ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-bulk-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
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

  it("keeps one bulk draft, one alert, grants, dollars, review details, and safe approval", async () => {
    const drafter = await request(app).post("/ai-employees").send({ name: "Bulk Drafter" });
    const reader = await request(app).post("/ai-employees").send({ name: "Bulk Reader" });
    const closed = await request(app).post("/ai-employees").send({ name: "Bulk Closed" });
    expect((await request(app).patch(`/ai-employees/${drafter.body.id}`).send({
      areas: { inventory: "draft", customers: "draft" },
    })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ areas: { inventory: "view" } })).status).toBe(200);

    const bot = asEmployee(drafter.body.apiCode, drafter.body.accessCode);
    const me = await bot.get("/ai-employee-api/v1/me");
    expect(me.status).toBe(200);
    expect(me.body.work.bulk.limit).toBe(100);
    expect(me.body.work.bulk.examples.bulkAddInventory.changes).toHaveLength(2);

    expect((await asEmployee(closed.body.apiCode, closed.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", changes: [{ name: "Nope", sku: "NOPE" }],
    })).status).toBe(403);
    expect((await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", changes: [{ name: "Nope", sku: "NOPE" }],
    })).status).toBe(403);

    const single = await bot.post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit",
      change: { action: "create", name: "Single Pat", email: `single-${suffix}@example.invalid`, phone: "555-0100" },
    });
    expect(single.status, JSON.stringify(single.body)).toBe(200);
    expect(single.body.record.draft).toBe(true);
    expect(single.body.record.kind).toBe("customer");

    const bulkAdd = await bot.post("/ai-employee-api/v1/work").send({
      area: "inventory",
      mode: "edit",
      changes: [
        { name: "Male Adapter", sku: `MA-${suffix}`, category: "Irrigation", photoUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", taxInclusiveUnitCost: 4.5 },
        { name: "Female Adapter", sku: `FA-${suffix}`, category: "Irrigation" },
      ],
    });
    expect(bulkAdd.status, JSON.stringify(bulkAdd.body)).toBe(200);
    expect(bulkAdd.body.record.kind).toBe("bulk");
    expect(bulkAdd.body.record.draft).toBe(true);
    expect(bulkAdd.body.record.changeCount).toBe(2);
    const bulkId = bulkAdd.body.record.draftId as number;

    const pending = await request(app).get("/ai-employee-drafts");
    const bulkDraft = pending.body.drafts.find((row: { id: number }) => row.id === bulkId);
    expect(bulkDraft.review.bulk).toBe(true);
    expect(bulkDraft.review.summary).toMatch(/Add 2 inventory/);
    expect(bulkDraft.review.items[0].recordName).toBe("Male Adapter");
    expect(bulkDraft.review.items[0].fields.some((field: { key: string; image?: boolean }) => field.key === "photoUrl" && field.image)).toBe(true);
    expect(JSON.stringify(bulkDraft.payload)).toContain("photoUrl");
    expect(String(bulkDraft.payload.changes[0].payload.photoUrl)).toMatch(/^\/objects\//);

    const alerts = groupPendingDraftAlerts(await listPendingDraftRows(tenant));
    expect(alerts?.draftCount).toBe(2);

    const hidden = await bot.post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "view",
    });
    expect(hidden.status).toBe(200);

    const liveMale = await db.execute(sql`INSERT INTO inventory_items (tenant_id, name, sku, quantity) VALUES (${tenant}, ${"Live Male"}, ${`LIVE-${suffix}`}, ${4}) RETURNING id`);
    const liveFemale = await db.execute(sql`INSERT INTO inventory_items (tenant_id, name, sku, quantity) VALUES (${tenant}, ${"Live Female"}, ${`LIVEF-${suffix}`}, ${4}) RETURNING id`);
    const maleId = Number(liveMale.rows[0].id);
    const femaleId = Number(liveFemale.rows[0].id);
    const shared = await bot.post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", recordIds: [maleId, femaleId], change: { quantity: 9 },
    });
    expect(shared.status, JSON.stringify(shared.body)).toBe(200);
    const sharedId = shared.body.record.draftId as number;
    const sharedDraft = (await request(app).get("/ai-employee-drafts")).body.drafts.find((row: { id: number }) => row.id === sharedId);
    expect(sharedDraft.review.items[0].recordName).toBe("Live Male");
    const quantity = sharedDraft.review.items[0].fields.find((field: { key: string }) => field.key === "quantity");
    expect(quantity.before).toBe(4);
    expect(quantity.after).toBe(9);

    await db.execute(sql`UPDATE inventory_items SET quantity = 6 WHERE id = ${maleId}`);
    const staleDraft = (await request(app).get("/ai-employee-drafts")).body.drafts.find((row: { id: number }) => row.id === sharedId);
    expect(staleDraft.review.items[0].stale).toBe(true);

    const otherItem = await db.execute(sql`INSERT INTO inventory_items (tenant_id, name, sku, quantity) VALUES (${otherTenant}, ${"Foreign"}, ${`FOR-${suffix}`}, ${1}) RETURNING id`);
    const foreign = await bot.post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", recordIds: [Number(otherItem.rows[0].id)], change: { quantity: 2 },
    });
    expect(foreign.status).toBe(404);

    const approved = await request(app).post(`/ai-employee-drafts/${bulkId}/convert`);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const added = await db.execute(sql`SELECT name, photo_url FROM inventory_items WHERE tenant_id = ${tenant} AND sku IN (${`MA-${suffix}`}, ${`FA-${suffix}`})`);
    expect(added.rows).toHaveLength(2);
    expect(added.rows.find((row: { name: string; photo_url: string | null }) => row.name === "Male Adapter")?.photo_url).toMatch(/^\/objects\//);
    expect((await request(app).post(`/ai-employee-drafts/${bulkId}/convert`)).status).toBe(409);

    const noDollars = await request(app).post("/ai-employees").send({ name: "No Dollars" });
    expect((await request(app).patch(`/ai-employees/${noDollars.body.id}`).send({ areas: { inventory: "draft" } })).status).toBe(200);
    const hiddenCost = await asEmployee(noDollars.body.apiCode, noDollars.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit",
      changes: [{ name: "Hidden cost", sku: `HC-${suffix}`, taxInclusiveUnitCost: 12 }],
    });
    expect(hiddenCost.status).toBe(200);
    expect(JSON.stringify(hiddenCost.body.record)).not.toContain("taxInclusiveUnitCost");
  });
});
