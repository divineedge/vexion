import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { db, ensureAiEmployeeAccessSchema, externalAccessAuditTable, externalConnectionRateLimitsTable, externalConnectionsTable, externalOAuthClientsTable, usersTable } from "@workspace/db";
import { decryptSecretConfig, encryptSecretConfig } from "../lib/secretsCrypto";
import { isAdminRole, isOwnerRole } from "../lib/roles";
import { requireVerifiedStaff, verifiedStaffIdentity } from "../lib/verifiedStaff";
import {
  appendExternalAudit, externalAccessCatalog, makeExternalToken, serializeConnection, validateConnectionInput,
} from "../lib/externalAccess";
import { revokeAiEmployeeCredentials } from "../lib/aiEmployeeCredentials";
import type { ExternalAreaAccess } from "../lib/externalAreaAccess";

const router: IRouter = Router();

async function requireOwner(req: Request, res: Response): Promise<{ tenantId: number; userId: number } | null> {
  const identity = verifiedStaffIdentity(res);
  if (!await isOwnerRole(identity.tenantId, identity.userId)) {
    res.status(403).json({ error: "Company owner role required" });
    return null;
  }
  return identity;
}
async function requireAdmin(req: Request, res: Response): Promise<{ tenantId: number; userId: number } | null> {
  const identity = verifiedStaffIdentity(res);
  if (!await isAdminRole(identity.tenantId, identity.userId)) {
    res.status(403).json({ error: "Only the owner or office admin can manage AI employee codes" });
    return null;
  }
  return identity;
}
function requestId(req: Request): string | undefined {
  return typeof req.id === "string" ? req.id : undefined;
}
async function auditStaffConnection(row: typeof externalConnectionsTable.$inferSelect, action: string, req: Request): Promise<void> {
  await appendExternalAudit({ id: row.id, tenantId: row.tenantId, name: row.name }, action, "management", "allowed", requestId(req));
}

router.use((req, res, next) => { void requireVerifiedStaff(req, res, next); });

router.get("/external-access/catalog", async (req, res): Promise<void> => {
  if (!await requireOwner(req, res)) return;
  res.json(externalAccessCatalog);
});

router.get("/external-access/connections", async (req, res): Promise<void> => {
  const identity = await requireAdmin(req, res); if (!identity) return;
  await ensureAiEmployeeAccessSchema();
  const owner = await isOwnerRole(identity.tenantId, identity.userId);
  const rows = await db.select({
    connection: externalConnectionsTable,
    employeeName: usersTable.name,
  }).from(externalConnectionsTable)
    .leftJoin(usersTable, and(
      eq(usersTable.id, externalConnectionsTable.employeeId),
      eq(usersTable.tenantId, externalConnectionsTable.tenantId),
    ))
    .where(and(
      eq(externalConnectionsTable.tenantId, identity.tenantId),
      owner ? undefined : isNotNull(externalConnectionsTable.employeeId),
    ))
    .orderBy(desc(externalConnectionsTable.createdAt));
  res.json(rows.map((row) => serializeConnection(row.connection, {
    employeeName: row.connection.employeeId ? (row.employeeName?.trim() || "AI employee") : null,
  })));
});

router.post("/external-access/connections", async (req, res): Promise<void> => {
  const identity = await requireOwner(req, res); if (!identity) return;
  await ensureAiEmployeeAccessSchema();
  const parsed = validateConnectionInput(req.body);
  if (!parsed.ok) { res.status(400).json({ error: parsed.error }); return; }
  const generated = makeExternalToken();
  const [connection] = await db.insert(externalConnectionsTable).values({
    tenantId: identity.tenantId, createdByUserId: identity.userId, name: parsed.data.name as string,
    description: parsed.data.description as string, mode: parsed.data.mode as string, provider: parsed.data.provider as string,
    scopes: parsed.data.scopes as string[], allowWrites: parsed.data.allowWrites as boolean,
    areaAccess: parsed.data.areaAccess as ExternalAreaAccess,
    expiresAt: parsed.data.expiresAt as Date, tokenHash: generated.tokenHash, tokenPrefix: generated.tokenPrefix,
  }).returning();
  await auditStaffConnection(connection, "connection.created", req);
  res.status(201).json({ connection: serializeConnection(connection), token: generated.token });
});

