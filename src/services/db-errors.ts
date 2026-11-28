/**
 * PostgreSQL error helpers. The driver exposes SQLSTATE codes on error objects.
 * Drizzle wraps driver errors and keeps the original in `cause`, so both places are checked.
 * Using codes (not message text) keeps this stable across driver versions and locales.
 */

function sqlstate(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (typeof cause === "object" && cause !== null) {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string") return nested;
  }
  return undefined;
}

/** SQLSTATE 23505: unique_violation. */
export function isUniqueViolation(error: unknown): boolean {
  return sqlstate(error) === "23505";
}

/** SQLSTATE 23514: check_violation. Reached only if application validation has a gap. */
export function isCheckViolation(error: unknown): boolean {
  return sqlstate(error) === "23514";
}
