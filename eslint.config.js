import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "coverage/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      // Bans console output in application code; use the structured logger instead.
      "no-console": "error",
    },
  },
  {
    // The migration runner and server entry point print one-line startup messages on purpose.
    // The owner CLI prints its own status lines to the terminal by design.
    files: ["src/server.ts", "src/db/migrate.ts", "src/config/env.ts", "src/cli/create-owner.ts"],
    rules: { "no-console": "off" },
  },
);
