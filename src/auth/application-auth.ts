import type { FastifyReply, FastifyRequest } from "fastify";
import { GatewayError } from "../lib/errors.js";
import {
  authenticateClientKey,
  invalidApiKeyError,
  type AuthenticatedContext,
} from "../services/client-keys.js";
import type { Services } from "../services/index.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Set by requireApplicationKey. Contains only application and key identifiers, never secrets. */
    gateway?: AuthenticatedContext;
  }
}

/**
 * Authentication for application routes (/v1/*).
 *
 * Accepts ONLY "Authorization: Bearer <client key>". It never reads admin session cookies,
 * so an admin session cannot be used to call application routes and vice versa.
 *
 * Error responses:
 * - No header:                       401 missing_credentials
 * - Malformed, unknown, wrong secret: 401 invalid_api_key (identical, by design)
 * - Revoked / expired (after the secret is proven): 401 api_key_revoked / api_key_expired
 * - Application disabled:             403 application_disabled
 */
export function requireApplicationKey(services: Services) {
  return async function applicationKeyHook(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const header = request.headers.authorization;
    if (typeof header !== "string" || header.length === 0) {
      reply.header("WWW-Authenticate", 'Bearer realm="rayneops-gateway"');
      throw new GatewayError(
        401,
        "authentication_error",
        "missing_credentials",
        "An Authorization header with a Bearer API key is required.",
      );
    }

    const match = /^Bearer ([^\s]+)$/.exec(header);
    if (!match || match[1] === undefined) {
      reply.header("WWW-Authenticate", 'Bearer realm="rayneops-gateway"');
      throw invalidApiKeyError();
    }

    try {
      request.gateway = await authenticateClientKey(services.db, services.clientKeyPepper, match[1]);
    } catch (error) {
      if (error instanceof GatewayError && error.statusCode === 401) {
        reply.header("WWW-Authenticate", 'Bearer realm="rayneops-gateway"');
      }
      throw error;
    }
  };
}
