import crypto from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import {
  aiEmployeeAccessCodesTable,
  aiEmployeeGrantsTable,
  db,
  ensureAiEmployeeAccessSchema,
  externalConnectionsTable,
  usersTable,
} from "@workspace/db";
import type { Request } from "express";
import { AI_EMPLOYEE_ROLE } from "./roles";
import { areasSnapshot, publicAiAreas, readGrantMap, reportAmountsOn } from "./aiEmployeeAccess";
import { bulkWorkHelp } from "./aiDraftReview";
import { makeExternalToken } from "./externalAccess";
import { hasSoftwareFeature } from "./softwareFeatures";

const ACCESS_CODE_RE = /^aea_[A-Za-z0-9_-]{20,256}$/;
const API_CODE_RE = /^eac_[A-Za-z0-9_-]{20,256}$/;
const CONNECTION_TTL_MS = 365 * 24 * 60 * 60 * 1000;

export type AiEmployeeCredentialPublic = {
  apiCodePrefix: string;
  accessCodePrefix: string;
  active: boolean;
};

export type AiEmployeeIssuedCodes = AiEmployeeCredentialPublic & {
  apiCode: string;
  accessCode: string;
};

export type AiEmployeeApiContext = {
  tenantId: number;
  employeeId: number;
  connectionId: string;
  name: string;
  grants: Record<string, boolean>;
};

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hashesMatch(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function makeAccessCode(): { code: string; hash: string; prefix: string } {
  const code = `aea_${crypto.randomBytes(32).toString("base64url")}`;
  return { code, hash: sha256(code), prefix: `${code.slice(0, 12)}…` };
}

function connectionExpiry(): Date {
  return new Date(Date.now() + CONNECTION_TTL_MS);
}

export async function credentialsForEmployees(tenantId: number): Promise<Map<number, AiEmployeeCredentialPublic>> {
  await ensureAiEmployeeAccessSchema();
  const rows = await db.select({
    employeeId: aiEmployeeAccessCodesTable.employeeId,
    accessCodePrefix: aiEmployeeAccessCodesTable.accessCodePrefix,
    revokedAt: aiEmployeeAccessCodesTable.revokedAt,
    apiCodePrefix: externalConnectionsTable.tokenPrefix,
    connectionRevokedAt: externalConnectionsTable.revokedAt,
    enabled: externalConnectionsTable.enabled,
  }).from(aiEmployeeAccessCodesTable)
    .innerJoin(externalConnectionsTable, eq(externalConnectionsTable.id, aiEmployeeAccessCodesTable.connectionId))
    .where(eq(aiEmployeeAccessCodesTable.tenantId, tenantId));
  return new Map(rows.map((row) => [row.employeeId, {
    apiCodePrefix: row.apiCodePrefix,
    accessCodePrefix: row.accessCodePrefix,
    active: !row.revokedAt && !row.connectionRevokedAt && row.enabled,
  }]));
}

export async function issueAiEmployeeCredentials(input: {
  tenantId: number;
  employeeId: number;
  createdByUserId: number;
  employeeName: string;
}): Promise<AiEmployeeIssuedCodes> {
  await ensureAiEmployeeAccessSchema();
  const api = makeExternalToken();
  const access = makeAccessCode();
  const [existing] = await db.select().from(externalConnectionsTable).where(and(
    eq(externalConnectionsTable.tenantId, input.tenantId),
    eq(externalConnectionsTable.employeeId, input.employeeId),
  )).limit(1);

  const connection = existing
    ? (await db.update(externalConnectionsTable).set({
      tokenHash: api.tokenHash,
      tokenPrefix: api.tokenPrefix,
      revokedAt: null,
      enabled: true,
      expiresAt: connectionExpiry(),
      name: `${input.employeeName} API`,
    }).where(eq(externalConnectionsTable.id, existing.id)).returning())[0]
    : (await db.insert(externalConnectionsTable).values({
      tenantId: input.tenantId,
      createdByUserId: input.createdByUserId,
      employeeId: input.employeeId,
      name: `${input.employeeName} API`,
      description: "API credential for one AI employee",
      mode: "api",
      provider: "generic",
      scopes: [],
      allowWrites: false,
      areaAccess: {},
      expiresAt: connectionExpiry(),
      tokenHash: api.tokenHash,
      tokenPrefix: api.tokenPrefix,
    }).returning())[0];

  await db.insert(aiEmployeeAccessCodesTable).values({
    employeeId: input.employeeId,
    tenantId: input.tenantId,
    connectionId: connection.id,
    accessCodeHash: access.hash,
    accessCodePrefix: access.prefix,
    revokedAt: null,
  }).onConflictDoUpdate({
    target: aiEmployeeAccessCodesTable.employeeId,
    set: {
      tenantId: input.tenantId,
      connectionId: connection.id,
      accessCodeHash: access.hash,
      accessCodePrefix: access.prefix,
      revokedAt: null,
      updatedAt: new Date(),
    },
  });

  return {
    apiCode: api.token,
    accessCode: access.code,
    apiCodePrefix: api.tokenPrefix,
    accessCodePrefix: access.prefix,
    active: true,
  };
}

export async function rotateAiEmployeeCredentials(input: {
  tenantId: number;
  employeeId: number;
  target: "api" | "access" | "both";
}): Promise<AiEmployeeIssuedCodes | { error: string; status: number }> {
  await ensureAiEmployeeAccessSchema();
  const [row] = await db.select({
    access: aiEmployeeAccessCodesTable,
    connection: externalConnectionsTable,
  }).from(aiEmployeeAccessCodesTable)
    .innerJoin(externalConnectionsTable, eq(externalConnectionsTable.id, aiEmployeeAccessCodesTable.connectionId))
    .where(and(
      eq(aiEmployeeAccessCodesTable.employeeId, input.employeeId),
      eq(aiEmployeeAccessCodesTable.tenantId, input.tenantId),
    )).limit(1);
  if (!row) return { error: "Create this employee's codes first", status: 404 };
  if (row.access.revokedAt || row.connection.revokedAt) {
    return { error: "Revoked codes cannot be rotated. Create new codes instead.", status: 409 };
  }

  let apiCode: string | undefined;
  let accessCode: string | undefined;
  let apiCodePrefix = row.connection.tokenPrefix;
  let accessCodePrefix = row.access.accessCodePrefix;

  if (input.target === "api" || input.target === "both") {
    const api = makeExternalToken();
    apiCode = api.token;
    apiCodePrefix = api.tokenPrefix;
    await db.update(externalConnectionsTable).set({
      tokenHash: api.tokenHash,
      tokenPrefix: api.tokenPrefix,
      expiresAt: connectionExpiry(),
    }).where(eq(externalConnectionsTable.id, row.connection.id));
  }
  if (input.target === "access" || input.target === "both") {
    const access = makeAccessCode();
    accessCode = access.code;
    accessCodePrefix = access.prefix;
    await db.update(aiEmployeeAccessCodesTable).set({
      accessCodeHash: access.hash,
      accessCodePrefix: access.prefix,
      updatedAt: new Date(),
    }).where(eq(aiEmployeeAccessCodesTable.employeeId, input.employeeId));
  }

  return {
    apiCode: apiCode ?? "",
    accessCode: accessCode ?? "",
    apiCodePrefix,
    accessCodePrefix,
    active: true,
  };
}

export async function revokeAiEmployeeCredentials(tenantId: number, employeeId: number): Promise<boolean> {
  await ensureAiEmployeeAccessSchema();
  const [row] = await db.select({
    connectionId: aiEmployeeAccessCodesTable.connectionId,
  }).from(aiEmployeeAccessCodesTable).where(and(
    eq(aiEmployeeAccessCodesTable.employeeId, employeeId),
    eq(aiEmployeeAccessCodesTable.tenantId, tenantId),
    isNull(aiEmployeeAccessCodesTable.revokedAt),
  )).limit(1);
  if (!row) return false;
  const now = new Date();
  await db.update(aiEmployeeAccessCodesTable).set({ revokedAt: now, updatedAt: now })
    .where(eq(aiEmployeeAccessCodesTable.employeeId, employeeId));
  await db.update(externalConnectionsTable).set({ revokedAt: now, enabled: false })
    .where(eq(externalConnectionsTable.id, row.connectionId));
  return true;
}

function bearerFromRequest(req: Request): string | null {
  const header = req.header("authorization");
  if (!header) return null;
  const match = /^Bearer ([A-Za-z0-9_-]{20,256})$/.exec(header);
  return match?.[1] ?? null;
}

function accessCodeFromRequest(req: Request): string | null {
  const header = req.header("x-access-code") ?? req.header("x-ai-access-code");
  if (typeof header === "string" && ACCESS_CODE_RE.test(header)) return header;
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? (req.body as Record<string, unknown>).accessCode
    : undefined;
  return typeof body === "string" && ACCESS_CODE_RE.test(body) ? body : null;
}

export async function authorizeAiEmployeeApi(req: Request): Promise<
  { ok: true; context: AiEmployeeApiContext } | { ok: false; status: number; error: string }
> {
  await ensureAiEmployeeAccessSchema();
  const apiCode = bearerFromRequest(req);
  const accessCode = accessCodeFromRequest(req);
  if (!apiCode || !API_CODE_RE.test(apiCode) || !accessCode) {
    return { ok: false, status: 401, error: "AI employee API code and access code are required" };
  }

  const [row] = await db.select({
    connection: externalConnectionsTable,
    access: aiEmployeeAccessCodesTable,
    employee: usersTable,
  }).from(externalConnectionsTable)
    .innerJoin(aiEmployeeAccessCodesTable, eq(aiEmployeeAccessCodesTable.connectionId, externalConnectionsTable.id))
    .innerJoin(usersTable, and(
      eq(usersTable.id, externalConnectionsTable.employeeId),
      eq(usersTable.tenantId, externalConnectionsTable.tenantId),
    ))
    .where(eq(externalConnectionsTable.tokenHash, sha256(apiCode)))
    .limit(1);

  if (!row || !row.connection.employeeId) {
    return { ok: false, status: 401, error: "Invalid AI employee credential" };
  }
  if (!hashesMatch(row.access.accessCodeHash, sha256(accessCode))) {
    return { ok: false, status: 401, error: "Invalid AI employee credential" };
  }
  if (
    row.connection.revokedAt || !row.connection.enabled || row.connection.expiresAt <= new Date()
    || row.access.revokedAt || !row.employee.isActive || row.employee.role !== AI_EMPLOYEE_ROLE
  ) {
    return { ok: false, status: 403, error: "This AI employee credential is not active" };
  }
  if (!await hasSoftwareFeature(row.connection.tenantId, "api_access")) {
    return { ok: false, status: 403, error: "This external access method is not included in the business's software plan." };
  }

  const [grantRow] = await db.select({ grants: aiEmployeeGrantsTable.grants }).from(aiEmployeeGrantsTable).where(and(
    eq(aiEmployeeGrantsTable.userId, row.employee.id),
    eq(aiEmployeeGrantsTable.tenantId, row.connection.tenantId),
  )).limit(1);

  await db.update(externalConnectionsTable).set({ lastUsedAt: new Date() })
    .where(eq(externalConnectionsTable.id, row.connection.id));

  return {
    ok: true,
    context: {
      tenantId: row.connection.tenantId,
      employeeId: row.employee.id,
      connectionId: row.connection.id,
      name: row.employee.name.trim() || "AI employee",
      grants: readGrantMap(grantRow?.grants),
    },
  };
}

export function publicEmployeeApiIdentity(context: AiEmployeeApiContext) {
  return {
    employeeId: context.employeeId,
    name: context.name,
    role: AI_EMPLOYEE_ROLE,
    areas: areasSnapshot(context.grants),
    areaCatalog: publicAiAreas(),
    reportAmounts: reportAmountsOn(context.grants),
    work: {
      path: "/work",
      bulk: bulkWorkHelp(),
    },
  };
}

export function readRotateTarget(value: unknown): "api" | "access" | "both" | null {
  if (value === undefined || value === null || value === "both") return "both";
  if (value === "api" || value === "access") return value;
  return null;
}
