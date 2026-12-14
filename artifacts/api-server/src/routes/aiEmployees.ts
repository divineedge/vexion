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
import { AI_EMPLOYEE_ROLE, isOwnerRole } from "../lib/roles";
import { SoftwareCapacityError, withSoftwareCapacity } from "../lib/experienceCore";
import {
  AI_AREAS,
  aiEmployeeMay,
  applyAreaLevels,
  areasSnapshot,
  readGrantMap,
  type AiAreaId,
} from "../lib/aiEmployeeAccess";
import { prepareAiWork } from "../lib/aiEmployeeWork";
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

function presentEmployee(user: { id: number; name: string; email: string; isActive: boolean }, grants: Record<string, boolean>) {
  return { id: user.id, name: user.name, email: user.email, isActive: user.isActive, role: AI_EMPLOYEE_ROLE, areas: areasSnapshot(grants) };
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
    userId: aiEmployeeGrantsTable.userId, grants: aiEmployeeGrantsTable.grants,
  }).from(aiEmployeeGrantsTable).where(eq(aiEmployeeGrantsTable.tenantId, owner.tenantId));
  const byUser = new Map(grantRows.map((row) => [row.userId, readGrantMap(row.grants)]));
  const connections = await listConnections(owner.tenantId);
  res.json({
    areas: AI_AREAS.map((area) => ({ id: area.id, label: area.label, description: area.description, canEdit: area.edit.length > 0 })),
    employees: users.map((user) => presentEmployee(user, byUser.get(user.id) ?? {})),
    providers: { available: AI_PROVIDER_CATALOG, connections },
  });
});

router.post("/ai-employees", async (req, res): Promise<void> => {
  const owner = await requireOwner(req, res);
  if (!owner) return;
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!name || name.length > 100) { res.status(400).json({ error: "Name is required" }); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) { res.status(400).json({ error: "A valid email is required" }); return; }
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
        INSERT INTO ai_employee_grants (user_id, tenant_id, grants)
        VALUES (${created.id}, ${owner.tenantId}, '{}'::jsonb)
      `);
      return created;
    });
    res.status(201).json(presentEmployee(user, {}));
  } catch (error) {
    if (error instanceof SoftwareCapacityError) throw error;
    if (uniqueViolation(error)) { res.status(409).json({ error: "That email is already used" }); return; }
    throw error;
  }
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
  let isActive = user.isActive;
  if (typeof req.body?.isActive === "boolean" && req.body.isActive !== user.isActive) {
    isActive = req.body.isActive;
    await db.update(usersTable).set({ isActive }).where(and(eq(usersTable.id, user.id), eq(usersTable.tenantId, owner.tenantId)));
  }
  res.json(presentEmployee({ ...user, isActive }, grants));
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
  });
  if (!prepared.ok) { res.status(prepared.status).json({ error: prepared.error }); return; }
  const called = await callAiProvider({
    provider: providerId,
    apiKey: connected,
    baseUrl: providerId === "custom" ? (await providerBaseUrl(owner.tenantId)) : null,
    instruction,
    context: prepared.data,
  });
  if (!called.ok) { res.status(502).json({ error: called.error }); return; }
  const record = prepared.commit ? await prepared.commit() : prepared.data;
  logger.info({ tenantId: owner.tenantId, employeeId: user.id, area, mode, provider: providerId, status: "allowed" }, "ai employee act");
  res.json({ employeeId: user.id, area, mode, provider: providerId, reply: called.reply, record });
});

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
