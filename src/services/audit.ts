import { desc, and, eq, gte, lte } from "drizzle-orm";
import { auditEvents } from "../db/schema.js";
import { GatewayError } from "../lib/errors.js";
import type { Actor, DbHandle } from "./types.js";

/**
 * Audit trail.
 *
 * Every sensitive action writes one row here. The table is append-only:
 * migration 0002 gives the application role INSERT and SELECT only, and a trigger rejects
 * UPDATE and DELETE even for roles that have them.
 *
 * Metadata is restricted to a small set of primitive values. Keys that look like secrets are
 * refused, so a future code change cannot quietly start writing credentials into the log.
 */

export const AUDIT_ACTIONS = [
  "policy.updated",
  "application.created",
  "application.updated",
  "application.enabled",
  "application.disabled",
  "api_key.created",
  "api_key.revoked",
  "api_key.rotated",
  "model.created",
  "model.updated",
  "model.permission_granted",
  "model.permission_revoked",
  "owner.created",
  "owner.login",
  "owner.login_failed",
  "owner.logout",
  "owner.password_changed",
  "owner.csrf_rotated",
  "admin_session.revoked",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditMetadataValue = string | number | boolean | null | string[];
export type AuditMetadata = Record<string, AuditMetadataValue>;

export interface AuditInput {
  actor: Actor;
  action: AuditAction;
  targetType?: string;
  targetId?: string | null;
  requestId?: string | null;
  metadata?: AuditMetadata;
}

// Keys containing these fragments are refused outright.
const FORBIDDEN_KEY_PATTERN = /secret|password|token|apikey|api_key|hash|credential|prompt|content|message/i;
const MAX_STRING_LENGTH = 200;
const MAX_METADATA_KEYS = 20;

export function assertSafeMetadata(metadata: AuditMetadata): void {
  const keys = Object.keys(metadata);
  if (keys.length > MAX_METADATA_KEYS) {
    throw new Error("audit metadata has too many keys");
  }
  for (const key of keys) {
    if (FORBIDDEN_KEY_PATTERN.test(key)) {
      // Programming error, not user input. Fail loudly so the code is fixed.
      throw new Error(`audit metadata key "${key}" is not allowed`);
    }
    const value = metadata[key];
    if (typeof value === "string" && value.length > MAX_STRING_LENGTH) {
      throw new Error(`audit metadata value for "${key}" is too long`);
    }
  }
}

export async function recordAudit(db: DbHandle, input: AuditInput): Promise<void> {
  const metadata = input.metadata ?? {};
  assertSafeMetadata(metadata);
  await db.insert(auditEvents).values({
    actorType: input.actor.type,
    actorId: input.actor.id,
    action: input.action,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    requestId: input.requestId ?? null,
    metadata,
  });
}

export interface AuditQuery {
  action?: string;
  actorId?: string;
  from?: Date;
  to?: Date;
  limit: number;
  offset: number;
}

export async function listAuditEvents(db: DbHandle, query: AuditQuery) {
  const conditions = [];
  if (query.action) conditions.push(eq(auditEvents.action, query.action));
  if (query.actorId) conditions.push(eq(auditEvents.actorId, query.actorId));
  if (query.from) conditions.push(gte(auditEvents.occurredAt, query.from));
  if (query.to) conditions.push(lte(auditEvents.occurredAt, query.to));

  const rows = await db
    .select()
    .from(auditEvents)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
    .limit(query.limit)
    .offset(query.offset);

  return rows.map((row) => ({
    id: row.id,
    occurredAt: row.occurredAt.toISOString(),
    actor: { type: row.actorType, id: row.actorId },
    action: row.action,
    target: row.targetType ? { type: row.targetType, id: row.targetId } : null,
    requestId: row.requestId,
    metadata: row.metadata,
  }));
}

/** Guard against a malformed date filter reaching the database. */
export function parseDateFilter(value: string | undefined, name: string): Date | undefined {
  if (value === undefined) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new GatewayError(
      400,
      "invalid_request_error",
      "validation_failed",
      `${name} must be an ISO 8601 date.`,
    );
  }
  return date;
}
