import { Router, type IRouter, type Request, type Response } from "express";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { and, eq, sql } from "drizzle-orm";
import {
  aiEmployeeGrantsTable,
  db,
  usersTable,
} from "@workspace/db";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { AI_EMPLOYEE_ROLE, isAdminRole, isAiEmployeeJobRole } from "../lib/roles";
import { SoftwareCapacityError, withSoftwareCapacity } from "../lib/experienceCore";
import { applyAreaLevels, applyReportAmounts, areasSnapshot, publicAiAreas, readGrantMap, reportAmountsOn } from "../lib/aiEmployeeAccess";
import {
  credentialsForEmployees,
  issueAiEmployeeCredentials,
  readRotateTarget,
  revokeAiEmployeeCredentials,
  rotateAiEmployeeCredentials,
  type AiEmployeeCredentialPublic,
} from "../lib/aiEmployeeCredentials";
import { approveDraft, listDrafts, rejectDraft, updateDraft } from "../lib/aiEmployeeDrafts";
import {
  addAnswerToSop,
  createQuestion,
  createSop,
  deleteSop,
  listQuestions,
  listSops,
  saveAnswer,
  sopsAsMarkdown,
  updateSop,
} from "../lib/aiEmployeeHub";

const router: IRouter = Router();

async function requireAdmin(req: Request, res: Response): Promise<{ tenantId: number; userId: number } | null> {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Only the owner or office admin can use the AI Employees Hub" });
    return null;
  }
  return { tenantId, userId };
}

function uniqueViolation(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if ("code" in current && (current as { code?: string }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function readJobRole(value: unknown): { ok: true; role: string | null } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, role: null };
  if (value === null || value === "") return { ok: true, role: null };
  if (typeof value !== "string" || !isAiEmployeeJobRole(value)) {
    return { ok: false, error: "Choose an existing role: office manager, department manager, crew manager, or technician" };
  }
  return { ok: true, role: value };
}

async function grantsFor(tenantId: number, userId: number): Promise<Record<string, boolean>> {
  const [row] = await db.select({ grants: aiEmployeeGrantsTable.grants }).from(aiEmployeeGrantsTable).where(and(
    eq(aiEmployeeGrantsTable.userId, userId),
    eq(aiEmployeeGrantsTable.tenantId, tenantId),
  )).limit(1);
  return readGrantMap(row?.grants);
}

async function writeGrants(tenantId: number, userId: number, grants: Record<string, boolean>): Promise<void> {
  const payload = JSON.stringify(grants);
  const updated = await db.execute(sql`
    UPDATE ai_employee_grants
    SET grants = ${payload}::jsonb
    WHERE user_id = ${userId} AND tenant_id = ${tenantId}
  `);
  if ((updated.rowCount ?? 0) > 0) return;
  await db.execute(sql`
    INSERT INTO ai_employee_grants (user_id, tenant_id, grants)
    VALUES (${userId}, ${tenantId}, ${payload}::jsonb)
    ON CONFLICT (user_id) DO UPDATE SET grants = EXCLUDED.grants, tenant_id = EXCLUDED.tenant_id
  `);
}

function presentEmployee(
  user: { id: number; name: string; email: string; isActive: boolean },
  grants: Record<string, boolean>,
  jobRole: string | null,
  credentials: AiEmployeeCredentialPublic | null = null,
) {
  const displayName = user.name.trim() || "AI employee";
  return {
    id: user.id,
    name: displayName,
    displayName,
    email: user.email,
    isActive: user.isActive,
    role: AI_EMPLOYEE_ROLE,
    jobRole,
    areas: areasSnapshot(grants),
    reportAmounts: reportAmountsOn(grants),
    status: user.isActive ? "active" : "inactive",
    credentials,
  };
}

async function loadEmployees(tenantId: number) {
  const users = await db.select({
    id: usersTable.id, name: usersTable.name, email: usersTable.email, isActive: usersTable.isActive,
  }).from(usersTable).where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.role, AI_EMPLOYEE_ROLE))).orderBy(usersTable.name);
  const grantRows = await db.select({
    userId: aiEmployeeGrantsTable.userId, grants: aiEmployeeGrantsTable.grants, jobRole: aiEmployeeGrantsTable.jobRole,
  }).from(aiEmployeeGrantsTable).where(eq(aiEmployeeGrantsTable.tenantId, tenantId));
  const byUser = new Map(grantRows.map((row) => [row.userId, readGrantMap(row.grants)]));
  const jobByUser = new Map(grantRows.map((row) => [row.userId, row.jobRole && isAiEmployeeJobRole(row.jobRole) ? row.jobRole : null]));
  const credentials = await credentialsForEmployees(tenantId);
  return users.map((user) => presentEmployee(user, byUser.get(user.id) ?? {}, jobByUser.get(user.id) ?? null, credentials.get(user.id) ?? null));
}

