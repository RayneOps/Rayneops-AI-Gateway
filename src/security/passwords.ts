import { hash, verify, Algorithm, type Options } from "@node-rs/argon2";
import { GatewayError } from "../lib/errors.js";

/**
 * Owner password hashing with Argon2id.
 *
 * Parameters follow the OWASP Password Storage Cheat Sheet minimum for Argon2id
 * (19 MiB memory, 2 iterations, parallelism 1). Raising them later only affects new hashes;
 * existing hashes keep their own parameters, which are stored inside the hash string.
 */
const ARGON2_OPTIONS: Options = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

export const PASSWORD_MIN_LENGTH = 12;
// Argon2 has no hard input limit, but very long inputs are a denial-of-service vector.
export const PASSWORD_MAX_LENGTH = 128;

/** A rule violation the caller can fix. Reaches the client as a 400 with a clear message. */
export class PasswordPolicyError extends GatewayError {
  constructor(message: string) {
    super(400, "invalid_request_error", "password_policy_failed", message);
    this.name = "PasswordPolicyError";
  }
}

/** Enforce length rules. Complexity rules are deliberately omitted (length matters more). */
export function assertPasswordPolicy(password: string, email: string): void {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new PasswordPolicyError(`Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new PasswordPolicyError(`Password must be at most ${PASSWORD_MAX_LENGTH} characters.`);
  }
  // Only check account names long enough to be meaningful (short names match too many passwords).
  const localPart = (email.split("@")[0] ?? "").toLowerCase();
  if (localPart.length >= 3 && password.toLowerCase().includes(localPart)) {
    throw new PasswordPolicyError("Password must not contain the account name.");
  }
}

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

/**
 * Verify a password against a stored hash. Never throws for a wrong password.
 * Returns false for malformed hashes too, so a corrupted row cannot crash login.
 */
export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  if (password.length > PASSWORD_MAX_LENGTH) return false;
  try {
    return await verify(storedHash, password);
  } catch {
    return false;
  }
}

/**
 * A valid Argon2id hash of a random value. Login checks run against it when no account exists,
 * so "unknown email" and "wrong password" take similar time.
 */
let dummyHashPromise: Promise<string> | undefined;
export function dummyPasswordHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(`dummy-${Math.random()}-${Date.now()}`);
  return dummyHashPromise;
}
