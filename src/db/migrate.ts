import { fileURLToPath } from "node:url";
import path from "node:path";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { loadConfig } from "../config/env.js";

/**
 * Migration runner. Run with: npm run db:migrate
 *
 * Migrations use the OWNER database connection (MIGRATION_DATABASE_URL),
 * which can change the schema. The running server uses DATABASE_URL, a
 * least-privilege role that can only read and write data.
 * Falling back to DATABASE_URL keeps local development simple.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.join(here, "migrations");

async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL ?? loadConfig().DATABASE_URL;
  const sql = postgres(url, { max: 1, connect_timeout: 5 });
  try {
    await migrate(drizzle(sql), { migrationsFolder });
    console.log("Migrations applied successfully.");
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error: unknown) => {
  // Print only the error message. Connection strings can contain passwords.
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`Migration failed: ${message}`);
  process.exitCode = 1;
});