async function loadEmployee(tenantId: number, id: number) {
  const [user] = await db.select({
    id: usersTable.id, name: usersTable.name, email: usersTable.email, isActive: usersTable.isActive, role: usersTable.role,
  }).from(usersTable).where(and(eq(usersTable.id, id), eq(usersTable.tenantId, tenantId), eq(usersTable.role, AI_EMPLOYEE_ROLE))).limit(1);
  return user ?? null;
}

function sendError(res: Response, error: unknown): void {
  const status = (error as { status?: number }).status ?? 500;
  if (status >= 500) throw error;
  res.status(status).json({ error: (error as Error).message });
}

router.get("/ai-hub", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const drafts = await listDrafts(admin.tenantId);
  res.json({
    areas: publicAiAreas(),
    employees: await loadEmployees(admin.tenantId),
    questions: await listQuestions(admin.tenantId),
    drafts: drafts.filter((draft) => draft.kind === "customer" || draft.kind === "estimate" || draft.kind === "invoice"),
    allDrafts: drafts,
    sops: await listSops(admin.tenantId),
  });
});

router.post("/ai-hub/employees", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : (typeof req.body?.displayName === "string" ? req.body.displayName.trim() : "");
  const incomingEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const job = readJobRole(req.body?.jobRole);
  if (!job.ok) { res.status(400).json({ error: job.error }); return; }
  if (!name || name.length > 100) { res.status(400).json({ error: "Name is required" }); return; }
  if (incomingEmail && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(incomingEmail) || incomingEmail.length > 200)) {
    res.status(400).json({ error: "A valid email is required" });
    return;
  }
  const email = incomingEmail || `ai-employee-${randomBytes(12).toString("hex")}@ai.invalid`;
  if (req.body?.role && req.body.role !== AI_EMPLOYEE_ROLE) { res.status(400).json({ error: "An AI employee stays an AI employee" }); return; }
  const passwordHash = await bcrypt.hash(randomBytes(32).toString("hex"), 10);
  try {
    const user = await withSoftwareCapacity(admin.tenantId, "users", async (tx) => {
      const [created] = await tx.insert(usersTable).values({
        tenantId: admin.tenantId,
        name,
        email,
        role: AI_EMPLOYEE_ROLE,
        passwordHash,
        isActive: true,
      }).returning({ id: usersTable.id, name: usersTable.name, email: usersTable.email, isActive: usersTable.isActive });
      await tx.execute(sql`
        INSERT INTO ai_employee_grants (user_id, tenant_id, grants, job_role)
        VALUES (${created.id}, ${admin.tenantId}, '{}'::jsonb, ${job.role})
      `);
      return created;
    });
    const issued = await issueAiEmployeeCredentials({
      tenantId: admin.tenantId, employeeId: user.id, createdByUserId: admin.userId, employeeName: user.name,
    });
    res.status(201).json({
      ...presentEmployee(user, {}, job.role, { apiCodePrefix: issued.apiCodePrefix, accessCodePrefix: issued.accessCodePrefix, active: true }),
      apiCode: issued.apiCode,
      accessCode: issued.accessCode,
    });
  } catch (error) {
    if (error instanceof SoftwareCapacityError) throw error;
    if (uniqueViolation(error)) { res.status(409).json({ error: "That email is already used" }); return; }
    throw error;
  }
});

