import { createHash } from "crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  db,
  divisionsTable,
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

  it("saves a note with remind off and still alerts the person it was sent to", async () => {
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
    expect(notices.some((row) => row.linkPath === `/whiteboard?noteId=${created.body.id}` && row.type === "note_sent")).toBe(true);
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

  it("lists every accessible note newest first on the all scope and keeps the other filters", async () => {
    const [division] = await db.insert(divisionsTable).values({
      tenantId,
      name: "North crew",
      technicianIds: [techId],
    }).returning({ id: divisionsTable.id });

    const olderCompany = await request(app)
      .post("/whiteboard/notes")
      .set("x-staff-session", tokens.get(ownerId)!)
      .send({ title: "Older company", body: "Company first", scope: "company", remindGroup: false });
    expect(olderCompany.status).toBe(201);

    const personal = await request(app)
      .post("/whiteboard/notes")
      .set("x-staff-session", tokens.get(techId)!)
      .send({ title: "Tech personal", body: "Mine only", scope: "personal", remindGroup: false });
    expect(personal.status).toBe(201);

    const divisionNote = await request(app)
      .post("/whiteboard/notes")
      .set("x-staff-session", tokens.get(ownerId)!)
      .send({ title: "Division note", body: "North only", scope: "division", divisionId: division.id, remindGroup: false });
    expect(divisionNote.status).toBe(201);

    const sent = await request(app)
      .post("/whiteboard/notes")
      .set("x-staff-session", tokens.get(ownerId)!)
      .send({
        title: "Sent personal",
        body: "For the technician",
        scope: "personal",
        recipientIds: [techId],
        remindGroup: false,
      });
    expect(sent.status).toBe(201);

    const newerCompany = await request(app)
      .post("/whiteboard/notes")
      .set("x-staff-session", tokens.get(managerId)!)
      .send({ title: "Newer company", body: "Company later", scope: "company", remindGroup: false });
    expect(newerCompany.status).toBe(201);

    const hidden = await request(app)
      .post("/whiteboard/notes")
      .set("x-staff-session", tokens.get(managerId)!)
      .send({ title: "Manager personal", body: "Not for tech", scope: "personal", remindGroup: false });
    expect(hidden.status).toBe(201);

    const createdIds = [
      olderCompany.body.id,
      personal.body.id,
      divisionNote.body.id,
      sent.body.id,
      newerCompany.body.id,
      hidden.body.id,
    ];

    const all = await request(app)
      .get("/whiteboard/notes?scope=all")
      .set("x-staff-session", tokens.get(techId)!);
    expect(all.status).toBe(200);
    const allIds = all.body.notes.map((note: { id: number }) => note.id);
    expect(allIds.filter((id: number) => createdIds.includes(id))).toEqual([
      newerCompany.body.id,
      sent.body.id,
      divisionNote.body.id,
      personal.body.id,
      olderCompany.body.id,
    ]);
    expect(allIds).not.toContain(hidden.body.id);
    const createdAts = all.body.notes.map((note: { createdAt: string }) => new Date(note.createdAt).getTime());
    expect(createdAts).toEqual([...createdAts].sort((a: number, b: number) => b - a));

    const company = await request(app)
      .get("/whiteboard/notes?scope=company")
      .set("x-staff-session", tokens.get(techId)!);
    expect(company.body.notes.every((note: { scope: string }) => note.scope === "company")).toBe(true);
    expect(company.body.notes.some((note: { id: number }) => note.id === newerCompany.body.id)).toBe(true);
    expect(company.body.notes.some((note: { id: number }) => note.id === personal.body.id)).toBe(false);
    expect(company.body.notes.some((note: { id: number }) => note.id === sent.body.id)).toBe(false);

    const mine = await request(app)
      .get("/whiteboard/notes?scope=personal")
      .set("x-staff-session", tokens.get(techId)!);
    expect(mine.body.notes.filter((note: { id: number }) => createdIds.includes(note.id)).map((note: { id: number }) => note.id)).toEqual([personal.body.id]);

    const divisions = await request(app)
      .get(`/whiteboard/notes?scope=division&divisionId=${division.id}`)
      .set("x-staff-session", tokens.get(techId)!);
    expect(divisions.body.notes.map((note: { id: number }) => note.id)).toEqual([divisionNote.body.id]);

    const inbox = await request(app)
      .get("/whiteboard/notes?inbox=1")
      .set("x-staff-session", tokens.get(techId)!);
    expect(inbox.body.notes.filter((note: { id: number }) => createdIds.includes(note.id)).map((note: { id: number }) => note.id)).toEqual([sent.body.id]);
  });
});
