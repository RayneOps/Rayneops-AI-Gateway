import { z } from "zod";

/**
 * Environment configuration.
 *
 * Every setting is validated at startup. If something is missing or malformed
 * the process refuses to start, with a message that names the variable but
 * never prints its value (values can be secrets).
 */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

  // Connection string for the application's least-privilege database role.
  DATABASE_URL: z
    .string()
    .url()
    .refine((v) => v.startsWith("postgres://") || v.startsWith("postgresql://"), {
      message: "must start with postgres:// or postgresql://",
    }),

  // Maximum accepted request body, in bytes. Protects against oversized payloads.
  BODY_LIMIT_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .max(10 * 1024 * 1024)
    .default(1024 * 1024),

  // Comma-separated list of browser origins allowed by CORS. Empty = no browser access.
  CORS_ALLOWED_ORIGINS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),

  // Set to "true" only behind a trusted reverse proxy that sets X-Forwarded-For.
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

export type AppConfig = z.infer<typeof envSchema>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * Parse and validate configuration from an environment object.
 * Accepts an explicit object so tests do not depend on the real process environment.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    // Report variable names and rule messages only, never the submitted values.
    const problems = result.error.issues.map((issue) => {
      const name = issue.path.join(".") || "(root)";
      return `  - ${name}: ${issue.message}`;
    });
    throw new ConfigError(`Invalid configuration:\n${problems.join("\n")}`);
  }

  if (result.data.NODE_ENV === "production" && result.data.CORS_ALLOWED_ORIGINS.includes("*")) {
    throw new ConfigError("Invalid configuration: wildcard CORS origin is not allowed in production");
  }

  return result.data;
}
