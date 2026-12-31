import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { and, eq, ne } from "drizzle-orm";
import { db, inventoryItemsTable, mediaAttachmentsTable } from "@workspace/db";
import { ObjectNotFoundError, ObjectStorageService } from "./objectStorage";
import { getObjectAclPolicy } from "./objectAcl";
import { imageType } from "./supportImages";

export const INVENTORY_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const PHOTO_TIMEOUT_MS = 8000;
const PHOTO_MAX_REDIRECTS = 3;
const objectStorage = new ObjectStorageService();

export type InventoryPhotoChange =
  | { ok: true; changed: false }
  | { ok: true; changed: true; photoUrl: string | null; mimeType: string | null; sizeBytes: number | null }
  | { ok: false; status: number; error: string };

function fail(status: number, error: string): InventoryPhotoChange {
  return { ok: false, status, error };
}

export function inventoryPhotoType(bytes: Buffer): "image/png" | "image/jpeg" | "image/webp" | null {
  return imageType(bytes);
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = (value << 8) + n;
  }
  return value >>> 0;
}

function inCidr(ip: number, base: string, bits: number): boolean {
  const start = ipv4ToInt(base);
  if (start == null) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ip & mask) === (start & mask);
}

/** True when a resolved address must not be fetched. */
export function isBlockedInventoryPhotoAddress(address: string): boolean {
  const trimmed = address.trim().toLowerCase();
  if (!trimmed) return true;
  if (trimmed === "::1" || trimmed === "::" || trimmed === "0:0:0:0:0:0:0:1") return true;
  if (trimmed.startsWith("fe80:") || trimmed.startsWith("fc") || trimmed.startsWith("fd")) return true;
  const mapped = trimmed.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  const ipv4 = mapped?.[1] ?? (isIP(trimmed) === 4 ? trimmed : null);
  if (!ipv4) return isIP(trimmed) !== 6;
  const value = ipv4ToInt(ipv4);
  if (value == null) return true;
  return inCidr(value, "0.0.0.0", 8)
    || inCidr(value, "10.0.0.0", 8)
    || inCidr(value, "127.0.0.0", 8)
    || inCidr(value, "169.254.0.0", 16)
    || inCidr(value, "172.16.0.0", 12)
    || inCidr(value, "192.168.0.0", 16)
    || inCidr(value, "100.64.0.0", 10)
    || inCidr(value, "192.0.0.0", 24)
    || inCidr(value, "192.0.2.0", 24)
    || inCidr(value, "198.51.100.0", 24)
    || inCidr(value, "203.0.113.0", 24)
    || inCidr(value, "224.0.0.0", 4)
    || inCidr(value, "240.0.0.0", 4);
}

export function isBlockedInventoryPhotoHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "metadata.google.internal" || host === "metadata") return true;
  if (isIP(host)) return isBlockedInventoryPhotoAddress(host);
  return false;
}

async function assertPublicHttpsUrl(raw: string): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "Photo URL is not valid" };
  }
  if (url.protocol !== "https:") return { ok: false, error: "Photo URL must use https" };
  if (url.username || url.password) return { ok: false, error: "Photo URL cannot include credentials" };
  if (isBlockedInventoryPhotoHost(url.hostname)) return { ok: false, error: "Photo URL is not allowed" };
  try {
    const resolved = await lookup(url.hostname, { all: true });
    if (resolved.length === 0 || resolved.some((row) => isBlockedInventoryPhotoAddress(row.address))) {
      return { ok: false, error: "Photo URL is not allowed" };
    }
  } catch {
    return { ok: false, error: "Photo URL could not be resolved" };
  }
  return { ok: true, url };
}

