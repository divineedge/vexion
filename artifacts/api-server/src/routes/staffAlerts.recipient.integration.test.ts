import { createHash, randomBytes } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  crewMembersTable,
  crewsTable,
  db,
  divisionsTable,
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

describe.skipIf(!RUN)("staff message alerts go only to the intended recipients", () => {
  const app = express();
  app.use(express.json());
  app.use("/api", fullRouter);
  let tenantId = 0;
  let ownerId = 0;
  let managerId = 0;
  let techId = 0;
  let otherTechId = 0;
  let crewId = 0;
  let divisionId = 0;
  const tokens = new Map<number, string>();
  const auth = (userId: number) => ({ "x-staff-session": tokens.get(userId)! });
  const suffix = randomBytes(3).toString("hex");

  async function createUser(role: string, label: string) {
    const [user] = await db.insert(usersTable).values({
      tenantId, role, name: label, passwordHash: "test",
      email: `alert-${label}-${suffix}-${Math.random()}@example.test`,
    }).returning({ id: usersTable.id });
    const token = `alert-${tenantId}-${user.id}-${randomBytes(8).toString("hex")}`;
    await db.insert(staffSessionsTable).values({
      tenantId, userId: user.id,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    tokens.set(user.id, token);
    return user.id;
  }

  async function alertBodies(userId: number) {
    const response = await request(app).get("/api/staff-alerts").set(auth(userId));
    expect(response.status).toBe(200);
    return (response.body.alerts as Array<{ kind: string; detail: string }>)
      .filter((alert) => alert.kind === "staff_message")
      .map((alert) => alert.detail);
  }

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: `__staff_alerts_${suffix}__` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    ownerId = await createUser("company_owner", "Owner");
    managerId = await createUser("office_manager", "Manager");
    techId = await createUser("technician", "Blair");
    otherTechId = await createUser("technician", "Casey");
    const [crew] = await db.insert(crewsTable).values({ tenantId, name: `Crew ${suffix}` }).returning({ id: crewsTable.id });
    crewId = crew.id;
    await db.insert(crewMembersTable).values({ tenantId, crewId, userId: techId });
    const [division] = await db.insert(divisionsTable).values({
      tenantId, name: `Division ${suffix}`, technicianIds: [techId],
    }).returning({ id: divisionsTable.id });
    divisionId = division.id;
  });

  afterAll(async () => {
    const userIds = [ownerId, managerId, techId, otherTechId].filter(Boolean);
    await db.delete(staffMessageReadsTable).where(inArray(staffMessageReadsTable.userId, userIds));
    await db.delete(staffMessagesTable).where(eq(staffMessagesTable.tenantId, tenantId));
    await db.delete(staffMessageConversationsTable).where(eq(staffMessageConversationsTable.tenantId, tenantId));
    await db.delete(crewMembersTable).where(eq(crewMembersTable.tenantId, tenantId));
    await db.delete(crewsTable).where(eq(crewsTable.tenantId, tenantId));
    await db.delete(divisionsTable).where(eq(divisionsTable.tenantId, tenantId));
    await db.delete(staffSessionsTable).where(eq(staffSessionsTable.tenantId, tenantId));
  });

  it("alerts the direct recipient and not the owner or another employee", async () => {
    const body = `Direct ${suffix}`;
    const sent = await request(app).post("/api/staff-messages/audience").set(auth(managerId)).send({
      audienceType: "staff", audienceId: techId, body, clientMessageId: `direct-${suffix}-0001`,
    });
    expect(sent.status).toBe(201);
    expect(await alertBodies(techId)).toContain(body);
    expect(await alertBodies(ownerId)).not.toContain(body);
    expect(await alertBodies(otherTechId)).not.toContain(body);
    expect(await alertBodies(managerId)).not.toContain(body);
  });

  it("alerts every crew member and not someone outside the crew", async () => {
    const body = `Crew ${suffix}`;
    const sent = await request(app).post("/api/staff-messages/audience").set(auth(ownerId)).send({
      audienceType: "crew", audienceId: crewId, body, clientMessageId: `crew-${suffix}-0001`,
    });
    expect(sent.status).toBe(201);
    expect(await alertBodies(techId)).toContain(body);
    expect(await alertBodies(otherTechId)).not.toContain(body);
  });

  it("alerts every technician on a team message and not the owner", async () => {
    const body = `Technicians ${suffix}`;
    const sent = await request(app).post("/api/staff-messages/audience").set(auth(ownerId)).send({
      audienceType: "technicians", audienceId: null, body, clientMessageId: `techs-${suffix}-0001`,
    });
    expect(sent.status).toBe(201);
    expect(await alertBodies(techId)).toContain(body);
    expect(await alertBodies(otherTechId)).toContain(body);
    expect(await alertBodies(ownerId)).not.toContain(body);
    expect(await alertBodies(managerId)).not.toContain(body);
  });

  it("alerts every division member and not someone outside the division", async () => {
    const body = `Division ${suffix}`;
    const sent = await request(app).post("/api/staff-messages/audience").set(auth(ownerId)).send({
      audienceType: "division", audienceId: divisionId, body, clientMessageId: `division-${suffix}-0001`,
    });
    expect(sent.status).toBe(201);
    expect(await alertBodies(techId)).toContain(body);
    expect(await alertBodies(otherTechId)).not.toContain(body);
    expect(await alertBodies(ownerId)).not.toContain(body);
  });

  it("alerts every active member of a whole-team message", async () => {
    const body = `Company ${suffix}`;
    const sent = await request(app).post("/api/staff-messages/audience").set(auth(ownerId)).send({
      audienceType: "company", audienceId: null, body, clientMessageId: `company-${suffix}-0001`,
    });
    expect(sent.status).toBe(201);
    expect(await alertBodies(techId)).toContain(body);
    expect(await alertBodies(otherTechId)).toContain(body);
    expect(await alertBodies(managerId)).toContain(body);
    expect(await alertBodies(ownerId)).not.toContain(body);
  });
});