router.post("/ai-hub/employees/:id/credentials", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const user = await loadEmployee(admin.tenantId, Number(req.params.id));
  if (!user) { res.status(404).json({ error: "AI employee not found" }); return; }
  const existing = (await credentialsForEmployees(admin.tenantId)).get(user.id);
  if (existing?.active) { res.status(409).json({ error: "This employee already has codes. Rotate them to get a new secret." }); return; }
  const issued = await issueAiEmployeeCredentials({
    tenantId: admin.tenantId, employeeId: user.id, createdByUserId: admin.userId, employeeName: user.name,
  });
  res.status(201).json({
    employeeId: user.id,
    apiCode: issued.apiCode,
    accessCode: issued.accessCode,
    credentials: { apiCodePrefix: issued.apiCodePrefix, accessCodePrefix: issued.accessCodePrefix, active: true },
  });
});

router.post("/ai-hub/employees/:id/credentials/rotate", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const user = await loadEmployee(admin.tenantId, Number(req.params.id));
  if (!user) { res.status(404).json({ error: "AI employee not found" }); return; }
  const target = readRotateTarget(req.body?.target);
  if (!target) { res.status(400).json({ error: "Choose api, access, or both" }); return; }
  const rotated = await rotateAiEmployeeCredentials({ tenantId: admin.tenantId, employeeId: user.id, target });
  if ("error" in rotated) { res.status(rotated.status).json({ error: rotated.error }); return; }
  res.json({
    employeeId: user.id,
    ...(rotated.apiCode ? { apiCode: rotated.apiCode } : {}),
    ...(rotated.accessCode ? { accessCode: rotated.accessCode } : {}),
    credentials: { apiCodePrefix: rotated.apiCodePrefix, accessCodePrefix: rotated.accessCodePrefix, active: true },
  });
});

router.post("/ai-hub/employees/:id/credentials/revoke", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const user = await loadEmployee(admin.tenantId, Number(req.params.id));
  if (!user) { res.status(404).json({ error: "AI employee not found" }); return; }
  if (!await revokeAiEmployeeCredentials(admin.tenantId, user.id)) {
    res.status(404).json({ error: "Active codes not found" });
    return;
  }
  res.json({ employeeId: user.id, credentials: { ...(await credentialsForEmployees(admin.tenantId)).get(user.id), active: false } });
});

router.patch("/ai-hub/employees/:id", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const user = await loadEmployee(admin.tenantId, Number(req.params.id));
  if (!user) { res.status(404).json({ error: "AI employee not found" }); return; }
  if ("password" in (req.body ?? {})) { res.status(400).json({ error: "AI employees do not have a password" }); return; }
  if (req.body?.role && req.body.role !== AI_EMPLOYEE_ROLE) { res.status(400).json({ error: "An AI employee stays an AI employee" }); return; }
  let grants = await grantsFor(admin.tenantId, user.id);
  if ("areas" in (req.body ?? {})) {
    const applied = applyAreaLevels(grants, req.body.areas);
    if (!applied.ok) { res.status(400).json({ error: applied.error }); return; }
    grants = applied.grants;
    await writeGrants(admin.tenantId, user.id, grants);
  }
  if ("reportAmounts" in (req.body ?? {})) {
    const applied = applyReportAmounts(grants, req.body.reportAmounts);
    if (!applied.ok) { res.status(400).json({ error: applied.error }); return; }
    grants = applied.grants;
    await writeGrants(admin.tenantId, user.id, grants);
  }
  let jobRole: string | null = null;
  const [grantRow] = await db.select({ jobRole: aiEmployeeGrantsTable.jobRole }).from(aiEmployeeGrantsTable).where(and(
    eq(aiEmployeeGrantsTable.userId, user.id), eq(aiEmployeeGrantsTable.tenantId, admin.tenantId),
  )).limit(1);
  jobRole = grantRow?.jobRole && isAiEmployeeJobRole(grantRow.jobRole) ? grantRow.jobRole : null;
  if ("jobRole" in (req.body ?? {})) {
    const job = readJobRole(req.body.jobRole);
    if (!job.ok) { res.status(400).json({ error: job.error }); return; }
    jobRole = job.role;
    await db.execute(sql`
      UPDATE ai_employee_grants SET job_role = ${jobRole}
      WHERE user_id = ${user.id} AND tenant_id = ${admin.tenantId}
    `);
  }
  let name = user.name;
  const incomingName = typeof req.body?.displayName === "string" ? req.body.displayName : (typeof req.body?.name === "string" ? req.body.name : null);
  if (incomingName !== null) {
    const trimmed = incomingName.trim();
    if (!trimmed || trimmed.length > 100) { res.status(400).json({ error: "Name is required" }); return; }
    name = trimmed;
    await db.update(usersTable).set({ name }).where(and(eq(usersTable.id, user.id), eq(usersTable.tenantId, admin.tenantId)));
  }
  let isActive = user.isActive;
  if (typeof req.body?.isActive === "boolean" && req.body.isActive !== user.isActive) {
    isActive = req.body.isActive;
    await db.update(usersTable).set({ isActive }).where(and(eq(usersTable.id, user.id), eq(usersTable.tenantId, admin.tenantId)));
  }
  const credentials = (await credentialsForEmployees(admin.tenantId)).get(user.id) ?? null;
  res.json(presentEmployee({ ...user, name, isActive }, grants, jobRole, credentials));
});

