import type { FastifyInstance } from "fastify";
import { requireApplicationKey } from "../auth/application-auth.js";
import { GatewayError } from "../lib/errors.js";
import { listPermittedModels } from "../services/models.js";
import type { Services } from "../services/index.js";
import { registerChatRoutes } from "./chat.js";

/**
 * Application routes, mounted at /v1.
 *
 * Every route here authenticates with a client API key. The application ID is taken from the
 * authenticated key, never from the path, query or body, so an application cannot ask for
 * another application's data by changing an identifier.
 */
export async function registerApplicationRoutes(app: FastifyInstance, services: Services): Promise<void> {
  await app.register(async (scope) => {
    scope.addHook("onRequest", requireApplicationKey(services));

    // Who am I? Returns only identifiers and names, never key hashes or secrets.
    scope.get("/me", async (request) => {
      const context = request.gateway;
      if (!context)
        throw new GatewayError(
          401,
          "authentication_error",
          "missing_credentials",
          "Authentication required.",
        );
      return {
        application: {
          id: context.application.id,
          slug: context.application.slug,
          name: context.application.name,
        },
        key: { id: context.key.id, name: context.key.name },
      };
    });

    // Models this application may use right now (enabled and permitted). OpenAI-compatible list shape.
    scope.get("/models", async (request) => {
      const context = request.gateway;
      if (!context)
        throw new GatewayError(
          401,
          "authentication_error",
          "missing_credentials",
          "Authentication required.",
        );
      const models = await listPermittedModels(services.db, context.application.id);
      return {
        object: "list",
        data: models.map((model) => ({
          id: model.alias,
          object: "model",
          owned_by: "rayneops",
        })),
      };
    });
  });

  // Chat completion routes
  await registerChatRoutes(app, services);
}
