import { and, desc, eq } from "drizzle-orm";
import { aiEmployeeDraftsTable, db } from "@workspace/db";
import { draftAlertTitle } from "./operationsDashboard";
import { logger } from "./logger";

export type PendingDraftRow = {
  id: number;
  kind: string;
  payload: Record<string, unknown>;
  createdAt: Date;
};

export type GroupedDraftAlert = {
  kind: "ai_draft";
  source: "ai_draft";
  sourceId: number;
  title: string;
  detail: string;
  href: string;
  createdAt: string;
  handleHint: string;
  draftCount: number;
  draftKind: string;
};

function payloadOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** One banner alert for every pending draft. Many drafts stay grouped. */
export function groupPendingDraftAlerts(rows: PendingDraftRow[]): GroupedDraftAlert | null {
  if (!rows.length) return null;
  const newest = rows[0];
  const count = rows.length;
  const href = count === 1
    ? `/ai-employees?tab=drafts&draftId=${newest.id}`
    : "/ai-employees?tab=drafts";
  return {
    kind: "ai_draft",
    source: "ai_draft",
    sourceId: newest.id,
    title: count === 1
      ? draftAlertTitle(newest.kind, newest.payload)
      : `${count} AI employee drafts waiting for review`,
    detail: count === 1
      ? "Waiting for Approve and Convert. This record is not live yet."
      : `${draftAlertTitle(newest.kind, newest.payload)}. ${count} drafts are waiting. This record is not live yet.`,
    href,
    createdAt: newest.createdAt.toISOString(),
    handleHint: count === 1
      ? (newest.kind === "property_measurement"
        ? "Review the measurements on the map, edit them if needed, then approve. Approve applies the current draft. Rejecting leaves the property unchanged."
        : "Review the draft, approve it, or come back later. The alert stays until the draft is approved or rejected.")
      : "Review the drafts, approve the newest one, or come back later. The alert stays until every pending draft is approved or rejected.",
    draftCount: count,
    draftKind: newest.kind,
  };
}

export async function listPendingDraftRows(tenantId: number): Promise<PendingDraftRow[]> {
  const rows = await db.select({
    id: aiEmployeeDraftsTable.id,
    kind: aiEmployeeDraftsTable.kind,
    payload: aiEmployeeDraftsTable.payload,
    createdAt: aiEmployeeDraftsTable.createdAt,
  }).from(aiEmployeeDraftsTable).where(and(
    eq(aiEmployeeDraftsTable.tenantId, tenantId),
    eq(aiEmployeeDraftsTable.status, "pending"),
  )).orderBy(desc(aiEmployeeDraftsTable.createdAt));
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    payload: payloadOf(row.payload),
    createdAt: row.createdAt,
  }));
}

export async function groupedPendingDraftAlert(tenantId: number): Promise<GroupedDraftAlert | null> {
  return groupPendingDraftAlerts(await listPendingDraftRows(tenantId));
}

/** Phone push for a newly pending draft. One event per draft. */
export async function notifyPendingAiDraft(input: {
  tenantId: number;
  draftId: number;
  kind: string;
  payload: Record<string, unknown>;
}): Promise<void> {
  try {
    const { notifyStaffAlertPhones, officeAlertRecipientIds } = await import("./staffWebPush");
    const recipientUserIds = await officeAlertRecipientIds(input.tenantId);
    if (!recipientUserIds.length) return;
    const title = draftAlertTitle(input.kind, input.payload);
    void notifyStaffAlertPhones({
      tenantId: input.tenantId,
      recipientUserIds,
      eventKey: `ai-draft:${input.draftId}`,
      title,
      body: "Waiting for Approve and Convert. This record is not live yet.",
      url: `/ai-employees?tab=drafts&draftId=${input.draftId}`,
      data: { type: "ai_draft", draftId: input.draftId },
    });
  } catch (error) {
    logger.error({ err: error, draftId: input.draftId }, "AI draft alert push failed");
  }
}
