import { registerOperations } from "./operations.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { requireAdminSession, requireAllowedOriginForUnsafeMethods } from "../../auth/admin-auth.js";
import { parseInput, parseIntParam, parseUuid } from "../../lib/validate.js";
import { listAuditEvents, parseDateFilter } from "../../services/audit.js";
import {
  createApplication,
  getApplication,
  getApplicationActivity,
  listApplications,
  setApplicationStatus,
  updateApplication,
  type ApplicationStatus,
} from "../../services/applications.js";
import {
  getKey,
  getKeyUsage,
  issueKey,
  listKeys,
  revokeKey,
  rotateKey,
  type KeyRevocationReason,
} from "../../services/client-keys.js";
import {
  createModel,
  grantModelPermission,
  listModels,
  listPermittedModels,
  revokeModelPermission,
  updateModel,
} from "../../services/models.js";
import type { Services } from "../../services/index.js";
import {
  createApplicationBody,
  createModelBody,
  emptyBody,
  issueKeyBody,
  revokeKeyBody,
  rotateKeyBody,
  statusFilter,
  updateApplicationBody,
  updateModelBody,
} from "../schemas.js";

/**
 * Owner-only resource routes, mounted at /admin/api/v1.
 * Every route here runs behind requireAdminSession. Application keys cannot reach these routes.
 *
 * Authorization model: the owner may act on every application. Because there is one owner in this phase,
 * object-level checks reduce to "does the object exist". When more administrators are added, each route
 * must also check the administrator's role and scope.
 */

const idParam = (request: FastifyRequest, name = "id"): string =>
  parseUuid((request.params as Record<string, string>)[name] ?? "", name);

const listQuery = (request: FastifyRequest) => {
  const query = request.query as Record<string, unknown>;
  return {
    limit: parseIntParam(query.limit, 50, 1, 200),
    offset: parseIntParam(query.offset, 0, 0, 100_000),
  };
};

