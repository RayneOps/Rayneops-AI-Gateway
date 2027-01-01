import { beforeAll, afterAll, it, expect } from "vitest";
import { createHarness, adminHeaders, loginOwner, unique, type Harness } from "./harness.js";
let h: Harness, headers: Record<string, string>, authorization: string, path: string;
async function admin(url: string, payload: object, method: "POST" | "PATCH" = "POST") {
  const res = await h.app.inject({ method, url: "/admin/api/v1" + url, headers, payload });
  expect(res.statusCode, res.statusCode >= 400 ? res.body : "").toBeLessThan(300);
  return res.body ? res.json() : null;
}
async function model(id: string, fallback?: string, grant = true) {
  const alias = "fixture-" + id;
  const existing = (await h.app.inject({ url: "/admin/api/v1/models", headers }))
    .json()
    .data.find((x: { alias: string }) => x.alias === alias);
  const m =
    existing ??
    (await admin("/models", {
      alias,
      provider: "mock",
      providerModelId: id,
      displayName: id,
      enabled: true,
      capabilities: fallback ? { fallback } : {},
    }));
  if (grant) await admin(path + "/models/" + m.id, {});
  return m;
}
function call(payload: object, url = "/chat/completions") {
  return h.app.inject({ url: "/v1" + url, method: "POST", payload, headers: { authorization } });
}
const chat = { model: "fixture-echo", messages: [{ role: "user", content: "Synthetic" }] };
beforeAll(async () => {
  h = await createHarness();
  headers = adminHeaders(await loginOwner(h.app));
  path = "/applications/" + (await admin("/applications", { name: "ProspectOS", slug: unique("rag") })).id;
  authorization = "Bearer " + (await admin(path + "/keys", { name: "fixture" })).key;
  await model("echo");
});
afterAll(async () => h.close());
it("CharAgent chat, JSON, SSE and strict input", async () => {
  expect((await call({ ...chat, max_tokens: 2 })).json().choices[0].message.content).toBe("Sy");
  expect(
    (await call({ ...chat, response_format: { type: "json_object" } })).json().choices[0].message.content,
  ).toBe('{"echo":"Synthetic"}');
  expect((await call({ ...chat, stream: true })).body).toContain("[DONE]");
  expect((await call({ ...chat, other: true })).statusCode).toBe(400);
  expect((await call({ ...chat, maxTokens: 1, max_tokens: 2 })).statusCode).toBe(400);
});
it("ProspectOS embedding space and rerank", async () => {
  await model("embedding");
  await model("rerank");
  expect(
    (await call({ model: "fixture-embedding", input: "query" }, "/embeddings")).json().data[0].embedding,
  ).toHaveLength(16);
  expect(
    (await call({ model: "fixture-rerank", query: "abc", documents: ["xyz", "abc"] }, "/rerank")).json()
      .results[0].index,
  ).toBe(1);
});
it("RayneOps Social fails over only on transient errors and checks grants", async () => {
  const outage = await model("outage", chat.model);
  await model("denied", chat.model);
  expect((await call({ ...chat, model: outage.alias })).json().model).toBe(outage.alias);
  expect((await call({ ...chat, model: "fixture-denied" })).statusCode).toBe(403);
  const res = await h.app.inject({ url: "/v1/usage", headers: { authorization } });
  expect(res.json().totalTokens).toBeGreaterThan(0);
  const m = await model("echo", undefined, false);
  await h.app.inject({
    method: "DELETE",
    url: "/admin/api/v1" + path + "/models/" + m.id,
    headers,
    payload: {},
  });
  expect((await call({ ...chat, model: outage.alias })).statusCode).toBe(403);
  await admin(path + "/models/" + m.id, {});
});
it("reserves atomically across simultaneous requests", async () => {
  path = "/applications/" + (await admin("/applications", { name: "Limits", slug: unique("limits") })).id;
  authorization = "Bearer " + (await admin(path + "/keys", { name: "test" })).key;
  await model("echo");
  await admin(path + "/policy", { rpm: 1 }, "PATCH");
  expect((await Promise.all([call(chat), call(chat)])).map((r) => r.statusCode).sort()).toEqual([200, 429]);
});

it("protects dashboard aggregates and returns stored trends", async () => {
  const url = "/admin/api/v1/operations";
  expect((await h.app.inject({ url })).statusCode).toBe(401);
  const response = await h.app.inject({ url, headers });
  expect(response.statusCode).toBe(200);
  expect(response.json().trends.length).toBeGreaterThan(0);
});

it("does not replay or mark an interrupted stream complete", async () => {
  const adapter = h.services.providerRegistry.get("mock")!;
  const original = adapter.chatCompletionStream;
  adapter.chatCompletionStream = async function* (r) {
    for await (const chunk of original.call(adapter, r)) {
      yield { ...chunk, choices: chunk.choices.map((c) => ({ ...c, finishReason: null })) };
      throw new Error("fixture disconnect");
    }
  };
  try {
    // Use a separate grant, independent of the one-request policy test.
    path = "/applications/" + (await admin("/applications", { name: "Stream", slug: unique("stream") })).id;
    authorization = "Bearer " + (await admin(path + "/keys", { name: "test" })).key;
    await model("echo");
    const result = await call({ ...chat, stream: true });
    expect(result.body).toContain("stream_interrupted");
    expect(result.body).not.toContain("[DONE]");
  } finally {
    adapter.chatCompletionStream = original;
  }
});
