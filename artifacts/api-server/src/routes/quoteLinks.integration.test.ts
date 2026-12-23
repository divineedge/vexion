import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";

const scope = vi.hoisted(() => ({ tenant: 0, user: 0, connection: null as any }));
vi.mock("@workspace/db", async original => {
  const base = await original<typeof import("@workspace/db")>();
  return { ...base, db: new Proxy(base.db, { get(target, key) { const current = scope.connection ?? target; const value = current[key]; return typeof value === "function" ? value.bind(current) : value; } }) };
});
vi.mock("../lib/tenantHelper", () => ({ getTenantId: () => scope.tenant, getUserId: () => scope.user }));
vi.mock("../lib/verifiedStaff", () => ({ requireVerifiedStaff: (_req: unknown, _res: unknown, next: () => void) => next() }));

import { db, pool, tenantsTable, usersTable, customersTable, servicesTable, websiteIntakeSubmissionsTable } from "@workspace/db";
import websiteIntake, { publicWebsiteIntakeRouter } from "./websiteIntake";
import quoteLinksRouter, { publicQuoteLinksRouter } from "./quoteLinks";
import { installWebsiteIntakeSchema } from "../lib/websiteFlow";
import { installQuoteLinksSchema } from "../lib/quoteLinks";
import { defaultWebsiteFlow } from "@workspace/api-client-react/website-flow";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("quote links keep source on website intake leads", () => {
  let client: any, serial = 0;
  const app = express();
  app.use(express.json());
  app.use(publicQuoteLinksRouter, publicWebsiteIntakeRouter, quoteLinksRouter, websiteIntake);
  app.use((error: any, _req: any, res: any, _next: any) => res.status(error.status ?? 500).json({ error: error.message }));

  beforeAll(async () => {
    client = await pool.connect();
    await client.query("BEGIN");
    const raw = drizzle(client);
    const connection: any = new Proxy(raw, {
      get(target, key) {
        if (key === "transaction") return async (fn: (tx: any) => Promise<unknown>) => {
          const name = `qa_quote_link_${++serial}`;
          await client.query(`SAVEPOINT ${name}`);
          try { const result = await fn(connection); await client.query(`RELEASE SAVEPOINT ${name}`); return result; }
          catch (error) { await client.query(`ROLLBACK TO SAVEPOINT ${name}`); await client.query(`RELEASE SAVEPOINT ${name}`); throw error; }
        };
        const value = (target as any)[key];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    scope.connection = connection;
    await installWebsiteIntakeSchema();
    await installQuoteLinksSchema();
    scope.tenant = (await db.insert(tenantsTable).values({ name: "Quote link QA", timezone: "UTC", acquisitionSettings: { quoteWidgetEnabled: true } }).returning())[0].id;
    scope.user = (await db.insert(usersTable).values({ tenantId: scope.tenant, name: "QA owner", email: `${randomUUID()}@example.invalid`, role: "company_owner" }).returning())[0].id;
  });

  afterAll(async () => {
    if (client) { await client.query("ROLLBACK"); client.release(); }
  });

  it("creates a short link, opens the existing quote flow, and stamps the approved lead", async () => {
    const [service] = await db.insert(servicesTable).values({ tenantId: scope.tenant, name: "Quote link mowing", basePrice: 80, pricingMode: "flat" }).returning();
    const flow = defaultWebsiteFlow("quote");
    expect((await request(app).put("/website-intake/forms/quote").send({ definition: flow, revision: 0, publish: true })).status).toBe(200);

    const created = await request(app).post("/marketing/quote-links").send({ name: "Spring yard signs", channel: "yard_sign", purpose: "quote" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.shortPath).toMatch(/^\/q\/[a-z0-9]+$/);
    expect(created.body.channel).toBe("yard_sign");

    const opened = await request(app).get(`/public/quote-links/${created.body.code}`);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.destination).toBe(`/widget/quote?tenantId=${scope.tenant}&ql=${created.body.code}`);
    expect(opened.body.channel).toBe("yard_sign");

    const listed = await request(app).get("/marketing/quote-links");
    expect(listed.body.links[0].openCount).toBe(1);

    const config = (await request(app).get(`/public-intake/config?kind=quote&tenantId=${scope.tenant}`)).body;
    const submitted = await request(app).post("/public-intake/submit").send({
      tenantId: scope.tenant, kind: "quote", requestId: randomUUID(), revision: config.revision, consent: true,
      quoteLinkCode: created.body.code,
      answers: { name: "Yard Sign Lead", email: "yardsign@example.invalid", phone: "3035550199", serviceIds: [String(service.id)], address: "9 Sign St", city: "Denver", state: "CO", zip: "80000" },
      measurements: {},
    });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);

    const inbox = (await request(app).get("/website-intake/submissions?kind=quote")).body;
    const item = inbox.submissions.find((s: any) => s.payload.answers.name === "Yard Sign Lead");
    expect(item.payload.quoteLinkCode).toBe(created.body.code);
    expect(item.payload.quoteLinkName).toBe("Spring yard signs");
    expect(item.payload.quoteLinkChannel).toBe("yard_sign");
    expect((await db.select().from(customersTable).where(eq(customersTable.tenantId, scope.tenant))).length).toBe(0);

    const approval = await request(app).post(`/website-intake/submissions/${item.id}/review`).send({ action: "approve", confirmCustomerChoice: true });
    expect(approval.status, JSON.stringify(approval.body)).toBe(200);
    const [lead] = await db.select().from(customersTable).where(eq(customersTable.id, approval.body.customerId));
    expect(lead.recordKind).toBe("lead");
    expect(lead.referralSource).toBe("yard_sign");
    expect(lead.quoteLinkId).toBe(created.body.id);
    expect(lead.quoteLinkChannel).toBe("yard_sign");
    expect(lead.quoteLinkName).toBe("Spring yard signs");

    const existing = (await db.insert(customersTable).values({ tenantId: scope.tenant, name: "Existing", email: "existing@example.invalid", phone: "", referralSource: "Repeat Customer" }).returning())[0];
    const second = await request(app).post("/public-intake/submit").send({
      tenantId: scope.tenant, kind: "quote", requestId: randomUUID(), revision: config.revision, consent: true,
      quoteLinkCode: created.body.code,
      answers: { name: "Existing", email: "existing@example.invalid", serviceIds: [String(service.id)], address: "10 Sign St", city: "Denver", state: "CO", zip: "80000" },
      measurements: {},
    });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    const [held] = await db.select().from(websiteIntakeSubmissionsTable).where(eq(websiteIntakeSubmissionsTable.reference, second.body.reference));
    const linked = await request(app).post(`/website-intake/submissions/${held.id}/review`).send({ action: "approve", customerId: existing.id, confirmCustomerChoice: true });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    const [kept] = await db.select().from(customersTable).where(eq(customersTable.id, existing.id));
    expect(kept.referralSource).toBe("Repeat Customer");
    expect(kept.quoteLinkId).toBeNull();

    expect((await request(app).patch(`/marketing/quote-links/${created.body.id}`).send({ active: false })).status).toBe(200);
    expect((await request(app).get(`/public/quote-links/${created.body.code}`)).status).toBe(404);
  });
});
