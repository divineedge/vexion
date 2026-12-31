import { and, desc, eq, isNull } from "drizzle-orm";
import { db, staffNotesTable } from "@workspace/db";
import { AI_AREAS, aiEmployeeMay, reportAmountsOn, type AiAreaId } from "./aiEmployeeAccess";
import { listEmployeeDrafts } from "./aiEmployeeDrafts";
import { prepareAiWork } from "./aiEmployeeWork";
import { staffVisibleRecord } from "./staffVisibleRecord";

/** Read-only answers about the areas this employee can view. Same records as the work API. */
export async function chatContext(input: {
  tenantId: number;
  grants: Record<string, boolean>;
  employeeId?: number;
}): Promise<Record<string, unknown>> {
  const context: Record<string, unknown> = {};
  const dollars = reportAmountsOn(input.grants);
  const employeeId = input.employeeId ?? 0;
  for (const area of AI_AREAS) {
    if (!aiEmployeeMay(input.grants, area.id, "view")) continue;
    const listed = await prepareAiWork({
      tenantId: input.tenantId,
      employeeId,
      area: area.id as AiAreaId,
      mode: "view",
      grants: input.grants,
    });
    if (listed.ok) context[area.id] = listed.data;
  }
  if (aiEmployeeMay(input.grants, "jobs", "view")) {
    const notes = await db.select().from(staffNotesTable).where(and(
      eq(staffNotesTable.tenantId, input.tenantId),
      isNull(staffNotesTable.deletedAt),
    )).orderBy(desc(staffNotesTable.createdAt));
    context.notes = notes.map((row) => staffVisibleRecord(row as unknown as Record<string, unknown>, dollars));
  }
  if (input.employeeId) {
    const drafts = await listEmployeeDrafts(input.tenantId, input.employeeId);
    context.drafts = drafts.map((draft) => ({
      id: draft.id,
      kind: draft.kind,
      status: draft.status,
      createdAt: draft.createdAt,
      liveId: draft.liveId,
    }));
  }
  if (Object.keys(context).length === 0) {
    context.note = "This AI employee cannot view any granted area yet.";
  }
  return context;
}
