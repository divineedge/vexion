import { Router, type IRouter, type Request, type Response } from "express";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { and, eq, sql } from "drizzle-orm";
import {
  aiEmployeeGrantsTable,
  aiProviderConnectionsTable,
  db,
  usersTable,
} from "@workspace/db";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { AI_EMPLOYEE_ROLE, isAdminRole, isAiEmployeeJobRole, isOwnerRole } from "../lib/roles";
import { SoftwareCapacityError, withSoftwareCapacity } from "../lib/experienceCore";
import {
  AI_AREAS,
  publicAiAreas,
  aiEmployeeDraftOnly,
  aiEmployeeMay,
  aiEmployeeMayAnyView,
  applyAreaLevels,
  applyReportAmounts,
  areasSnapshot,
  readGrantMap,
  reportAmountsOn,
  type AiAreaId,
} from "../lib/aiEmployeeAccess";
import { connectedAiRefusal } from "../lib/connectedAiIsolation";
import { prepareAiWork } from "../lib/aiEmployeeWork";
import { chatContext } from "../lib/aiEmployeeChat";
import {
  approveDraft,
  companyAutoAdd,
  listDrafts,
  rejectDraft,
  setCompanyAutoAdd,
} from "../lib/aiEmployeeDrafts";
import { contextIsSafe, scrubAiText, wallBlocks, wallRefusal } from "../lib/aiEmployeeWall";
import { createQuestion, looksLost } from "../lib/aiEmployeeHub";
import {
  AI_PROVIDER_CATALOG,
  callAiProvider,
  isAiProviderId,
  openProviderKey,
  publicProvider,
  sealProviderKey,
  validCustomBaseUrl,
  type AiProviderId,
} from "../lib/aiProvider";
import { logger } from "../lib/logger";
import {
  credentialsForEmployees,
  issueAiEmployeeCredentials,
  readRotateTarget,
  revokeAiEmployeeCredentials,
  rotateAiEmployeeCredentials,
  type AiEmployeeCredentialPublic,
} from "../lib/aiEmployeeCredentials";

const router: IRouter = Router();

async function requireOwner(req: Request, res: Response): Promise<{ tenantId: number; userId: number } | null> {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isOwnerRole(tenantId, userId))) {
    res.status(403).json({ error: "Only the business owner can manage AI employees" });
    return null;
  }
  return { tenantId, userId };
}

async function requireAdmin(req: Request, res: Response): Promise<{ tenantId: number; userId: number } | null> {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Only an admin can review AI drafts" });
    return null;
  }
  return { tenantId, userId };
}

function staffIdentity(req: Request, res: Response): { tenantId: number; userId: number } | null {
  try {
    return { tenantId: getTenantId(req), userId: getUserId(req) };
  } catch {
    res.status(401).json({ error: "Valid staff session required" });
    return null;
  }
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

async function grantsFor(tenantId: number, userId: number): Promise<Record<string, boolean>> {
  const [row] = await db.select({ grants: aiEmployeeGrantsTable.grants }).from(aiEmployeeGrantsTable).where(and(
    eq(aiEmployeeGrantsTable.userId, userId),
    eq(aiEmployeeGrantsTable.tenantId, tenantId),
  )).limit(1);
  return readGrantMap(row?.grants);
}

async function jobRoleFor(tenantId: number, userId: number): Promise<string | null> {
  const [row] = await db.select({ jobRole: aiEmployeeGrantsTable.jobRole }).from(aiEmployeeGrantsTable).where(and(
    eq(aiEmployeeGrantsTable.userId, userId),
    eq(aiEmployeeGrantsTable.tenantId, tenantId),
  )).limit(1);
  return row?.jobRole && isAiEmployeeJobRole(row.jobRole) ? row.jobRole : null;
}

async function writeJobRole(tenantId: number, userId: number, jobRole: string | null): Promise<void> {
  await db.execute(sql`
    UPDATE ai_employee_grants
    SET job_role = ${jobRole}
    WHERE user_id = ${userId} AND tenant_id = ${tenantId}
  `);
}

function readJobRole(value: unknown): { ok: true; role: string | null } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, role: null };
  if (value === null || value === "") return { ok: true, role: null };
  if (typeof value !== "string" || !isAiEmployeeJobRole(value)) {
    return { ok: false, error: "Choose an existing role: office manager, department manager, crew manager, or technician" };
  }
  return { ok: true, role: value };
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
  jobRole: string | null = null,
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
    credentials,
  };
}

