import { createHash } from "crypto";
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
import { and, eq } from "drizzle-orm";
import router from "./index";
import { installWhiteboardOperatingSchema } from "../lib/whiteboardOperatingSchema";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("whiteboard notes save and remind choice", () => {
  const app = express();
  app.use(express.json());
  app.use(router);

  const tokens = new Map<number, string>();
  let tenantId = 0;
  let ownerId = 0;
  let managerId = 0;
  let techId = 0;

  async function createUser(role: string, label: string) {
    const [user] = await db.insert(usersTable).values({
      tenantId,
      role,
      name: label,
      passwordHash: "test",
      email: `whiteboard-${label}-${Date.now()}-${Math.random()}@example.test`,
    }).returning({ id: usersTable.id });
    const token = `whiteboard-${user.id}-${Date.now()}-${Math.random()}`;
    await db.insert(staffSessionsTable).values({
      tenantId,
      userId: user.id,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    tokens.set(user.id, token);
    return user.id;
  }

  beforeAll(async () => {
    await installWhiteboardOperatingSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: `__whiteboard_${Date.now()}__` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    ownerId = await createUser("company_owner", "Owner");
    managerId = await createUser("office_manager", "Manager");
    techId = await createUser("technician", "Tech");
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(taskNotificationsTable).where(eq(taskNotificationsTable.tenantId, tenantId));
    await db.delete(whiteboardNoteRecipientsTable).where(eq(whiteboardNoteRecipientsTable.tenantId, tenantId));
    await db.delete(whiteboardNoteRepliesTable).where(eq(whiteboardNoteRepliesTable.tenantId, tenantId));
    await db.delete(whiteboardNotesTable).where(eq(whiteboardNotesTable.tenantId, tenantId));
    // Tenant, staff, and payroll rows stay. Payroll rates are append-only, so
    // removing the tenant would fail after the signup trigger writes a rate.
  });

  it("lets office staff and technicians save and reload a note", async () => {
    for (const userId of [managerId, techId]) {
      const created = await request(app)
        .post("/whiteboard/notes")
        .set("x-staff-session", tokens.get(userId)!)
        .send({ title: "Saved note", body: "Keep this for later", scope: "company", remindGroup: false });
      expect(created.status).toBe(201);
      expect(created.body.body).toBe("Keep this for later");

      const listed = await request(app)
        .get("/whiteboard/notes?scope=company")
        .set("x-staff-session", tokens.get(userId)!);
      expect(listed.status).toBe(200);
      expect(listed.body.notes.some((note: { id: number }) => note.id === created.body.id)).toBe(true);
    }
  });

  it("saves a note with remind off and does not notify the group", async () => {
    const created = await request(app)
      .post("/whiteboard/notes")
      .set("x-staff-session", tokens.get(ownerId)!)
      .send({
        title: "Later",
        body: "Look at this tomorrow",
        scope: "company",
        recipientIds: [managerId],
        remindGroup: false,
      });
    expect(created.status).toBe(201);
    expect(created.body.remindGroup).toBe(false);

    const notices = await db.select().from(taskNotificationsTable).where(and(
      eq(taskNotificationsTable.tenantId, tenantId),
      eq(taskNotificationsTable.recipientUserId, managerId),
    ));
    expect(notices.filter((row) => row.linkPath === `/whiteboard?noteId=${created.body.id}`)).toHaveLength(0);
  });

  it("reminds the group when remind is on", async () => {
    const created = await request(app)
      .post("/whiteboard/notes")
      .set("x-staff-session", tokens.get(ownerId)!)
      .send({
        title: "Please look",
        body: "Group reminder",
        scope: "company",
        recipientIds: [managerId],
        remindGroup: true,
      });
    expect(created.status).toBe(201);
    expect(created.body.remindGroup).toBe(true);

    const notices = await db.select().from(taskNotificationsTable).where(and(
      eq(taskNotificationsTable.tenantId, tenantId),
      eq(taskNotificationsTable.recipientUserId, managerId),
    ));
    expect(notices.some((row) => row.linkPath === `/whiteboard?noteId=${created.body.id}` && row.type === "note_sent")).toBe(true);
  });

  it("lets staff who can see a note add a comment and read it back", async () => {
    const created = await request(app)
      .post("/whiteboard/notes")
      .set("x-staff-session", tokens.get(ownerId)!)
      .send({ title: "Comment note", body: "Please add a comment", scope: "company", remindGroup: false });
    expect(created.status).toBe(201);

    const commented = await request(app)
      .post(`/whiteboard/notes/${created.body.id}/replies`)
      .set("x-staff-session", tokens.get(techId)!)
      .send({ body: "Technician comment" });
    expect(commented.status).toBe(201);
    expect(commented.body.replies.some((row: { body: string }) => row.body === "Technician comment")).toBe(true);

    const reloaded = await request(app)
      .get(`/whiteboard/notes/${created.body.id}`)
      .set("x-staff-session", tokens.get(managerId)!);
    expect(reloaded.status).toBe(200);
    expect(reloaded.body.replies.some((row: { body: string; authorName: string }) => row.body === "Technician comment" && row.authorName === "Tech")).toBe(true);
  });
});
