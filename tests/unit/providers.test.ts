import { it, expect, vi, afterEach } from "vitest";
import { GeminiAdapter } from "../../src/providers/gemini/gemini-adapter.js";
import { NvidiaAdapter } from "../../src/providers/nvidia/nvidia-adapter.js";
import { OpenRouterAdapter } from "../../src/providers/openrouter/openrouter-adapter.js";
import { chatCompletionBody } from "../../src/routes/schemas.js";
import { normalizeResponse } from "../../src/providers/normalisation/transformers.js";
import { ProviderRegistryImpl } from "../../src/providers/registry/provider-registry.js";
import { MockAdapter } from "../../src/providers/mock.js";
afterEach(() => vi.unstubAllGlobals());
const body = { model: "fixture", messages: [{ role: "user", content: "hi" }], maxTokens: 8, top_p: 0.5 };
it.each([NvidiaAdapter, OpenRouterAdapter])("normalizes compatible requests and usage", async (Adapter) => {
  const adapter = new Adapter();
  await adapter.initialize({ apiKey: "fixture" });
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    expect(init.redirect).toBe("error");
    expect(JSON.parse(String(init.body))).toMatchObject({ top_p: 0.5, max_tokens: 8 });
    return Response.json({
      id: "abc",
      choices: [{ message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
    });
  });
  const response = await adapter.chatCompletion(chatCompletionBody.parse(body));
  expect(normalizeResponse(response, "alias", false).usage?.total_tokens).toBe(3);
  expect(() => normalizeResponse(response, "alias", true)).toThrow();
});
it("transmits inline image bytes to Gemini and rejects remote URLs", async () => {
  const adapter = new GeminiAdapter();
  await adapter.initialize({ apiKey: "fixture" });
  const input = (url: string) => ({
    ...body,
    messages: [{ role: "user", content: [{ type: "image_url", image_url: { url } }] }],
  });
  expect(chatCompletionBody.safeParse(input("https://example.org")).success).toBe(false);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).not.toContain("key=");
    expect(JSON.parse(String(init.body)).contents[0].parts[0].inlineData).toEqual({
      mimeType: "image/png",
      data: "YWJj",
    });
    return Response.json({ candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }] });
  });
  await adapter.chatCompletion(chatCompletionBody.parse(input("data:image/png;base64,YWJj")));
});
it("refresh drops disabled aliases", () => {
  const registry = new ProviderRegistryImpl();
  registry.register(new MockAdapter());
  const m = { provider: "mock", alias: "test", enabled: true } as Parameters<
    typeof registry.setModelMap
  >[0][number];
  registry.setModelMap([m]);
  expect(registry.resolveModel("test")).toBeTruthy();
  registry.setModelMap([{ ...m, enabled: false }]);
  expect(registry.resolveModel("test")).toBeNull();
});
it("respects Retry-After without replay", async () => {
  const a = new NvidiaAdapter();
  await a.initialize({ apiKey: "fixture" });
  const fake = vi.fn(async () => new Response(null, { status: 429, headers: { "retry-after": "12" } }));
  vi.stubGlobal("fetch", fake);
  await expect(a.chatCompletion(chatCompletionBody.parse(body))).rejects.toMatchObject({
    retryAfterMs: 12000,
  });
  expect(fake).toHaveBeenCalledTimes(1);
});
