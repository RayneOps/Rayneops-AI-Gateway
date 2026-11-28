import pino, { type Logger, type LoggerOptions } from "pino";

/**
 * Structured, redacted logging.
 *
 * Pino writes one JSON object per line. The `redact` list below is a safety net:
 * even if a developer accidentally logs a header or object containing a secret,
 * the value is replaced with "[REDACTED]" before it leaves the process.
 *
 * Paths are checked against request/response objects and common secret field names.
 */
const SECRET_FIELD_NAMES = [
  "password",
  "currentPassword",
  "newPassword",
  "secret",
  "apiKey",
  "api_key",
  "token",
  "sessionToken",
  "csrfToken",
  "secretHash",
  "secret_hash",
  "pepper",
  "clientKeyPepper",
  "providerSecret",
  "authorization",
];

const CONTENT_FIELD_NAMES = ["messages", "prompt", "content"];

export const REDACT_PATHS = [
  // HTTP headers that carry credentials or session tokens
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-api-key"]',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  // Common secret-bearing field names. Pino wildcards match exactly one level,
  // so each name is listed at the top level AND one level down.
  ...SECRET_FIELD_NAMES.flatMap((name) => [name, `*.${name}`]),
  // Prompt/response content is never logged by default
  ...CONTENT_FIELD_NAMES.flatMap((name) => [name, `*.${name}`]),
];

export function buildLoggerOptions(level: LoggerOptions["level"] = "info"): LoggerOptions {
  return {
    level,
    base: { service: "rayneops-ai-gateway" },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: REDACT_PATHS,
      censor: "[REDACTED]",
    },
    // Do not log the full request object: it contains headers and the URL query string.
    serializers: {
      req(request: { id?: string; method?: string; url?: string; ip?: string }) {
        return {
          id: request.id,
          method: request.method,
          // Strip query strings so tokens passed in URLs are not logged.
          url: request.url?.split("?")[0],
        };
      },
      res(reply: { statusCode?: number }) {
        return { statusCode: reply.statusCode };
      },
    },
  };
}

export function createLogger(level?: LoggerOptions["level"]): Logger {
  return pino(buildLoggerOptions(level));
}
