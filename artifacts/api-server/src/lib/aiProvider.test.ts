import { afterEach, describe, expect, it, vi } from "vitest";
import { callAiProvider, sealProviderKey, openProviderKey, validCustomBaseUrl } from "./aiProvider";

describe("AI provider connections", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("rejects addresses that could carry the key", () => {
    expect(validCustomBaseUrl("http://example.com/v1")).toBeNull();
    expect(validCustomBaseUrl("https://user:secret@example.com/v1")).toBeNull();
    expect(validCustomBaseUrl("https://example.com/v1?key=secret")).toBeNull();
    expect(validCustomBaseUrl("https://example.com/v1")).toBe("https://example.com/v1");
  });

  it("keeps the key out of the reply and out of the stored plaintext", async () => {
    const secret = "sk-live-provider-secret";
    const sealed = sealProviderKey(secret);
    expect(sealed.apiKeyEncrypted).not.toContain(secret);
    expect(sealed.apiKeyHint).not.toContain(secret);
    expect(openProviderKey(sealed.apiKeyEncrypted)).toBe(secret);
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "ready" } }] }), { status: 200 }));
    const result = await callAiProvider({
      provider: "openai", apiKey: secret, baseUrl: null, instruction: "Hello", context: { name: "Mower" }, fetchImpl,
    });
    expect(result).toEqual({ ok: true, reply: "ready" });
    const call = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const init = call[1];
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${secret}`);
    expect(String(init.body)).not.toContain(secret);
    expect(init.redirect).toBe("error");
  });

  it("calls Grok on the existing OpenAI-style path and keeps the key out of the body", async () => {
    const secret = "xai-live-provider-secret";
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "ready" } }] }), { status: 200 }));
    const result = await callAiProvider({
      provider: "grok", apiKey: secret, baseUrl: null, instruction: "Hello", context: { name: "Mower" }, fetchImpl,
    });
    expect(result).toEqual({ ok: true, reply: "ready" });
    const call = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe("https://api.x.ai/v1/chat/completions");
    const init = call[1];
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${secret}`);
    expect(String(init.body)).toContain("grok-4.7");
    expect(String(init.body)).not.toContain(secret);
    expect(init.redirect).toBe("error");
  });
});
