import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { accessSync, constants, createReadStream, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { Readable } from 'stream';
import { File, Storage } from '@google-cloud/storage';

import {
  canAccessObject,
  getObjectAclPolicy,
  ObjectAclPolicy,
  ObjectPermission,
  setObjectAclPolicy,
} from './objectAcl';

const REPLIT_SIDECAR_ENDPOINT = 'http://127.0.0.1:1106';

export const objectStorageClient = new Storage({
  credentials: {
    audience: 'replit',
    subject_token_type: 'access_token',
    token_url: `${REPLIT_SIDECAR_ENDPOINT}/token`,
    type: 'external_account',
    credential_source: {
      url: `${REPLIT_SIDECAR_ENDPOINT}/credential`,
      format: {
        type: 'json',
        subject_token_field_name: 'access_token',
      },
    },
    universe_domain: 'googleapis.com',
  },
  projectId: '',
});

export class ObjectNotFoundError extends Error {
  constructor() {
    super('Object not found');
    this.name = 'ObjectNotFoundError';
    Object.setPrototypeOf(this, ObjectNotFoundError.prototype);
  }
}

const STORAGE_UNAVAILABLE =
  'Photo storage is not available. Set DATABASE_URL so photos can be stored durably, or set LOCAL_OBJECT_DIR or PRIVATE_OBJECT_DIR.';

function directoryIsWritable(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    const probe = join(dir, `.write-probe-${process.pid}`);
    writeFileSync(probe, 'ok');
    unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/** Local disk root for private objects. Empty unless LOCAL_OBJECT_DIR is set. */
export function localObjectRoot(): string {
  const configured = process.env.LOCAL_OBJECT_DIR?.trim() || '';
  if (!configured) return '';
  if (!directoryIsWritable(configured)) {
    throw new Error(`LOCAL_OBJECT_DIR is set but cannot be written: ${configured}`);
  }
  return configured;
}

/** Postgres is the durable default when neither object-storage env var is set. */
export function usesDatabaseObjectStore(): boolean {
  if (process.env.LOCAL_OBJECT_DIR?.trim()) return false;
  if (process.env.PRIVATE_OBJECT_DIR?.trim()) return false;
  return Boolean(process.env.DATABASE_URL?.trim());
}

/** App-served private objects: explicit disk, or the durable database default. */
export function usesPrivateAppStore(): boolean {
  return Boolean(localObjectRoot()) || usesDatabaseObjectStore();
}

export function ensureObjectStorageReady(): void {
  if (localObjectRoot()) return;
  if (process.env.PRIVATE_OBJECT_DIR?.trim()) return;
  if (usesDatabaseObjectStore()) return;
  throw new Error(STORAGE_UNAVAILABLE);
}

function localApiOrigin(): string {
  const configured = process.env.PUBLIC_API_ORIGIN?.trim();
  if (configured) return configured.replace(/\/$/, '');
  const railway = process.env.RAILWAY_PUBLIC_DOMAIN?.trim();
  if (railway) return `https://${railway.replace(/^https?:\/\//, '').replace(/\/$/, '')}`;
  return `http://127.0.0.1:${process.env.PORT || 4000}`;
}

function localSigningSecret(): string {
  return process.env.SESSION_SECRET?.trim() || 'dev-only-insecure-secret-change-me';
}

export function signLocalObjectAccess(objectPath: string, method: 'GET' | 'PUT', ttlSec: number): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = createHmac('sha256', localSigningSecret()).update(`${method}\n${objectPath}\n${exp}`).digest('hex');
  return `exp=${exp}&sig=${sig}`;
}

export function verifyLocalObjectAccess(
  objectPath: string,
  method: 'GET' | 'PUT',
  expRaw: unknown,
  sigRaw: unknown,
): boolean {
  const exp = typeof expRaw === 'string' ? Number(expRaw) : typeof expRaw === 'number' ? expRaw : NaN;
  const sig = typeof sigRaw === 'string' ? sigRaw : '';
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000) || !/^[0-9a-f]+$/i.test(sig)) return false;
  const expected = createHmac('sha256', localSigningSecret()).update(`${method}\n${objectPath}\n${exp}`).digest('hex');
  const left = Buffer.from(sig, 'hex');
  const right = Buffer.from(expected, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

function localObjectFile(objectPath: string): string {
  const root = localObjectRoot();
  const entityId = objectPath.replace(/^\/objects\//, '');
  if (!root || !objectPath.startsWith('/objects/') || entityId.includes('..')) {
    throw new ObjectNotFoundError();
  }
  return join(root, entityId);
}

class LocalObjectFile {
  constructor(readonly objectPath: string, readonly diskPath: string) {}
  get name() { return this.objectPath; }
  async getMetadata(): Promise<[{ contentType?: string; size?: string; metadata?: Record<string, string> }]> {
    const metaPath = `${this.diskPath}.meta.json`;
    const stat = statSync(this.diskPath);
    const stored = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) as { contentType?: string } : {};
    return [{ contentType: stored.contentType || 'application/octet-stream', size: String(stat.size) }];
  }
  createReadStream() {
    return createReadStream(this.diskPath);
  }
  async exists(): Promise<[boolean]> {
    return [existsSync(this.diskPath)];
  }
  async delete(_opts?: { ignoreNotFound?: boolean }): Promise<void> {
    try { unlinkSync(this.diskPath); } catch { /* already gone */ }
    try { unlinkSync(`${this.diskPath}.meta.json`); } catch { /* already gone */ }
  }
}

class DatabaseObjectFile {
  constructor(
    readonly objectPath: string,
    readonly bytes: Buffer,
    readonly contentType: string,
  ) {}
  get name() { return this.objectPath; }
  async getMetadata(): Promise<[{ contentType?: string; size?: string; metadata?: Record<string, string> }]> {
    return [{ contentType: this.contentType || 'application/octet-stream', size: String(this.bytes.length) }];
  }
  createReadStream() {
    return Readable.from(this.bytes);
  }
  async exists(): Promise<[boolean]> {
    return [this.bytes.length > 0];
  }
  async delete(_opts?: { ignoreNotFound?: boolean }): Promise<void> {
    const { deleteDatabaseObject } = await import('./privateObjectStore');
    await deleteDatabaseObject(this.objectPath);
  }
}

function assertPrivateObjectPath(objectPath: string): void {
  const entityId = objectPath.replace(/^\/objects\//, '');
  if (!objectPath.startsWith('/objects/') || !entityId || entityId.includes('..')) {
    throw new ObjectNotFoundError();
  }
}

export function writeLocalObject(objectPath: string, bytes: Buffer, contentType: string): void {
  const diskPath = localObjectFile(objectPath);
  mkdirSync(dirname(diskPath), { recursive: true });
  writeFileSync(diskPath, bytes);
  writeFileSync(`${diskPath}.meta.json`, JSON.stringify({ contentType }));
}

export async function writeStoredObject(objectPath: string, bytes: Buffer, contentType: string): Promise<void> {
  if (localObjectRoot()) {
    writeLocalObject(objectPath, bytes, contentType);
    return;
  }
  if (usesDatabaseObjectStore()) {
    assertPrivateObjectPath(objectPath);
    const { writeDatabaseObject } = await import('./privateObjectStore');
    await writeDatabaseObject(objectPath, bytes, contentType);
    return;
  }
  throw new Error(STORAGE_UNAVAILABLE);
}

export class ObjectStorageService {
  constructor() {}

  getPublicObjectSearchPaths(): Array<string> {
    const pathsStr = process.env.PUBLIC_OBJECT_SEARCH_PATHS || '';
    const paths = Array.from(
      new Set(
        pathsStr
          .split(',')
          .map((path) => path.trim())
          .filter((path) => path.length > 0),
      ),
    );
    if (paths.length === 0) {
      throw new Error(
        "PUBLIC_OBJECT_SEARCH_PATHS not set. Create a bucket in 'Object Storage' " +
          'tool and set PUBLIC_OBJECT_SEARCH_PATHS env var (comma-separated paths).',
      );
    }
    return paths;
  }

  getPrivateObjectDir(): string {
    const dir = process.env.PRIVATE_OBJECT_DIR || '';
    if (!dir) {
      throw new Error(STORAGE_UNAVAILABLE);
    }
    return dir;
  }

  async searchPublicObject(filePath: string): Promise<File | null> {
    for (const searchPath of this.getPublicObjectSearchPaths()) {
      const fullPath = `${searchPath}/${filePath}`;

      const { bucketName, objectName } = parseObjectPath(fullPath);
      const bucket = objectStorageClient.bucket(bucketName);
      const file = bucket.file(objectName);

      const [exists] = await file.exists();
      if (exists) {
        return file;
      }
    }

    return null;
  }

  async downloadObject(
    file: File,
    cacheTtlSec: number = 3600,
  ): Promise<Response> {
    const [metadata] = await file.getMetadata();
    if(file.name.split("/").includes("hr-documents")||metadata.metadata?.hrPrivate==="true")throw new Error("HR files require the private personnel download endpoint");
    const aclPolicy = usesPrivateAppStore() ? null : await getObjectAclPolicy(file);
    const isPublic = aclPolicy?.visibility === 'public';

    const nodeStream = file.createReadStream();
    const webStream = Readable.toWeb(nodeStream) as ReadableStream;

    const headers: Record<string, string> = {
      'Content-Type':
        (metadata.contentType as string) || 'application/octet-stream',
      'Cache-Control': `${isPublic ? 'public' : 'private'}, max-age=${cacheTtlSec}`,
    };
    if (metadata.size) {
      headers['Content-Length'] = String(metadata.size);
    }

    return new Response(webStream, { headers });
  }

  async getObjectEntityUploadURL(): Promise<string> {
    if (usesPrivateAppStore()) {
      const objectId = randomUUID();
      const objectPath = `/objects/uploads/${objectId}`;
      return `${localApiOrigin()}/api/storage/local-objects/uploads/${objectId}?${signLocalObjectAccess(objectPath, 'PUT', 900)}`;
    }
    ensureObjectStorageReady();
    const privateObjectDir = this.getPrivateObjectDir();

    const objectId = randomUUID();
    const fullPath = `${privateObjectDir}/uploads/${objectId}`;

    const { bucketName, objectName } = parseObjectPath(fullPath);

    return signObjectURL({
      bucketName,
      objectName,
      method: 'PUT',
      ttlSec: 900,
    });
  }

  /** Server-proxied documents: no public ACL and no generic upload intent. */
  async savePrivatePdf(bytes: Buffer): Promise<string> {
    const key = `chemical-documents/${randomUUID()}`;
    if (usesPrivateAppStore()) {
      await writeStoredObject(`/objects/${key}`, bytes, 'application/pdf');
      return `/objects/${key}`;
    }
    const { bucketName, objectName } = parseObjectPath(`${this.getPrivateObjectDir()}/${key}`);
    const file = objectStorageClient.bucket(bucketName).file(objectName);
    await file.save(bytes, {
      resumable: false,
      metadata: { contentType: 'application/pdf', cacheControl: 'private, no-store' },
    });
    return `/objects/${key}`;
  }
  /** Store image bytes in the same private object area staff uploads use. */
  async savePrivateImage(bytes: Buffer, mimeType: string): Promise<string> {
    const key = `uploads/${randomUUID()}`;
    if (usesPrivateAppStore()) {
      await writeStoredObject(`/objects/${key}`, bytes, mimeType);
      return `/objects/${key}`;
    }
    ensureObjectStorageReady();
    const { bucketName, objectName } = parseObjectPath(`${this.getPrivateObjectDir()}/${key}`);
    await objectStorageClient.bucket(bucketName).file(objectName).save(bytes, {
      resumable: false,
      metadata: { contentType: mimeType, cacheControl: "private, no-store" },
    });
    return `/objects/${key}`;
  }

  async saveHrDocument(bytes:Buffer,mimeType:string):Promise<string>{
    const key=`hr-documents/${randomUUID()}`;
    if (usesPrivateAppStore()) {
      await writeStoredObject(`/objects/${key}`, bytes, mimeType);
      return `/objects/${key}`;
    }
    const {bucketName,objectName}=parseObjectPath(`${this.getPrivateObjectDir()}/${key}`);
    await objectStorageClient.bucket(bucketName).file(objectName).save(bytes,{resumable:false,
      metadata:{contentType:mimeType,cacheControl:"private, no-store",metadata:{hrPrivate:"true"}}});
    return `/objects/${key}`;
  }

  async getObjectEntityFile(objectPath: string): Promise<File> {
    if (localObjectRoot()) {
      const diskPath = localObjectFile(objectPath);
      if (!existsSync(diskPath)) throw new ObjectNotFoundError();
      return new LocalObjectFile(objectPath, diskPath) as unknown as File;
    }
    if (usesDatabaseObjectStore()) {
      assertPrivateObjectPath(objectPath);
      const { readDatabaseObject } = await import('./privateObjectStore');
      const stored = await readDatabaseObject(objectPath);
      if (!stored) throw new ObjectNotFoundError();
      return new DatabaseObjectFile(objectPath, stored.bytes, stored.contentType) as unknown as File;
    }
    if (!objectPath.startsWith('/objects/')) {
      throw new ObjectNotFoundError();
    }

    const parts = objectPath.slice(1).split('/');
    if (parts.length < 2) {
      throw new ObjectNotFoundError();
    }

    const entityId = parts.slice(1).join('/');
    let entityDir = this.getPrivateObjectDir();
    if (!entityDir.endsWith('/')) {
      entityDir = `${entityDir}/`;
    }
    const objectEntityPath = `${entityDir}${entityId}`;
    const { bucketName, objectName } = parseObjectPath(objectEntityPath);
    const bucket = objectStorageClient.bucket(bucketName);
    const objectFile = bucket.file(objectName);
    const [exists] = await objectFile.exists();
    if (!exists) {
      throw new ObjectNotFoundError();
    }
    return objectFile;
  }

  /**
   * Remove an uploaded private object. Missing objects are treated as already
   * cleaned up so callers can safely use this during failed attachment flows.
   */
  async deleteObjectEntity(objectPath: string): Promise<void> {
    try {
      const objectFile = await this.getObjectEntityFile(objectPath);
      await objectFile.delete({ ignoreNotFound: true });
    } catch (error) {
      if (error instanceof ObjectNotFoundError) return;
      throw error;
    }
  }

  async validateUploadedMedia(
    objectPath: string,
    maxSizeBytes: number,
  ): Promise<{ sizeBytes: number; contentType: string }> {
    const objectFile = await this.getObjectEntityFile(objectPath);
    const [metadata] = await objectFile.getMetadata();
    const sizeBytes = Number(metadata.size ?? 0);
    const contentType = String(metadata.contentType ?? '').toLowerCase();
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > maxSizeBytes) {
      throw new Error('Uploaded media exceeds the file size limit');
    }
    if (!contentType.startsWith('image/') && !contentType.startsWith('video/')) {
      throw new Error('Uploaded object is not image or video media');
    }

    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      objectFile.createReadStream({ start: 0, end: 31 })
        .on('data', chunk => chunks.push(Buffer.from(chunk)))
        .on('error', reject)
        .on('end', resolve);
    });
    const bytes = Buffer.concat(chunks);
    const ascii = bytes.toString('ascii');
    const isImage =
      bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
      bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
      ascii.startsWith('GIF8') ||
      (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') ||
      ascii.slice(4, 12).includes('ftyphei') ||
      ascii.slice(4, 12).includes('ftypmif');
    const isVideo =
      ascii.slice(4, 8) === 'ftyp' ||
      bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    if ((contentType.startsWith('image/') && !isImage) || (contentType.startsWith('video/') && !isVideo)) {
      throw new Error('Uploaded object content does not match its media type');
    }
    return { sizeBytes, contentType };
  }

  normalizeObjectEntityPath(rawPath: string): string {
    const localMarker = '/api/storage/local-objects/';
    const localAt = rawPath.indexOf(localMarker);
    if (localAt >= 0) {
      return `/objects/${rawPath.slice(localAt + localMarker.length).split('?')[0]}`;
    }
    if (!rawPath.startsWith('https://storage.googleapis.com/')) {
      return rawPath;
    }

    const url = new URL(rawPath);
    const rawObjectPath = url.pathname;

    let objectEntityDir = this.getPrivateObjectDir();
    if (!objectEntityDir.endsWith('/')) {
      objectEntityDir = `${objectEntityDir}/`;
    }

    if (!rawObjectPath.startsWith(objectEntityDir)) {
      return rawObjectPath;
    }

    const entityId = rawObjectPath.slice(objectEntityDir.length);
    return `/objects/${entityId}`;
  }

  async trySetObjectEntityAclPolicy(
    rawPath: string,
    aclPolicy: ObjectAclPolicy,
  ): Promise<string> {
    const normalizedPath = this.normalizeObjectEntityPath(rawPath);
    if (!normalizedPath.startsWith('/')) {
      return normalizedPath;
    }

    const objectFile = await this.getObjectEntityFile(normalizedPath);
    await setObjectAclPolicy(objectFile, aclPolicy);
    return normalizedPath;
  }

  async canAccessObjectEntity({
    userId,
    objectFile,
    requestedPermission,
  }: {
    userId?: string;
    objectFile: File;
    requestedPermission?: ObjectPermission;
  }): Promise<boolean> {
    const [metadata]=await objectFile.getMetadata();
    if(objectFile.name.split("/").includes("hr-documents")||metadata.metadata?.hrPrivate==="true")return false;
    return canAccessObject({
      userId,
      objectFile,
      requestedPermission: requestedPermission ?? ObjectPermission.READ,
    });
  }

  async getObjectEntityAclOwner(objectFile: File): Promise<string | null> {
    const aclPolicy = await getObjectAclPolicy(objectFile);
    return aclPolicy?.owner ?? null;
  }

  /**
   * Generate a short-lived signed read URL for a private object.
   * @param objectPath e.g. "/objects/uploads/uuid"
   * @param ttlSec URL lifetime in seconds (default 3600 = 1 hour)
   */
  async generateSignedReadUrl(objectPath: string, ttlSec = 3600): Promise<string> {
    if(objectPath.startsWith("/objects/hr-documents/"))throw new Error("HR files cannot use generic signed URLs");
    if (usesPrivateAppStore()) {
      const entity = objectPath.replace(/^\/objects\//, '');
      return `${localApiOrigin()}/api/storage/local-objects/${entity}?${signLocalObjectAccess(objectPath, 'GET', ttlSec)}`;
    }
    const { bucketName, objectName } = parseObjectPath(
      `${this.getPrivateObjectDir()}/${objectPath.replace(/^\/objects\//, '')}`,
    );
    return signObjectURL({ bucketName, objectName, method: 'GET', ttlSec });
  }
}

function parseObjectPath(path: string): {
  bucketName: string;
  objectName: string;
} {
  if (!path.startsWith('/')) {
    path = `/${path}`;
  }
  const pathParts = path.split('/');
  if (pathParts.length < 3) {
    throw new Error('Invalid path: must contain at least a bucket name');
  }

  const bucketName = pathParts[1];
  const objectName = pathParts.slice(2).join('/');

  return {
    bucketName,
    objectName,
  };
}

async function signObjectURL({
  bucketName,
  objectName,
  method,
  ttlSec,
}: {
  bucketName: string;
  objectName: string;
  method: 'GET' | 'PUT' | 'DELETE' | 'HEAD';
  ttlSec: number;
}): Promise<string> {
  const request = {
    bucket_name: bucketName,
    object_name: objectName,
    method,
    expires_at: new Date(Date.now() + ttlSec * 1000).toISOString(),
  };
  const response = await fetch(
    `${REPLIT_SIDECAR_ENDPOINT}/object-storage/signed-object-url`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Failed to sign object URL, errorcode: ${response.status}, ` +
        `make sure you're running on Replit`,
    );
  }

  const data = (await response.json()) as { signed_url: string };
  return data.signed_url;
}
