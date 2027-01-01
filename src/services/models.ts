import { and, asc, eq } from "drizzle-orm";
import { applicationModelPermissions, applications, models } from "../db/schema.js";
import { GatewayError } from "../lib/errors.js";
import { recordAudit } from "./audit.js";
import { isUniqueViolation } from "./db-errors.js";
import { notFound } from "./applications.js";
import type { Actor, DbHandle } from "./types.js";

/**
 * Model registry and application permissions (Phase 2 foundation; no provider calls).
 *
 * - alias: the name client applications use, e.g. "general-chat". Stable and Gateway-owned.
 * - provider: one of PROVIDERS. Adapters for these arrive in Phase 3.
 * - provider_model_id: the exact ID from the provider's documentation or account listing.
 *   The Gateway never generates or guesses it, and this service only stores what an administrator enters.
 * - Permissions default to deny. An application may use a model only if a permission row exists.
 *
 * Provider configuration (keys, base URLs) is NOT stored here. It belongs to server configuration
 * and is never controlled by client requests.
 */

export const PROVIDERS = ["openrouter", "nvidia", "gemini", "mock"] as const;
export type Provider = (typeof PROVIDERS)[number];

export interface ModelView {
  id: string;
  alias: string;
  provider: Provider;
  providerModelId: string;
  displayName: string;
  description: string;
  capabilities: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

type ModelRow = typeof models.$inferSelect;

function toView(row: ModelRow): ModelView {
  return {
    id: row.id,
    alias: row.alias,
    provider: row.provider as Provider,
    providerModelId: row.providerModelId,
    displayName: row.displayName,
    description: row.description,
    capabilities: row.capabilities as Record<string, unknown>,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface CreateModelInput {
  alias: string;
  provider: Provider;
  providerModelId: string;
  displayName: string;
  description: string;
  capabilities: Record<string, unknown>;
  enabled: boolean;
}

export async function createModel(
  db: DbHandle,
  input: CreateModelInput,
  actor: Actor,
  requestId: string,
): Promise<ModelView> {
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.insert(models).values(input).returning();
      if (!row) throw new Error("insert returned no row");
      await recordAudit(tx, {
        actor,
        action: "model.created",
        targetType: "model",
        targetId: row.id,
        requestId,
        metadata: { alias: row.alias, provider: row.provider, enabled: row.enabled },
      });
      return toView(row);
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new GatewayError(
        409,
        "invalid_request_error",
        "model_conflict",
        "A model with this alias or provider model ID already exists.",
      );
    }
    throw error;
  }
}

export async function listModels(db: DbHandle): Promise<ModelView[]> {
  const rows = await db.select().from(models).orderBy(asc(models.alias));
  return rows.map(toView);
}

export interface UpdateModelInput {
  displayName?: string;
  description?: string;
  capabilities?: Record<string, unknown>;
  enabled?: boolean;
}

export async function updateModel(
  db: DbHandle,
  id: string,
  input: UpdateModelInput,
  actor: Actor,
  requestId: string,
): Promise<ModelView> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(models).where(eq(models.id, id)).for("update").limit(1);
    if (!current) throw notFound("model");
    const [row] = await tx
      .update(models)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(models.id, id))
      .returning();
    if (!row) throw notFound("model");
    await recordAudit(tx, {
      actor,
      action: "model.updated",
      targetType: "model",
      targetId: id,
      requestId,
      metadata: { changedFields: Object.keys(input), enabled: row.enabled },
    });
    return toView(row);
  });
}

export async function grantModelPermission(
  db: DbHandle,
  applicationId: string,
  modelId: string,
  actor: Actor,
  requestId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [app] = await tx
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.id, applicationId))
      .limit(1);
    if (!app) throw notFound("application");
    const [model] = await tx.select({ id: models.id }).from(models).where(eq(models.id, modelId)).limit(1);
    if (!model) throw notFound("model");

    const existing = await tx
      .select()
      .from(applicationModelPermissions)
      .where(
        and(
          eq(applicationModelPermissions.applicationId, applicationId),
          eq(applicationModelPermissions.modelId, modelId),
        ),
      )
      .limit(1);
    if (existing.length > 0) return; // already granted; idempotent

    await tx.insert(applicationModelPermissions).values({
      applicationId,
      modelId,
      grantedByAdminId: actor.type === "owner" ? actor.id : null,
    });
    await recordAudit(tx, {
      actor,
      action: "model.permission_granted",
      targetType: "application",
      targetId: applicationId,
      requestId,
      metadata: { modelId },
    });
  });
}

export async function revokeModelPermission(
  db: DbHandle,
  applicationId: string,
  modelId: string,
  actor: Actor,
  requestId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(applicationModelPermissions)
      .where(
        and(
          eq(applicationModelPermissions.applicationId, applicationId),
          eq(applicationModelPermissions.modelId, modelId),
        ),
      )
      .returning({ modelId: applicationModelPermissions.modelId });
    if (deleted.length === 0) return; // nothing to revoke; idempotent
    await recordAudit(tx, {
      actor,
      action: "model.permission_revoked",
      targetType: "application",
      targetId: applicationId,
      requestId,
      metadata: { modelId },
    });
  });
}

/** Models an application may use right now: enabled AND explicitly permitted. */
export async function listPermittedModels(db: DbHandle, applicationId: string): Promise<ModelView[]> {
  const rows = await db
    .select({ model: models })
    .from(applicationModelPermissions)
    .innerJoin(models, eq(models.id, applicationModelPermissions.modelId))
    .where(and(eq(applicationModelPermissions.applicationId, applicationId), eq(models.enabled, true)))
    .orderBy(asc(models.alias));
  return rows.map((r) => toView(r.model));
}

/**
 * Check that an application may request a model alias. Returns the model or throws.
 *
 * - Unknown alias or disabled model: 404 model_not_found (the caller cannot use it, so it does not exist for them).
 * - Known, enabled model without a permission for this application: 403 model_not_permitted.
 */
export async function assertModelPermitted(
  db: DbHandle,
  applicationId: string,
  alias: string,
): Promise<ModelView> {
  const [model] = await db.select().from(models).where(eq(models.alias, alias)).limit(1);
  if (!model || !model.enabled) {
    throw new GatewayError(
      404,
      "not_found_error",
      "model_not_found",
      "The requested model is not available.",
    );
  }
  const [grant] = await db
    .select({ modelId: applicationModelPermissions.modelId })
    .from(applicationModelPermissions)
    .where(
      and(
        eq(applicationModelPermissions.applicationId, applicationId),
        eq(applicationModelPermissions.modelId, model.id),
      ),
    )
    .limit(1);
  if (!grant) {
    throw new GatewayError(
      403,
      "permission_error",
      "model_not_permitted",
      "This application is not permitted to use the requested model.",
    );
  }
  return toView(model);
}
