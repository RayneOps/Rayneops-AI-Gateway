import { randomBytes } from "node:crypto";
import { sha256Hex } from "./client-keys.js";

/**
 * Admin session tokens.
 *
 * - Session token: 32 random bytes (256 bits), sent only in an HttpOnly cookie.
 * - CSRF token: 32 random bytes, returned to the authenticated admin UI in a JSON body and
 *   required in the X-CSRF-Token header on state-changing requests.
 * - The database stores SHA-256 hashes of both. SHA-256 (not a slow hash) is appropriate here
 *   because the tokens are already high-entropy random values, not human passwords.
 */

export const SESSION_COOKIE_NAME = "rayneops_admin";
export const CSRF_HEADER_NAME = "x-csrf-token";

/** Absolute lifetime of a session, regardless of activity. */
export const SESSION_ABSOLUTE_TTL_MS = 8 * 60 * 60 * 1000;
/** Idle timeout: a session unused for this long is rejected. */
export const SESSION_IDLE_TTL_MS = 60 * 60 * 1000;

export interface NewSessionTokens {
  token: string;
  tokenHash: string;
  csrfToken: string;
  csrfTokenHash: string;
}

export function generateSessionTokens(): NewSessionTokens {
  const token = randomBytes(32).toString("base64url");
  const csrfToken = randomBytes(32).toString("base64url");
  return {
    token,
    tokenHash: sha256Hex(token),
    csrfToken,
    csrfTokenHash: sha256Hex(csrfToken),
  };
}

/** Extract the session token from a Cookie header value. Returns undefined if absent or malformed. */
export function readSessionCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader || cookieHeader.length > 4096) return undefined;
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE_NAME) {
      const value = rest.join("=");
      // Base64url, 43 characters for 32 bytes. Anything else is not a valid token.
      return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
    }
  }
  return undefined;
}
