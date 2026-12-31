import { createHash, randomBytes } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  db,
  staffSessionsTable,
  taskNotificationsTable,
  tenantsTable,
  usersTable,
  whiteboardNoteRecipientsTable,
  whiteboardNoteRepliesTable,
  whiteboardNotesTable,
} from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import fullRouter from "./index";
import { installWhiteboardOperatingSchema } from "../lib/whiteboardOperatingSchema";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("whiteboard messages alert only the intended employee", () => {
  const app = express();
  app.use(express.json());
  app.use("/api", fullRouter);

  const tokens = new Map<number, string>();
  const auth = (userId: number) => ({ "x-staff-session": tokens.get(userId)! });
  const suffix = randomBytes(3).toString("hex");
  let tenantId = 0;
  let ownerId = 0;
  let recipientId = 0;
  let otherId = 0;

  async function createUser(role: string, label: string) {
    const [user] = await db.insert(usersTable).values({
      tenantId,
      role,
      name: label,
      passwordHash: "test",
      email: `wb-alert-${label}-${suffix}-${Math.random()}@example.test`,
    }).returning({ id: usersTable.id });
    const token = `wb-alert-${tenantId}-${user.id}-${randomBytes(8).toString("hex")}`;
    await db.insert(staffSessionsTable).values({
      tenantId,
      userId: user.id,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    tokens.set(user.id, token);
    return user.id;
  }

  async function whiteboardAlerts(userId: number) {
    const response = await request(app).get("/api/staff-alerts").set(auth(userId));
    expect(response.status).toBe(200);
    return (response.body.alerts as Array<{ kind: string; source: string; title: string; detail: string; href: string; sourceId: number }>)
      .filter((alert) => alert.source === "whiteboard");
  }

  beforeAll(async () => {
    await installWhiteboardOperatingSchema();
    await installAdditiveSettingsSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: `__wb_alerts_${suffix}__` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    ownerId = await createUser("company_owner", "Owner");
    recipientId = await createUser("technician", "Blair");
    otherId = await createUser("technician", "Casey");
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(taskNotificationsTable).where(eq(taskNotificationsTable.tenantId, tenantId));
    await db.delete(whiteboardNoteRecipientsTable).where(eq(whiteboardNoteRecipientsTable.tenantId, tenantId));
    await db.delete(whiteboardNoteRepliesTable).where(eq(whiteboardNoteRepliesTable.tenantId, tenantId));
    await db.delete(whiteboardNotesTable).where(eq(whiteboardNotesTable.tenantId, tenantId));
    await db.delete(staffSessionsTable).where(eq(staffSessionsTable.tenantId, tenantId));
  });

  it("alerts the recipient of a sent note and not the sender or another employee", async () => {
    const body = `Please review the north route ${suffix}`;
    const created = await request(app).post("/api/whiteboard/notes").set(auth(ownerId)).send({
      title: "North route",
      body,
      scope: "company",
      recipientIds: [recipientId],
      remindGroup: false,
    });
    expect(created.status).toBe(201);

    const recipient = await whiteboardAlerts(recipientId);
    expect(recipient.some((alert) => alert.detail.includes("North route") && alert.href === `/whiteboard?noteId=${created.body.id}`)).toBe(true);
    expect(await whiteboardAlerts(ownerId)).toEqual([]);
    expect(await whiteboardAlerts(otherId)).toEqual([]);
  });

  it("alerts the other employee when a comment is added, and not the commenter", async () => {
    const created = await request(app).post("/api/whiteboard/notes").set(auth(ownerId)).send({
      title: "Comment thread",
      body: "Need a comment",
      scope: "company",
      recipientIds: [recipientId],
      remindGroup: false,
    });
    expect(created.status).toBe(201);

    const comment = `On my way ${suffix}`;
    const replied = await request(app).post(`/api/whiteboard/notes/${created.body.id}/replies`).set(auth(recipientId)).send({ body: comment });
    expect(replied.status).toBe(201);

    const ownerAlerts = await whiteboardAlerts(ownerId);
    expect(ownerAlerts.some((alert) => alert.detail.includes(comment))).toBe(true);
    expect((await whiteboardAlerts(recipientId)).some((alert) => alert.detail.includes(comment))).toBe(false);
    expect((await whiteboardAlerts(otherId)).some((alert) => alert.detail.includes(comment))).toBe(false);
  });

  it("does not alert other staff when someone comments on a company note with no recipients", async () => {
    const created = await request(app).post("/api/whiteboard/notes").set(auth(ownerId)).send({
      title: "Company note",
      body: "Visible to everyone",
      scope: "company",
      remindGroup: false,
    });
    expect(created.status).toBe(201);

    const comment = `Company comment ${suffix}`;
    const replied = await request(app).post(`/api/whiteboard/notes/${created.body.id}/replies`).set(auth(recipientId)).send({ body: comment });
    expect(replied.status).toBe(201);

    expect((await whiteboardAlerts(ownerId)).some((alert) => alert.detail.includes(comment))).toBe(true);
    expect((await whiteboardAlerts(otherId)).some((alert) => alert.detail.includes(comment))).toBe(false);
    expect((await whiteboardAlerts(recipientId)).some((alert) => alert.detail.includes(comment))).toBe(false);
  });

  it("clears the recipient alert when the note is opened or the alert is handled", async () => {
    const body = `Handle this note ${suffix}`;
    const created = await request(app).post("/api/whiteboard/notes").set(auth(ownerId)).send({
      title: "Handle me",
      body,
      scope: "company",
      recipientIds: [recipientId],
    });
    expect(created.status).toBe(201);

    const before = await whiteboardAlerts(recipientId);
    const alert = before.find((row) => row.detail.includes("Handle me"));
    expect(alert).toBeTruthy();

    const opened = await request(app).get(`/api/whiteboard/notes/${created.body.id}`).set(auth(recipientId));
    expect(opened.status).toBe(200);
    expect((await whiteboardAlerts(recipientId)).some((row) => row.detail.includes("Handle me"))).toBe(false);

    const second = await request(app).post("/api/whiteboard/notes").set(auth(ownerId)).send({
      title: "Handle later",
      body: `Second ${body}`,
      scope: "company",
      recipientIds: [recipientId],
    });
    expect(second.status).toBe(201);
    const pending = (await whiteboardAlerts(recipientId)).find((row) => row.detail.includes("Handle later"));
    expect(pending).toBeTruthy();
    const handled = await request(app).post("/api/staff-alerts/handle").set(auth(recipientId)).send({
      source: "whiteboard",
      sourceId: pending!.sourceId,
    });
    expect(handled.status).toBe(200);
    expect((await whiteboardAlerts(recipientId)).some((row) => row.detail.includes("Handle later"))).toBe(false);

    const stolen = await request(app).post("/api/staff-alerts/handle").set(auth(otherId)).send({
      source: "whiteboard",
      sourceId: pending!.sourceId,
    });
    expect(stolen.status).toBe(404);
  });
});
