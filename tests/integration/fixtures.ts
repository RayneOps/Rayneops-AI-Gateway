import "dotenv/config";

/**
 * Shared integration-test configuration.
 *
 * - Connection details come from the same local .env file as the dev database, but target a
 *   separate database named rayneops_gateway_test. Dev data is never touched.
 * - Test owner credentials are fixed and TEST-ONLY. They are used only inside rayneops_gateway_test.
 */

export const TEST_DATABASE_NAME = "rayneops_gateway_test";
export const TEST_OWNER_EMAIL = "owner@test.example";
// Passwords must not contain the account name ("owner"), so the test passwords avoid it.
export const TEST_OWNER_PASSWORD = "test-admin-passphrase-2026";
export const TEST_OWNER_NEW_PASSWORD = "test-admin-new-passphrase-2026";

/** Replace the database name in a postgres:// URL, keeping credentials, host and port. */
export function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. Integration tests read it from the local .env file.`);
  }
  return value;
}

export function testAppUrl(): string {
  return withDatabase(requireEnv("DATABASE_URL"), TEST_DATABASE_NAME);
}

export function testOwnerUrl(): string {
  return withDatabase(requireEnv("MIGRATION_DATABASE_URL"), TEST_DATABASE_NAME);
}

export function maintenanceUrl(): string {
  return withDatabase(requireEnv("MIGRATION_DATABASE_URL"), "postgres");
}

export function testPepper(): string {
  return requireEnv("CLIENT_KEY_PEPPER");
}
