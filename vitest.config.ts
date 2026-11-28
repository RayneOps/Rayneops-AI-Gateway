import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Tests never touch the real environment file or external providers.
    env: { NODE_ENV: "test" },
    testTimeout: 10_000,
  },
});
