import type { ZodType } from "zod";
import { GatewayError } from "./errors.js";

/**
 * Validate untrusted input against a Zod schema.
 *
 * Error messages list field paths and rule names only, never the submitted values, so a
 * rejected secret (for example a password in a login body) is never echoed back or logged.
 */
export function parseInput<T>(schema: ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const fields = [...new Set(result.error.issues.map((issue) => issue.path.join(".") || "body"))];
  throw new GatewayError(
    400,
    "invalid_request_error",
    "validation_failed",
    `Invalid request. Check these fields: ${fields.join(", ")}.`,
  );
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reject malformed IDs before they reach PostgreSQL (which would otherwise raise a type error). */
export function parseUuid(value: string, name = "id"): string {
  if (!UUID_PATTERN.test(value)) {
    throw new GatewayError(
      400,
      "invalid_request_error",
      "validation_failed",
      `${name} must be a valid UUID.`,
    );
  }
  return value.toLowerCase();
}

/** Parse a positive integer query parameter with bounds. */
export function parseIntParam(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  const n = typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new GatewayError(
      400,
      "invalid_request_error",
      "validation_failed",
      `Query parameter must be an integer from ${min} to ${max}.`,
    );
  }
  return n;
}
