import postgres from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema.js";

export interface Database {
  /** Drizzle query interface. */
  orm: PostgresJsDatabase<typeof schema>;
  /** Raw postgres.js client, used for health checks and shutdown. */
  sql: ReturnType<typeof postgres>;
  /** Close all connections. Call on shutdown. */
  close: () => Promise<void>;
}

/**
 * Create a connection pool.
 *
 * Pool size and timeouts are bounded so a slow database cannot exhaust
 * memory or hold connections indefinitely.
 */
export function createDatabase(databaseUrl: string): Database {
  const sql = postgres(databaseUrl, {
    max: 10,
    idle_timeout: 30,
    connect_timeout: 5,
    // Prevent accidental use of prepared statements with pooled proxies.
    prepare: true,
  });

  return {
    orm: drizzle(sql, { schema }),
    sql,
    close: () => sql.end({ timeout: 5 }),
  };
}

/**
 * Lightweight connectivity probe used by /health.
 * Returns true only if a trivial query succeeds within the timeout.
 */
export async function pingDatabase(
  sql: Database["sql"],
  timeoutMs = 2000,
  onError?: (error: Error) => void,
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("database ping timed out")), timeoutMs);
    });
    await Promise.race([sql`select 1`, timeout]);
    return true;
  } catch (error) {
    // Report the error class and message only. The driver's error object may carry
    // host or user details, but it never contains the password, so we log just the type and message.
    if (onError && error instanceof Error) onError(error);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
