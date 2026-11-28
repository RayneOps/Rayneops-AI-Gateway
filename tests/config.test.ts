import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config/env.js";

const validEnv = {
  DATABASE_URL: "postgres://rayneops_app:not-a-real-password@127.0.0.1:5432/rayneops_gateway",
  // Test-only pepper. Never a real value.
  CLIENT_KEY_PEPPER: "test-only-pepper-0123456789abcdefghijklmnop",
};

describe("loadConfig", () => {
  it("applies safe defaults when optional values are missing", () => {
    const config = loadConfig(validEnv);
    expect(config.PORT).toBe(3000);
    expect(config.HOST).toBe("127.0.0.1");
    expect(config.BODY_LIMIT_BYTES).toBe(1024 * 1024);
    expect(config.CORS_ALLOWED_ORIGINS).toEqual([]);
    expect(config.TRUST_PROXY).toBe(false);
  });

  it("parses comma-separated CORS origins", () => {
    const config = loadConfig({ ...validEnv, CORS_ALLOWED_ORIGINS: "https://a.example, https://b.example" });
    expect(config.CORS_ALLOWED_ORIGINS).toEqual(["https://a.example", "https://b.example"]);
  });

  it("rejects a missing DATABASE_URL", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it("rejects a database URL with the wrong scheme", () => {
    expect(() => loadConfig({ DATABASE_URL: "mysql://user:pw@host/db" })).toThrow(/DATABASE_URL/);
  });

  it("rejects an out-of-range port", () => {
    expect(() => loadConfig({ ...validEnv, PORT: "70000" })).toThrow(/PORT/);
  });

  it("never echoes submitted values in error messages", () => {
    const secretLike = "SUPER-SECRET-VALUE-123";
    try {
      loadConfig({ DATABASE_URL: "not-a-url", PORT: secretLike });
      throw new Error("expected failure");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).not.toContain(secretLike);
      expect((error as Error).message).not.toContain("not-a-url");
    }
  });

  it("refuses a wildcard CORS origin in production", () => {
    expect(() => loadConfig({ ...validEnv, NODE_ENV: "production", CORS_ALLOWED_ORIGINS: "*" })).toThrow(
      /wildcard/,
    );
  });
});
