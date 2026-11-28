import type { FastifyInstance } from "fastify";
import {
  requireAdminSession,
  requireAllowedOriginForUnsafeMethods,
  setSessionCookie,
  clearSessionCookie,
} from "../../auth/admin-auth.js";
import { parseInput, parseUuid } from "../../lib/validate.js";
import {
  changePassword,
  listSessions,
  login,
  logout,
  revokeSession,
  rotateCsrfToken,
} from "../../services/admin-auth.js";
import type { Services } from "../../services/index.js";
import { changePasswordBody, emptyBody, loginBody } from "../schemas.js";

/**
 * Owner authentication routes, mounted at /admin/api/v1.
 *
 * Public (no session yet):  POST /auth/login
 * Session required:         everything else
 */
export async function registerAdminAuthRoutes(app: FastifyInstance, services: Services): Promise<void> {
  // Origin check applies to every state-changing admin request, including login.
  app.addHook("onRequest", requireAllowedOriginForUnsafeMethods(services));

  // Per-IP rate limit on login. This is a basic brake; account lockout is the stronger control.
  app.post(
    "/auth/login",
    {
      config: {
        rateLimit: {
          max: services.adminLoginRateLimit,
          timeWindow: "15 minutes",
        },
      },
    },
    async (request, reply) => {
      const body = parseInput(loginBody, request.body);
      const result = await login(services.db, body.email, body.password, request.id);
      setSessionCookie(reply, services, result.sessionToken, result.expiresAt);
      return {
        admin: result.admin,
        csrfToken: result.csrfToken,
        expiresAt: result.expiresAt.toISOString(),
      };
    },
  );

  // Everything below requires a valid owner session.
  await app.register(async (protectedScope) => {
    protectedScope.addHook("onRequest", requireAdminSession(services));

    protectedScope.get("/auth/session", async (request) => {
      return { admin: { id: request.admin!.userId, email: request.admin!.email } };
    });

    protectedScope.post("/auth/logout", async (request, reply) => {
      parseInput(emptyBody, request.body ?? {});
      await logout(services.db, request.admin!.sessionId, request.admin!, request.id);
      clearSessionCookie(reply, services);
      reply.code(204);
      return null;
    });

    protectedScope.post("/auth/csrf-token", async (request) => {
      parseInput(emptyBody, request.body ?? {});
      const csrfToken = await rotateCsrfToken(services.db, request.admin!, request.id);
      return { csrfToken };
    });

    protectedScope.post("/auth/password", async (request, reply) => {
      const body = parseInput(changePasswordBody, request.body);
      await changePassword(services.db, request.admin!, body.currentPassword, body.newPassword, request.id);
      reply.code(204);
      return null;
    });

    protectedScope.get("/sessions", async (request) => {
      return { data: await listSessions(services.db, request.admin!) };
    });

    protectedScope.post("/sessions/:id/revoke", async (request, reply) => {
      const id = parseUuid((request.params as { id: string }).id, "session id");
      parseInput(emptyBody, request.body ?? {});
      await revokeSession(services.db, id, request.admin!, request.id);
      if (id === request.admin!.sessionId) clearSessionCookie(reply, services);
      reply.code(204);
      return null;
    });
  });
}
