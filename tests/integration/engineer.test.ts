import { it, expect } from "vitest";
import { createHarness, adminHeaders, loginOwner, unique } from "./harness.js";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { NvidiaAdapter } from "../../src/providers/nvidia/nvidia-adapter.js";
it("requires grant, external permission and exact allowlist before object transport", async () => {
  const h = await createHarness();
  const id = "nvidia/nemotron-3-ultra-550b-a55b",
    alias = "rayneops-engineer";
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    req.resume();
    const content = JSON.stringify({
      version: "engineer.1",
      kind: "design",
      rationale: "Ideal divider",
      operations: [{ id: "a", action: "loaded", volts: 5, kohm: [2.2, 3.3, 4.7] }],
    });
    res.end(
      JSON.stringify({
        model: id,
        created: 1,
        id: "fixture",
        object: "chat.completion",
        usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      }),
    );
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    const adapter = new NvidiaAdapter();
    await adapter.initialize({
      apiKey: crypto.randomUUID(),
      baseUrl: "http://127.0.0.1:" + address.port + "/v1",
    });
    h.services.providerRegistry.register(adapter);
    const headers = adminHeaders(await loginOwner(h.app));
    async function admin(path: string, payload: object, method: "POST" | "PATCH" = "POST") {
      const result = await h.app.inject({ url: "/admin/api/v1" + path, headers, method, payload });
      expect(result.statusCode).toBeLessThan(300);
      return result.body ? result.json() : null;
    }
    const path =
      "/applications/" + (await admin("/applications", { name: "ForgeMind", slug: unique("engineer") })).id;
    const key = (await admin(path + "/keys", { name: "fixture" })).key;
    const m = await admin("/models", {
      alias,
      provider: "nvidia",
      providerModelId: id,
      displayName: "Ultra",
      enabled: true,
      capabilities: { chat: true, json: true, free: true, environment: "development" },
    });
    const send = () =>
      h.app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization: "Bearer " + key },
        payload: {
          model: alias,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: "fixture" }],
          max_tokens: 4096,
        },
      });
    h.services.live = ["nvidia/" + id];
    await admin(path + "/policy", { external: true }, "PATCH");
    expect((await send()).statusCode).toBeGreaterThanOrEqual(400);
    await admin(path + "/models/" + m.id, {});
    h.services.live = [id];
    expect((await send()).statusCode).toBe(503);
    h.services.live = ["nvidia/" + id];
    await admin(path + "/policy", { external: false }, "PATCH");
    expect((await send()).statusCode).toBe(503);
    expect(calls).toBe(0);
    await admin(path + "/policy", { external: true }, "PATCH");
    expect((await send()).statusCode).toBe(200);
    const events = (await h.app.inject({ url: "/admin/api/v1/operations", headers })).json().events;
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          modelAlias: alias,
          actualModel: id,
          provider: "nvidia",
          retries: 0,
          status: "success",
          totalTokens: 9,
        }),
      ]),
    );
    if (process.env.FORGE_BRIDGE) {
      const url = await h.app.listen({ host: "127.0.0.1", port: 0 });
      const child = spawn(process.env.FORGE_PYTHON || "python", [process.env.FORGE_BRIDGE], {
        stdio: "inherit",
        env: { ...process.env, RAYNEOPS_AI_BASE_URL: url + "/v1", RAYNEOPS_AI_API_KEY: key },
      });
      expect((await once(child, "exit"))[0]).toBe(0);
      expect(calls).toBe(2);
    }
  } finally {
    server.close();
    await h.close();
  }
}, 180000);
