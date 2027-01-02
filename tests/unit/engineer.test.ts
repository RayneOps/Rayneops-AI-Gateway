import { it, expect, vi, afterEach } from "vitest";
import { NvidiaAdapter } from "../../src/providers/nvidia/nvidia-adapter.js";
import { chatCompletionBody } from "../../src/routes/schemas.js";
const model = "nvidia/nemotron-3-ultra-550b-a55b";
const payload = {
  model,
  messages: [
    { role: "system", content: "JSON" },
    { role: "user", content: "synthetic" },
  ],
  response_format: { type: "json_object" },
  max_tokens: 4096,
  stream: false,
};
const request = { ...payload, model: "rayneops-engineer" };
const input = { ...chatCompletionBody.parse(request), model };
async function invoke() {
  const a = new NvidiaAdapter();
  await a.initialize({ apiKey: crypto.randomUUID() });
  return a.chatCompletion(input);
}
afterEach(() => vi.unstubAllGlobals());
it.each([
  ["{}", "stop", ""],
  ["[]", "stop", "non_object"],
  ["", "stop", "empty_content"],
  ["{", "stop", "malformed_content"],
  ["{}", "length", "finish_length"],
  ["{}", "content_filter", "finish_content_filter"],
  ["a".repeat(132000), "stop", "oversized_response"],
])("object result %#", async (content, finish, code) => {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    expect(new Headers(init.headers).has("authorization")).toBe(true);
    expect(JSON.parse(String(init.body))).toMatchObject(payload);
    return Response.json({
      id: "abc",
      created: 1,
      model,
      object: "chat.completion",
      choices: [
        { index: 0, finish_reason: finish, message: { role: "assistant", content, reasoning: "hidden" } },
      ],
    });
  });
  if (code) await expect(invoke()).rejects.toMatchObject({ code });
  else expect((await invoke()).choices[0]?.message).toEqual({ role: "assistant", content: "{}" });
});
it.each([401, 403, 410, 429, 500, 503])("rejects %i", async (status) => {
  vi.stubGlobal("fetch", async () => new Response("private", { status }));
  await expect(invoke()).rejects.toThrow();
});
it("rejects schema and streaming", () => {
  expect(chatCompletionBody.safeParse({ ...request, stream: true }).success).toBe(false);
  expect(chatCompletionBody.safeParse({ ...request, response_format: { type: "json_schema" } }).success).toBe(
    false,
  );
});
it.each([true, false])("propagates cancellation and timeout %s", async (cancel) => {
  const a = new NvidiaAdapter();
  await a.initialize({ apiKey: crypto.randomUUID(), timeoutMs: 30 });
  const ctrl = new AbortController();
  vi.stubGlobal(
    "fetch",
    (_: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error()))),
  );
  const pending = a.chatCompletion({ ...input, signal: ctrl.signal });
  if (cancel) ctrl.abort();
  await expect(pending).rejects.toThrow();
});

it.each(["malformed_envelope", "unexpected_model", "unexpected_envelope"])(
  "rejects %s without leaking provider data",
  async (code) => {
    vi.stubGlobal("fetch", async () =>
      code === "malformed_envelope"
        ? new Response("{")
        : Response.json({
            id: "ok",
            created: 1,
            object: "chat.completion",
            model: code === "unexpected_model" ? "other" : model,
            choices:
              code === "unexpected_envelope"
                ? []
                : [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "{}" } }],
            usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
          }),
    );
    await expect(invoke()).rejects.toMatchObject({
      code,
      ...(code === "malformed_envelope" ? {} : { measured: { total_tokens: 5 } }),
    });
  },
);
