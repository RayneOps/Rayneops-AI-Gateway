import type { FastifyInstance } from "fastify";

export interface HealthDeps {
  /** Returns true when the database answers a trivial query. */
  checkDatabase: () => Promise<boolean>;
}

/**
 * GET /health (non-sensitive)
 *
 * Returns only coarse status values. It never reports versions, hostnames,
 * connection strings, or error details, because this endpoint may be reachable
 * by load balancers and monitoring systems.
 *
 * 200 = all dependencies up. 503 = at least one dependency down.
 */
export async function registerHealthRoutes(app: FastifyInstance, deps: HealthDeps): Promise<void> {
  app.route({
    method: "GET",
    url: "/ready",
    handler: async (_, reply) => {
      const ready = await deps.checkDatabase();
      return reply.code(ready ? 200 : 503).send({ ready });
    },
  });
  app.get("/health", async (_request, reply) => {
    const databaseUp = await deps.checkDatabase();
    const status = databaseUp ? "ok" : "degraded";
    reply.code(databaseUp ? 200 : 503);
    return {
      status,
      checks: {
        database: databaseUp ? "up" : "down",
      },
    };
  });
}
