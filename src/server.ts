import "dotenv/config";
import { loadConfig, ConfigError } from "./config/env.js";
import { createDatabase, pingDatabase } from "./db/client.js";
import { buildApp } from "./app.js";
import { listModels } from "./services/models.js";
import { ProviderRegistryImpl } from "./providers/registry/provider-registry.js";
import {
  initializeProviderAdapters,
  updateProviderModelMap,
  shutdownProviderAdapters,
} from "./providers/providers.js";

/**
 * Process entry point.
 *
 * Startup order: validate configuration -> connect to the database -> build the app -> initialize providers -> listen.
 * Shutdown: on SIGINT/SIGTERM stop accepting requests, shutdown providers, then close the database pool.
 */
async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    // Print the validation summary (names only, no values) and exit.
    console.error(error instanceof ConfigError ? error.message : "Configuration failed to load.");
    process.exitCode = 1;
    return;
  }

  const database = createDatabase(config.DATABASE_URL);

  // Create provider registry
  const providerRegistry: ProviderRegistryImpl = new ProviderRegistryImpl();

  await initializeProviderAdapters(config, providerRegistry);
  // Load models from database and update provider registry
  const models = await listModels(database.orm);
  updateProviderModelMap(providerRegistry, models);

  const app = await buildApp({
    config,
    checkDatabase: () =>
      pingDatabase(database.sql, 2000, (error) => {
        // Log the error class and message only (no connection string, no credentials).
        app.log.warn({ errorName: error.name }, "database health check failed");
      }),
    services: {
      db: database.orm,
      clientKeyPepper: config.CLIENT_KEY_PEPPER,
      adminLoginRateLimit: config.ADMIN_LOGIN_RATE_LIMIT,
      secureCookies: config.NODE_ENV === "production",
      allowedOrigins: config.CORS_ALLOWED_ORIGINS,
      rawDatabase: database,
      providerRegistry,
      timeout: config.PROVIDER_TIMEOUT_MS,
      retries: config.PROVIDER_MAX_RETRIES,
      live: config.AUTHORIZED_FREE_MODELS.split(","),
    },
  });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, "shutting down");
    await app.close();
    await shutdownProviderAdapters(providerRegistry);
    await database.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((error: unknown) => {
  console.error("Fatal startup error:", error instanceof Error ? error.name : "unknown");
  process.exitCode = 1;
});
