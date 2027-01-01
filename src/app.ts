import { readFile } from "node:fs/promises";
import Fastify, { type FastifyInstance, type FastifyError } from "fastify";
import helmet from "@fastify/helmet";
import cors from "@fastify/cors";
import { randomUUID } from "node:crypto";
import type { AppConfig } from "./config/env.js";
import { buildLoggerOptions } from "./lib/logger.js";
import { GatewayError, toErrorEnvelope } from "./lib/errors.js";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import { registerHealthRoutes } from "./routes/health.js";
import { registerAdminAuthRoutes } from "./routes/admin/auth.js";
import { registerAdminResourceRoutes } from "./routes/admin/resources.js";
import { registerApplicationRoutes } from "./routes/v1.js";
import type { Services } from "./services/index.js";

export interface BuildAppOptions {
  config: AppConfig;
  /** Database probe. Injected so tests can run without a database. */
  checkDatabase: () => Promise<boolean>;
  /**
   * Phase 2 services (applications, keys, owner auth, models, audit).
   * Omit to run only the Phase 1 surface (health), which the original tests use.
   */
  services?: Services;
}

/** Accept a caller-supplied request ID only if it is a safe, bounded token. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Build the Fastify application without starting a network listener.
 * Keeping construction separate from listening makes the app easy to test
 * with fastify.inject().
 */
export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = options;

  const app = Fastify({
    logger: buildLoggerOptions(config.LOG_LEVEL),
    bodyLimit: config.BODY_LIMIT_BYTES,
    trustProxy: config.TRUST_PROXY,
    // Request IDs: reuse a caller ID only when it is well-formed; otherwise generate one.
    // We do not use Fastify's requestIdHeader option, because it would accept any value unchecked.
    genReqId: (req) => {
      const incoming = req.headers["x-request-id"];
      if (typeof incoming === "string" && SAFE_REQUEST_ID.test(incoming)) {
        return incoming;
      }
      return randomUUID();
    },
    // Hard limit on how long a request may take before the socket is closed.
    requestTimeout: 30_000,
    connectionTimeout: 310_000,

    keepAliveTimeout: 5_000,
  });

  // Echo the request ID back so clients can quote it when reporting problems.
  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-request-id", request.id);
  });

  // Security headers (HSTS, no-sniff, frame denial, etc.).
  await app.register(helmet, {
    // The gateway serves JSON and a small admin UI; a strict CSP is applied there in Phase 5.
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        connectSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        upgradeInsecureRequests: config.NODE_ENV === "production" ? [] : null,
        frameAncestors: ["'none'"],
      },
    },
    strictTransportSecurity:
      config.NODE_ENV === "production" ? { maxAge: 31536000, includeSubDomains: true } : false,
  });

  // Restrictive CORS: only explicitly listed origins. An empty list means no browser access.
  // credentials: true lets the admin UI send its session cookie cross-origin. This is safe only
  // because the origin list is explicit (a wildcard with credentials is never configured).
  await app.register(cors, {
    origin: config.CORS_ALLOWED_ORIGINS.length > 0 ? config.CORS_ALLOWED_ORIGINS : false,
    methods: ["GET", "POST", "PATCH", "DELETE"],
    allowedHeaders: ["Authorization", "Content-Type", "X-Request-Id", "X-CSRF-Token"],
    exposedHeaders: ["X-Request-Id"],
    credentials: config.CORS_ALLOWED_ORIGINS.length > 0,
    maxAge: 600,
  });

  // Reject request bodies that are not JSON, so routes get a predictable input type.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => {
    try {
      done(null, body === "" ? undefined : JSON.parse(body as string));
    } catch {
      const error = new GatewayError(
        400,
        "invalid_request_error",
        "invalid_json",
        "Request body is not valid JSON.",
      );
      done(error, undefined);
    }
  });

  // Uniform error envelope. Never expose stack traces or internal details.
  app.setErrorHandler((error: FastifyError | GatewayError, request, reply) => {
    if (error instanceof GatewayError) {
      return reply
        .code(error.statusCode)
        .send(toErrorEnvelope(error.type, error.code, error.message, request.id));
    }

    // Rate limiting (429) uses the same envelope as other errors.
    if (error.statusCode === 429) {
      return reply
        .code(429)
        .send(
          toErrorEnvelope(
            "rate_limit_error",
            "too_many_requests",
            "Too many requests. Try again later.",
            request.id,
          ),
        );
    }

    // Fastify validation and parser errors carry a 4xx status and a safe message.
    if (typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500) {
      const code = error.code === "FST_ERR_CTP_BODY_TOO_LARGE" ? "payload_too_large" : "invalid_request";
      const message =
        code === "payload_too_large"
          ? `Request body exceeds the ${config.BODY_LIMIT_BYTES} byte limit.`
          : "The request could not be processed.";
      const status = code === "payload_too_large" ? 413 : error.statusCode;
      return reply.code(status).send(toErrorEnvelope("invalid_request_error", code, message, request.id));
    }

    // Anything else is an internal error. Log the detail server-side only.
    request.log.error({ errorName: error.name }, "unhandled error");
    return reply
      .code(500)
      .send(toErrorEnvelope("internal_error", "internal_error", "An internal error occurred.", request.id));
  });

  app.setNotFoundHandler((request, reply) => {
    reply
      .code(404)
      .send(
        toErrorEnvelope("not_found_error", "route_not_found", "No route matches this request.", request.id),
      );
  });

  await registerHealthRoutes(app, { checkDatabase: options.checkDatabase });

  const services = options.services;
  if (services) {
    // Cookie parsing for admin sessions. Cookies are never signed or trusted for authorization by themselves:
    // the session token is looked up in the database on every request.
    await app.register(cookie);
    app.addHook("onRequest", async (req, res) => {
      if (req.url.startsWith("/admin")) res.header("Cache-Control", "no-store");
    });
    for (const [url, file, type] of [
      ["/admin", "index.html", "text/html"],
      ["/admin/ui.js", "ui.js", "text/javascript"],
      ["/admin/ui.css", "ui.css", "text/css"],
    ] as const) {
      app.get(url, async (_, reply) =>
        reply.type(type + "; charset=utf-8").send(await readFile("src/admin/" + file)),
      );
    }

    // Rate limiting is opt-in per route (global: false), so it cannot accidentally throttle /health.
    await app.register(rateLimit, { global: false });

    await app.register(
      async (scope) => {
        await registerAdminAuthRoutes(scope, services);
        await registerAdminResourceRoutes(scope, services);
      },
      { prefix: "/admin/api/v1" },
    );

    await app.register(async (scope) => registerApplicationRoutes(scope, services), { prefix: "/v1" });
  }

  return app;
}
