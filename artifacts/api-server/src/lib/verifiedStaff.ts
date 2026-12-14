import type { NextFunction, Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { resolveStaffSession } from "../routes/auth";
import { AI_EMPLOYEE_ROLE } from "./roles";

export type VerifiedStaffIdentity = { tenantId: number; userId: number };

/** Resolves a session only when it belongs to an active staff user in that tenant. */
export async function resolveVerifiedStaffIdentity(req: Request): Promise<VerifiedStaffIdentity | null> {
  const session = await resolveStaffSession(req);
  if (!session) return null;
  const [user] = await db.select({ id: usersTable.id, role: usersTable.role }).from(usersTable).where(and(
    eq(usersTable.id, session.userId), eq(usersTable.tenantId, session.tenantId), eq(usersTable.isActive, true),
  )).limit(1);
  if (!user || user.role === AI_EMPLOYEE_ROLE) return null;
  return session;
}

/** Establishes trusted staff identity. Never use caller identity headers after this middleware. */
export async function requireVerifiedStaff(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (req.headers["x-portal-token"]) { res.status(403).json({ error: "This endpoint is not available to portal users" }); return; }
  const presented = await resolveStaffSession(req);
  if (presented) {
    const [account] = await db.select({ role: usersTable.role }).from(usersTable).where(and(
      eq(usersTable.id, presented.userId), eq(usersTable.tenantId, presented.tenantId), eq(usersTable.isActive, true),
    )).limit(1);
    if (account?.role === AI_EMPLOYEE_ROLE) {
      res.status(403).json({ error: "AI employees do not use staff access." });
      return;
    }
  }
  const session = await resolveVerifiedStaffIdentity(req);
  if (!session) { res.status(401).json({ error: "Valid staff session required" }); return; }
  res.locals.staffTenantId = session.tenantId;
  res.locals.staffUserId = session.userId;
  const authenticated = req as Request & {
    user?: { id: number; business_id: number };
    verifiedTenantId?: number;
    verifiedUserId?: number;
  };
  authenticated.user = { id: session.userId, business_id: session.tenantId };
  authenticated.verifiedTenantId = session.tenantId;
  authenticated.verifiedUserId = session.userId;
  next();
}

export function verifiedStaffIdentity(res: Response): { tenantId: number; userId: number } {
  return { tenantId: res.locals.staffTenantId as number, userId: res.locals.staffUserId as number };
}