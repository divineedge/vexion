import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";

const holder = vi.hoisted(() => ({ connection: null as any }));
vi.mock("@workspace/db", async importOriginal => {
  const original = await importOriginal<typeof import("@workspace/db")>();
  return { ...original, db: new Proxy(original.db, { get(target, key) {
    const current = holder.connection ?? target;
    const value = current[key];
    return typeof value === "function" ? value.bind(current) : value;
  } }) };
});

import {
  activityLogTable, customerOtpSessionsTable, customersTable, db, invoicesTable, jobsTable, pool,
  portalMessagesTable, propertiesTable, staffSessionsTable, tenantsTable, usersTable,
} from "@workspace/db";
import portalRouter from "./portal";
import invoicesRouter from "./invoices";
import propertiesRouter from "./properties";
import { requireVerifiedStaff } from "../lib/verifiedStaff";

const zones = [{
  id: "lawn-dots",
  label: "Back lawn dots",
  mode: "area",
  enabled: true,
  color: "#339955",
  areaSqft: 2400,
  vertices: [[41.23451, -105.5], [41.23452, -105.49], [41.2346, -105.5]],
}];

describe("signed-in measurement note", () => {
  const connect = () => pool.connect();
  let client: Awaited<ReturnType<typeof connect>>;
  let tenant: number;
  let customer: number;
  let propertyId: number;
  let invoiceId: number;
  let portalToken: string;
  let staffToken: string;
  let slug = "";
  const app = express().use(express.json()).use(portalRouter).use(invoicesRouter);
  const staffApp = express().use(express.json()).use(requireVerifiedStaff).use(propertiesRouter);

  beforeAll(async () => {
    client = await pool.connect();
    await client.query("BEGIN");
    holder.connection = drizzle(client);
    slug = `measure-${randomUUID().slice(0, 8)}`;
    tenant = (await db.insert(tenantsTable).values({ name: "Measurement note fixture", slug }).returning())[0].id;
    const owner = (await db.insert(usersTable).values({
      tenantId: tenant, name: "Measurement owner", email: `measure-owner-${tenant}@example.invalid`, role: "company_owner",
    }).returning())[0];
    staffToken = `measure-staff-${tenant}`;
    await db.insert(staffSessionsTable).values({
      tenantId: tenant, userId: owner.id, tokenHash: createHash("sha256").update(staffToken).digest("hex"), expiresAt: new Date(Date.now() + 3600_000),
    });
    const ownerCustomer = (await db.insert(customersTable).values({
      tenantId: tenant, name: "Measured customer", email: `measured-${tenant}@example.invalid`, phone: "555-0199",
    }).returning())[0];
    customer = ownerCustomer.id;
    const other = (await db.insert(customersTable).values({
      tenantId: tenant, name: "Other customer", email: `other-${tenant}@example.invalid`, phone: "555-0101",
    }).returning())[0];
    propertyId = (await db.insert(propertiesTable).values({
      tenantId: tenant, customerId: customer, address: "12 Measured Lane", city: "Boise", lat: 43.625, lng: -116.25,
      measurementPolygons: zones, serviceableAreaSqft: 2400,
    }).returning())[0].id;
    const foreignId = (await db.insert(propertiesTable).values({
      tenantId: tenant, customerId: other.id, address: "Secret foreign outline", measurementPolygons: zones,
    }).returning())[0].id;
    await db.insert(propertiesTable).values({
      tenantId: tenant, customerId: customer, address: "Unrelated shed", measurementPolygons: zones,
    });
    portalToken = `measure-portal-${tenant}`;
    await db.insert(customerOtpSessionsTable).values({
      tenantId: tenant, customerId: customer, email: ownerCustomer.email,
      otpHash: "fixture", sessionToken: createHash("sha256").update(portalToken).digest("hex"),
      expiresAt: new Date(Date.now() + 3600_000),
    });
    const invoice = (await db.insert(invoicesTable).values({
      tenantId: tenant, customerId: customer, invoiceNumber: `MEAS-${tenant}`, publicToken: `measure-public-${tenant}`,
      status: "sent", total: 80, lineItems: [{ description: "Mow", quantity: 1, unitPrice: 80, total: 80, propertyId: foreignId }],
    }).returning())[0];
    invoiceId = invoice.id;
    const job = (await db.insert(jobsTable).values({
      tenantId: tenant, customerId: customer, propertyId, invoiceId, title: "Measured mow", scheduledAt: new Date(),
    }).returning())[0];
    await db.update(invoicesTable).set({ jobId: job.id }).where(eq(invoicesTable.id, invoiceId));
  });

  afterAll(async () => {
    if (!client) return;
    try { await client.query("ROLLBACK"); } finally { holder.connection = null; client.release(); }
  });

  it("refuses the measurement and the size review when nobody is signed in", async () => {
    expect((await request(app).get(`/portal/property/${propertyId}`)).status).toBe(401);
    expect((await request(app).post(`/portal/property/${propertyId}/measurement-review`).send({ opinion: "too_small" })).status).toBe(401);
    expect((await request(app).get(`/portal/invoices/${invoiceId}`)).status).toBe(401);
    const staff = await request(staffApp).get(`/properties/${propertyId}`).set("x-portal-token", portalToken);
    expect(staff.status).toBe(403);
  });

  it("puts an address-only note on the signed-in invoice and the public invoice", async () => {
    const portal = await request(app).get(`/portal/invoices/${invoiceId}`).set("x-portal-token", portalToken);
    expect(portal.status).toBe(200);
    expect(portal.body.measurementNote.properties.map((property: { id: number }) => property.id)).toEqual([propertyId]);
    expect(portal.body.measurementNote.properties[0].href).toBe(`/portal/properties/${propertyId}?measurement=1&tenant=${slug}`);
    expect(JSON.stringify(portal.body.measurementNote)).not.toContain("41.23451");
    expect(JSON.stringify(portal.body.measurementNote)).not.toContain("43.625");
    expect(JSON.stringify(portal.body.measurementNote)).not.toContain("Secret foreign");
    expect(JSON.stringify(portal.body.measurementNote)).not.toContain("Unrelated shed");

    const pub = await request(app).get(`/public/invoices/measure-public-${tenant}`);
    expect(pub.status).toBe(200);
    expect(pub.body.measurementNote.properties[0].address).toBe("12 Measured Lane, Boise");
    expect(JSON.stringify(pub.body)).not.toContain("41.23451");
    expect(JSON.stringify(pub.body)).not.toContain("43.625");
    expect(JSON.stringify(pub.body)).not.toContain("Back lawn dots");
  });

  it("opens the same outline for the signed-in customer and records too small for the office", async () => {
    const opened = await request(app).get(`/portal/property/${propertyId}`).set("x-portal-token", portalToken);
    expect(opened.status).toBe(200);
    expect(opened.body.measurementZones).toEqual(zones);
    expect(opened.body.lat).toBe(43.625);
    expect(opened.body.lng).toBe(-116.25);
    expect(opened.body.lat).not.toBe(zones[0].vertices[0][0]);
    expect((await request(app).post(`/portal/property/${propertyId}/measurement-review`).set("x-portal-token", portalToken).send({ opinion: "sideways" })).status).toBe(400);
    const review = await request(app).post(`/portal/property/${propertyId}/measurement-review`).set("x-portal-token", portalToken).send({ opinion: "too_small" });
    expect(review.status).toBe(201);
    const [message] = await db.select().from(portalMessagesTable).where(and(
      eq(portalMessagesTable.tenantId, tenant), eq(portalMessagesTable.customerId, customer),
    ));
    expect(message.body).toContain("too small");
    expect(message.body).toContain("adjust the dots");
    const office = await request(staffApp).get(`/properties/${propertyId}`).set("x-staff-session", staffToken);
    expect(office.status).toBe(200);
    expect(office.body.measurementSizeReview.opinion).toBe("too_small");
    expect(office.body.measurementPolygons[0].vertices).toEqual(zones[0].vertices);
  });

  it("hides the note and the review when the company turns measurements off", async () => {
    await db.update(tenantsTable).set({ portalShowMeasurements: false }).where(eq(tenantsTable.id, tenant));
    const portal = await request(app).get(`/portal/invoices/${invoiceId}`).set("x-portal-token", portalToken);
    expect(portal.body.measurementNote).toBeNull();
    const hidden = await request(app).get(`/portal/property/${propertyId}`).set("x-portal-token", portalToken);
    expect(hidden.body.measurementZones).toEqual([]);
    expect((await request(app).post(`/portal/property/${propertyId}/measurement-review`).set("x-portal-token", portalToken).send({ opinion: "too_large" })).status).toBe(404);
    const logs = await db.select().from(activityLogTable).where(and(
      eq(activityLogTable.tenantId, tenant), eq(activityLogTable.type, "measurement_size_review"),
    ));
    expect(logs).toHaveLength(1);
    await db.update(tenantsTable).set({ portalShowMeasurements: true }).where(eq(tenantsTable.id, tenant));
  });
});
