import { db, usersTable } from "@workspace/db";
import { eq, and, inArray } from "drizzle-orm";

/** Roles that can manage office/company-wide settings — mirrors `canManageOffice` in the frontend AuthContext. */
export const ADMIN_ROLES = new Set(["company_owner", "office_manager", "department_manager"]);

/** Managers and the owner can attach actual property photos. Crews and technicians cannot. */
export const PROPERTY_PHOTO_UPLOAD_ROLES = new Set([
  "company_owner",
  "office_manager",
  "department_manager",
  "crew_manager",
]);

/** A user in the business. Not an office admin, and not a staff login. */
export const AI_EMPLOYEE_ROLE = "ai_employee";

/** Existing staff roles an AI employee can be labeled with. The security role stays ai_employee. */
export const AI_EMPLOYEE_JOB_ROLES = ["office_manager", "department_manager", "crew_manager", "technician"] as const;
export type AiEmployeeJobRole = (typeof AI_EMPLOYEE_JOB_ROLES)[number];

export function isAiEmployeeJobRole(value: string): value is AiEmployeeJobRole {
  return (AI_EMPLOYEE_JOB_ROLES as readonly string[]).includes(value);
}

export async function getCallerRole(tenantId: number, userId: number): Promise<string> {
  const [u] = await db.select({ role: usersTable.role }).from(usersTable).where(and(eq(usersTable.id, userId), eq(usersTable.tenantId, tenantId)));
  return u?.role ?? "technician";
}

export async function isAdminRole(tenantId: number, userId: number): Promise<boolean> {
  const role = await getCallerRole(tenantId, userId);
  return ADMIN_ROLES.has(role);
}

export async function canUploadPropertyPhotos(tenantId: number, userId: number): Promise<boolean> {
  const role = await getCallerRole(tenantId, userId);
  return PROPERTY_PHOTO_UPLOAD_ROLES.has(role);
}

/** Strictly the company owner — used to gate destructive/simulation-only tooling (Dev/Test Panel). */
export async function isOwnerRole(tenantId: number, userId: number): Promise<boolean> {
  const role = await getCallerRole(tenantId, userId);
  return role === "company_owner";
}

/**
 * Returns the single admin/owner user for a tenant if exactly one exists, otherwise null.
 * Used to auto-assign tasks when there is no ambiguity about who should handle office work.
 */
export async function getSingleAdmin(tenantId: number): Promise<{ id: number; name: string } | null> {
  const admins = await db
    .select({ id: usersTable.id, name: usersTable.name })
    .from(usersTable)
    .where(and(
      eq(usersTable.tenantId, tenantId),
      eq(usersTable.isActive, true),
      inArray(usersTable.role, Array.from(ADMIN_ROLES)),
    ));
  return admins.length === 1 ? admins[0] : null;
}