router.patch("/external-access/connections/:id", async (req, res): Promise<void> => {
  const identity = await requireOwner(req, res); if (!identity) return;
  await ensureAiEmployeeAccessSchema();
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const [existing] = await db.select().from(externalConnectionsTable).where(and(eq(externalConnectionsTable.id, id), eq(externalConnectionsTable.tenantId, identity.tenantId))).limit(1);
  if (!existing) { res.status(404).json({ error: "Connection not found" }); return; }
  if (existing.employeeId) { res.status(409).json({ error: "Change an AI employee's codes from that employee's setup" }); return; }
  if (existing.revokedAt) { res.status(409).json({ error: "Revoked connections cannot be updated" }); return; }
  const raw = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
  const [oauthClient] = await db.select({ id: externalOAuthClientsTable.id }).from(externalOAuthClientsTable).where(eq(externalOAuthClientsTable.connectionId, existing.id)).limit(1);
  if (oauthClient && ("mode" in raw || "provider" in raw)) {
    res.status(409).json({ error: "OAuth MCP connections are bound to the MCP protected resource and cannot change protocol mode" });
    return;
  }
  const merged = {
    name: raw.name ?? existing.name, description: raw.description ?? existing.description,
    mode: raw.mode ?? existing.mode, provider: raw.provider ?? existing.provider, scopes: raw.scopes ?? existing.scopes,
    allowWrites: raw.allowWrites ?? existing.allowWrites, expiresAt: raw.expiresAt ?? existing.expiresAt.toISOString(),
    ...("areaAccess" in raw || existing.areaAccess != null ? { areaAccess: "areaAccess" in raw ? raw.areaAccess : existing.areaAccess } : {}),
    // Pause/name/description/expiry changes do not broaden access. Area, scope,
    // or write changes must carry a fresh explicit acknowledgment.
    riskAcknowledged: "areaAccess" in raw || "scopes" in raw || "allowWrites" in raw ? raw.riskAcknowledged : true,
  };
  const parsed = validateConnectionInput(merged);
  if (!parsed.ok) { res.status(400).json({ error: parsed.error }); return; }
  const update: Partial<typeof externalConnectionsTable.$inferInsert> = {
    name: parsed.data.name as string, description: parsed.data.description as string, mode: parsed.data.mode as string,
    provider: parsed.data.provider as string, scopes: parsed.data.scopes as string[], allowWrites: parsed.data.allowWrites as boolean,
    areaAccess: parsed.data.areaAccess as ExternalAreaAccess,
    expiresAt: parsed.data.expiresAt as Date,
  };
  if ("enabled" in raw) {
    if (typeof raw.enabled !== "boolean") { res.status(400).json({ error: "enabled must be boolean" }); return; }
    update.enabled = raw.enabled;
  }
  const [connection] = await db.update(externalConnectionsTable).set(update).where(eq(externalConnectionsTable.id, existing.id)).returning();
  await auditStaffConnection(connection, "connection.updated", req);
  res.json(serializeConnection(connection));
});

router.post("/external-access/connections/:id/rotate", async (req, res): Promise<void> => {
  const identity = await requireOwner(req, res); if (!identity) return;
  await ensureAiEmployeeAccessSchema();
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const [existing] = await db.select().from(externalConnectionsTable).where(and(eq(externalConnectionsTable.id, id), eq(externalConnectionsTable.tenantId, identity.tenantId))).limit(1);
  if (!existing) { res.status(404).json({ error: "Connection not found" }); return; }
  if (existing.employeeId) { res.status(409).json({ error: "Change an AI employee's codes from that employee's setup" }); return; }
  if (existing.revokedAt) { res.status(409).json({ error: "Revoked connections cannot be rotated" }); return; }
  const [oauthClient] = await db.select({ id: externalOAuthClientsTable.id }).from(externalOAuthClientsTable).where(eq(externalOAuthClientsTable.connectionId, existing.id)).limit(1);
  if (oauthClient) { res.status(409).json({ error: "OAuth MCP connections do not have a reusable bearer token; authorize the registered client instead" }); return; }
  const generated = makeExternalToken();
  const [connection] = await db.update(externalConnectionsTable).set({ tokenHash: generated.tokenHash, tokenPrefix: generated.tokenPrefix }).where(eq(externalConnectionsTable.id, existing.id)).returning();
  await auditStaffConnection(connection, "connection.rotated", req);
  res.json({ connection: serializeConnection(connection), token: generated.token });
});

