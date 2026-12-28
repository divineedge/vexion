import { and, eq, inArray } from "drizzle-orm";
import { db, formEvidenceTable, jobFormsTable, mediaAttachmentsTable } from "@workspace/db";

export type CompletionPhoto = {
  id: number;
  source: "media" | "form";
  mimeType: string;
  caption: string | null;
  createdAt: string;
};

export async function listJobCompletionPhotos(tenantId: number, jobId: number): Promise<CompletionPhoto[]> {
  const media = await db.select({
    id: mediaAttachmentsTable.id,
    mimeType: mediaAttachmentsTable.mimeType,
    caption: mediaAttachmentsTable.caption,
    createdAt: mediaAttachmentsTable.createdAt,
  }).from(mediaAttachmentsTable).where(and(
    eq(mediaAttachmentsTable.tenantId, tenantId),
    eq(mediaAttachmentsTable.entityType, "job"),
    eq(mediaAttachmentsTable.entityId, jobId),
  ));

  const forms = await db.select({ id: jobFormsTable.id }).from(jobFormsTable).where(and(
    eq(jobFormsTable.tenantId, tenantId),
    eq(jobFormsTable.jobId, jobId),
  ));
  const formIds = forms.map((row) => row.id);
  const evidence = formIds.length === 0 ? [] : await db.select({
    id: formEvidenceTable.id,
    mimeType: formEvidenceTable.mimeType,
    label: formEvidenceTable.label,
    createdAt: formEvidenceTable.createdAt,
    kind: formEvidenceTable.kind,
  }).from(formEvidenceTable).where(and(
    eq(formEvidenceTable.tenantId, tenantId),
    eq(formEvidenceTable.scope, "job"),
    inArray(formEvidenceTable.scopeId, formIds),
  ));

  const photos: CompletionPhoto[] = [
    ...media.filter((row) => row.mimeType.startsWith("image/")).map((row) => ({
      id: row.id,
      source: "media" as const,
      mimeType: row.mimeType,
      caption: row.caption,
      createdAt: row.createdAt.toISOString(),
    })),
    ...evidence.filter((row) => row.kind === "photo" && row.mimeType.startsWith("image/")).map((row) => ({
      id: row.id,
      source: "form" as const,
      mimeType: row.mimeType,
      caption: row.label,
      createdAt: row.createdAt.toISOString(),
    })),
  ];
  photos.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  return photos;
}

export async function listVisitCompletionPhotos(tenantId: number, visitId: number): Promise<CompletionPhoto[]> {
  const media = await db.select({
    id: mediaAttachmentsTable.id,
    mimeType: mediaAttachmentsTable.mimeType,
    caption: mediaAttachmentsTable.caption,
    createdAt: mediaAttachmentsTable.createdAt,
  }).from(mediaAttachmentsTable).where(and(
    eq(mediaAttachmentsTable.tenantId, tenantId),
    eq(mediaAttachmentsTable.entityType, "visit"),
    eq(mediaAttachmentsTable.entityId, visitId),
  ));
  return media.filter((row) => row.mimeType.startsWith("image/")).map((row) => ({
    id: row.id,
    source: "media" as const,
    mimeType: row.mimeType,
    caption: row.caption,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function jobMediaFile(tenantId: number, jobId: number, mediaId: number): Promise<{ fileKey: string; mimeType: string; name: string } | null> {
  const [row] = await db.select().from(mediaAttachmentsTable).where(and(
    eq(mediaAttachmentsTable.id, mediaId),
    eq(mediaAttachmentsTable.tenantId, tenantId),
    eq(mediaAttachmentsTable.entityType, "job"),
    eq(mediaAttachmentsTable.entityId, jobId),
  )).limit(1);
  if (!row || !row.mimeType.startsWith("image/")) return null;
  return { fileKey: row.fileKey, mimeType: row.mimeType, name: row.caption || `job-${jobId}-photo-${row.id}` };
}

export async function visitMediaFile(tenantId: number, visitId: number, mediaId: number): Promise<{ fileKey: string; mimeType: string; name: string } | null> {
  const [row] = await db.select().from(mediaAttachmentsTable).where(and(
    eq(mediaAttachmentsTable.id, mediaId),
    eq(mediaAttachmentsTable.tenantId, tenantId),
    eq(mediaAttachmentsTable.entityType, "visit"),
    eq(mediaAttachmentsTable.entityId, visitId),
  )).limit(1);
  if (!row || !row.mimeType.startsWith("image/")) return null;
  return { fileKey: row.fileKey, mimeType: row.mimeType, name: row.caption || `visit-${visitId}-photo-${row.id}` };
}

export async function jobFormPhotoFile(tenantId: number, jobId: number, evidenceId: number): Promise<{ objectPath: string; mimeType: string; name: string } | null> {
  const forms = await db.select({ id: jobFormsTable.id }).from(jobFormsTable).where(and(
    eq(jobFormsTable.tenantId, tenantId),
    eq(jobFormsTable.jobId, jobId),
  ));
  const formIds = forms.map((row) => row.id);
  if (formIds.length === 0) return null;
  const [row] = await db.select().from(formEvidenceTable).where(and(
    eq(formEvidenceTable.id, evidenceId),
    eq(formEvidenceTable.tenantId, tenantId),
    eq(formEvidenceTable.scope, "job"),
    inArray(formEvidenceTable.scopeId, formIds),
  )).limit(1);
  if (!row || row.kind !== "photo" || !row.objectPath) return null;
  return { objectPath: row.objectPath, mimeType: row.mimeType, name: row.fileName };
}
