import type { FastifyReply, FastifyRequest } from "fastify";
import { GatewayError } from "../lib/errors.js";
import { CSRF_HEADER_NAME, SESSION_COOKIE_NAME, readSessionCookie } from "../security/sessions.js";
import { digestsEqual, sha256Hex } from "../security/client-keys.js";
import { validateSession, type AdminPrincipal } from "../services/admin-auth.js";
import type { Services } from "../services/index.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Set by requireAdminSession. Never contains tokens or hashes. */
    admin?: AdminPrincipal;
  }
}

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Origin check for browser requests. A request with no Origin header is non-browser traffic
 * (for example curl) and is allowed through to the session check. A browser request from an
 * origin that is not explicitly allowed is refused.
 */
export function requireAllowedOriginForUnsafeMethods(services: Services) {
  return async function originHook(request: FastifyRequest): Promise<void> {
    if (!UNSAFE_METHODS.has(request.method)) return;
    const origin = request.headers.origin;
    if (origin === undefined) return;
    if (!services.allowedOrigins.includes(origin)) {
      throw new GatewayError(
        403,
        "permission_error",
        "origin_not_allowed",
        "This browser origin is not allowed.",
      );
    }
  };
}

/**
 * Authentication for owner administration routes (/admin/api/v1/*).
 *
 * - Credential: the HttpOnly session cookie only. Bearer tokens are ignored, so a client key
 *   can never call admin routes.
 * - Unsafe methods also require X-CSRF-Token, compared in constant time against the
 *   hash stored with the session. SameSite=Strict on the cookie is the first line of defence;
 *   this header is the second.
 */
export function requireAdminSession(services: Services) {
  return async function adminSessionHook(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const token = readSessionCookie(request.headers.cookie);
    if (!token) {
      throw new GatewayError(
        401,
        "authentication_error",
        "admin_authentication_required",
        "Owner sign-in is required.",
      );
    }

    const session = await validateSession(services.db, token);
    if (!session) {
      clearSessionCookie(reply, services);
      throw new GatewayError(
        401,
        "authentication_error",
        "admin_authentication_required",
        "Owner sign-in is required.",
      );
    }

    if (UNSAFE_METHODS.has(request.method)) {
      const csrf = request.headers[CSRF_HEADER_NAME];
      if (typeof csrf !== "string" || !digestsEqual(sha256Hex(csrf), session.csrfTokenHash)) {
        throw new GatewayError(
          403,
          "permission_error",
          "csrf_token_invalid",
          "The CSRF token is missing or invalid.",
        );
      }
    }

    request.admin = { userId: session.userId, email: session.email, sessionId: session.sessionId };
  };
}

export function setSessionCookie(
  reply: FastifyReply,
  services: Services,
  token: string,
  expiresAt: Date,
): void {
  reply.setCookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: services.secureCookies,
    sameSite: "strict",
    path: "/admin",
    expires: expiresAt,
  });
}

export function clearSessionCookie(reply: FastifyReply, services: Services): void {
  reply.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: services.secureCookies,
    sameSite: "strict",
    path: "/admin",
  });
}
