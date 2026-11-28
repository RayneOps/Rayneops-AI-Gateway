import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import type * as schema from "../db/schema.js";

/**
 * A database handle that works both for the root connection and inside a transaction.
 * Services accept this type so the same function can run standalone or as part of a larger transaction.
 */
export type DbHandle = PgDatabase<PostgresJsQueryResultHKT, typeof schema>;

/** The identity performing an action. Never contains secrets. */
export interface Actor {
  type: "owner" | "anonymous" | "system";
  id: string | null;
}

export const SYSTEM_ACTOR: Actor = { type: "system", id: null };
