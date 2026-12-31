import { randomBytes } from "node:crypto";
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
import { installInventoryCostSchema } from "../lib/inventoryCosting";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";
import inventoryRouter from "./inventory";
import chemicalsRouter from "./chemicals";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("inventory and chemical coverage", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  let propertyId = 0;
  let otherPropertyId = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: owner });
    next();
  });
  app.use(aiRouter);
  app.use(apiRouter);
  app.use(inventoryRouter);
  app.use(chemicalsRouter);

  const asEmployee = (apiCode: string, accessCode: string) => ({
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  beforeAll(async () => {
    await installInventoryCostSchema();
    await installAdditiveSettingsSchema();
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `inventory_coverage_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `Coverage ${suffix}`, timezone: "America/Denver", defaultMarkupPct: 20 }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Other coverage ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-coverage-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    const customer = await db.execute(sql`INSERT INTO customers (tenant_id, name, email, phone, record_kind) VALUES (${tenant}, ${"Lawn Customer"}, ${`lawn-${suffix}@example.invalid`}, ${"555-0100"}, ${"customer"}) RETURNING id`);
    const otherCustomer = await db.execute(sql`INSERT INTO customers (tenant_id, name, email, phone, record_kind) VALUES (${otherTenant}, ${"Other Customer"}, ${`other-${suffix}@example.invalid`}, ${"555-0101"}, ${"customer"}) RETURNING id`);
    const property = await db.execute(sql`INSERT INTO properties (tenant_id, customer_id, address, size, size_unit, serviceable_area_sqft, measurement_polygons)
      VALUES (${tenant}, ${Number(customer.rows[0].id)}, ${"10 Main"}, ${1000}, ${"sqft"}, ${2000}, ${JSON.stringify([{ label: "Front Lawn", areaSqft: 8000, enabled: true }])}::jsonb) RETURNING id`);
    propertyId = Number(property.rows[0].id);
    const otherProperty = await db.execute(sql`INSERT INTO properties (tenant_id, customer_id, address, size, size_unit)
      VALUES (${otherTenant}, ${Number(otherCustomer.rows[0].id)}, ${"99 Other"}, ${5000}, ${"sqft"}) RETURNING id`);
    otherPropertyId = Number(otherProperty.rows[0].id);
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

  it("saves inventory and chemical fields, drafts until approval, estimates lawn coverage, and hides cost", async () => {
    const reader = await request(app).post("/ai-employees").send({ name: "Coverage Reader" });
    const writer = await request(app).post("/ai-employees").send({ name: "Coverage Writer" });
    const drafter = await request(app).post("/ai-employees").send({ name: "Coverage Drafter" });
    const closed = await request(app).post("/ai-employees").send({ name: "Coverage Closed" });
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ areas: { inventory: "view", chemicals: "view" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${writer.body.id}`).send({ areas: { inventory: "edit", chemicals: "edit" }, reportAmounts: true })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${drafter.body.id}`).send({ areas: { inventory: "draft", chemicals: "draft" }, reportAmounts: true })).status).toBe(200);

    expect((await asEmployee(closed.body.apiCode, closed.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "view",
    })).status).toBe(403);

    const created = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory",
      mode: "edit",
      change: {
        name: "Spring fertilizer", sku: "FERT-50", category: "Fertilizer", vendor: "SiteOne",
        taxInclusiveUnitCost: 40, purchaseSize: 50, purchaseUnit: "lb", usageUnit: "lb",
        coverageAmount: 5000, coverageUnit: "sqft", quantity: 40,
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const itemId = Number(created.body.record.id);
    expect(created.body.record.category).toBe("Fertilizer");
    expect(created.body.record.purchaseSize).toBe(50);
    expect(created.body.record.usageUnit).toBe("lb");

    const weightOunces = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", change: {
        name: "Weight ounce seed", sku: `WT-OZ-${suffix}`, category: "Seed",
        purchaseSize: 1, purchaseUnit: "lb", usageUnit: "wt oz",
        applicationRate: 8, applicationRateUnit: "weight oz", quantity: 16,
      },
    });
    expect(weightOunces.status, JSON.stringify(weightOunces.body)).toBe(200);
    expect(weightOunces.body.record.usageUnit).toBe("wt oz");
    expect(weightOunces.body.record.applicationRateUnit).toBe("weight oz");
    expect(created.body.record.taxInclusiveUnitCost).toBe(40);
    const stored = await db.execute(sql`SELECT unit_price AS cost, marked_up_price AS sell, markup_pct AS markup, quantity FROM inventory_items WHERE id=${itemId}`);
    expect(Number(stored.rows[0].cost)).toBe(40);
    expect(Number(stored.rows[0].sell)).toBe(40);
    expect(stored.rows[0].markup).toBeNull();
    expect(Number(stored.rows[0].quantity)).toBe(40);

    const hidden = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "view", recordId: itemId,
    });
    expect(hidden.status).toBe(200);
    expect(hidden.body.record.taxInclusiveUnitCost).toBeUndefined();
    expect(hidden.body.record.purchaseUnit).toBe("lb");

    const chemical = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "chemicals",
      mode: "edit",
      change: {
        name: "Broadleaf weed control", category: "Chemical", vendor: "SiteOne",
        taxInclusiveUnitCost: 68, purchaseSize: 2.5, purchaseUnit: "gal", usageUnit: "fl oz",
        applicationRate: 4, applicationRateUnit: "fl oz", applicationRateArea: 1000, applicationRateAreaUnit: "sqft",
        epaRegNumber: "524-343", activeIngredients: "Glyphosate 41%",
        labelSdsUrl: "https://example.com/broadleaf-label-sds",
      },
    });
    expect(chemical.status, JSON.stringify(chemical.body)).toBe(200);
    expect(chemical.body.record.usageUnit).toBe("fl oz");
    expect(chemical.body.record.purchaseSize).toBe(2.5);
    expect(chemical.body.record.epaRegNumber).toBe("524-343");
    expect(chemical.body.record.activeIngredients).toBe("Glyphosate 41%");
    expect(chemical.body.record.labelSdsUrl).toBe("https://example.com/broadleaf-label-sds");
    const chemicalId = Number(chemical.body.record.id);
    await db.execute(sql`INSERT INTO media_attachments (tenant_id, entity_type, entity_id, file_key, file_url, mime_type, size_bytes, caption, source)
      VALUES (${tenant}, ${"chemical_label"}, ${chemicalId}, ${"label-key"}, ${"/api/storage/label-key"}, ${"application/pdf"}, ${1200}, ${"Broadleaf label.pdf"}, ${"staff"})`);
    await db.execute(sql`INSERT INTO media_attachments (tenant_id, entity_type, entity_id, file_key, file_url, mime_type, size_bytes, caption, source)
      VALUES (${tenant}, ${"chemical_sds"}, ${chemicalId}, ${"sds-key"}, ${"/api/storage/sds-key"}, ${"application/pdf"}, ${1400}, ${"Broadleaf SDS.pdf"}, ${"staff"})`);
    await db.execute(sql`INSERT INTO media_attachments (tenant_id, entity_type, entity_id, file_key, file_url, mime_type, size_bytes, caption, source)
      VALUES (${otherTenant}, ${"chemical_sds"}, ${chemicalId}, ${"other-sds"}, ${"/api/storage/other-sds"}, ${"application/pdf"}, ${900}, ${"Other SDS.pdf"}, ${"staff"})`);
    const viewedChemical = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "chemicals", mode: "view", recordId: chemicalId,
    });
    expect(viewedChemical.status, JSON.stringify(viewedChemical.body)).toBe(200);
    expect(viewedChemical.body.record.epaRegNumber).toBe("524-343");
    expect(viewedChemical.body.record.activeIngredients).toBe("Glyphosate 41%");
    expect(viewedChemical.body.record.labelSdsUrl).toBe("https://example.com/broadleaf-label-sds");
    expect(viewedChemical.body.record.taxInclusiveUnitCost).toBeUndefined();
    expect(viewedChemical.body.record.documents).toEqual(expect.arrayContaining([
      expect.objectContaining({ documentType: "label", fileName: "Broadleaf label.pdf" }),
      expect.objectContaining({ documentType: "sds", fileName: "Broadleaf SDS.pdf" }),
    ]));
    expect(viewedChemical.body.record.documents.some((row: { fileName: string }) => row.fileName === "Other SDS.pdf")).toBe(false);
    const draftedChemical = await asEmployee(drafter.body.apiCode, drafter.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "chemicals", mode: "edit", recordId: chemicalId,
      change: { epaRegNumber: "100-200", activeIngredients: "2,4-D 3%", labelSdsUrl: "https://example.com/updated-sds" },
    });
    expect(draftedChemical.status, JSON.stringify(draftedChemical.body)).toBe(200);
    expect(draftedChemical.body.record.status).toBe("pending");
    expect(draftedChemical.body.record.epaRegNumber).toBe("100-200");
    const stillLive = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "chemicals", mode: "view", recordId: chemicalId,
    });
    expect(stillLive.status, JSON.stringify(stillLive.body)).toBe(200);
    expect(stillLive.body.record.epaRegNumber).toBe("524-343");
    expect((await request(app).post(`/ai-employee-drafts/${draftedChemical.body.record.draftId}/approve`)).status).toBe(200);
    const approvedChemical = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "chemicals", mode: "view", recordId: chemicalId,
    });
    expect(approvedChemical.status, JSON.stringify(approvedChemical.body)).toBe(200);
    expect(approvedChemical.body.record.epaRegNumber).toBe("100-200");
    expect(approvedChemical.body.record.activeIngredients).toBe("2,4-D 3%");
    expect(approvedChemical.body.record.labelSdsUrl).toBe("https://example.com/updated-sds");
    const otherChemical = await db.execute(sql`INSERT INTO chemical_products (tenant_id, name, unit, quantity_on_hand, epa_reg_number)
      VALUES (${otherTenant}, ${"Other tenant weed control"}, ${"oz"}, ${0}, ${"999-000"}) RETURNING id`);
    const foreignChemical = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "chemicals", mode: "view", recordId: Number(otherChemical.rows[0].id),
    });
    expect(foreignChemical.status).toBe(404);

    const weightChemical = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "chemicals",
      mode: "edit",
      change: {
        name: "Granular fertilizer", category: "Chemical",
        purchaseSize: 1, purchaseUnit: "lb", usageUnit: "wt oz",
        applicationRate: 4, applicationRateUnit: "wt oz", applicationRateArea: 1000, applicationRateAreaUnit: "sqft",
      },
    });
    expect(weightChemical.status, JSON.stringify(weightChemical.body)).toBe(200);
    expect(weightChemical.body.record.usageUnit).toBe("wt oz");
    expect(weightChemical.body.record.applicationRateUnit).toBe("wt oz");

    const cross = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", change: { name: "Bad mix", sku: "BAD-1", purchaseSize: 50, purchaseUnit: "lb", usageUnit: "fl oz" },
    });
    expect(cross.status).toBe(400);

    const drafted = await asEmployee(drafter.body.apiCode, drafter.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory",
      mode: "edit",
      change: { name: "Bluegrass seed", sku: "SEED-25", category: "Seed", purchaseSize: 25, purchaseUnit: "lb", usageUnit: "lb", coverageAmount: 4000, coverageUnit: "sqft" },
    });
    expect(drafted.status).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    const pendingList = await request(app).get("/inventory");
    expect(pendingList.body.some((row: { sku: string }) => row.sku === "SEED-25")).toBe(false);
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`)).status).toBe(200);
    const live = await request(app).get("/inventory");
    const seed = live.body.find((row: { sku: string }) => row.sku === "SEED-25");
    expect(seed.coverageAmount).toBe(4000);
    expect(seed.purchaseSize).toBe(25);

    const estimate = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "view", change: { action: "estimate", propertyId },
    });
    expect(estimate.status, JSON.stringify(estimate.body)).toBe(200);
    expect(estimate.body.record.lawnSqft).toBe(8000);
    expect(estimate.body.record.lawnSource).toBe("lawn measurements");
    const fert = estimate.body.record.products.find((row: { sku?: string }) => row.sku === "FERT-50");
    expect(fert.neededPurchase).toBe(1.6);
    expect(fert.neededUsage).toBe(80);
    expect(fert.reorder).toBe(true);

    const foreign = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "view", change: { action: "estimate", propertyId: otherPropertyId },
    });
    expect(foreign.status).toBe(404);

    const office = await request(app).get(`/inventory/coverage-estimates?propertyId=${propertyId}`);
    expect(office.status).toBe(200);
    expect(office.body.products.length).toBeGreaterThan(0);
  });

  it("returns every inventory and chemical row on a plain list, and pages only when asked", async () => {
    const reader = await request(app).post("/ai-employees").send({ name: "List Reader" });
    const closed = await request(app).post("/ai-employees").send({ name: "List Closed" });
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ areas: { inventory: "view", chemicals: "view" } })).status).toBe(200);

    for (let i = 1; i <= 45; i += 1) {
      await db.execute(sql`INSERT INTO inventory_items (tenant_id, name, sku, quantity, unit, unit_price, marked_up_price)
        VALUES (${tenant}, ${`List part ${i}`}, ${`LIST-${suffix}-${i}`}, ${1}, ${"each"}, ${3}, ${3})`);
      await db.execute(sql`INSERT INTO chemical_products (tenant_id, name, unit, quantity_on_hand)
        VALUES (${tenant}, ${`List chemical ${i}`}, ${"oz"}, ${0})`);
    }
    await db.execute(sql`INSERT INTO inventory_items (tenant_id, name, sku, quantity, unit, unit_price, marked_up_price)
      VALUES (${otherTenant}, ${"Other tenant part"}, ${`OTHER-${suffix}`}, ${1}, ${"each"}, ${9}, ${9})`);
    await db.execute(sql`INSERT INTO chemical_products (tenant_id, name, unit, quantity_on_hand)
      VALUES (${otherTenant}, ${"Other tenant chemical"}, ${"oz"}, ${0})`);

    expect((await asEmployee(closed.body.apiCode, closed.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "view",
    })).status).toBe(403);

    const inventoryCount = await db.execute(sql`SELECT count(*)::int AS n FROM inventory_items WHERE tenant_id=${tenant}`);
    const chemicalCount = await db.execute(sql`SELECT count(*)::int AS n FROM chemical_products WHERE tenant_id=${tenant}`);
    const inventoryTotal = Number(inventoryCount.rows[0].n);
    const chemicalTotal = Number(chemicalCount.rows[0].n);
    expect(inventoryTotal).toBeGreaterThan(40);
    expect(chemicalTotal).toBeGreaterThan(40);

    const inventory = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "view",
    });
    expect(inventory.status, JSON.stringify(inventory.body)).toBe(200);
    expect(inventory.body.record.records).toHaveLength(inventoryTotal);
    expect(inventory.body.record.total).toBe(inventoryTotal);
    expect(inventory.body.record.nextPage).toBeUndefined();
    expect(inventory.body.record.records.some((row: { sku: string }) => row.sku === `OTHER-${suffix}`)).toBe(false);
    expect(inventory.body.record.records.some((row: { sku: string }) => row.sku === `LIST-${suffix}-45`)).toBe(true);
    expect(inventory.body.record.records.every((row: { taxInclusiveUnitCost?: number }) => row.taxInclusiveUnitCost === undefined)).toBe(true);

    const paged = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "view", change: { page: 1, limit: 20 },
    });
    expect(paged.status).toBe(200);
    expect(paged.body.record.records).toHaveLength(20);
    expect(paged.body.record.page).toBe(1);
    expect(paged.body.record.limit).toBe(20);
    expect(paged.body.record.total).toBe(inventoryTotal);
    expect(paged.body.record.nextPage).toBe(2);

    const chemicals = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "chemicals", mode: "view",
    });
    expect(chemicals.status, JSON.stringify(chemicals.body)).toBe(200);
    expect(chemicals.body.record.records).toHaveLength(chemicalTotal);
    expect(chemicals.body.record.total).toBe(chemicalTotal);
    expect(chemicals.body.record.records.some((row: { name: string }) => row.name === "Other tenant chemical")).toBe(false);
    expect(chemicals.body.record.records.some((row: { name: string }) => row.name === "List chemical 45")).toBe(true);
    expect(chemicals.body.record.records.every((row: { taxInclusiveUnitCost?: number }) => row.taxInclusiveUnitCost === undefined)).toBe(true);

    const chemicalPage = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "chemicals", mode: "view", change: { page: 2, limit: 20 },
    });
    expect(chemicalPage.status).toBe(200);
    expect(chemicalPage.body.record.records).toHaveLength(20);
    expect(chemicalPage.body.record.page).toBe(2);
    expect(chemicalPage.body.record.total).toBe(chemicalTotal);
    expect(chemicalPage.body.record.nextPage).toBe(chemicalTotal > 40 ? 3 : null);
  });

  it("returns every staff inventory field, including size, and keeps later columns", async () => {
    const reader = await request(app).post("/ai-employees").send({ name: "Field Reader" });
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ areas: { inventory: "view" } })).status).toBe(200);
    const type = await db.execute(sql`INSERT INTO inventory_part_types (tenant_id, name) VALUES (${tenant}, ${`Type ${suffix}`}) RETURNING id`);
    const typeId = Number(type.rows[0].id);
    const size = await db.execute(sql`INSERT INTO inventory_part_sizes (tenant_id, type_id, name) VALUES (${tenant}, ${typeId}, ${"1 inch"}) RETURNING id`);
    const sizeId = Number(size.rows[0].id);
    await db.execute(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS nozzle text`);
    await db.execute(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS throw_ft double precision`);
    await db.execute(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS arc_degrees double precision`);
    await db.execute(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS pattern text`);
    const inserted = await db.execute(sql`INSERT INTO inventory_items (tenant_id, name, sku, description, category, type_id, size_id, material, schedule_rating, quantity, unit, unit_price, marked_up_price, stock_alerts, available_for_blueprint, length_received, nozzle, throw_ft, arc_degrees, pattern)
      VALUES (${tenant}, ${`Sized part ${suffix}`}, ${`SIZE-${suffix}`}, ${"Full description"}, ${"Pipe"}, ${typeId}, ${sizeId}, ${"PVC"}, ${"Sch 40"}, ${4}, ${"each"}, ${8}, ${10}, ${true}, ${true}, ${20}, ${"15 ft"}, ${15}, ${90}, ${"quarter"}) RETURNING id`);
    const itemId = Number(inserted.rows[0].id);

    const office = await request(app).get("/inventory");
    expect(office.status).toBe(200);
    const officeRow = (office.body as Array<Record<string, unknown>>).find((row) => row.id === itemId);
    expect(officeRow?.sizeName).toBe("1 inch");
    expect(officeRow?.typeName).toBe(`Type ${suffix}`);
    expect(officeRow?.material).toBe("PVC");
    expect(officeRow?.scheduleRating).toBe("Sch 40");
    expect(officeRow?.description).toBe("Full description");

    const viewed = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "view", recordId: itemId,
    });
    expect(viewed.status, JSON.stringify(viewed.body)).toBe(200);
    expect(viewed.body.record.sizeName).toBe("1 inch");
    expect(viewed.body.record.typeName).toBe(`Type ${suffix}`);
    expect(viewed.body.record.sizeId).toBe(sizeId);
    expect(viewed.body.record.material).toBe("PVC");
    expect(viewed.body.record.scheduleRating).toBe("Sch 40");
    expect(viewed.body.record.description).toBe("Full description");
    expect(viewed.body.record.quantity).toBe(4);
    expect(viewed.body.record.stockAlerts).toBe(true);
    expect(viewed.body.record.availableForBlueprint).toBe(true);
    expect(viewed.body.record.lengthReceived).toBe(20);
    expect(viewed.body.record.nozzle).toBe("15 ft");
    expect(viewed.body.record.throwFt).toBe(15);
    expect(viewed.body.record.arcDegrees).toBe(90);
    expect(viewed.body.record.pattern).toBe("quarter");
    expect(viewed.body.record.createdAt).toEqual(expect.any(String));
    expect(viewed.body.record.updatedAt).toEqual(expect.any(String));
    expect(viewed.body.record).toHaveProperty("linkedParts");
    expect(viewed.body.record).toHaveProperty("supplierId");
    expect(viewed.body.record).toHaveProperty("stockItemId");
    expect(Array.isArray(viewed.body.record.locationStock)).toBe(true);
    expect(viewed.body.record.costPrice).toBeUndefined();
    expect(viewed.body.record.unitPrice).toBeUndefined();
    expect(viewed.body.record.taxInclusiveUnitCost).toBeUndefined();

    const listed = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "view",
    });
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const listedRow = (listed.body.record.records as Array<Record<string, unknown>>).find((row) => row.id === itemId);
    expect(listedRow?.sizeName).toBe("1 inch");
    expect(listedRow?.material).toBe("PVC");
    expect(listedRow?.scheduleRating).toBe("Sch 40");
    expect(listedRow?.description).toBe("Full description");
    expect(listedRow?.nozzle).toBe("15 ft");
    expect(listedRow?.updatedAt).toEqual(expect.any(String));
    expect(listedRow?.costPrice).toBeUndefined();
    expect(listed.body.record.types).toEqual(expect.arrayContaining([expect.objectContaining({ id: typeId })]));
    expect(listed.body.record.sizes).toEqual(expect.arrayContaining([expect.objectContaining({ id: sizeId, name: "1 inch" })]));
    expect(Array.isArray(listed.body.record.locations)).toBe(true);
    expect(Array.isArray(listed.body.record.suppliers)).toBe(true);

    const dollarKeys = ["costPrice", "unitPrice", "markedUpPrice", "markupPct", "taxInclusiveUnitCost", "pricePerFoot", "commissionPct"];
    for (const key of Object.keys(officeRow ?? {})) {
      if (dollarKeys.includes(key)) continue;
      expect(viewed.body.record, `missing staff field ${key} on view`).toHaveProperty(key);
      expect(listedRow, `missing staff field ${key} on list`).toHaveProperty(key);
    }
  });
});