export async function registerAdminResourceRoutes(app: FastifyInstance, services: Services): Promise<void> {
  app.addHook("onRequest", requireAllowedOriginForUnsafeMethods(services));

  await app.register(async (scope) => {
    scope.addHook("onRequest", requireAdminSession(services));
    const db = services.db;
    registerOperations(scope, services);

    // ----- Applications -----------------------------------------------------------------

    scope.get("/applications", async (request) => {
      const query = request.query as Record<string, unknown>;
      const status =
        query.status === undefined
          ? undefined
          : (parseInput(statusFilter, query.status) as ApplicationStatus);
      const { limit, offset } = listQuery(request);
      return { data: await listApplications(db, { status, limit, offset }) };
    });

    scope.post("/applications", async (request, reply) => {
      const body = parseInput(createApplicationBody, request.body);
      const created = await createApplication(
        db,
        body,
        { type: "owner", id: request.admin!.userId },
        request.id,
      );
      reply.code(201);
      return created;
    });

    scope.get("/applications/:id", async (request) => {
      return getApplication(db, idParam(request));
    });

    scope.patch("/applications/:id", async (request) => {
      const body = parseInput(updateApplicationBody, request.body);
      return updateApplication(
        db,
        idParam(request),
        body,
        { type: "owner", id: request.admin!.userId },
        request.id,
      );
    });

    scope.post("/applications/:id/enable", async (request) => {
      parseInput(emptyBody, request.body ?? {});
      return setApplicationStatus(
        db,
        idParam(request),
        "active",
        { type: "owner", id: request.admin!.userId },
        request.id,
      );
    });

    scope.post("/applications/:id/disable", async (request) => {
      parseInput(emptyBody, request.body ?? {});
      return setApplicationStatus(
        db,
        idParam(request),
        "disabled",
        { type: "owner", id: request.admin!.userId },
        request.id,
      );
    });

    scope.get("/applications/:id/activity", async (request) => {
      return getApplicationActivity(db, idParam(request));
    });

    // ----- Application permitted models ---------------------------------------------------

    scope.get("/applications/:id/models", async (request) => {
      return { data: await listPermittedModels(db, idParam(request)) };
    });

    scope.post("/applications/:id/models/:modelId", async (request, reply) => {
      const applicationId = idParam(request, "id");
      const modelId = idParam(request, "modelId");
      parseInput(emptyBody, request.body ?? {});
      await grantModelPermission(
        db,
        applicationId,
        modelId,
        { type: "owner", id: request.admin!.userId },
        request.id,
      );
      reply.code(204);
      return null;
    });

    scope.delete("/applications/:id/models/:modelId", async (request, reply) => {
      const applicationId = idParam(request, "id");
      const modelId = idParam(request, "modelId");
      await revokeModelPermission(
        db,
        applicationId,
        modelId,
        { type: "owner", id: request.admin!.userId },
        request.id,
      );
      reply.code(204);
      return null;
    });

    // ----- Client API keys ------------------------------------------------------------------

    scope.get("/applications/:id/keys", async (request) => {
      return { data: await listKeys(db, idParam(request)) };
    });

    scope.post("/applications/:id/keys", async (request, reply) => {
      const body = parseInput(issueKeyBody, request.body);
      const issued = await issueKey(
        db,
        services.clientKeyPepper,
        { applicationId: idParam(request), name: body.name, expiresAt: body.expiresAt ?? null },
        { type: "owner", id: request.admin!.userId },
        request.id,
      );
      // The plaintext key appears in this response only. Clients must store it immediately.
      reply.header("Cache-Control", "no-store");
      reply.code(201);
      return { key: issued.key, metadata: issued.metadata };
    });

    scope.get("/keys/:id", async (request) => {
      return getKey(db, idParam(request));
    });

    scope.get("/keys/:id/usage", async (request) => {
      return getKeyUsage(db, idParam(request));
    });

    scope.post("/keys/:id/revoke", async (request) => {
      const body = parseInput(revokeKeyBody, request.body ?? {});
      return revokeKey(
        db,
        idParam(request),
        body.reason as KeyRevocationReason,
        { type: "owner", id: request.admin!.userId },
        request.id,
      );
    });

    scope.post("/keys/:id/rotate", async (request, reply) => {
      const body = parseInput(rotateKeyBody, request.body ?? {});
      const rotated = await rotateKey(
        db,
        services.clientKeyPepper,
        idParam(request),
        { name: body.name, expiresAt: body.expiresAt },
        { type: "owner", id: request.admin!.userId },
        request.id,
      );
      reply.header("Cache-Control", "no-store");
      reply.code(201);
      return { key: rotated.key, metadata: rotated.metadata };
    });

    // ----- Model registry -------------------------------------------------------------------

    scope.get("/models", async () => {
      return { data: await listModels(db) };
    });

    scope.post("/models", async (request, reply) => {
      const body = parseInput(createModelBody, request.body);
      const created = await createModel(db, body, { type: "owner", id: request.admin!.userId }, request.id);
      reply.code(201);
      return created;
    });

    scope.patch("/models/:id", async (request) => {
      const body = parseInput(updateModelBody, request.body);
      return updateModel(
        db,
        idParam(request),
        body,
        { type: "owner", id: request.admin!.userId },
        request.id,
      );
    });

    // ----- Audit log (read-only) ------------------------------------------------------------

    scope.get("/audit-events", async (request) => {
      const query = request.query as Record<string, unknown>;
      const { limit, offset } = listQuery(request);
      const action = typeof query.action === "string" && query.action.length > 0 ? query.action : undefined;
      const actorId = query.actorId === undefined ? undefined : parseUuid(String(query.actorId), "actorId");
      const data = await listAuditEvents(db, {
        action,
        actorId,
        from: parseDateFilter(typeof query.from === "string" ? query.from : undefined, "from"),
        to: parseDateFilter(typeof query.to === "string" ? query.to : undefined, "to"),
        limit,
        offset,
      });
      return { data, limit, offset };
    });
  });
}
