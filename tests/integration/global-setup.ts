import "dotenv/config";
import { fileURLToPath } from "node:url";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { hashPassword } from "../../src/security/passwords.js";
import {
  TEST_DATABASE_NAME,
  TEST_OWNER_EMAIL,
  TEST_OWNER_PASSWORD,
  maintenanceUrl,
  testOwnerUrl,
} from "./fixtures.js";

/**
 * Runs once before all integration test files.
 *
 * 1. Creates rayneops_gateway_test if it does not exist (never drops it).
 * 2. Applies migrations to it with the owner role, exactly as the dev database receives them.
 * 3. Grants the application role the same privileges production gets from default privileges,
 *    then applies the audit restriction from migration 0002 again so the grant cannot widen it.
 * 4. Resets the single test owner account: known password, no lockout, no sessions.
 *
 * Test data from earlier runs remains. Tests use unique slugs and emails, so they do not
 * depend on empty tables. audit_events cannot be truncated by design (see migration 0002).
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(here, "../../src/db/migrations");

export default async function setup(): Promise<void> {
  // Step 1: create the database if needed.
  const maintenance = postgres(maintenanceUrl(), { max: 1, connect_timeout: 5 });
  try {
    const existing = await maintenance`select 1 from pg_database where datname = ${TEST_DATABASE_NAME}`;
    if (existing.length === 0) {
      await maintenance.unsafe(`create database ${TEST_DATABASE_NAME}`);
    }
  } finally {
    await maintenance.end({ timeout: 5 });
  }

  // Step 2: migrations (owner role).
  const owner = postgres(testOwnerUrl(), { max: 1, connect_timeout: 5 });
  try {
    await migrate(drizzle(owner), { migrationsFolder });

    // Step 3: mirror production privileges for the application role.
    await owner.unsafe(`
      grant connect on database ${TEST_DATABASE_NAME} to rayneops_app;
      grant usage on schema public to rayneops_app;
      grant select, insert, update, delete on all tables in schema public to rayneops_app;
      grant usage, select on all sequences in schema public to rayneops_app;
      revoke update, delete, truncate on audit_events from rayneops_app;
      grant select, insert on audit_events to rayneops_app;
    `);

    // Step 4: reset the test owner. Sessions and lockouts are cleared so every run starts clean.
    const hash = await hashPassword(TEST_OWNER_PASSWORD);
    await owner.begin(async (tx) => {
      await tx.unsafe("delete from admin_sessions");
      const rows = await tx`select id from admin_users where email = ${TEST_OWNER_EMAIL}`;
      if (rows.length === 0) {
        await tx`insert into admin_users (email, password_hash, role) values (${TEST_OWNER_EMAIL}, ${hash}, 'owner')`;
      } else {
        await tx`update admin_users set password_hash = ${hash}, failed_login_count = 0, locked_until = null, disabled_at = null, updated_at = now() where email = ${TEST_OWNER_EMAIL}`;
      }
    });
  } finally {
    await owner.end({ timeout: 5 });
  }
}
