import type { Database } from "../db/client.js";
import type { DbHandle } from "./types.js";
import type { ProviderRegistry } from "../providers/interfaces/types.js";

/**
 * Service container. Built once at startup and passed to route plugins.
 * Keeping the database handle and pepper in one object makes it easy to supply test doubles
 * and to see every dependency a route needs.
 */
export interface Services {
  db: DbHandle;
  /** Server-side pepper for client key hashing. Never logged or returned. */
  clientKeyPepper: string;
  /** Owner login rate limit per IP per 15 minutes. */
  adminLoginRateLimit: number;
  /** Cookie Secure flag. True in production. */
  secureCookies: boolean;
  /** Origins allowed to call admin routes from a browser. Empty means no browser access. */
  allowedOrigins: string[];
  /** Raw connection, kept for shutdown and tests. */
  rawDatabase?: Database;
  /** Provider registry for routing requests to AI providers. */
  providerRegistry: ProviderRegistry;
  timeout?: number;
  retries?: number;
  live?: string[];
}
