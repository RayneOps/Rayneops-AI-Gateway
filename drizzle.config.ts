import { defineConfig } from "drizzle-kit";

// Used only by `drizzle-kit generate`, which does not connect to the database.
export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./src/db/migrations",
  dialect: "postgresql",
});
