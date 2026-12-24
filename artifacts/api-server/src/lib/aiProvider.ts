import { encryptSecretConfig, decryptSecretConfig, maskSecret } from "./secretsCrypto";
import { AI_WALL_RULES } from "./aiEmployeeWall";

export const AI_PROVIDER_IDS = ["openai", "anthropic", "google", "grok", "custom"] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export const AI_PROVIDER_CATALOG: ReadonlyArray<{ id: AiProviderId; label: string; needsBaseUrl: boolean }> = [
  { id: "openai", label: "OpenAI", needsBaseUrl: false },
  { id: "anthropic", label: "Anthropic", needsBaseUrl: false },
  { id: "google", label: "Google", needsBaseUrl: false },
  { id: "grok", label: "Grok", needsBaseUrl: false },
  { id: "custom", label: "Other provider", needsBaseUrl: true },
];

const FIXED_URLS: Record<Exclude<AiProviderId, "custom">, { url: string; style: "openai" | "anthropic"; model: string }> = {
  openai: { url: "https://api.openai.com/v1/chat/completions", style: "openai", model: "gpt-4o-mini" },
  anthropic: { url: "https://api.anthropic.com/v1/messages", style: "anthropic", model: "claude-3-5-haiku-latest" },
  google: { url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", style: "openai", model: "gemini-2.0-flash" },
  grok: { url: "https://api.x.ai/v1/chat/completions", style: "openai", model: "grok-4.7" },
};

export function isAiProviderId(value: string): value is AiProviderId {
  return (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

/** https only, no userinfo, query, or hash, so the key cannot be tucked into the URL. */
export function validCustomBaseUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:") return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function sealProviderKey(apiKey: string): { apiKeyEncrypted: string; apiKeyHint: string } {
  return {
    apiKeyEncrypted: encryptSecretConfig({ apiKey }),
    apiKeyHint: maskSecret(apiKey) ?? "••••••••",
  };
}

export function openProviderKey(ciphertext: string | null | undefined): string | null {
  const apiKey = decryptSecretConfig(ciphertext).apiKey;
  return typeof apiKey === "string" && apiKey.length > 0 ? apiKey : null;
}

export type PublicAiProvider = {
  provider: AiProviderId;
  label: string;
  enabled: boolean;
  hint: string;
  baseUrl: string | null;
  connected: true;
};

export function publicProvider(row: {
  provider: string;
  label: string;
  enabled: boolean;
  apiKeyHint: string;
  baseUrl: string | null;
}): PublicAiProvider | null {
  if (!isAiProviderId(row.provider)) return null;
  return {
    provider: row.provider,
    label: row.label,
    enabled: row.enabled,
    hint: row.apiKeyHint,
    baseUrl: row.provider === "custom" ? row.baseUrl : null,
    connected: true,
  };
}

export async function callAiProvider(input: {
  provider: AiProviderId;
  apiKey: string;
  baseUrl: string | null;
  instruction: string;
  context: unknown;
  fetchImpl?: typeof fetch;
  maxReplyChars?: number;
}): Promise<{ ok: true; reply: string } | { ok: false; error: string }> {
  const fixed = input.provider === "custom" ? null : FIXED_URLS[input.provider];
  const url = fixed?.url ?? (input.baseUrl ? validCustomBaseUrl(input.baseUrl) : null);
  const style = fixed?.style ?? "openai";
  const model = fixed?.model ?? "custom";
  if (!url) return { ok: false, error: "AI provider is not connected" };
  const prompt = `${AI_WALL_RULES}\n\n${input.instruction}\n\nRecord:\n${JSON.stringify(input.context)}`;
  const headers: Record<string, string> = { "content-type": "application/json" };
  let body: unknown;
  if (style === "anthropic") {
    headers["x-api-key"] = input.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = { model, max_tokens: 800, messages: [{ role: "user", content: prompt }] };
  } else {
    headers.authorization = `Bearer ${input.apiKey}`;
    body = { model, messages: [{ role: "user", content: prompt }] };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { ok: false, error: "The AI provider did not answer" };
  }
  if (!response.ok) return { ok: false, error: "The AI provider refused the request" };
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, error: "The AI provider refused the request" };
  }
  const reply = extractReply(payload).trim();
  if (!reply) return { ok: false, error: "The AI provider refused the request" };
  return { ok: true, reply: reply.slice(0, input.maxReplyChars ?? 4000) };
}

function extractReply(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const record = payload as Record<string, unknown>;
  const choices = record.choices;
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
    const message = (choices[0] as Record<string, unknown>).message;
    if (message && typeof message === "object") {
      const content = (message as Record<string, unknown>).content;
      if (typeof content === "string") return content;
    }
  }
  const content = record.content;
  if (Array.isArray(content) && content[0] && typeof content[0] === "object") {
    const text = (content[0] as Record<string, unknown>).text;
    if (typeof text === "string") return text;
  }
  return "";
}
