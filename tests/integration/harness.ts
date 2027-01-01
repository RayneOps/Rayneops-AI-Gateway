import { ProviderRegistryImpl } from "../../src/providers/registry/provider-registry.js";
import { initializeProviderAdapters } from "../../src/providers/providers.js";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { createDatabase, pingDatabase, type Database } from "../../src/db/client.js";
import { loadConfig, type AppConfig } from "../../src/config/env.js";
import type { Services } from "../../src/services/index.js";
import { SESSION_COOKIE_NAME } from "../../src/security/sessions.js";
import { TEST_OWNER_EMAIL, TEST_OWNER_PASSWORD, testAppUrl, testPepper } from "./fixtures.js";

/**
 * Integration test harness: a real Fastify app wired to the test database.
 *
 * Each call creates its own connection pool. Call close() in afterAll.
 */

export interface Harness {
  app: FastifyInstance;
  database: Database;
  services: Services;
  config: AppConfig;
  close(): Promise<void>;
}

export interface HarnessOptions {
  adminLoginRateLimit?: number;
  allowedOrigins?: string[];
  secureCookies?: boolean;
}

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const config = loadConfig({
    NODE_ENV: "test",
    // Set TEST_LOG_LEVEL=error to see server-side error details while debugging a failing test.
    LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? "silent",
    DATABASE_URL: testAppUrl(),
    CLIENT_KEY_PEPPER: testPepper(),
    ADMIN_LOGIN_RATE_LIMIT: String(options.adminLoginRateLimit ?? 1000),
    CORS_ALLOWED_ORIGINS: (options.allowedOrigins ?? []).join(","),
  });
  const database = createDatabase(config.DATABASE_URL);
  const providerRegistry = new ProviderRegistryImpl();
  await initializeProviderAdapters(config, providerRegistry);
  const services: Services = {
    providerRegistry,
    db: database.orm,
    clientKeyPepper: config.CLIENT_KEY_PEPPER,
    adminLoginRateLimit: config.ADMIN_LOGIN_RATE_LIMIT,
    secureCookies: options.secureCookies ?? false,
    allowedOrigins: config.CORS_ALLOWED_ORIGINS,
    rawDatabase: database,
  };
  const app = await buildApp({
    config,
    checkDatabase: () => pingDatabase(database.sql),
    services,
  });
  await app.ready();
  return {
    app,
    database,
    services,
    config,
    close: async () => {
      await app.close();
      await database.close();
    },
  };
}

export interface OwnerSession {
  cookie: string;
  csrf: string;
}

/** Sign in as the test owner and return the cookie header and CSRF token. */
export async function loginOwner(
  app: FastifyInstance,
  email = TEST_OWNER_EMAIL,
  password = TEST_OWNER_PASSWORD,
): Promise<OwnerSession> {
  const res = await app.inject({
    method: "POST",
    url: "/admin/api/v1/auth/login",
    payload: { email, password },
  });
  if (res.statusCode !== 200) {
    throw new Error(`test login failed with status ${res.statusCode}`);
  }
  const setCookie = res.headers["set-cookie"];
  const header = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!header) throw new Error("login response did not set a cookie");
  const pair = header.split(";")[0];
  if (!pair || !pair.startsWith(`${SESSION_COOKIE_NAME}=`)) throw new Error("unexpected cookie name");
  return { cookie: pair, csrf: (res.json() as { csrfToken: string }).csrfToken };
}

/** Build the headers for an authenticated, state-changing admin request. */
export function adminHeaders(session: OwnerSession): Record<string, string> {
  return { cookie: session.cookie, "x-csrf-token": session.csrf, "content-type": "application/json" };
}

/** A unique suffix so repeated test runs never collide on slugs or emails. */
export function unique(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
