import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Client API keys (RayneOps-issued, for internal applications only).
 *
 * Format:  rop_live_<public_id>_<secret>
 *   - "rop_live_"  : recognisable prefix (identification only, never authentication)
 *   - public_id    : 12 lowercase hex characters (48 random bits), stored in plaintext as a lookup handle
 *   - secret       : 43 base64url characters (256 random bits), stored only as a keyed HMAC
 *
 * The fixed lengths make parsing unambiguous, even though base64url may contain "_".
 *
 * Verification uses the server-side pepper (CLIENT_KEY_PEPPER). Without the pepper, a leaked
 * database row cannot be used to test guesses against the secret.
 */

export const KEY_PREFIX = "rop_live_";
const PUBLIC_ID_HEX_LENGTH = 12;
const SECRET_BYTES = 32;
const KEY_PATTERN = /^rop_live_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/;

export interface GeneratedClientKey {
  /** The complete key. Show it to the operator exactly once. Never store it. */
  plaintext: string;
  publicId: string;
  secretHash: string;
}

/** Generate a new key and its storable hash. Uses the OS CSPRNG via node:crypto. */
export function generateClientKey(pepper: string): GeneratedClientKey {
  const publicId = randomBytes(PUBLIC_ID_HEX_LENGTH / 2).toString("hex");
  const secret = randomBytes(SECRET_BYTES).toString("base64url");
  return {
    plaintext: `${KEY_PREFIX}${publicId}_${secret}`,
    publicId,
    secretHash: hashSecret(secret, pepper),
  };
}

/** Keyed hash of a secret. Output is hex and always 64 characters. */
export function hashSecret(secret: string, pepper: string): string {
  return createHmac("sha256", pepper).update(secret, "utf8").digest("hex");
}

export interface ParsedClientKey {
  publicId: string;
  secret: string;
}

/** Split a presented key into its parts. Returns null for anything malformed. */
export function parseClientKey(presented: string): ParsedClientKey | null {
  // Reject oversized input before running any pattern match.
  if (presented.length > 128) return null;
  const match = KEY_PATTERN.exec(presented);
  if (!match || match[1] === undefined || match[2] === undefined) return null;
  return { publicId: match[1], secret: match[2] };
}

/** Constant-time comparison of two hex digests. Returns false on length mismatch without leaking timing. */
export function digestsEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // Compare against itself so the work done does not depend on the mismatch position.
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * A fixed, well-formed hash used when the public ID is unknown.
 * Verifying against it keeps the timing of "unknown key" close to "wrong secret".
 */
export function dummySecretHash(pepper: string): string {
  return hashSecret("dummy-secret-for-timing-equalisation", pepper);
}

/** SHA-256 of a value, hex encoded. Used for opaque values that do not need a pepper. */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