router.patch("/ai-employee-drafts/:id", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const change = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
  try {
    res.json(await updateDraft(admin.tenantId, Number(req.params.id), change));
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/ai-employee-drafts/:id/convert", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    res.json(await approveDraft(admin.tenantId, Number(req.params.id), admin.userId));
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/ai-employee-drafts/:id/reject", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    res.json(await rejectDraft(admin.tenantId, Number(req.params.id), admin.userId));
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/ai-hub/questions", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    const employeeId = typeof req.body?.employeeId === "number" ? req.body.employeeId : null;
    res.status(201).json(await createQuestion({
      tenantId: admin.tenantId,
      employeeId,
      kind: req.body?.kind,
      question: req.body?.question,
    }));
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/ai-hub/questions/:id/answer", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    res.json(await saveAnswer(admin.tenantId, Number(req.params.id), admin.userId, req.body?.answer));
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/ai-hub/questions/:id/add-to-sop", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    res.json(await addAnswerToSop(admin.tenantId, Number(req.params.id), admin.userId));
  } catch (error) {
    sendError(res, error);
  }
});

router.get("/ai-hub/sops", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const employeeId = req.query.employeeId ? Number(req.query.employeeId) : undefined;
  res.json({
    sops: await listSops(admin.tenantId, {
      q: typeof req.query.q === "string" ? req.query.q : undefined,
      employeeId: Number.isInteger(employeeId) ? employeeId : undefined,
      source: typeof req.query.source === "string" ? req.query.source : undefined,
      category: typeof req.query.category === "string" ? req.query.category : undefined,
    }),
  });
});

router.get("/ai-hub/sops/export", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const markdown = sopsAsMarkdown(await listSops(admin.tenantId, {
    q: typeof req.query.q === "string" ? req.query.q : undefined,
    source: typeof req.query.source === "string" ? req.query.source : undefined,
    category: typeof req.query.category === "string" ? req.query.category : undefined,
  }));
  res.setHeader("content-type", "text/markdown; charset=utf-8");
  res.setHeader("content-disposition", "attachment; filename=\"playbooks.md\"");
  res.send(markdown);
});

router.post("/ai-hub/sops", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    res.status(201).json(await createSop({
      tenantId: admin.tenantId,
      userId: admin.userId,
      title: req.body?.title,
      body: req.body?.body,
      category: req.body?.category,
      source: req.body?.source,
      employeeId: req.body?.employeeId,
    }));
  } catch (error) {
    sendError(res, error);
  }
});

router.patch("/ai-hub/sops/:id", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    res.json(await updateSop(admin.tenantId, Number(req.params.id), req.body ?? {}));
  } catch (error) {
    sendError(res, error);
  }
});

router.delete("/ai-hub/sops/:id", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    await deleteSop(admin.tenantId, Number(req.params.id));
    res.status(204).end();
  } catch (error) {
    sendError(res, error);
  }
});

export default router;
