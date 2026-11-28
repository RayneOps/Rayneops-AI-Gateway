import { describe, expect, it } from "vitest";
import {
  KEY_PREFIX,
  digestsEqual,
  generateClientKey,
  hashSecret,
  parseClientKey,
} from "../../src/security/client-keys.js";

const PEPPER = "unit-test-pepper-0123456789abcdefghijklmnop";

describe("client key generation", () => {
  it("produces the rop_live_<12 hex>_<43 base64url> format", () => {
    const key = generateClientKey(PEPPER);
    expect(key.plaintext.startsWith(KEY_PREFIX)).toBe(true);
    expect(key.plaintext).toMatch(/^rop_live_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
  });

  it("generates distinct keys on every call", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(generateClientKey(PEPPER).plaintext);
    expect(seen.size).toBe(200);
  });

  it("stores only a 64-character hex hash, never the secret", () => {
    const key = generateClientKey(PEPPER);
    const { secret } = parseClientKey(key.plaintext)!;
    expect(key.secretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(key.secretHash).not.toContain(secret);
    expect(key.secretHash).not.toBe(secret);
  });

  it("makes the hash depend on the pepper", () => {
    const secret = "A".repeat(43);
    expect(hashSecret(secret, PEPPER)).not.toBe(hashSecret(secret, PEPPER + "-other"));
  });
});

describe("client key parsing", () => {
  it("parses a well-formed key", () => {
    const key = generateClientKey(PEPPER);
    const parsed = parseClientKey(key.plaintext);
    expect(parsed?.publicId).toBe(key.publicId);
    expect(parsed?.secret.length).toBe(43);
  });

  it.each([
    ["empty string", ""],
    ["wrong prefix", "rop_test_aaaaaaaaaaaa_" + "A".repeat(43)],
    ["short public id", "rop_live_abc_" + "A".repeat(43)],
    ["uppercase public id", "rop_live_ABCDEF012345_" + "A".repeat(43)],
    ["short secret", "rop_live_0123456789ab_" + "A".repeat(20)],
    ["illegal character in secret", "rop_live_0123456789ab_" + "A".repeat(42) + "+"],
    ["bearer word included", "Bearer rop_live_0123456789ab_" + "A".repeat(43)],
    ["whitespace", "rop_live_0123456789ab_" + "A".repeat(42) + " "],
    ["oversized input", "rop_live_" + "a".repeat(500)],
  ])("rejects malformed input: %s", (_label, value) => {
    expect(parseClientKey(value)).toBeNull();
  });
});

describe("constant-time digest comparison", () => {
  it("returns true only for identical digests", () => {
    const a = hashSecret("x", PEPPER);
    expect(digestsEqual(a, hashSecret("x", PEPPER))).toBe(true);
    expect(digestsEqual(a, hashSecret("y", PEPPER))).toBe(false);
  });

  it("returns false for different lengths without throwing", () => {
    expect(digestsEqual("abcd", "abcdef")).toBe(false);
    expect(digestsEqual("", "abc")).toBe(false);
  });
});
