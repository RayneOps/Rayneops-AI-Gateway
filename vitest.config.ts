import { defineConfig } from "vitest/config";

/**
 * Two test projects:
 *
 * - unit:        pure logic and the Phase 1 HTTP tests (no database). Fast; safe to run anywhere.
 * - integration: real PostgreSQL. Runs against a separate database named rayneops_gateway_test on the
 *                same server as the dev database, using the existing local .env credentials.
 *                Requires `docker compose up -d` and `npm run db:migrate` to have been run first.
 *
 * `npm test` runs both. `npm run test:unit` runs only the first.
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["tests/**/*.test.ts"],
          exclude: ["tests/integration/**"],
          environment: "node",
          env: { NODE_ENV: "test" },
          testTimeout: 10_000,
        },
      },
      {
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          environment: "node",
          env: { NODE_ENV: "test" },
          globalSetup: ["tests/integration/global-setup.ts"],
          // One database, shared state: run integration files one at a time to keep results deterministic.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