async function readResponseBytes(response: Response): Promise<Buffer> {
  const length = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(length) && length > INVENTORY_PHOTO_MAX_BYTES) {
    throw Object.assign(new Error("Photo must be 5 MB or smaller"), { status: 400 });
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.from(await response.arrayBuffer());
  const chunks: Buffer[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = Buffer.from(value);
    size += chunk.length;
    if (size > INVENTORY_PHOTO_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw Object.assign(new Error("Photo must be 5 MB or smaller"), { status: 400 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function fetchPublicImage(raw: string): Promise<Buffer> {
  let current = raw;
  for (let hop = 0; hop <= PHOTO_MAX_REDIRECTS; hop += 1) {
    const checked = await assertPublicHttpsUrl(current);
    if (!checked.ok) throw Object.assign(new Error(checked.error), { status: 400 });
    const response = await fetch(checked.url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS),
      headers: { Accept: "image/png,image/jpeg,image/webp,image/*;q=0.8" },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw Object.assign(new Error("Photo URL redirected without a location"), { status: 400 });
      current = new URL(location, checked.url).toString();
      continue;
    }
    if (!response.ok) throw Object.assign(new Error("Could not download that photo"), { status: 400 });
    return readResponseBytes(response);
  }
  throw Object.assign(new Error("Photo URL redirected too many times"), { status: 400 });
}

function decodeDataUrl(value: string): Buffer | null {
  const match = value.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  return Buffer.from(match[2].replace(/\s+/g, ""), "base64");
}

function decodeBase64(value: string): Buffer | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > Math.ceil(INVENTORY_PHOTO_MAX_BYTES * 4 / 3) + 16) return null;
  if (!/^[A-Za-z0-9+/=\s]+$/.test(trimmed)) return null;
  try {
    return Buffer.from(trimmed.replace(/\s+/g, ""), "base64");
  } catch {
    return null;
  }
}

async function readObjectBytes(objectPath: string): Promise<Buffer> {
  const file = await objectStorage.getObjectEntityFile(objectPath);
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    file.createReadStream()
      .on("data", (chunk) => chunks.push(Buffer.from(chunk)))
      .on("error", reject)
      .on("end", resolve);
  });
  return Buffer.concat(chunks);
}

async function objectOwnedByOtherTenant(tenantId: number, objectPath: string): Promise<boolean> {
  const [foreignAttachment] = await db.select({ id: mediaAttachmentsTable.id }).from(mediaAttachmentsTable)
    .where(and(eq(mediaAttachmentsTable.fileKey, objectPath), ne(mediaAttachmentsTable.tenantId, tenantId)))
    .limit(1);
  if (foreignAttachment) return true;
  const [foreignItem] = await db.select({ id: inventoryItemsTable.id }).from(inventoryItemsTable)
    .where(and(eq(inventoryItemsTable.photoUrl, objectPath), ne(inventoryItemsTable.tenantId, tenantId)))
    .limit(1);
  if (foreignItem) return true;
  try {
    const file = await objectStorage.getObjectEntityFile(objectPath);
    const acl = await getObjectAclPolicy(file as never);
    if (acl?.owner && acl.owner !== String(tenantId)) return true;
  } catch (error) {
    if (!(error instanceof ObjectNotFoundError)) {
      // Local objects have no ACL metadata. Tenant checks above still apply.
    }
  }
  return false;
}

async function storeValidatedImage(tenantId: number, bytes: Buffer): Promise<{ photoUrl: string; mimeType: string; sizeBytes: number }> {
  if (bytes.length === 0 || bytes.length > INVENTORY_PHOTO_MAX_BYTES) {
    throw Object.assign(new Error("Photo must be 5 MB or smaller"), { status: 400 });
  }
  const mimeType = inventoryPhotoType(bytes);
  if (!mimeType) throw Object.assign(new Error("Photo must be a PNG, JPEG, or WebP image"), { status: 400 });
  const photoUrl = await objectStorage.savePrivateImage(bytes, mimeType);
  try {
    await objectStorage.trySetObjectEntityAclPolicy(photoUrl, { owner: String(tenantId), visibility: "private" });
  } catch (error) {
    if (!(error instanceof ObjectNotFoundError)) {
      // Local storage cannot stamp ACL metadata. The media attachment still scopes reads.
    }
  }
  return { photoUrl, mimeType, sizeBytes: bytes.length };
}

async function acceptStoredObject(tenantId: number, objectPath: string): Promise<{ photoUrl: string; mimeType: string; sizeBytes: number }> {
  if (!objectPath.startsWith("/objects/") || objectPath.includes("..")) {
    throw Object.assign(new Error("Photo path is not valid"), { status: 400 });
  }
  if (await objectOwnedByOtherTenant(tenantId, objectPath)) {
    throw Object.assign(new Error("Photo not found"), { status: 404 });
  }
  let bytes: Buffer;
  try {
    bytes = await readObjectBytes(objectPath);
  } catch {
    throw Object.assign(new Error("Photo not found"), { status: 404 });
  }
  if (bytes.length === 0 || bytes.length > INVENTORY_PHOTO_MAX_BYTES) {
    throw Object.assign(new Error("Photo must be 5 MB or smaller"), { status: 400 });
  }
  const mimeType = inventoryPhotoType(bytes);
  if (!mimeType) throw Object.assign(new Error("Photo must be a PNG, JPEG, or WebP image"), { status: 400 });
  try {
    await objectStorage.trySetObjectEntityAclPolicy(objectPath, { owner: String(tenantId), visibility: "private" });
  } catch {
    // Best-effort. Reads still go through the tenant media attachment.
  }
  return { photoUrl: objectPath, mimeType, sizeBytes: bytes.length };
}

