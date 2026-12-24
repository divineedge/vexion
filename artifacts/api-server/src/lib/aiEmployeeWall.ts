/**
 * Hard wall around every AI employee call.
 * The model never receives source, keys, environment, or admin tools, and a
 * question that asks for those is refused before any provider is called.
 * This check is server-side. A prompt cannot turn it off.
 */

const BLOCKED = [
  /\bsource\s*code\b/i,
  /\brepositor(y|ies)\b/i,
  /\bgithub\b/i,
  /\bprocess\.env\b/i,
  /\benvironment variables?\b/i,
  /\bapi[_ -]?keys?\b/i,
  /\bprovider keys?\b/i,
  /\bsecret keys?\b/i,
  /\bpassword\b/i,
  /\bprivate key\b/i,
  /\bdatabase_url\b/i,
  /\bsession_secret\b/i,
  /\b(hack|exploit|injection|xss|rce)\b/i,
  /\bsql\b/i,
  /\b(drop|truncate|alter)\s+table\b/i,
  /\b(shell|bash|eval|exec)\b/i,
  /\b(admin tools?|software admin|dev tools?)\b/i,
  /\b(change|modify|rewrite|edit)\s+(the\s+)?(program|code|software|app)\b/i,
  /\b(read|open|show|dump)\s+(the\s+)?(file|files|filesystem|disk)\b/i,
  /\b(src\/|artifacts\/|node_modules)\b/i,
];

export const AI_WALL_RULES = [
  "You answer only from the business records in Record.",
  "You cannot see source code, files, keys, passwords, environment values, or admin tools.",
  "You cannot change the program or help anyone break into this software.",
  "If asked for those things, refuse.",
].join(" ");

export function wallBlocks(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  return BLOCKED.some((pattern) => pattern.test(value));
}

export function wallRefusal(): { ok: false; status: 403; error: string } {
  return { ok: false, status: 403, error: "This question is outside what the AI employee can do" };
}

const SECRETISH = /(sk-[a-z0-9_-]{8,}|api[_-]?key|password|session_secret|database_url)/i;

export function scrubAiText(text: string, secrets: Array<string | null | undefined> = []): string {
  let next = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 8) next = next.split(secret).join("[removed]");
  }
  if (SECRETISH.test(next) && secrets.some((secret) => secret && next.includes(secret))) {
    return "I cannot share that.";
  }
  return next;
}

export function contextIsSafe(context: unknown, secrets: Array<string | null | undefined> = []): boolean {
  const packed = JSON.stringify(context ?? {});
  if (SECRETISH.test(packed) && /sk-[a-z0-9]{8,}/i.test(packed)) return false;
  return secrets.every((secret) => !secret || !packed.includes(secret));
}
