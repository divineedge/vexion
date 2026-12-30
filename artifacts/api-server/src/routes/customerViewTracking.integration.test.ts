import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { CUSTOMER_VIEW_TRACKING_SQL } from "../lib/customerViewTrackingSchema";

const holder = vi.hoisted(() => ({ connection: null as any }));
vi.mock("@workspace/db", async importOriginal => {
  const original = await importOriginal<typeof import("@workspace/db")>();
  return { ...original, db: new Proxy(original.db, { get(target, key) {
    const current = holder.connection ?? target, value = current[key];
    return typeof value === "function" ? value.bind(current) : value;
  } }) };
});

import { db, pool, tenantsTable, customersTable, invoicesTable, estimatesTable } from "@workspace/db";
import invoicesRouter from "./invoices";
import estimatesRouter from "./estimates";
import trackingRouter from "./customerViewTracking";
import { wrapTrackedLinks, recordEmailOpen } from "../lib/customerViewTracking";

const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

const RUN = !!process.env.DATABASE_URL;
describe.skipIf(!RUN)("Customer view tracking", () => {
  const connect = () => pool.connect();
  let client: Awaited<ReturnType<typeof connect>>;
  let tenant: number, otherTenant: number, customer: number, invoiceId: number, estimateId: number;
  const invoiceToken = `view-invoice-${Date.now()}`;
  const estimateToken = `view-estimate-${Date.now()}`;
  const app = express().use(express.json()).use(invoicesRouter).use(estimatesRouter).use(trackingRouter);

  beforeAll(async () => {
    client = await pool.connect();
    await client.query("BEGIN");
    holder.connection = drizzle(client);
    for (const statement of CUSTOMER_VIEW_TRACKING_SQL) await client.query(statement);
    tenant = (await db.insert(tenantsTable).values({ name: "View tracking fixture" }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: "Other tracking company" }).returning())[0].id;
    customer = (await db.insert(customersTable).values({ tenantId: tenant, name: "View customer", email: "view@example.invalid", phone: "555-0100" }).returning())[0].id;
    invoiceId = (await db.insert(invoicesTable).values({ tenantId: tenant, customerId: customer, invoiceNumber: `VIEW-${tenant}`, publicToken: invoiceToken, status: "sent" }).returning())[0].id;
    estimateId = (await db.insert(estimatesTable).values({ tenantId: tenant, customerId: customer, approvalToken: estimateToken, status: "sent" }).returning())[0].id;
  });

  afterAll(async () => {
    if (client) {
      try { await client.query("ROLLBACK"); } finally { holder.connection = null; client.release(); await pool.end(); }
    }
  });

  it("records each customer invoice and estimate view with first, last, and count", async () => {
    const first = await request(app).get(`/public/invoices/${invoiceToken}`).set("User-Agent", BROWSER);
    expect(first.status).toBe(200);
    expect(first.body.viewCount).toBeUndefined();
    const second = await request(app).get(`/public/invoices/${invoiceToken}`).set("User-Agent", BROWSER);
    expect(second.status).toBe(200);
    const estimate = await request(app).get(`/public/estimates/${estimateToken}`).set("User-Agent", BROWSER);
    expect(estimate.status).toBe(200);
    const invoiceRow = await db.execute(sql`SELECT view_count, first_viewed_at, last_viewed_at FROM invoices WHERE id=${invoiceId} AND tenant_id=${tenant}`);
    expect(Number(invoiceRow.rows[0].view_count)).toBe(2);
    expect(invoiceRow.rows[0].first_viewed_at).toBeTruthy();
    expect(invoiceRow.rows[0].last_viewed_at).toBeTruthy();
    const views = await db.execute(sql`SELECT source FROM document_views WHERE tenant_id=${tenant} AND document_type='invoice' AND document_id=${invoiceId} ORDER BY id`);
    expect(views.rows).toHaveLength(2);
    const estimateRow = await db.execute(sql`SELECT view_count FROM estimates WHERE id=${estimateId} AND tenant_id=${tenant}`);
    expect(Number(estimateRow.rows[0].view_count)).toBe(1);
  });

  it("does not count scanners or leak another tenant's views", async () => {
    await request(app).get(`/public/invoices/${invoiceToken}`).set("User-Agent", "Googlebot/2.1");
    const invoiceRow = await db.execute(sql`SELECT view_count FROM invoices WHERE id=${invoiceId}`);
    expect(Number(invoiceRow.rows[0].view_count)).toBe(2);
    const foreign = await db.execute(sql`SELECT COUNT(*)::int AS n FROM document_views WHERE tenant_id=${otherTenant}`);
    expect(Number(foreign.rows[0].n)).toBe(0);
  });

  it("wraps ordinary links, leaves preference links alone, and redirects only to the stored destination", async () => {
    const wrapped = await wrapTrackedLinks(
      `Pay https://example.com/invoice/${invoiceToken} or unsubscribe https://example.com/api/public/campaign-preferences/abc?action=unsubscribe`,
      { tenantId: tenant, customerId: customer, documentType: "invoice", documentId: invoiceId },
    );
    expect(wrapped).toContain("/api/public/l/");
    expect(wrapped).toContain("/api/public/campaign-preferences/abc?action=unsubscribe");
    const token = wrapped.match(/\/api\/public\/l\/([0-9a-f]+)/)?.[1];
    expect(token).toBeTruthy();
    const click = await request(app).get(`/public/l/${token}`).set("User-Agent", BROWSER);
    expect(click.status).toBe(302);
    expect(click.headers.location).toBe(`https://example.com/invoice/${invoiceToken}`);
    const missing = await request(app).get("/public/l/not-a-real-token").set("User-Agent", BROWSER);
    expect(missing.status).toBe(404);
  });

  it("records email opens for a tracked customer message", async () => {
    const inserted = await db.execute(sql`INSERT INTO communications_log(tenant_id,customer_id,direction,channel,body,status,message_type,open_token)
      VALUES(${tenant},${customer},'outbound','email','Hello','sent','manual','aabbccddeeff00112233445566778899') RETURNING id`);
    const req = { method: "GET", headers: { "user-agent": BROWSER } } as any;
    await recordEmailOpen(req, "aabbccddeeff00112233445566778899");
    const row = await db.execute(sql`SELECT open_count, first_opened_at FROM communications_log WHERE id=${Number(inserted.rows[0].id)}`);
    expect(Number(row.rows[0].open_count)).toBe(1);
    expect(row.rows[0].first_opened_at).toBeTruthy();
  });
});