function photoInput(input: Record<string, unknown>): { present: boolean; remove: boolean; value: unknown; base64: unknown; mimeType: unknown } {
  const present = ["photoUrl", "photo", "photoBase64", "removePhoto"].some((key) => Object.prototype.hasOwnProperty.call(input, key));
  const remove = input.removePhoto === true || input.removePhoto === "true" || input.photoUrl === null || input.photo === null || input.photoUrl === "";
  return {
    present,
    remove,
    value: input.photoUrl ?? input.photo,
    base64: input.photoBase64,
    mimeType: input.photoMimeType,
  };
}

/** Resolve a staff or AI photo field into a stored object path. */
export async function resolveInventoryPhoto(
  tenantId: number,
  input: Record<string, unknown>,
): Promise<InventoryPhotoChange> {
  const fields = photoInput(input);
  if (!fields.present) return { ok: true, changed: false };
  if (input.removePhoto === true || input.removePhoto === "true" || ((fields.value == null || fields.value === "") && fields.base64 == null && (input.photoUrl === null || input.photo === null || input.photoUrl === ""))) {
    return { ok: true, changed: true, photoUrl: null, mimeType: null, sizeBytes: null };
  }
  try {
    if (typeof fields.base64 === "string" && fields.base64.trim()) {
      const decoded = decodeDataUrl(fields.base64) ?? decodeBase64(fields.base64);
      if (!decoded) return fail(400, "Photo data is not valid");
      const stored = await storeValidatedImage(tenantId, decoded);
      return { ok: true, changed: true, ...stored };
    }
    if (typeof fields.value !== "string" || !fields.value.trim()) return fail(400, "Choose a photo");
    const value = fields.value.trim();
    if (value.startsWith("data:")) {
      const decoded = decodeDataUrl(value);
      if (!decoded) return fail(400, "Photo data is not valid");
      const stored = await storeValidatedImage(tenantId, decoded);
      return { ok: true, changed: true, ...stored };
    }
    if (value.startsWith("/objects/")) {
      const stored = await acceptStoredObject(tenantId, value);
      return { ok: true, changed: true, ...stored };
    }
    if (value.startsWith("https://")) {
      const bytes = await fetchPublicImage(value);
      const stored = await storeValidatedImage(tenantId, bytes);
      return { ok: true, changed: true, ...stored };
    }
    return fail(400, "Photo must be an uploaded image, a PNG JPEG or WebP data URL, or an https image URL");
  } catch (error) {
    const status = (error as { status?: number }).status ?? 400;
    return fail(status, error instanceof Error ? error.message : "Could not store that photo");
  }
}

export async function bindInventoryPhoto(input: {
  tenantId: number;
  itemId: number;
  photoUrl: string | null;
  mimeType?: string | null;
  sizeBytes?: number | null;
  userId?: number | null;
}): Promise<void> {
  if (!input.photoUrl) return;
  const [existing] = await db.select({ id: mediaAttachmentsTable.id }).from(mediaAttachmentsTable)
    .where(and(
      eq(mediaAttachmentsTable.fileKey, input.photoUrl),
      eq(mediaAttachmentsTable.tenantId, input.tenantId),
    ))
    .limit(1);
  if (existing) {
    await db.update(mediaAttachmentsTable).set({
      entityType: "inventory",
      entityId: input.itemId,
    }).where(and(eq(mediaAttachmentsTable.id, existing.id), eq(mediaAttachmentsTable.tenantId, input.tenantId)));
    return;
  }
  await db.insert(mediaAttachmentsTable).values({
    tenantId: input.tenantId,
    entityType: "inventory",
    entityId: input.itemId,
    fileKey: input.photoUrl,
    fileUrl: input.photoUrl,
    mimeType: input.mimeType ?? "image/jpeg",
    sizeBytes: Number(input.sizeBytes ?? 0),
    caption: null,
    isCover: true,
    createdBy: input.userId ?? null,
  });
}

export function wantsInventoryPhoto(input: Record<string, unknown> | undefined): boolean {
  if (!input) return false;
  return ["photoUrl", "photo", "photoBase64", "removePhoto"].some((key) => Object.prototype.hasOwnProperty.call(input, key));
}
