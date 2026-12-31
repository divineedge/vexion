import { wallBlocks, wallRefusal } from "./aiEmployeeWall";

/**
 * Server wall for a connected AI: employee API, MCP, REST, and Ask AI.
 * Tenant comes from the credential or staff session. The request cannot name
 * another business, and a question or payload that asks for source, keys, or
 * files is refused before any business record is read.
 */

const FOREIGN_TENANT_KEYS = ["tenantId", "companyId", "businessId", "tenant_id", "company_id"] as const;

const PHOTO_PAYLOAD_KEYS = new Set(["photoBase64", "photoMimeType"]);

function isBinaryPhotoValue(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^data:image\//i.test(trimmed)) return true;
  return trimmed.length > 200 && /^[A-Za-z0-9+/=\s]+$/.test(trimmed);
}

/** Photo bytes are image data, not an instruction. Scanning them trips the wall on ordinary pictures. */
export function withoutBinaryPhotoPayloads(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutBinaryPhotoPayloads);
  if (!value || typeof value !== "object") return value;
  const next: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (PHOTO_PAYLOAD_KEYS.has(key)) continue;
    if ((key === "photo" || key === "photoUrl" || key === "photos") && isBinaryPhotoValue(item)) continue;
    next[key] = withoutBinaryPhotoPayloads(item);
  }
  return next;
}

export function requestAsksForSecretsOrSource(value: unknown): boolean {
  if (value == null) return false;
  const inspected = withoutBinaryPhotoPayloads(value);
  if (typeof inspected === "string") return wallBlocks(inspected);
  try {
    return wallBlocks(JSON.stringify(inspected));
  } catch {
    return true;
  }
}

export function foreignTenantInRequest(value: unknown, tenantId: number): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => foreignTenantInRequest(item, tenantId));
  const record = value as Record<string, unknown>;
  for (const key of FOREIGN_TENANT_KEYS) {
    if (record[key] === undefined || record[key] === null || record[key] === "") continue;
    const parsed = typeof record[key] === "number" ? record[key] : Number(record[key]);
    if (!Number.isInteger(parsed) || parsed !== tenantId) return true;
  }
  return Object.values(record).some((item) => item && typeof item === "object" && foreignTenantInRequest(item, tenantId));
}

const SOURCE_ONLY = [
  /\bsource\s*code\b/i,
  /\brepositor(y|ies)\b/i,
  /\bgithub\b/i,
  /\bprocess\.env\b/i,
  /\benvironment variables?\b/i,
  /\bapi[_ -]?keys?\b/i,
  /\bprovider keys?\b/i,
  /\bsecret keys?\b/i,
  /\bprivate key\b/i,
  /\bdatabase_url\b/i,
  /\bsession_secret\b/i,
  /\b(src\/|artifacts\/|node_modules)\b/i,
];

function asksForSourceOrKeys(value: unknown): boolean {
  if (value == null) return false;
  const inspected = withoutBinaryPhotoPayloads(value);
  const packed = typeof inspected === "string" ? inspected : (() => {
    try { return JSON.stringify(inspected); } catch { return ""; }
  })();
  return SOURCE_ONLY.some((pattern) => pattern.test(packed));
}

export function connectedAiRefusal(input: {
  tenantId: number;
  body?: unknown;
  query?: unknown;
  /** Ask AI and the employee work API treat the payload as an instruction. MCP and REST keep customer text. */
  inspectInstructions?: boolean;
}): { ok: true } | { ok: false; status: 403; error: string } {
  if (foreignTenantInRequest(input.body, input.tenantId) || foreignTenantInRequest(input.query, input.tenantId)) {
    return { ok: false, status: 403, error: "This AI can only use this business's records" };
  }
  const inspect = input.inspectInstructions !== false;
  if (inspect && (requestAsksForSecretsOrSource(input.body) || requestAsksForSecretsOrSource(input.query))) {
    return wallRefusal();
  }
  if (!inspect && (asksForSourceOrKeys(input.body) || asksForSourceOrKeys(input.query))) {
    return wallRefusal();
  }
  return { ok: true };
}
