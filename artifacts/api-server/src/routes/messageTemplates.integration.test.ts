import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";

const scope = vi.hoisted(() => ({ tenant: 0, user: 0 }));
vi.mock("../lib/tenantHelper", () => ({ getTenantId: () => scope.tenant, getUserId: () => scope.user }));

import { db, tenantsTable, usersTable, broadcastTemplatesTable, communicationTemplatesTable } from "@workspace/db";
import messageTemplateRouter from "./messageTemplateRoutes";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("broadcast and communication templates", () => {
  const app = express();
  app.use(express.json());
  app.use(messageTemplateRouter);
  app.use((error: { status?: number; message?: string }, _req: unknown, res: express.Response, _next: unknown) => {
    res.status(error.status ?? 500).json({ error: error.message });
  });

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: `__templates_${randomUUID()}` }).returning({ id: tenantsTable.id });
    scope.tenant = tenant.id;
    const [owner] = await db.insert(usersTable).values({
      tenantId: tenant.id,
      name: "Template Owner",
      email: `templates-owner-${randomUUID()}@example.test`,
      passwordHash: "mock",
      role: "company_owner",
    }).returning({ id: usersTable.id, email: usersTable.email });
    scope.user = owner.id;
  });

  afterAll(async () => {
    if (!scope.tenant) return;
    await db.delete(broadcastTemplatesTable).where(eq(broadcastTemplatesTable.tenantId, scope.tenant));
    await db.delete(communicationTemplatesTable).where(eq(communicationTemplatesTable.tenantId, scope.tenant));
    await db.delete(usersTable).where(eq(usersTable.tenantId, scope.tenant));
    await db.execute(sql`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'payroll_rates_immutable') THEN
          ALTER TABLE payroll_rates DISABLE TRIGGER payroll_rates_immutable;
        END IF;
      END $$;
    `);
    await db.execute(sql`DELETE FROM payroll_rates WHERE tenant_id = ${scope.tenant}`);
    await db.execute(sql`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'payroll_rates_immutable') THEN
          ALTER TABLE payroll_rates ENABLE TRIGGER payroll_rates_immutable;
        END IF;
      END $$;
    `);
    await db.delete(tenantsTable).where(eq(tenantsTable.id, scope.tenant));
  });

  it("lets the owner edit, duplicate, and test a broadcast email template", async () => {
    const created = await request(app).post("/broadcast-templates").send({
      name: "Spring promo",
      channel: "email",
      subject: "Hello {{customer_first_name}}",
      body: "Hi {{customer_first_name}} from {{company_name}}",
    });
    expect(created.status).toBe(201);

    const updated = await request(app).patch(`/broadcast-templates/${created.body.id}`).send({
      name: "Spring promo edited",
      body: "Updated {{customer_first_name}}",
    });
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe("Spring promo edited");
    expect(updated.body.body).toBe("Updated {{customer_first_name}}");

    const copy = await request(app).post(`/broadcast-templates/${created.body.id}/duplicate`);
    expect(copy.status).toBe(201);
    expect(copy.body.name).toBe("Spring promo edited (Copy)");
    expect(copy.body.body).toBe("Updated {{customer_first_name}}");
    expect(copy.body.id).not.toBe(created.body.id);

    const tested = await request(app).post(`/broadcast-templates/${created.body.id}/test`).send({});
    expect(tested.status).toBe(200);
    expect(tested.body.ok).toBe(true);
    expect(tested.body.channel).toBe("email");
    expect(tested.body.body).toContain("Template");
    expect(tested.body.devOnly).toBe(true);
  });

  it("lets the owner edit, duplicate, and test a communication SMS template", async () => {
    const created = await request(app).post("/communication-templates").send({
      name: "On the way",
      channel: "sms",
      category: "delay_notice",
      body: "Hi {{customer_first_name}}, we are running late.",
    });
    expect(created.status).toBe(201);

    const updated = await request(app).patch(`/communication-templates/${created.body.id}`).send({
      name: "On the way edited",
      channel: "sms",
      category: "delay_notice",
      body: "Hi {{customer_first_name}}, we will arrive soon.",
    });
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe("On the way edited");

    const copy = await request(app).post(`/communication-templates/${created.body.id}/duplicate`);
    expect(copy.status).toBe(201);
    expect(copy.body.name).toBe("On the way edited (Copy)");
    expect(copy.body.category).toBe("delay_notice");

    const missingPhone = await request(app).post(`/communication-templates/${created.body.id}/test`).send({});
    expect(missingPhone.status).toBe(400);

    const tested = await request(app).post(`/communication-templates/${created.body.id}/test`).send({ to: "555-0100" });
    expect(tested.status).toBe(200);
    expect(tested.body.ok).toBe(true);
    expect(tested.body.channel).toBe("sms");
    expect(tested.body.body).toContain("Template");
    expect(tested.body.devOnly).toBe(true);
  });
});