router.post("/external-access/connections/:id/revoke", async (req, res): Promise<void> => {
  const identity = await requireAdmin(req, res); if (!identity) return;
  await ensureAiEmployeeAccessSchema();
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const [existing] = await db.select().from(externalConnectionsTable)
    .where(and(eq(externalConnectionsTable.id, id), eq(externalConnectionsTable.tenantId, identity.tenantId))).limit(1);
  if (!existing) { res.status(404).json({ error: "Active connection not found" }); return; }
  if (existing.employeeId) {
    if (!await revokeAiEmployeeCredentials(identity.tenantId, existing.employeeId)) {
      res.status(404).json({ error: "Active connection not found" });
      return;
    }
    const [connection] = await db.select().from(externalConnectionsTable).where(eq(externalConnectionsTable.id, existing.id)).limit(1);
    const [employee] = await db.select({ name: usersTable.name }).from(usersTable).where(and(
      eq(usersTable.id, existing.employeeId), eq(usersTable.tenantId, identity.tenantId),
    )).limit(1);
    await db.delete(externalConnectionRateLimitsTable).where(eq(externalConnectionRateLimitsTable.connectionId, existing.id));
    if (connection) await auditStaffConnection(connection, "connection.revoked", req);
    res.json(serializeConnection(connection ?? existing, { employeeName: employee?.name.trim() || "AI employee" }));
    return;
  }
  if (!await isOwnerRole(identity.tenantId, identity.userId)) {
    res.status(403).json({ error: "Company owner role required" });
    return;
  }
  const [connection] = await db.update(externalConnectionsTable).set({ revokedAt: new Date(), enabled: false })
    .where(and(eq(externalConnectionsTable.id, id), eq(externalConnectionsTable.tenantId, identity.tenantId), isNull(externalConnectionsTable.revokedAt), isNull(externalConnectionsTable.employeeId))).returning();
  if (!connection) { res.status(404).json({ error: "Active connection not found" }); return; }
  // Minute buckets are disposable rate-limit state; removing them at revoke
  // prevents abandoned connections from retaining bucket rows.
  await db.delete(externalConnectionRateLimitsTable).where(eq(externalConnectionRateLimitsTable.connectionId, connection.id));
  await auditStaffConnection(connection, "connection.revoked", req);
  res.json(serializeConnection(connection));
});

router.put("/external-access/connections/:id/webhook-secret", async (req, res): Promise<void> => {
  const identity = await requireOwner(req, res); if (!identity) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const secret = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>).secret : undefined;
  if (typeof secret !== "string" || secret.length < 8 || secret.length > 4096) { res.status(400).json({ error: "secret must be 8-4096 characters" }); return; }
  const [existing] = await db.select().from(externalConnectionsTable).where(and(eq(externalConnectionsTable.id, id), eq(externalConnectionsTable.tenantId, identity.tenantId))).limit(1);
  if (!existing) { res.status(404).json({ error: "Connection not found" }); return; }
  if (existing.provider !== "quo" || existing.mode !== "webhook") { res.status(409).json({ error: "Webhook secrets are only supported for Quo webhook connections" }); return; }
  const [connection] = await db.update(externalConnectionsTable).set({ webhookSecretEncrypted: encryptSecretConfig({ signingSecret: secret }) }).where(eq(externalConnectionsTable.id, existing.id)).returning();
  await auditStaffConnection(connection, "connection.webhook_secret_set", req);
  res.json(serializeConnection(connection));
});

router.get("/external-access/audit", async (req, res): Promise<void> => {
  const identity = await requireOwner(req, res); if (!identity) return;
  const rawLimit = typeof req.query.limit === "string" ? Number(req.query.limit) : 50;
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) { res.status(400).json({ error: "limit must be 1-100" }); return; }
  const connectionId = typeof req.query.connectionId === "string" ? req.query.connectionId : undefined;
  const rows = await db.select().from(externalAccessAuditTable).where(and(
    eq(externalAccessAuditTable.tenantId, identity.tenantId),
    connectionId ? eq(externalAccessAuditTable.connectionId, connectionId) : undefined,
  )).orderBy(desc(externalAccessAuditTable.createdAt)).limit(rawLimit);
  res.json(rows.map((row) => ({
    id: row.id, connectionId: row.connectionId, connectionName: row.connectionName, action: row.action,
    transport: row.transport, status: row.status, requestId: row.requestId ?? null, createdAt: row.createdAt.toISOString(),
  })));
});

export default router;