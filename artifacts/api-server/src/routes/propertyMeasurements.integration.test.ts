import { createHash, randomBytes } from "node:crypto";
import express from "express";
import request from "supertest";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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

import { eq } from "drizzle-orm";
import {
  customersTable,
  db,
  pool,
  propertiesTable,
  staffSessionsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { requireVerifiedStaff } from "../lib/verifiedStaff";
import { installPropertyMeasurementSchema } from "../lib/propertyMeasurementSchema";
import { polygonAreaSqft } from "../lib/satelliteMeasurements";
import aiRouter from "./aiEmployees";
import hubRouter from "./aiEmployeeHub";
import apiRouter from "./aiEmployeeApi";
import propertiesRouter from "./properties";

const RUN = !!process.env.DATABASE_URL;
const MAPS_KEY = "server-only-maps-key-xyz";

const square: [number, number][] = [
  [39.7392, -104.9903],
  [39.7392, -104.9901],
  [39.7394, -104.9901],
  [39.7394, -104.9903],
];

describe.skipIf(!RUN)("AI employee property measurements", () => {
  const app = express();
  app.use(express.json());
  const staffApp = express();
  staffApp.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  let customerId = 0;
  let propertyId = 0;
  let foreignPropertyId = 0;
  const suffix = randomBytes(4).toString("hex");
  const previousKey = process.env.GOOGLE_MAPS_API_KEY;

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: owner });
    next();
  });
  app.use(aiRouter);
  app.use(hubRouter);
  app.use(apiRouter);
  app.use(propertiesRouter);

  staffApp.use(requireVerifiedStaff);
  staffApp.use(propertiesRouter);

  const asEmployee = (apiCode: string, accessCode: string) => ({
    get: (path: string) => request(app).get(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  beforeAll(async () => {
    process.env.GOOGLE_MAPS_API_KEY = MAPS_KEY;
    vi.stubGlobal("fetch", async (url: string) => {
      const href = String(url);
      if (href.includes("staticmap") || href.includes("/vt/lyrs=s") || href.includes("World_Imagery")) {
        return new Response(Buffer.from("fake-jpeg"), { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
    });
    await pool.query(`CREATE TABLE IF NOT EXISTS staff_web_push_keys(tenant_id integer PRIMARY KEY REFERENCES tenants(id),public_key text NOT NULL,encrypted_private text NOT NULL)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS staff_web_push_subscriptions(id serial PRIMARY KEY,tenant_id integer NOT NULL REFERENCES tenants(id),
      user_id integer NOT NULL REFERENCES users(id),endpoint text NOT NULL UNIQUE,keys jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now())`);
    client = await pool.connect() as unknown as typeof client;
    const rawQuery = client.query.bind(client);
    let queued = Promise.resolve();
    client.query = ((...args: unknown[]) => {
      const run = queued.then(() => rawQuery(...(args as [string])));
      queued = run.then(() => undefined, () => undefined);
      return run;
    }) as typeof client.query;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `prop_measure_${++savepoint}`;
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

    await installPropertyMeasurementSchema();
    tenant = (await db.insert(tenantsTable).values({ name: `Measure ${suffix}` }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Other ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-measure-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    customerId = (await db.insert(customersTable).values({
      tenantId: tenant, name: "Pat Measure", email: `pat-measure-${suffix}@example.invalid`, phone: "555-0199",
    }).returning())[0].id;
    propertyId = (await db.insert(propertiesTable).values({
      tenantId: tenant, customerId, address: "10 Main St", city: "Denver", state: "CO", zip: "80202",
      lat: 39.7392, lng: -104.9903,
    }).returning())[0].id;
    const otherCustomer = (await db.insert(customersTable).values({
      tenantId: otherTenant, name: "Other", email: `other-measure-${suffix}@example.invalid`, phone: "555-0100",
    }).returning())[0].id;
    foreignPropertyId = (await db.insert(propertiesTable).values({
      tenantId: otherTenant, customerId: otherCustomer, address: "99 Other St", lat: 40, lng: -105,
    }).returning())[0].id;
    await db.insert(staffSessionsTable).values({
      tenantId: tenant, userId: owner, tokenHash: createHash("sha256").update(randomBytes(16).toString("hex")).digest("hex"),
      expiresAt: new Date(Date.now() + 86400000),
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (previousKey == null) delete process.env.GOOGLE_MAPS_API_KEY;
    else process.env.GOOGLE_MAPS_API_KEY = previousKey;
    if (client) {
      try { await client.query("ROLLBACK"); } finally {
        holder.connection = null;
        client.release();
        await pool.end();
      }
    }
  });

  it("keeps measurements off until the grant is on, then reads, drafts, and writes", async () => {
    const closed = await request(app).post("/ai-employees").send({ name: "Closed Measure" });
    const reader = await request(app).post("/ai-employees").send({ name: "Read Measure" });
    const drafter = await request(app).post("/ai-employees").send({ name: "Draft Measure" });
    const writer = await request(app).post("/ai-employees").send({ name: "Write Measure" });
    expect(closed.status).toBe(201);
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ areas: { propertyMeasurements: "view" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${drafter.body.id}`).send({ areas: { propertyMeasurements: "draft" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${writer.body.id}`).send({ areas: { propertyMeasurements: "edit" } })).status).toBe(200);

    const closedApi = asEmployee(closed.body.apiCode, closed.body.accessCode);
    const readerApi = asEmployee(reader.body.apiCode, reader.body.accessCode);
    const drafterApi = asEmployee(drafter.body.apiCode, drafter.body.accessCode);
    const writerApi = asEmployee(writer.body.apiCode, writer.body.accessCode);

    expect((await closedApi.post("/ai-employee-api/v1/work").send({ area: "propertyMeasurements", mode: "view" })).status).toBe(403);
    expect((await readerApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "edit", recordId: propertyId,
      change: { measurements: [{ mode: "area", vertices: square }] },
    })).status).toBe(403);

    const listed = await readerApi.post("/ai-employee-api/v1/work").send({ area: "propertyMeasurements", mode: "view" });
    expect(listed.status).toBe(200);
    expect(listed.body.record.records.some((row: { id: number }) => row.id === propertyId)).toBe(true);
    expect(listed.body.record.records.some((row: { id: number }) => row.id === foreignPropertyId)).toBe(false);

    const viewed = await readerApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "view", recordId: propertyId,
    });
    expect(viewed.status).toBe(200);
    expect(viewed.body.record.lat).toBe(39.7392);
    expect(viewed.body.record.lng).toBe(-104.9903);
    expect(viewed.body.record.imagery.path).toBe(`/properties/${propertyId}/imagery`);
    expect(JSON.stringify(viewed.body)).not.toContain(MAPS_KEY);
    expect(JSON.stringify(viewed.body)).not.toContain("GOOGLE_MAPS_API_KEY");

    const imagery = await readerApi.get(`/ai-employee-api/v1/properties/${propertyId}/imagery`);
    expect(imagery.status).toBe(200);
    expect(imagery.headers["content-type"]).toMatch(/image\//);
    expect(Buffer.from(imagery.body).toString("utf8")).not.toContain(MAPS_KEY);
    expect((await closedApi.get(`/ai-employee-api/v1/properties/${propertyId}/imagery`)).status).toBe(403);
    expect((await readerApi.get(`/ai-employee-api/v1/properties/${foreignPropertyId}/imagery`)).status).toBe(404);

    const foreign = await readerApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "view", recordId: foreignPropertyId,
    });
    expect(foreign.status).toBe(404);
    expect((await readerApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "view", tenantId: otherTenant,
    })).status).toBe(403);

    const drafted = await drafterApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "edit", recordId: propertyId,
      change: {
        measurements: [{
          label: "Front Lawn", zoneTypeId: "1", mode: "area", vertices: square,
          areaSqft: 12, lengthFt: 3,
        }],
      },
    });
    expect(drafted.status).toBe(200);
    expect(drafted.body.record.draft).toBe(true);
    expect(drafted.body.record.status).toBe("pending");
    expect(drafted.body.record.measurements[0].areaSqft).toBeGreaterThan(100);
    expect(drafted.body.record.measurements[0].areaSqft).not.toBe(12);

    const pending = await request(app).get("/ai-employee-drafts");
    expect(pending.status).toBe(200);
    expect(pending.body.drafts.some((row: { id: number; kind: string }) => row.id === drafted.body.record.draftId && row.kind === "property_measurement")).toBe(true);

    const beforeApprove = await request(app).get(`/properties/${propertyId}`);
    expect(beforeApprove.status).toBe(200);
    expect(beforeApprove.body.measurementPolygons ?? []).toHaveLength(0);

    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`)).status).toBe(200);
    const afterApprove = await request(app).get(`/properties/${propertyId}`);
    expect(afterApprove.body.measurementPolygons).toHaveLength(1);
    expect(afterApprove.body.measurementPolygons[0].label).toBe("Front Lawn");
    expect(afterApprove.body.serviceableAreaSqft).toBeGreaterThan(100);

    const wrote = await writerApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "edit", recordId: propertyId,
      change: {
        measurements: [{
          label: "Fence Line", zoneTypeId: "6", mode: "linear",
          vertices: [[39.7392, -104.9903], [39.7394, -104.9903]],
          areaSqft: 9999, lengthFt: 1,
        }],
      },
    });
    expect(wrote.status).toBe(200);
    const live = await request(app).get(`/properties/${propertyId}`);
    expect(live.body.measurementPolygons).toHaveLength(2);
    const fence = live.body.measurementPolygons.find((zone: { label: string }) => zone.label === "Fence Line");
    expect(fence.areaSqft).toBe(0);
    expect(fence.lengthFt).toBeGreaterThan(10);
    expect(fence.lengthFt).not.toBe(1);
    expect(live.body.serviceableAreaSqft).toBeCloseTo(polygonAreaSqft(square), 0);

    expect((await request(staffApp).patch(`/properties/${propertyId}/measurements`).send({
      measurementPolygons: [], serviceableAreaSqft: 0,
    })).status).toBe(401);
    expect((await request(staffApp).get(`/properties/${propertyId}`)).status).toBe(401);

    const [saved] = await db.select({ tenantId: propertiesTable.tenantId }).from(propertiesTable).where(eq(propertiesTable.id, propertyId));
    expect(saved.tenantId).toBe(tenant);
  });

  it("pages every property in the business and can open one past the old 40-row cap", async () => {
    const extraIds: number[] = [];
    for (let index = 0; index < 45; index += 1) {
      const [row] = await db.insert(propertiesTable).values({
        tenantId: tenant,
        customerId,
        address: `${100 + index} Page St`,
        city: "Denver",
        lat: 39.74,
        lng: -104.99,
      }).returning({ id: propertiesTable.id });
      extraIds.push(row.id);
    }
    const reader = await request(app).post("/ai-employees").send({ name: "Paged Properties" });
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({
      areas: { properties: "view", propertyMeasurements: "view" },
    })).status).toBe(200);
    const api = asEmployee(reader.body.apiCode, reader.body.accessCode);

    const first = await api.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "view", change: { page: 1, limit: 50 },
    });
    expect(first.status).toBe(200);
    expect(first.body.record.total).toBeGreaterThan(40);
    expect(first.body.record.records.length).toBe(46);
    expect(first.body.record.nextPage).toBeNull();
    expect(first.body.record.records.some((row: { id: number }) => row.id === extraIds[44])).toBe(true);
    expect(first.body.record.records.some((row: { id: number }) => row.id === foreignPropertyId)).toBe(false);

    const pageTwo = await api.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "view", change: { page: 2, limit: 20 },
    });
    expect(pageTwo.status).toBe(200);
    expect(pageTwo.body.record.page).toBe(2);
    expect(pageTwo.body.record.records).toHaveLength(20);
    expect(pageTwo.body.record.nextPage).toBe(3);

    const searched = await api.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "view", change: { q: "144 Page", page: 1, limit: 50 },
    });
    expect(searched.status).toBe(200);
    expect(searched.body.record.records).toHaveLength(1);
    expect(searched.body.record.records[0].address).toBe("144 Page St");

    const byCustomer = await api.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "view", change: { customerId, page: 1, limit: 50 },
    });
    expect(byCustomer.body.record.total).toBe(46);

    const opened = await api.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "view", recordId: extraIds[44],
    });
    expect(opened.status).toBe(200);
    expect(opened.body.record.address).toBe("144 Page St");

    const measureList = await api.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "view", change: { page: 1, limit: 50 },
    });
    expect(measureList.status).toBe(200);
    expect(measureList.body.record.total).toBe(46);
    expect(measureList.body.record.records.some((row: { id: number }) => row.id === extraIds[44])).toBe(true);

    expect((await api.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "view", recordId: foreignPropertyId,
    })).status).toBe(404);
    expect((await api.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "view", tenantId: otherTenant, change: { page: 1, limit: 50 },
    })).status).toBe(403);
  });

  it("lets staff review and edit a measurement draft, then apply or reject it", async () => {
    const reviewProperty = (await db.insert(propertiesTable).values({
      tenantId: tenant, customerId, address: "22 Review St", city: "Denver", state: "CO", zip: "80202",
      lat: 39.7392, lng: -104.9903,
    }).returning())[0].id;
    const drafter = await request(app).post("/ai-employees").send({ name: "Review Measure" });
    expect((await request(app).patch(`/ai-employees/${drafter.body.id}`).send({ areas: { propertyMeasurements: "draft" } })).status).toBe(200);
    const drafterApi = asEmployee(drafter.body.apiCode, drafter.body.accessCode);
    const editedSquare: [number, number][] = [
      [39.7392, -104.9903],
      [39.7392, -104.9899],
      [39.7395, -104.9899],
      [39.7395, -104.9903],
    ];

    const drafted = await drafterApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "edit", recordId: reviewProperty,
      change: { measurements: [{ label: "Front Lawn", zoneTypeId: "1", mode: "area", vertices: square }] },
    });
    expect(drafted.status).toBe(200);
    const draftId = drafted.body.record.draftId as number;
    const pending = await request(app).get("/ai-employee-drafts");
    const row = pending.body.drafts.find((draft: { id: number }) => draft.id === draftId);
    expect(row.kind).toBe("property_measurement");
    expect(row.payload.measurements[0].vertices).toHaveLength(4);
    expect(row.payload.measurements[0].areaSqft).toBeGreaterThan(100);

    const edited = await request(app).patch(`/ai-employee-drafts/${draftId}`).send({
      measurements: [{ id: row.payload.measurements[0].id, label: "Edited Lawn", zoneTypeId: "1", mode: "area", vertices: editedSquare }],
    });
    expect(edited.status).toBe(200);
    expect(edited.body.payload.measurements[0].label).toBe("Edited Lawn");
    expect(edited.body.payload.replace).toBe(true);
    expect(edited.body.payload.measurements[0].areaSqft).toBeGreaterThan(row.payload.measurements[0].areaSqft);

    const [beforeApprove] = await db.select({ measurementPolygons: propertiesTable.measurementPolygons })
      .from(propertiesTable).where(eq(propertiesTable.id, reviewProperty));
    expect(beforeApprove.measurementPolygons ?? []).toHaveLength(0);

    expect((await request(app).post(`/ai-employee-drafts/${draftId}/convert`)).status).toBe(200);
    const [afterApprove] = await db.select({ measurementPolygons: propertiesTable.measurementPolygons })
      .from(propertiesTable).where(eq(propertiesTable.id, reviewProperty));
    const approvedZones = (afterApprove.measurementPolygons ?? []) as Array<{ label: string; areaSqft: number }>;
    expect(approvedZones).toHaveLength(1);
    expect(approvedZones[0].label).toBe("Edited Lawn");
    expect(approvedZones[0].areaSqft).toBeCloseTo(polygonAreaSqft(editedSquare), 0);

    const second = await drafterApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "edit", recordId: reviewProperty,
      change: {
        replace: true,
        measurements: [{ label: "Rejected Lawn", zoneTypeId: "1", mode: "area", vertices: square }],
      },
    });
    expect(second.status).toBe(200);
    expect((await request(app).patch(`/ai-employee-drafts/${second.body.record.draftId}`).send({
      measurements: [{ label: "Still rejected", zoneTypeId: "1", mode: "area", vertices: square }],
    })).status).toBe(200);
    expect((await request(app).post(`/ai-employee-drafts/${second.body.record.draftId}/reject`)).status).toBe(200);
    const [afterReject] = await db.select({ measurementPolygons: propertiesTable.measurementPolygons })
      .from(propertiesTable).where(eq(propertiesTable.id, reviewProperty));
    const rejectedZones = (afterReject.measurementPolygons ?? []) as Array<{ label: string }>;
    expect(rejectedZones).toHaveLength(1);
    expect(rejectedZones[0].label).toBe("Edited Lawn");

    const tech = (await db.insert(usersTable).values({
      tenantId: tenant, role: "technician", name: "tech", email: `tech-measure-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    const otherOwner = (await db.insert(usersTable).values({
      tenantId: otherTenant, role: "company_owner", name: "other", email: `other-owner-measure-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    const third = await drafterApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "edit", recordId: reviewProperty,
      change: { measurements: [{ label: "Hold Lawn", zoneTypeId: "1", mode: "area", vertices: square }] },
    });
    const holdId = third.body.record.draftId as number;
    const techApp = express();
    techApp.use(express.json());
    techApp.use((req, _res, next) => {
      Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: tech });
      next();
    });
    techApp.use(hubRouter);
    expect((await request(techApp).patch(`/ai-employee-drafts/${holdId}`).send({
      measurements: [{ label: "Nope", zoneTypeId: "1", mode: "area", vertices: square }],
    })).status).toBe(403);
    expect((await request(techApp).post(`/ai-employee-drafts/${holdId}/convert`)).status).toBe(403);

    const otherApp = express();
    otherApp.use(express.json());
    otherApp.use((req, _res, next) => {
      Object.assign(req, { verifiedTenantId: otherTenant, verifiedUserId: otherOwner });
      next();
    });
    otherApp.use(hubRouter);
    otherApp.use(propertiesRouter);
    expect((await request(otherApp).patch(`/ai-employee-drafts/${holdId}`).send({
      measurements: [{ label: "Stolen", zoneTypeId: "1", mode: "area", vertices: square }],
    })).status).toBe(404);
    expect((await request(otherApp).post(`/ai-employee-drafts/${holdId}/convert`)).status).toBe(404);
    const [stillSaved] = await db.select({ measurementPolygons: propertiesTable.measurementPolygons, tenantId: propertiesTable.tenantId })
      .from(propertiesTable).where(eq(propertiesTable.id, reviewProperty));
    expect(stillSaved.tenantId).toBe(tenant);
    expect(((stillSaved.measurementPolygons ?? []) as Array<{ label: string }>)[0].label).toBe("Edited Lawn");
  });

  it("lets an AI employee see every map pin and move one without opening maps to employees who lack access", async () => {
    const closed = await request(app).post("/ai-employees").send({ name: "Closed Pins" });
    const propertyReader = await request(app).post("/ai-employees").send({ name: "Read Pins" });
    const propertyDrafter = await request(app).post("/ai-employees").send({ name: "Draft Pins" });
    const propertyWriter = await request(app).post("/ai-employees").send({ name: "Write Pins" });
    const measureWriter = await request(app).post("/ai-employees").send({ name: "Write Measure Pins" });
    const measureReader = await request(app).post("/ai-employees").send({ name: "Read Measure Pins" });
    expect((await request(app).patch(`/ai-employees/${propertyReader.body.id}`).send({ areas: { properties: "view" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${propertyDrafter.body.id}`).send({ areas: { properties: "draft" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${propertyWriter.body.id}`).send({ areas: { properties: "edit" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${measureWriter.body.id}`).send({ areas: { propertyMeasurements: "edit" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${measureReader.body.id}`).send({ areas: { propertyMeasurements: "view" } })).status).toBe(200);

    const pinProperty = (await db.insert(propertiesTable).values({
      tenantId: tenant, customerId, address: "22 Pin St", city: "Denver", state: "CO", zip: "80202",
      lat: 39.7392, lng: -104.9903, geofenceLat: 39.7392, geofenceLng: -104.9903, geofenceRadius: 90,
      measurementPolygons: [{
        id: "front", label: "Front Lawn", zoneTypeId: "1", mode: "area",
        vertices: square, areaSqft: 100, lengthFt: 40, enabled: true, color: "#3B82F6",
      }],
    }).returning())[0];

    const closedApi = asEmployee(closed.body.apiCode, closed.body.accessCode);
    const readerApi = asEmployee(propertyReader.body.apiCode, propertyReader.body.accessCode);
    const drafterApi = asEmployee(propertyDrafter.body.apiCode, propertyDrafter.body.accessCode);
    const writerApi = asEmployee(propertyWriter.body.apiCode, propertyWriter.body.accessCode);
    const measureWriterApi = asEmployee(measureWriter.body.apiCode, measureWriter.body.accessCode);
    const measureReaderApi = asEmployee(measureReader.body.apiCode, measureReader.body.accessCode);

    expect((await closedApi.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "view", recordId: pinProperty.id,
    })).status).toBe(403);
    expect((await closedApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "edit", recordId: pinProperty.id, change: { lat: 39.74, lng: -104.99 },
    })).status).toBe(403);

    const viewed = await readerApi.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "view", recordId: pinProperty.id,
    });
    expect(viewed.status).toBe(200);
    expect(viewed.body.record.lat).toBe(39.7392);
    expect(viewed.body.record.lng).toBe(-104.9903);
    expect(viewed.body.record.geofenceLat).toBe(39.7392);
    expect(viewed.body.record.mapPins.location).toEqual({ lat: 39.7392, lng: -104.9903 });
    expect(viewed.body.record.mapPins.geofence.radius).toBe(90);
    expect(viewed.body.record.mapPins.measurements).toHaveLength(4);
    expect(viewed.body.record.measurementPolygons).toHaveLength(1);

    expect((await readerApi.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "edit", recordId: pinProperty.id, change: { lat: 39.74, lng: -104.99 },
    })).status).toBe(403);

    const drafted = await drafterApi.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "edit", recordId: pinProperty.id, change: { lat: 39.7401, lng: -104.9911 },
    });
    expect(drafted.status).toBe(200);
    expect(drafted.body.record.draft).toBe(true);
    const beforeApprove = await request(app).get(`/properties/${pinProperty.id}`);
    expect(beforeApprove.body.lat).toBe(39.7392);
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`)).status).toBe(200);
    const afterApprove = await request(app).get(`/properties/${pinProperty.id}`);
    expect(afterApprove.body.lat).toBeCloseTo(39.7401, 5);
    expect(afterApprove.body.lng).toBeCloseTo(-104.9911, 5);
    expect(afterApprove.body.geofenceLat).toBeCloseTo(39.7401, 5);

    const wrote = await writerApi.post("/ai-employee-api/v1/work").send({
      area: "properties", mode: "edit", recordId: pinProperty.id, change: { lat: 39.7412, lng: -104.9922 },
    });
    expect(wrote.status).toBe(200);
    const afterWrite = await request(app).get(`/properties/${pinProperty.id}`);
    expect(afterWrite.body.lat).toBeCloseTo(39.7412, 5);
    expect(afterWrite.body.lng).toBeCloseTo(-104.9922, 5);

    const measureView = await measureReaderApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "view", recordId: pinProperty.id,
    });
    expect(measureView.status).toBe(200);
    expect(measureView.body.record.mapPins.measurements).toHaveLength(4);
    expect(measureView.body.record.measurements[0].vertices).toHaveLength(4);
    expect((await measureReaderApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "edit", recordId: pinProperty.id,
      change: { measurementId: "front", vertexIndex: 0, lat: 39.7395, lng: -104.9904 },
    })).status).toBe(403);

    const movedDot = await measureWriterApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "edit", recordId: pinProperty.id,
      change: { measurementId: "front", vertexIndex: 0, lat: 39.7395, lng: -104.9904 },
    });
    expect(movedDot.status).toBe(200);
    const afterDot = await request(app).get(`/properties/${pinProperty.id}`);
    expect(afterDot.body.measurementPolygons[0].vertices[0][0]).toBeCloseTo(39.7395, 5);
    expect(afterDot.body.measurementPolygons[0].vertices[0][1]).toBeCloseTo(-104.9904, 5);

    const movedPin = await measureWriterApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "edit", recordId: pinProperty.id,
      change: { lat: 39.742, lng: -104.993 },
    });
    expect(movedPin.status).toBe(200);
    const afterMeasurePin = await request(app).get(`/properties/${pinProperty.id}`);
    expect(afterMeasurePin.body.lat).toBeCloseTo(39.742, 5);
    expect(afterMeasurePin.body.lng).toBeCloseTo(-104.993, 5);
    expect(afterMeasurePin.body.measurementPolygons[0].vertices[0][0]).toBeCloseTo(39.7395, 5);
  });

  it("keeps a drafted location pin and geofence after review edits and approval", async () => {
    const measureDrafter = await request(app).post("/ai-employees").send({ name: "Draft Measure Pins" });
    expect((await request(app).patch(`/ai-employees/${measureDrafter.body.id}`).send({ areas: { propertyMeasurements: "draft" } })).status).toBe(200);
    const drafterApi = asEmployee(measureDrafter.body.apiCode, measureDrafter.body.accessCode);
    const draftProperty = (await db.insert(propertiesTable).values({
      tenantId: tenant, customerId, address: "44 Draft Pin St", city: "Denver", state: "CO", zip: "80202",
      lat: 39.7392, lng: -104.9903, geofenceLat: 39.7392, geofenceLng: -104.9903, geofenceRadius: 90,
      measurementPolygons: [{
        id: "front", label: "Front Lawn", zoneTypeId: "1", mode: "area",
        vertices: square, areaSqft: 100, lengthFt: 40, enabled: true, color: "#3B82F6",
      }],
    }).returning())[0];

    const drafted = await drafterApi.post("/ai-employee-api/v1/work").send({
      area: "propertyMeasurements", mode: "edit", recordId: draftProperty.id, change: { lat: 39.7405, lng: -104.9915 },
    });
    expect(drafted.status).toBe(200);
    expect(drafted.body.record.draft).toBe(true);
    const draftId = drafted.body.record.draftId as number;
    const pending = await request(app).get("/ai-employee-drafts");
    const row = pending.body.drafts.find((draft: { id: number }) => draft.id === draftId);
    expect(row.payload.pinMove).toBe("location");
    expect(row.payload.lat).toBeCloseTo(39.7405, 5);

    const movedDot = square.map((point, index) => (index === 0 ? [39.7396, -104.9905] as [number, number] : point));
    const patchedMeasurements = await request(app).patch(`/ai-employee-drafts/${draftId}`).send({
      measurements: [{
        id: "front", label: "Front Lawn", zoneTypeId: "1", mode: "area",
        vertices: movedDot, enabled: true, color: "#3B82F6",
      }],
      replace: true,
    });
    expect(patchedMeasurements.status).toBe(200);
    expect(patchedMeasurements.body.payload.pinMove).toBe("location");
    expect(patchedMeasurements.body.payload.lat).toBeCloseTo(39.7405, 5);
    expect(patchedMeasurements.body.payload.geofenceLat).toBeCloseTo(39.7405, 5);

    const movedPin = await request(app).patch(`/ai-employee-drafts/${draftId}`).send({
      pinMove: "location", lat: 39.7411, lng: -104.9921, geofenceLat: 39.7411, geofenceLng: -104.9921,
    });
    expect(movedPin.status).toBe(200);
    expect(movedPin.body.payload.lat).toBeCloseTo(39.7411, 5);
    expect(movedPin.body.payload.lng).toBeCloseTo(-104.9921, 5);
    expect(movedPin.body.payload.measurements[0].vertices[0][0]).toBeCloseTo(39.7396, 5);

    const beforeApprove = await request(app).get(`/properties/${draftProperty.id}`);
    expect(beforeApprove.body.lat).toBeCloseTo(39.7392, 5);
    expect((await request(app).post(`/ai-employee-drafts/${draftId}/convert`)).status).toBe(200);
    const afterApprove = await request(app).get(`/properties/${draftProperty.id}`);
    expect(afterApprove.body.lat).toBeCloseTo(39.7411, 5);
    expect(afterApprove.body.lng).toBeCloseTo(-104.9921, 5);
    expect(afterApprove.body.geofenceLat).toBeCloseTo(39.7411, 5);
    expect(afterApprove.body.geofenceLng).toBeCloseTo(-104.9921, 5);
    expect(afterApprove.body.measurementPolygons[0].vertices[0][0]).toBeCloseTo(39.7396, 5);
  });
});