async function loadEmployee(tenantId: number, id: number) {
  const [user] = await db.select({
    id: usersTable.id, name: usersTable.name, email: usersTable.email, isActive: usersTable.isActive, role: usersTable.role,
  }).from(usersTable).where(and(eq(usersTable.id, id), eq(usersTable.tenantId, tenantId), eq(usersTable.role, AI_EMPLOYEE_ROLE))).limit(1);
  return user ?? null;
}

router.get("/ai-employees", async (req, res): Promise<void> => {
  const owner = await requireOwner(req, res);
  if (!owner) return;
  const users = await db.select({
    id: usersTable.id, name: usersTable.name, email: usersTable.email, isActive: usersTable.isActive,
  }).from(usersTable).where(and(eq(usersTable.tenantId, owner.tenantId), eq(usersTable.role, AI_EMPLOYEE_ROLE))).orderBy(usersTable.name);
  const grantRows = await db.select({
    userId: aiEmployeeGrantsTable.userId, grants: aiEmployeeGrantsTable.grants, jobRole: aiEmployeeGrantsTable.jobRole,
  }).from(aiEmployeeGrantsTable).where(eq(aiEmployeeGrantsTable.tenantId, owner.tenantId));
  const byUser = new Map(grantRows.map((row) => [row.userId, readGrantMap(row.grants)]));
  const jobByUser = new Map(grantRows.map((row) => [row.userId, row.jobRole && isAiEmployeeJobRole(row.jobRole) ? row.jobRole : null]));
  const connections = await listConnections(owner.tenantId);
  const credentials = await credentialsForEmployees(owner.tenantId);
  res.json({
    areas: publicAiAreas(),
    employees: users.map((user) => presentEmployee(user, byUser.get(user.id) ?? {}, jobByUser.get(user.id) ?? null, credentials.get(user.id) ?? null)),
    providers: { available: AI_PROVIDER_CATALOG, connections },
    autoAdd: await companyAutoAdd(owner.tenantId),
    drafts: await listDrafts(owner.tenantId),
  });
});

router.patch("/ai-employee-settings", async (req, res): Promise<void> => {
  const owner = await requireOwner(req, res);
  if (!owner) return;
  if (typeof req.body?.autoAdd !== "boolean") { res.status(400).json({ error: "autoAdd must be true or false" }); return; }
  res.json({ autoAdd: await setCompanyAutoAdd(owner.tenantId, req.body.autoAdd) });
});

router.get("/ai-employee-drafts", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  res.json({ drafts: await listDrafts(admin.tenantId), autoAdd: await companyAutoAdd(admin.tenantId) });
});

router.post("/ai-employee-drafts/:id/approve", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    res.json(await approveDraft(admin.tenantId, Number(req.params.id), admin.userId));
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    if (status >= 500) throw error;
    res.status(status).json({ error: (error as Error).message });
  }
});

router.post("/ai-employee-drafts/:id/reject", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    res.json(await rejectDraft(admin.tenantId, Number(req.params.id), admin.userId));
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    if (status >= 500) throw error;
    res.status(status).json({ error: (error as Error).message });
  }
});

