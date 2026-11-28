import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config/env.js";

const baseEnv = {
  DATABASE_URL: "postgres://rayneops_app:not-a-real-password@127.0.0.1:5432/rayneops_gateway",
  LOG_LEVEL: "silent",
  // Test-only pepper. Never a real value.
  CLIENT_KEY_PEPPER: "test-only-pepper-0123456789abcdefghijklmnop",
};

const openApps: FastifyInstance[] = [];

/** Build an app with a fake database probe. No real database is used in these tests. */
async function makeApp(overrides: Record<string, string> = {}, dbUp = true): Promise<FastifyInstance> {
  const config = loadConfig({ ...baseEnv, ...overrides });
  const app = await buildApp({ config, checkDatabase: async () => dbUp });
  await app.ready();
  openApps.push(app);
  return app;
}

afterEach(async () => {
  while (openApps.length > 0) {
    await openApps.pop()?.close();
  }
});

describe("GET /health", () => {
  it("returns 200 with coarse status only", async () => {
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", checks: { database: "up" } });
  });

  it("does not expose versions, hostnames or connection details", async () => {
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.body).not.toMatch(/postgres|127\.0\.0\.1|version|rayneops_app/i);
  });

  it("returns 503 degraded when the database is down", async () => {
    const app = await makeApp({}, false);
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: "degraded", checks: { database: "down" } });
  });
});

describe("request IDs", () => {
  it("generates a request ID when none is supplied", async () => {
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("reuses a well-formed caller-supplied request ID", async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: "GET",
      url: "/health",
      headers: { "x-request-id": "client-req-12345" },
    });
    expect(res.headers["x-request-id"]).toBe("client-req-12345");
  });

  it("replaces a malformed caller-supplied request ID (log-injection defence)", async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: "GET",
      url: "/health",
      headers: { "x-request-id": "bad id INJECTED" },
    });
    expect(res.headers["x-request-id"]).not.toContain("INJECTED");
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("error envelope", () => {
  it("returns a documented 404 envelope with request_id", async () => {
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: "/does-not-exist" });
    expect(res.statusCode).toBe(404);
    const body = res.json();
    expect(body.error.type).toBe("not_found_error");
    expect(body.error.code).toBe("route_not_found");
    expect(body.error.request_id).toBe(res.headers["x-request-id"]);
    expect(res.body).not.toMatch(/stack|\.ts:\d+/i);
  });

  it("rejects malformed JSON with 400 and no internal detail", async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/does-not-exist",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("invalid_json");
    expect(res.body).not.toMatch(/stack|SyntaxError/i);
  });

  it("rejects bodies over the configured limit with 413", async () => {
    const app = await makeApp({ BODY_LIMIT_BYTES: "1024" });
    const res = await app.inject({
      method: "POST",
      url: "/does-not-exist",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ data: "x".repeat(5000) }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe("payload_too_large");
  });
});

describe("security headers and CORS", () => {
  it("sets nosniff and frame protections", async () => {
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBeDefined();
  });

  it("does not grant CORS to arbitrary origins by default", async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://evil.example" },
    });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("allows only explicitly configured origins", async () => {
    const app = await makeApp({ CORS_ALLOWED_ORIGINS: "https://admin.rayneops.example" });
    const allowed = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://admin.rayneops.example" },
    });
    expect(allowed.headers["access-control-allow-origin"]).toBe("https://admin.rayneops.example");
    const denied = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://evil.example" },
    });
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
