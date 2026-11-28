import { describe, expect, it } from "vitest";
import {
  assertPasswordPolicy,
  hashPassword,
  PasswordPolicyError,
  verifyPassword,
} from "../../src/security/passwords.js";
import {
  readSessionCookie,
  generateSessionTokens,
  SESSION_COOKIE_NAME,
} from "../../src/security/sessions.js";
import { assertSafeMetadata } from "../../src/services/audit.js";
import { parseInput, parseUuid } from "../../src/lib/validate.js";
import { createApplicationBody } from "../../src/routes/schemas.js";
import { GatewayError } from "../../src/lib/errors.js";

describe("password policy", () => {
  it("rejects passwords shorter than 12 characters", () => {
    expect(() => assertPasswordPolicy("short-pass", "owner@example.com")).toThrow(PasswordPolicyError);
  });

  it("rejects passwords longer than 128 characters", () => {
    expect(() => assertPasswordPolicy("x".repeat(129), "owner@example.com")).toThrow(PasswordPolicyError);
  });

  it("rejects a password containing the account name", () => {
    expect(() => assertPasswordPolicy("usman-is-the-owner", "usman@example.com")).toThrow(/account name/);
  });

  it("does not apply the account-name rule to very short local parts", () => {
    expect(() => assertPasswordPolicy("correct-horse-battery", "a@example.com")).not.toThrow();
  });

  it("accepts a long, unrelated passphrase", () => {
    expect(() => assertPasswordPolicy("correct-horse-battery-staple", "owner@example.com")).not.toThrow();
  });
});

describe("Argon2id password hashing", () => {
  it("stores an Argon2id hash, not the password", async () => {
    const password = "a-long-test-passphrase-2026";
    const stored = await hashPassword(password);
    expect(stored.startsWith("$argon2id$")).toBe(true);
    expect(stored).not.toContain(password);
  });

  it("verifies the right password and rejects others", async () => {
    const stored = await hashPassword("a-long-test-passphrase-2026");
    expect(await verifyPassword(stored, "a-long-test-passphrase-2026")).toBe(true);
    expect(await verifyPassword(stored, "a-long-test-passphrase-2027")).toBe(false);
  });

  it("returns false for a malformed stored hash instead of throwing", async () => {
    expect(await verifyPassword("not-a-hash", "anything-at-all-here")).toBe(false);
  });

  it("refuses inputs over the maximum length without hashing them", async () => {
    const stored = await hashPassword("a-long-test-passphrase-2026");
    expect(await verifyPassword(stored, "x".repeat(200))).toBe(false);
  });
});

describe("session tokens and cookies", () => {
  it("generates 43-character base64url tokens with distinct CSRF tokens", () => {
    const tokens = generateSessionTokens();
    expect(tokens.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokens.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokens.token).not.toBe(tokens.csrfToken);
    expect(tokens.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokens.tokenHash).not.toContain(tokens.token);
  });

  it("reads the session cookie from a multi-cookie header", () => {
    const token = generateSessionTokens().token;
    const header = `theme=dark; ${SESSION_COOKIE_NAME}=${token}; other=1`;
    expect(readSessionCookie(header)).toBe(token);
  });

  it("ignores malformed or missing session cookies", () => {
    expect(readSessionCookie(undefined)).toBeUndefined();
    expect(readSessionCookie(`${SESSION_COOKIE_NAME}=short`)).toBeUndefined();
    // Long but under the 4 KB header cap: the valid token is still found.
    expect(readSessionCookie(`${SESSION_COOKIE_NAME}=${"a".repeat(43)}; x=${"b".repeat(3000)}`)).toBe(
      "a".repeat(43),
    );
    // Over the cap: refused outright.
    expect(
      readSessionCookie(`${SESSION_COOKIE_NAME}=${"a".repeat(43)}; x=${"b".repeat(5000)}`),
    ).toBeUndefined();
    expect(readSessionCookie("other=value")).toBeUndefined();
  });
});

describe("audit metadata guard", () => {
  it("accepts safe metadata", () => {
    expect(() => assertSafeMetadata({ slug: "crm", changedFields: ["name"], enabled: true })).not.toThrow();
  });

  it.each([
    "apiKey",
    "secret",
    "password",
    "token",
    "secretHash",
    "api_key",
    "providerSecret",
    "prompt",
    "messageContent",
  ])("refuses the sensitive key %s", (key) => {
    expect(() => assertSafeMetadata({ [key]: "value" })).toThrow(/not allowed/);
  });

  it("refuses oversized string values", () => {
    expect(() => assertSafeMetadata({ note: "x".repeat(201) })).toThrow(/too long/);
  });

  it("refuses too many keys", () => {
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, i]));
    expect(() => assertSafeMetadata(many)).toThrow(/too many keys/);
  });
});

describe("input validation", () => {
  it("rejects unknown fields in strict bodies", () => {
    expect(() =>
      parseInput(createApplicationBody, { name: "CRM", slug: "crm", description: "", applicationId: "x" }),
    ).toThrow(GatewayError);
  });

  it("names the invalid field but never echoes the value", () => {
    try {
      parseInput(createApplicationBody, { name: "CRM", slug: "Bad Slug!", description: "" });
      throw new Error("expected validation failure");
    } catch (error) {
      expect(error).toBeInstanceOf(GatewayError);
      const message = (error as GatewayError).message;
      expect(message).toContain("slug");
      expect(message).not.toContain("Bad Slug");
    }
  });

  it("accepts only well-formed UUIDs", () => {
    expect(parseUuid("0f8fad5b-d9cb-469f-a165-70867728950e")).toBe("0f8fad5b-d9cb-469f-a165-70867728950e");
    expect(() => parseUuid("1 OR 1=1")).toThrow(GatewayError);
    expect(() => parseUuid("not-a-uuid")).toThrow(GatewayError);
  });
});