router.get("/ai-chat", async (req, res): Promise<void> => {
  const staff = staffIdentity(req, res);
  if (!staff) return;
  const users = await db.select({
    id: usersTable.id, name: usersTable.name, isActive: usersTable.isActive,
  }).from(usersTable).where(and(eq(usersTable.tenantId, staff.tenantId), eq(usersTable.role, AI_EMPLOYEE_ROLE))).orderBy(usersTable.name);
  const grantRows = await db.select({
    userId: aiEmployeeGrantsTable.userId, jobRole: aiEmployeeGrantsTable.jobRole,
  }).from(aiEmployeeGrantsTable).where(eq(aiEmployeeGrantsTable.tenantId, staff.tenantId));
  const jobByUser = new Map(grantRows.map((row) => [row.userId, row.jobRole && isAiEmployeeJobRole(row.jobRole) ? row.jobRole : null]));
  res.json({
    employees: users.filter((user) => user.isActive).map((user) => ({
      id: user.id,
      name: user.name.trim() || "AI employee",
      displayName: user.name.trim() || "AI employee",
      role: AI_EMPLOYEE_ROLE,
      jobRole: jobByUser.get(user.id) ?? null,
    })),
  });
});

router.post("/ai-employees/:id/chat", async (req, res): Promise<void> => {
  const staff = staffIdentity(req, res);
  if (!staff) return;
  const user = await loadEmployee(staff.tenantId, Number(req.params.id));
  if (!user || !user.isActive) { res.status(404).json({ error: "AI employee not found" }); return; }
  const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
  if (!question || question.length > 2000) { res.status(400).json({ error: "Question is required" }); return; }
  if (wallBlocks(question)) { res.status(403).json(wallRefusal()); return; }
  const isolated = connectedAiRefusal({ tenantId: staff.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  const grants = await grantsFor(staff.tenantId, user.id);
  if (!aiEmployeeMayAnyView(grants)) {
    res.status(403).json({ error: "This AI employee cannot view any area yet" });
    return;
  }
  const requested = typeof req.body?.provider === "string" ? req.body.provider : "";
  if (requested && !isAiProviderId(requested)) { res.status(400).json({ error: "Choose a connected AI provider" }); return; }
  const picked = await connectedChatProvider(staff.tenantId, requested && isAiProviderId(requested) ? requested : null);
  if (!picked) { res.status(403).json({ error: "Connect an AI provider before this employee can call out" }); return; }
  const providerId = picked.provider;
  const connected = picked.apiKey;
  const context = await chatContext({ tenantId: staff.tenantId, grants, employeeId: user.id });
  if (!contextIsSafe(context, [connected])) { res.status(500).json({ error: "Chat context was blocked" }); return; }
  const called = await callAiProvider({
    provider: providerId,
    apiKey: connected,
    baseUrl: providerId === "custom" ? (await providerBaseUrl(staff.tenantId)) : null,
    instruction: question,
    context,
  });
  if (!called.ok) { res.status(502).json({ error: called.error }); return; }
  const reply = scrubAiText(called.reply, [connected]);
  const lostKind = looksLost(reply);
  if (lostKind) {
    await createQuestion({
      tenantId: staff.tenantId,
      employeeId: user.id,
      kind: lostKind,
      question: `${question}\n\n${reply}`.slice(0, 2000),
    });
  }
  res.json({ employeeId: user.id, reply });
});

router.post("/ai-employees", async (req, res): Promise<void> => {
  const owner = await requireOwner(req, res);
  if (!owner) return;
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
    const user = await withSoftwareCapacity(owner.tenantId, "users", async (tx) => {
      const [created] = await tx.insert(usersTable).values({
        tenantId: owner.tenantId,
        name,
        email,
        role: AI_EMPLOYEE_ROLE,
        passwordHash,
        isActive: true,
      }).returning({ id: usersTable.id, name: usersTable.name, email: usersTable.email, isActive: usersTable.isActive });
      await tx.execute(sql`
        INSERT INTO ai_employee_grants (user_id, tenant_id, grants, job_role)
        VALUES (${created.id}, ${owner.tenantId}, '{}'::jsonb, ${job.role})
      `);
      return created;
    });
    const issued = await issueAiEmployeeCredentials({
      tenantId: owner.tenantId, employeeId: user.id, createdByUserId: owner.userId, employeeName: user.name,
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

router.post("/ai-employees/:id/credentials", async (req, res): Promise<void> => {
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

router.post("/ai-employees/:id/credentials/rotate", async (req, res): Promise<void> => {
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

router.post("/ai-employees/:id/credentials/revoke", async (req, res): Promise<void> => {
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

router.patch("/ai-employees/:id", async (req, res): Promise<void> => {
  const owner = await requireOwner(req, res);
  if (!owner) return;
  const id = Number(req.params.id);
  const user = await loadEmployee(owner.tenantId, id);
  if (!user) { res.status(404).json({ error: "AI employee not found" }); return; }
  if ("password" in (req.body ?? {})) { res.status(400).json({ error: "AI employees do not have a password" }); return; }
  if (req.body?.role && req.body.role !== AI_EMPLOYEE_ROLE) { res.status(400).json({ error: "An AI employee stays an AI employee" }); return; }
  let grants = await grantsFor(owner.tenantId, user.id);
  if ("areas" in (req.body ?? {})) {
    const applied = applyAreaLevels(grants, req.body.areas);
    if (!applied.ok) { res.status(400).json({ error: applied.error }); return; }
    grants = applied.grants;
    await writeGrants(owner.tenantId, user.id, grants);
  }
  if ("reportAmounts" in (req.body ?? {})) {
    const applied = applyReportAmounts(grants, req.body.reportAmounts);
    if (!applied.ok) { res.status(400).json({ error: applied.error }); return; }
    grants = applied.grants;
    await writeGrants(owner.tenantId, user.id, grants);
  }
  let jobRole = await jobRoleFor(owner.tenantId, user.id);
  if ("jobRole" in (req.body ?? {})) {
    const job = readJobRole(req.body.jobRole);
    if (!job.ok) { res.status(400).json({ error: job.error }); return; }
    jobRole = job.role;
    await writeJobRole(owner.tenantId, user.id, jobRole);
  }
  let name = user.name;
  const incomingName = typeof req.body?.displayName === "string" ? req.body.displayName : (typeof req.body?.name === "string" ? req.body.name : null);
  if (incomingName !== null) {
    const trimmed = incomingName.trim();
    if (!trimmed || trimmed.length > 100) { res.status(400).json({ error: "Name is required" }); return; }
    name = trimmed;
    await db.update(usersTable).set({ name }).where(and(eq(usersTable.id, user.id), eq(usersTable.tenantId, owner.tenantId)));
  }
  let isActive = user.isActive;
  if (typeof req.body?.isActive === "boolean" && req.body.isActive !== user.isActive) {
    isActive = req.body.isActive;
    await db.update(usersTable).set({ isActive }).where(and(eq(usersTable.id, user.id), eq(usersTable.tenantId, owner.tenantId)));
  }
  const credentials = (await credentialsForEmployees(owner.tenantId)).get(user.id) ?? null;
  res.json(presentEmployee({ ...user, name, isActive }, grants, jobRole, credentials));
});

router.post("/ai-employees/:id/act", async (req, res): Promise<void> => {
  const owner = await requireOwner(req, res);
  if (!owner) return;
  const id = Number(req.params.id);
  const user = await loadEmployee(owner.tenantId, id);
  if (!user || !user.isActive) { res.status(404).json({ error: "AI employee not found" }); return; }
  const area = typeof req.body?.area === "string" ? req.body.area : "";
  const mode = typeof req.body?.mode === "string" ? req.body.mode : "";
  if (!AI_AREAS.some((item) => item.id === area) || (mode !== "view" && mode !== "edit")) {
    res.status(400).json({ error: "Choose an area and view or edit" });
    return;
  }
  const grants = await grantsFor(owner.tenantId, user.id);
  if (!aiEmployeeMay(grants, area, mode)) {
    logger.info({ tenantId: owner.tenantId, employeeId: user.id, area, mode, status: "denied" }, "ai employee act");
    res.status(403).json({ error: "This AI employee cannot use that area" });
    return;
  }
  const providerId = typeof req.body?.provider === "string" ? req.body.provider : "";
  if (!isAiProviderId(providerId)) { res.status(400).json({ error: "Choose a connected AI provider" }); return; }
  const instruction = typeof req.body?.instruction === "string" ? req.body.instruction.trim() : "";
  if (!instruction || instruction.length > 2000) { res.status(400).json({ error: "Instruction is required" }); return; }
  if (wallBlocks(instruction)) { res.status(wallRefusal().status).json({ error: wallRefusal().error }); return; }
  const isolated = connectedAiRefusal({ tenantId: owner.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  const connected = await providerKey(owner.tenantId, providerId);
  if (!connected) {
    res.status(403).json({ error: "Connect an AI provider before this employee can call out" });
    return;
  }
  const recordId = req.body?.recordId === undefined || req.body?.recordId === null ? undefined : Number(req.body.recordId);
  const change = req.body?.change && typeof req.body.change === "object" && !Array.isArray(req.body.change)
    ? req.body.change as Record<string, unknown>
    : undefined;
  const prepared = await prepareAiWork({
    tenantId: owner.tenantId,
    employeeId: user.id,
    area: area as AiAreaId,
    mode,
    recordId,
    change,
    draftOnly: mode === "edit" && aiEmployeeDraftOnly(grants, area),
    grants,
  });
  if (!prepared.ok) { res.status(prepared.status).json({ error: prepared.error }); return; }
  if (!contextIsSafe(prepared.data, [connected])) { res.status(500).json({ error: "Work context was blocked" }); return; }
  const called = await callAiProvider({
    provider: providerId,
    apiKey: connected,
    baseUrl: providerId === "custom" ? (await providerBaseUrl(owner.tenantId)) : null,
    instruction,
    context: prepared.data,
  });
  if (!called.ok) { res.status(502).json({ error: called.error }); return; }
  let record: Record<string, unknown>;
  try {
    record = prepared.commit ? await prepared.commit() : prepared.data;
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    if (status >= 500) throw error;
    res.status(status).json({ error: (error as Error).message });
    return;
  }
  logger.info({ tenantId: owner.tenantId, employeeId: user.id, area, mode, provider: providerId, status: "allowed" }, "ai employee act");
  res.json({ employeeId: user.id, area, mode, provider: providerId, reply: scrubAiText(called.reply, [connected]), record });
});

async function connectedChatProvider(
  tenantId: number,
  requested: AiProviderId | null,
): Promise<{ provider: AiProviderId; apiKey: string } | null> {
  if (requested) {
    const apiKey = await providerKey(tenantId, requested);
    return apiKey ? { provider: requested, apiKey } : null;
  }
  for (const provider of AI_PROVIDER_CATALOG.map((item) => item.id)) {
    const apiKey = await providerKey(tenantId, provider);
    if (apiKey) return { provider, apiKey };
  }
  return null;
}

async function providerKey(tenantId: number, provider: AiProviderId): Promise<string | null> {
  const [row] = await db.select({
    enabled: aiProviderConnectionsTable.enabled,
    apiKeyEncrypted: aiProviderConnectionsTable.apiKeyEncrypted,
  }).from(aiProviderConnectionsTable).where(and(
    eq(aiProviderConnectionsTable.tenantId, tenantId),
    eq(aiProviderConnectionsTable.provider, provider),
  )).limit(1);
  if (!row?.enabled) return null;
  return openProviderKey(row.apiKeyEncrypted);
}

async function providerBaseUrl(tenantId: number): Promise<string | null> {
  const [row] = await db.select({ baseUrl: aiProviderConnectionsTable.baseUrl }).from(aiProviderConnectionsTable).where(and(
    eq(aiProviderConnectionsTable.tenantId, tenantId),
    eq(aiProviderConnectionsTable.provider, "custom"),
    eq(aiProviderConnectionsTable.enabled, true),
  )).limit(1);
  return row?.baseUrl ?? null;
}

async function listConnections(tenantId: number) {
  const rows = await db.select({
    provider: aiProviderConnectionsTable.provider,
    label: aiProviderConnectionsTable.label,
    enabled: aiProviderConnectionsTable.enabled,
    apiKeyHint: aiProviderConnectionsTable.apiKeyHint,
    baseUrl: aiProviderConnectionsTable.baseUrl,
  }).from(aiProviderConnectionsTable).where(eq(aiProviderConnectionsTable.tenantId, tenantId));
  return rows.flatMap((row) => {
    const pub = publicProvider(row);
    return pub ? [pub] : [];
  });
}

router.get("/ai-providers", async (req, res): Promise<void> => {
  const owner = await requireOwner(req, res);
  if (!owner) return;
  res.json({ available: AI_PROVIDER_CATALOG, connections: await listConnections(owner.tenantId) });
});

router.put("/ai-providers/:provider", async (req, res): Promise<void> => {
  const owner = await requireOwner(req, res);
  if (!owner) return;
  const provider = req.params.provider;
  if (!isAiProviderId(provider)) { res.status(404).json({ error: "Unknown AI provider" }); return; }
  const [existing] = await db.select().from(aiProviderConnectionsTable).where(and(
    eq(aiProviderConnectionsTable.tenantId, owner.tenantId),
    eq(aiProviderConnectionsTable.provider, provider),
  )).limit(1);
  const incomingKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
  const keepKey = !incomingKey || incomingKey.startsWith("••••");
  if (keepKey && !existing) { res.status(400).json({ error: "Enter the provider key" }); return; }
  if (!keepKey && (incomingKey.length < 8 || incomingKey.length > 400 || /[\r\n]/.test(incomingKey))) {
    res.status(400).json({ error: "Enter the provider key" });
    return;
  }
  let baseUrl: string | null = existing?.baseUrl ?? null;
  if (provider === "custom") {
    const incomingUrl = typeof req.body?.baseUrl === "string" ? req.body.baseUrl : "";
    if (incomingUrl) {
      const valid = validCustomBaseUrl(incomingUrl);
      if (!valid) { res.status(400).json({ error: "The provider address must be an https URL" }); return; }
      baseUrl = valid;
    } else if (!baseUrl) {
      res.status(400).json({ error: "The provider address must be an https URL" });
      return;
    }
  } else {
    baseUrl = null;
  }
  const sealed = keepKey && existing
    ? { apiKeyEncrypted: existing.apiKeyEncrypted, apiKeyHint: existing.apiKeyHint }
    : sealProviderKey(incomingKey);
  const label = typeof req.body?.label === "string" ? req.body.label.trim().slice(0, 80) : (existing?.label ?? "");
  const enabled = typeof req.body?.enabled === "boolean" ? req.body.enabled : (existing?.enabled ?? true);
  const [saved] = existing
    ? await db.update(aiProviderConnectionsTable).set({
      label, enabled, baseUrl, apiKeyEncrypted: sealed.apiKeyEncrypted, apiKeyHint: sealed.apiKeyHint,
    }).where(and(eq(aiProviderConnectionsTable.id, existing.id), eq(aiProviderConnectionsTable.tenantId, owner.tenantId))).returning()
    : await db.insert(aiProviderConnectionsTable).values({
      tenantId: owner.tenantId,
      provider,
      label,
      enabled,
      baseUrl,
      apiKeyEncrypted: sealed.apiKeyEncrypted,
      apiKeyHint: sealed.apiKeyHint,
      createdByUserId: owner.userId,
    }).returning();
  const pub = publicProvider(saved);
  res.json(pub);
});

router.delete("/ai-providers/:provider", async (req, res): Promise<void> => {
  const owner = await requireOwner(req, res);
  if (!owner) return;
  const provider = req.params.provider;
  if (!isAiProviderId(provider)) { res.status(404).json({ error: "Unknown AI provider" }); return; }
  await db.delete(aiProviderConnectionsTable).where(and(
    eq(aiProviderConnectionsTable.tenantId, owner.tenantId),
    eq(aiProviderConnectionsTable.provider, provider),
  ));
  res.status(204).end();
});

export default router;
