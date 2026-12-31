import { Router, type IRouter } from "express";
import { and, desc, eq } from "drizzle-orm";
import { db, prospectivePeopleTable } from "@workspace/db";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { isAdminRole } from "../lib/roles";
import { storedPhone, storedPhoneOrNull } from "@workspace/phone-format";

const router: IRouter = Router();

function present(row: typeof prospectivePeopleTable.$inferSelect) {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

router.get("/prospective-people", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await isAdminRole(tenantId, getUserId(req)))) { res.status(403).json({ error: "Restricted to office managers and above" }); return; }
  const rows = await db.select().from(prospectivePeopleTable).where(eq(prospectivePeopleTable.tenantId, tenantId)).orderBy(desc(prospectivePeopleTable.id));
  res.json(rows.map(present));
});

router.post("/prospective-people", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await isAdminRole(tenantId, getUserId(req)))) { res.status(403).json({ error: "Restricted to office managers and above" }); return; }
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name) { res.status(400).json({ error: "Name is required" }); return; }
  const phone = storedPhone(typeof req.body?.phone === "string" ? req.body.phone : "");
  const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
  if (!phone && !email) { res.status(400).json({ error: "Add a phone number or an email address" }); return; }
  const receiveTexts = req.body?.receiveTexts !== false;
  const receiveEmails = req.body?.receiveEmails !== false;
  const [row] = await db.insert(prospectivePeopleTable).values({
    tenantId,
    name,
    phone: phone || null,
    email: email || null,
    receiveTexts,
    receiveEmails,
    notes: typeof req.body?.notes === "string" ? req.body.notes : null,
  }).returning();
  res.status(201).json(present(row));
});

router.patch("/prospective-people/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await isAdminRole(tenantId, getUserId(req)))) { res.status(403).json({ error: "Restricted to office managers and above" }); return; }
  const id = Number(req.params.id);
  const [existing] = await db.select().from(prospectivePeopleTable).where(and(eq(prospectivePeopleTable.id, id), eq(prospectivePeopleTable.tenantId, tenantId)));
  if (!existing) { res.status(404).json({ error: "Interested person not found" }); return; }
  const updates: Partial<typeof prospectivePeopleTable.$inferInsert> = { updatedAt: new Date() };
  if (typeof req.body?.name === "string" && req.body.name.trim()) updates.name = req.body.name.trim();
  if (typeof req.body?.phone === "string") updates.phone = storedPhoneOrNull(req.body.phone);
  if (typeof req.body?.email === "string") updates.email = req.body.email.trim() || null;
  if (typeof req.body?.notes === "string") updates.notes = req.body.notes;
  if (typeof req.body?.receiveTexts === "boolean") updates.receiveTexts = req.body.receiveTexts;
  if (typeof req.body?.receiveEmails === "boolean") updates.receiveEmails = req.body.receiveEmails;
  const [row] = await db.update(prospectivePeopleTable).set(updates).where(eq(prospectivePeopleTable.id, existing.id)).returning();
  res.json(present(row));
});

export default router;
