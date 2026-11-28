import "dotenv/config";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

/**
 * Migration runner. Run with: npm run db:migrate
 *
 * Migrations use the OWNER database connection (MIGRATION_DATABASE_URL),
 * which can change the schema. The running server uses DATABASE_URL, a
 * least-privilege role that can only read and write data.
 *
 * `import "dotenv/config"` loads the local .env file first. Without it this
 * script cannot see the values that server.ts reads from .env.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.join(here, "migrations");

async function main(): Promise<void> {
  // Owner URL is required for schema changes. Do not fall back to the app role.
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) {
    throw new Error("MIGRATION_DATABASE_URL is not set. Add it to your local .env file (see .env.example).");
  }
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
