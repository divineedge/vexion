import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import crypto from "node:crypto";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  chemicalApplicationsTable,
  customerOtpSessionsTable,
  customersTable,
  db,
  invoicesTable,
  jobsTable,
  tenantsTable,
} from "@workspace/db";

vi.mock("./billingScheduler", async importOriginal => ({
  ...await importOriginal<typeof import("./billingScheduler")>(),
  processEmailQueue: vi.fn(async () => {}),
  enqueueInvoiceEmail: vi.fn(async () => {}),
}));

import invoiceRouter from "../routes/invoices";
import portalRouter from "../routes/portal";

const RUN = !!process.env.DATABASE_URL;

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

describe.skipIf(!RUN)("invoice chemical records stay on signed-in invoices", () => {
  const key = randomUUID();
  const product = `Quinclorac-${key}`;
  const appliedAt = new Date("2026-06-01T15:30:00.000Z");
  const reentryUntil = new Date("2026-06-01T23:30:00.000Z");
  const rainfastUntil = new Date("2026-06-01T19:30:00.000Z");
  let tenantId = 0;
  let customerId = 0;
  let otherCustomerId = 0;
  let invoiceId = 0;
  let linkedOnlyInvoiceId = 0;
  let emptyInvoiceId = 0;
  const portalToken = `portal-${key}`;

  const staff = () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { verifiedTenantId: tenantId, verifiedUserId: 1 }); next(); });
    app.use(invoiceRouter);
    return app;
  };
  const portal = () => {
    const app = express();
    app.use(express.json());
    app.use(portalRouter);
    return app;
  };

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: "Chemical invoice test", slug: `chem-inv-${key}` }).returning();
    tenantId = tenant.id;
    const [customer, other] = await db.insert(customersTable).values([
      { tenantId, name: "Ada Lawn", email: `ada-${key}@example.invalid`, phone: "555-0100" },
      { tenantId, name: "Bea Lawn", email: `bea-${key}@example.invalid`, phone: "555-0199" },
    ]).returning();
    customerId = customer.id;
    otherCustomerId = other.id;
    const [job, otherJob, linkedJob, emptyJob] = await db.insert(jobsTable).values([
      { tenantId, customerId, title: "Spray visit", scheduledAt: appliedAt, totalAmount: 80 },
      { tenantId, customerId: otherCustomerId, title: "Neighbor spray", scheduledAt: appliedAt, totalAmount: 40 },
      { tenantId, customerId, title: "Linked spray", scheduledAt: appliedAt, totalAmount: 50 },
      { tenantId, customerId, title: "Mow only", scheduledAt: appliedAt, totalAmount: 30 },
    ]).returning();
    const [invoice, linkedInvoice, emptyInvoice] = await db.insert(invoicesTable).values([
      {
        tenantId, customerId, jobId: job.id, invoiceNumber: `CHEM-${key}`, status: "sent",
        subtotal: 80, tax: 0, total: 80, publicToken: `public-${key}`,
        lineItems: [{ description: "Lawn service", quantity: 1, unitPrice: 80, total: 80, jobId: otherJob.id }],
      },
      {
        tenantId, customerId, jobId: null, invoiceNumber: `LINK-${key}`, status: "sent",
        subtotal: 50, tax: 0, total: 50, publicToken: `public-link-${key}`,
        lineItems: [{ description: "Lawn service", quantity: 1, unitPrice: 50, total: 50 }],
      },
      {
        tenantId, customerId, jobId: emptyJob.id, invoiceNumber: `MOW-${key}`, status: "sent",
        subtotal: 30, tax: 0, total: 30, publicToken: `public-mow-${key}`,
        lineItems: [{ description: "Mow", quantity: 1, unitPrice: 30, total: 30 }],
      },
    ]).returning();
    invoiceId = invoice.id;
    linkedOnlyInvoiceId = linkedInvoice.id;
    emptyInvoiceId = emptyInvoice.id;
    await db.update(jobsTable).set({ invoiceId: linkedInvoice.id }).where(eq(jobsTable.id, linkedJob.id));
    await db.insert(chemicalApplicationsTable).values([
      {
        tenantId, jobId: job.id, productName: product, volumeApplied: 2, volumeUnit: "gal",
        appliedAt, reentryUntil, rainfastUntil,
      },
      {
        tenantId, jobId: otherJob.id, productName: `Neighbor-${key}`, volumeApplied: 1, volumeUnit: "gal",
        appliedAt, reentryUntil, rainfastUntil,
      },
      {
        tenantId, jobId: linkedJob.id, productName: `Linked-${key}`, volumeApplied: 1, volumeUnit: "gal",
        appliedAt, reentryUntil, rainfastUntil,
      },
    ]);
    await db.insert(customerOtpSessionsTable).values([
      {
        tenantId, customerId, email: customer.email, otpHash: hashToken("000000"),
        sessionToken: hashToken(portalToken), expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
      {
        tenantId, customerId: otherCustomerId, email: other.email, otpHash: hashToken("000000"),
        sessionToken: hashToken(`other-${key}`), expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    ]);
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(chemicalApplicationsTable).where(eq(chemicalApplicationsTable.tenantId, tenantId));
    await db.delete(customerOtpSessionsTable).where(eq(customerOtpSessionsTable.tenantId, tenantId));
    await db.delete(invoicesTable).where(eq(invoicesTable.tenantId, tenantId));
    await db.delete(jobsTable).where(eq(jobsTable.tenantId, tenantId));
    await db.delete(customersTable).where(eq(customersTable.tenantId, tenantId));
    await db.delete(tenantsTable).where(eq(tenantsTable.id, tenantId));
  });

  it("shows the recorded chemical, applied time, re-entry, and water timer on the staff invoice", async () => {
    const response = await request(staff()).get(`/invoices/${invoiceId}`);
    expect(response.status).toBe(200);
    expect(response.body.chemicalApplications).toEqual([
      expect.objectContaining({
        chemical: product,
        productName: product,
        appliedAt: appliedAt.toISOString(),
        reentryUntil: reentryUntil.toISOString(),
        rainfastUntil: rainfastUntil.toISOString(),
      }),
    ]);
    expect(JSON.stringify(response.body.chemicalApplications)).not.toContain(`Neighbor-${key}`);
  });

  it("includes an application linked by the job invoice id when the invoice job id is empty", async () => {
    const response = await request(staff()).get(`/invoices/${linkedOnlyInvoiceId}`);
    expect(response.status).toBe(200);
    expect(response.body.chemicalApplications.map((row: { chemical: string }) => row.chemical)).toEqual([`Linked-${key}`]);
  });

  it("returns no applications when the job has none", async () => {
    const response = await request(staff()).get(`/invoices/${emptyInvoiceId}`);
    expect(response.status).toBe(200);
    expect(response.body.chemicalApplications).toEqual([]);
  });

  it("leaves chemical records off the public invoice link", async () => {
    const response = await request(staff()).get(`/public/invoices/public-${key}`);
    expect(response.status).toBe(200);
    expect(response.body.chemicalApplications).toBeUndefined();
    expect(JSON.stringify(response.body)).not.toContain(product);
    expect(JSON.stringify(response.body)).not.toContain("rainfastUntil");
    expect(JSON.stringify(response.body)).not.toContain("reentryUntil");
  });

  it("shows the same records to the signed-in customer and hides them when signed out", async () => {
    const signedIn = await request(portal()).get(`/portal/invoices/${invoiceId}`).set("x-portal-token", portalToken);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.chemicalApplications).toEqual([
      expect.objectContaining({
        chemical: product,
        appliedAt: appliedAt.toISOString(),
        reentryUntil: reentryUntil.toISOString(),
        rainfastUntil: rainfastUntil.toISOString(),
      }),
    ]);

    const signedOut = await request(portal()).get(`/portal/invoices/${invoiceId}`);
    expect(signedOut.status).toBe(401);
    expect(JSON.stringify(signedOut.body)).not.toContain(product);

    const otherCustomer = await request(portal()).get(`/portal/invoices/${invoiceId}`).set("x-portal-token", `other-${key}`);
    expect(otherCustomer.status).toBe(404);
    expect(JSON.stringify(otherCustomer.body)).not.toContain(product);
  });
});
