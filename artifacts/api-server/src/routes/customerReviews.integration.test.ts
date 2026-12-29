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

import {
  customersTable,
  db,
  jobsTable,
  mediaAttachmentsTable,
  pool,
  staffSessionsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import customersRouter from "./customers";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("customer profile reviews and completion photos", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let owner = 0;
  let customerId = 0;
  let jobId = 0;
  let photoId = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: owner });
    next();
  });
  app.use(customersRouter);
  app.use(aiRouter);
  app.use(apiRouter);

  const asEmployee = (apiCode: string, accessCode: string) => ({
    get: (path: string) => request(app).get(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  beforeAll(async () => {
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `cust_reviews_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `Reviews ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-reviews-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    customerId = (await db.insert(customersTable).values({
      tenantId: tenant, name: "Pat Review", email: `pat-reviews-${suffix}@example.invalid`, phone: "555-0144",
    }).returning())[0].id;
    jobId = (await db.insert(jobsTable).values({
      tenantId: tenant, customerId, title: "Finished mow", scheduledAt: new Date(), status: "completed", source: "staff",
    }).returning())[0].id;
    photoId = (await db.insert(mediaAttachmentsTable).values({
      tenantId: tenant, entityType: "job", entityId: jobId, fileKey: `/objects/reviews-${suffix}.jpg`,
      fileUrl: `/objects/reviews-${suffix}.jpg`, mimeType: "image/jpeg", sizeBytes: 1200, caption: "After", source: "staff",
    }).returning())[0].id;
    await db.insert(staffSessionsTable).values({
      tenantId: tenant, userId: owner, tokenHash: createHash("sha256").update(randomBytes(16).toString("hex")).digest("hex"),
      expiresAt: new Date(Date.now() + 86400000),
    });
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

  it("lets staff save review boxes and dates, and gates AI reads by grant", async () => {
    const saved = await request(app).patch(`/customers/${customerId}`).send({
      googleReviewLeft: true,
      googleReviewLeftAt: "2026-12-20T12:00:00.000Z",
      facebookReviewLeft: true,
      facebookReviewLeftAt: "2026-12-21T12:00:00.000Z",
      lastReviewRequestSentAt: "2026-12-19T12:00:00.000Z",
      lastReviewRequestChannel: "sms",
    });
    expect(saved.status).toBe(200);
    expect(saved.body.googleReviewLeft).toBe(true);
    expect(saved.body.facebookReviewLeft).toBe(true);
    expect(saved.body.lastReviewRequestChannel).toBe("sms");

    const loaded = await request(app).get(`/customers/${customerId}`);
    expect(loaded.status).toBe(200);
    expect(loaded.body.googleReviewLeftAt).toContain("2026-12-20");
    expect(loaded.body.facebookReviewLeftAt).toContain("2026-12-21");
    expect(loaded.body.lastReviewRequestChannel).toBe("sms");

    const marketing = await request(app).post("/ai-employees").send({ name: "Marketing" });
    const dispatch = await request(app).post("/ai-employees").send({ name: "Dispatch" });
    const closed = await request(app).post("/ai-employees").send({ name: "Closed Bot" });
    expect(marketing.status).toBe(201);
    expect(dispatch.status).toBe(201);
    expect(closed.status).toBe(201);

    expect((await request(app).patch(`/ai-employees/${marketing.body.id}`).send({
      areas: { customers: "view", reviews: "view" },
    })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${dispatch.body.id}`).send({
      areas: { jobs: "view", customers: "view" },
    })).status).toBe(200);

    const marketingApi = asEmployee(marketing.body.apiCode, marketing.body.accessCode);
    const dispatchApi = asEmployee(dispatch.body.apiCode, dispatch.body.accessCode);
    const closedApi = asEmployee(closed.body.apiCode, closed.body.accessCode);

    const marketingCustomer = await marketingApi.post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "view", recordId: customerId,
    });
    expect(marketingCustomer.status).toBe(200);
    expect(marketingCustomer.body.record.googleReviewLeft).toBe(true);
    expect(marketingCustomer.body.record.lastReviewRequestChannel).toBe("sms");

    const dispatchCustomer = await dispatchApi.post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "view", recordId: customerId,
    });
    expect(dispatchCustomer.status).toBe(200);
    expect(dispatchCustomer.body.record.facebookReviewLeft).toBe(true);

    const deniedCustomer = await closedApi.post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "view", recordId: customerId,
    });
    expect(deniedCustomer.status).toBe(403);

    const jobView = await dispatchApi.post("/ai-employee-api/v1/work").send({
      area: "jobs", mode: "view", recordId: jobId,
    });
    expect(jobView.status).toBe(200);
    expect(jobView.body.record.completionPhotos).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: photoId, source: "media", mimeType: "image/jpeg" }),
    ]));

    const photoDenied = await marketingApi.get(`/ai-employee-api/v1/jobs/${jobId}/photos/${photoId}`);
    expect(photoDenied.status).toBe(403);
    const photoClosed = await closedApi.get(`/ai-employee-api/v1/jobs/${jobId}/photos/${photoId}`);
    expect(photoClosed.status).toBe(403);
    const photoAllowed = await dispatchApi.get(`/ai-employee-api/v1/jobs/${jobId}/photos/${photoId}`);
    expect([200, 503]).toContain(photoAllowed.status);
  });

  it("lets a review-edit grant change only the review fields, and draft write waits", async () => {
    const marketing = await request(app).post("/ai-employees").send({ name: "Marketing Reviews" });
    const dispatch = await request(app).post("/ai-employees").send({ name: "Dispatch Reviews" });
    expect(marketing.status).toBe(201);
    expect(dispatch.status).toBe(201);

    expect((await request(app).patch(`/ai-employees/${marketing.body.id}`).send({
      areas: { customers: "view", customerReviews: "draft" },
    })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${dispatch.body.id}`).send({
      areas: { customers: "view", customerReviews: "edit" },
    })).status).toBe(200);

    const marketingApi = asEmployee(marketing.body.apiCode, marketing.body.accessCode);
    const dispatchApi = asEmployee(dispatch.body.apiCode, dispatch.body.accessCode);

    const customersStayRead = await marketingApi.post("/ai-employee-api/v1/work").send({
      area: "customers", mode: "edit", recordId: customerId, change: { company: "Nope" },
    });
    expect(customersStayRead.status).toBe(403);

    const otherField = await dispatchApi.post("/ai-employee-api/v1/work").send({
      area: "customerReviews", mode: "edit", recordId: customerId,
      change: { googleReviewLeft: true, company: "Nope" },
    });
    expect(otherField.status).toBe(400);

    const written = await dispatchApi.post("/ai-employee-api/v1/work").send({
      area: "customerReviews", mode: "edit", recordId: customerId,
      change: {
        googleReviewLeft: true,
        googleReviewLeftAt: "2026-12-22T12:00:00.000Z",
        facebookReviewLeft: true,
        facebookReviewLeftAt: "2026-12-23T12:00:00.000Z",
        lastReviewRequestSentAt: "2026-12-19T12:00:00.000Z",
        lastReviewRequestChannel: "sms",
      },
    });
    expect(written.status).toBe(200);
    expect(written.body.record.googleReviewLeft).toBe(true);
    expect(written.body.record.lastReviewRequestChannel).toBe("sms");

    const drafted = await marketingApi.post("/ai-employee-api/v1/work").send({
      area: "customerReviews", mode: "edit", recordId: customerId,
      change: { lastReviewRequestChannel: "email" },
    });
    expect(drafted.status).toBe(200);
    expect(drafted.body.record.draft).toBe(true);
    expect(drafted.body.record.status).toBe("pending");

    const beforeApprove = await request(app).get(`/customers/${customerId}`);
    expect(beforeApprove.body.lastReviewRequestChannel).toBe("sms");

    const approved = await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`);
    expect(approved.status).toBe(200);

    const afterApprove = await request(app).get(`/customers/${customerId}`);
    expect(afterApprove.body.lastReviewRequestChannel).toBe("email");
    expect(afterApprove.body.company).not.toBe("Nope");

    const foreign = await dispatchApi.post("/ai-employee-api/v1/work").send({
      area: "customerReviews", mode: "edit", recordId: customerId,
      change: { googleReviewLeft: false },
      tenantId: tenant + 99,
    });
    expect(foreign.status).toBe(403);
  });
});
