import { createHash } from "crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  db,
  staffMessageConversationsTable,
  staffMessageReadsTable,
  staffMessagesTable,
  staffSessionsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import fullRouter from "./index";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("staff message delivery through the full API router", () => {
  const app = express();
  app.use(express.json());
  app.use("/api", fullRouter);
  let tenantId: number;
  let ownerId: number;
  let managerId: number;
  let techId: number;
  const tokens = new Map<number, string>();
  const auth = (userId: number) => ({ "x-staff-session": tokens.get(userId)! });

  async function createUser(role: string, label: string) {
    const [user] = await db.insert(usersTable).values({
      tenantId, role, name: label, passwordHash: "test",
      email: `staff-delivery-${label}-${Date.now()}-${Math.random()}@example.test`,
    }).returning({ id: usersTable.id });
    const token = `staff-delivery-${tenantId}-${user.id}-${Date.now()}`;
    await db.insert(staffSessionsTable).values({
      tenantId, userId: user.id,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    tokens.set(user.id, token);
    return user.id;
  }

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: `__staff_delivery_${Date.now()}__` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    ownerId = await createUser("company_owner", "Owner");
    managerId = await createUser("office_manager", "Manager");
    techId = await createUser("technician", "Tech");
  });

  afterAll(async () => {
    const userIds = [ownerId, managerId, techId].filter(Boolean);
    await db.delete(staffMessageReadsTable).where(inArray(staffMessageReadsTable.userId, userIds));
    await db.delete(staffMessagesTable).where(eq(staffMessagesTable.tenantId, tenantId));
    await db.delete(staffMessageConversationsTable).where(eq(staffMessageConversationsTable.tenantId, tenantId));
    await db.delete(staffSessionsTable).where(eq(staffSessionsTable.tenantId, tenantId));
  });

  it("lets the recipient staff member load a message the owner already sees as sent", async () => {
    const sent = await request(app).post("/api/staff-messages/audience").set(auth(ownerId)).send({
      audienceType: "staff", audienceId: techId, body: "Please confirm the morning start", clientMessageId: "full-router-owner-tech-0001",
    });
    expect(sent.status).toBe(201);

    expect((await request(app).get("/api/staff-messages").set(auth(managerId))).status).toBe(200);
    expect((await request(app).get("/api/reviews").set(auth(techId))).status).toBe(403);
    expect((await request(app).get("/api/employee-form-templates").set(auth(managerId))).status).toBe(403);

    const recipientThreads = await request(app).get("/api/staff-messages").set(auth(techId));
    expect(recipientThreads.status).toBe(200);
    const match = recipientThreads.body.find((thread: { audienceType?: string; audienceId?: number | null }) =>
      thread.audienceType === "staff" && thread.audienceId === ownerId,
    );
    expect(match?.conversationId).toBe(sent.body.conversationId);
    const recipientView = await request(app).get(`/api/staff-messages/conversations/${match.conversationId}`).set(auth(techId));
    expect(recipientView.status).toBe(200);
    expect(recipientView.body.some((message: { body: string }) => message.body === "Please confirm the morning start")).toBe(true);
  });
});
