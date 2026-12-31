import { randomUUID } from "node:crypto";
import { imageType } from "./supportImages";
import { ObjectStorageService } from "./objectStorage";

const objectStorage = new ObjectStorageService();
const MAX_PHOTOS = 6;
const MAX_BYTES = 5 * 1024 * 1024;

export type StoredBroadcastPhoto = {
  id: string;
  fileKey: string;
  mimeType: string;
  sizeBytes: number;
  caption: string | null;
};

export type PublicBroadcastPhoto = {
  id: string;
  mimeType: string;
  sizeBytes: number;
  caption: string | null;
};

function decodePhoto(value: unknown): Buffer | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const dataUrl = trimmed.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  const raw = dataUrl ? dataUrl[2] : trimmed;
  if (!/^[A-Za-z0-9+/=\s]+$/.test(raw) || raw.length > Math.ceil(MAX_BYTES * 4 / 3) + 16) return null;
  try {
    return Buffer.from(raw.replace(/\s+/g, ""), "base64");
  } catch {
    return null;
  }
}

function captionOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 200) : null;
}

export function publicBroadcastPhotos(value: unknown): PublicBroadcastPhoto[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.mimeType !== "string") return [];
    return [{
      id: row.id,
      mimeType: row.mimeType,
      sizeBytes: typeof row.sizeBytes === "number" ? row.sizeBytes : 0,
      caption: typeof row.caption === "string" ? row.caption : null,
    }];
  });
}

export function storedBroadcastPhotos(value: unknown): StoredBroadcastPhoto[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.fileKey !== "string" || typeof row.mimeType !== "string") return [];
    return [{
      id: row.id,
      fileKey: row.fileKey,
      mimeType: row.mimeType,
      sizeBytes: typeof row.sizeBytes === "number" ? row.sizeBytes : 0,
      caption: typeof row.caption === "string" ? row.caption : null,
    }];
  });
}

export async function storeBroadcastPhotos(
  tenantId: number,
  input: unknown,
): Promise<{ ok: true; photos: StoredBroadcastPhoto[] } | { ok: false; status: number; error: string }> {
  if (input == null || input === "") return { ok: true, photos: [] };
  const items = Array.isArray(input) ? input : [input];
  if (items.length > MAX_PHOTOS) return { ok: false, status: 400, error: "A broadcast can include up to 6 photos" };
  const photos: StoredBroadcastPhoto[] = [];
  for (const item of items) {
    const source: Record<string, unknown> = item && typeof item === "object"
      ? item as Record<string, unknown>
      : { photoBase64: item };
    if (typeof source.fileKey === "string" && source.fileKey.startsWith("/objects/") && typeof source.id === "string") {
      photos.push({
        id: source.id,
        fileKey: source.fileKey,
        mimeType: typeof source.mimeType === "string" ? source.mimeType : "image/jpeg",
        sizeBytes: typeof source.sizeBytes === "number" ? source.sizeBytes : 0,
        caption: captionOf(source.caption),
      });
      continue;
    }
    const bytes = decodePhoto(source.photoBase64 ?? source.photo ?? source.base64 ?? source.data);
    if (!bytes) return { ok: false, status: 400, error: "Each photo must be a PNG, JPEG, or WebP image" };
    if (bytes.length === 0 || bytes.length > MAX_BYTES) return { ok: false, status: 400, error: "Photo must be 5 MB or smaller" };
    const mimeType = imageType(bytes);
    if (!mimeType) return { ok: false, status: 400, error: "Photo must be a PNG, JPEG, or WebP image" };
    const fileKey = await objectStorage.savePrivateImage(bytes, mimeType);
    try {
      await objectStorage.trySetObjectEntityAclPolicy(fileKey, { owner: String(tenantId), visibility: "private" });
    } catch {
      // Local and database stores still scope reads through the broadcast row.
    }
    photos.push({
      id: randomUUID(),
      fileKey,
      mimeType,
      sizeBytes: bytes.length,
      caption: captionOf(source.caption),
    });
  }
  return { ok: true, photos };
}

export async function readBroadcastPhotoBytes(fileKey: string): Promise<Buffer | null> {
  try {
    const file = await objectStorage.getObjectEntityFile(fileKey);
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      file.createReadStream()
        .on("data", (chunk) => chunks.push(Buffer.from(chunk)))
        .on("error", reject)
        .on("end", resolve);
    });
    return Buffer.concat(chunks);
  } catch {
    return null;
  }
}
