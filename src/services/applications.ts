import { and, count, eq, gte } from "drizzle-orm";
import { applications, clientApiKeys, usageEvents } from "../db/schema.js";
import { GatewayError } from "../lib/errors.js";
import { recordAudit } from "./audit.js";
import { isUniqueViolation } from "./db-errors.js";
import type { Actor, DbHandle } from "./types.js";

/**
 * Application registry.
 *
 * An application is an internal RayneOps product (for example "AI Business Operations Assistant")
 * that calls the Gateway. The slug is immutable after creation because client configuration and
 * audit history refer to it.
 */

export const APPLICATION_STATUSES = ["active", "disabled"] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export interface ApplicationView {
  id: string;
  name: string;
  slug: string;
  description: string;
  status: ApplicationStatus;
  lastActivityAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function toView(row: typeof applications.$inferSelect): ApplicationView {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    status: row.status as ApplicationStatus,
    lastActivityAt: row.lastActivityAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface CreateApplicationInput {
  name: string;
  slug: string;
  description: string;
}

export async function createApplication(
  db: DbHandle,
  input: CreateApplicationInput,
  actor: Actor,
  requestId: string,
): Promise<ApplicationView> {
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.insert(applications).values(input).returning();
      if (!row) throw new Error("insert returned no row");
      await recordAudit(tx, {
        actor,
        action: "application.created",
        targetType: "application",
        targetId: row.id,
        requestId,
        metadata: { slug: row.slug },
      });
      return toView(row);
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new GatewayError(
        409,
        "invalid_request_error",
        "slug_conflict",
        "An application with this slug already exists.",
      );
    }
    throw error;
  }
}

export interface ListApplicationsQuery {
  status?: ApplicationStatus;
  limit: number;
  offset: number;
}

export async function listApplications(
  db: DbHandle,
  query: ListApplicationsQuery,
): Promise<ApplicationView[]> {
  const rows = await db
    .select()
    .from(applications)
    .where(query.status ? eq(applications.status, query.status) : undefined)
    .orderBy(applications.name)
    .limit(query.limit)
    .offset(query.offset);
  return rows.map(toView);
}

export async function getApplication(db: DbHandle, id: string): Promise<ApplicationView> {
  const [row] = await db.select().from(applications).where(eq(applications.id, id)).limit(1);
  if (!row) throw notFound("application");
  return toView(row);
}

export interface UpdateApplicationInput {
  name?: string;
  description?: string;
}

export async function updateApplication(
  db: DbHandle,
  id: string,
  input: UpdateApplicationInput,
  actor: Actor,
  requestId: string,
): Promise<ApplicationView> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(applications)
      .where(eq(applications.id, id))
      .for("update")
      .limit(1);
    if (!current) throw notFound("application");

    const changes: Record<string, string> = {};
    if (input.name !== undefined && input.name !== current.name) changes.name = input.name;
    if (input.description !== undefined && input.description !== current.description) {
      changes.description = input.description;
    }
    if (Object.keys(changes).length === 0) return toView(current);

    const [row] = await tx
      .update(applications)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(applications.id, id))
      .returning();
    if (!row) throw notFound("application");

    // Audit records which fields changed, never their old values (descriptions may be sensitive).
    await recordAudit(tx, {
      actor,
      action: "application.updated",
      targetType: "application",
      targetId: id,
      requestId,
      metadata: { changedFields: Object.keys(changes) },
    });
    return toView(row);
  });
}

/**
 * Enable or disable an application. Disabling takes effect on the next request,
 * because authentication checks the application status every time.
 */
export async function setApplicationStatus(
  db: DbHandle,
  id: string,
  status: ApplicationStatus,
  actor: Actor,
  requestId: string,
): Promise<ApplicationView> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(applications)
      .where(eq(applications.id, id))
      .for("update")
      .limit(1);
    if (!current) throw notFound("application");
    if (current.status === status) return toView(current);

    const [row] = await tx
      .update(applications)
      .set({ status, updatedAt: new Date() })
      .where(eq(applications.id, id))
      .returning();
    if (!row) throw notFound("application");

    await recordAudit(tx, {
      actor,
      action: status === "active" ? "application.enabled" : "application.disabled",
      targetType: "application",
      targetId: id,
      requestId,
    });
    return toView(row);
  });
}

export interface ApplicationActivity {
  applicationId: string;
  lastActivityAt: string | null;
  keys: { active: number; revoked: number };
  usageLast24Hours: { total: number; success: number; error: number; rejected: number };
  note: string;
}

/**
 * Activity summary for one application.
 * Usage counts come from usage_events, which Phase 4 starts filling. Until then they are zero.
 */
export async function getApplicationActivity(db: DbHandle, id: string): Promise<ApplicationActivity> {
  const app = await getApplication(db, id);

  const keyRows = await db
    .select({ status: clientApiKeys.status, n: count() })
    .from(clientApiKeys)
    .where(eq(clientApiKeys.applicationId, id))
    .groupBy(clientApiKeys.status);

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const usageRows = await db
    .select({ status: usageEvents.status, n: count() })
    .from(usageEvents)
    .where(and(eq(usageEvents.applicationId, id), gte(usageEvents.occurredAt, since)))
    .groupBy(usageEvents.status);

  const keys = { active: 0, revoked: 0 };
  for (const row of keyRows) {
    if (row.status === "active") keys.active = Number(row.n);
    if (row.status === "revoked") keys.revoked = Number(row.n);
  }
  const usage = { total: 0, success: 0, error: 0, rejected: 0 };
  for (const row of usageRows) {
    const n = Number(row.n);
    usage.total += n;
    if (row.status === "success") usage.success = n;
    if (row.status === "error") usage.error = n;
    if (row.status === "rejected") usage.rejected = n;
  }

  return {
    applicationId: id,
    lastActivityAt: app.lastActivityAt,
    keys,
    usageLast24Hours: usage,
    note: "Usage counts are zero until request logging is enabled (Phase 4).",
  };
}

/** Standard 404 for an unknown resource. Does not reveal whether the ID exists in another context. */
export function notFound(resource: string): GatewayError {
  return new GatewayError(
    404,
    "not_found_error",
    `${resource}_not_found`,
    `The requested ${resource} was not found.`,
  );
}
