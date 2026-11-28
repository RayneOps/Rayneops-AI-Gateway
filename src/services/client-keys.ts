import { and, count, eq, gte, isNull, lt, or } from "drizzle-orm";
import { applications, clientApiKeys, usageEvents } from "../db/schema.js";
import { GatewayError } from "../lib/errors.js";
import {
  dummySecretHash,
  digestsEqual,
  generateClientKey,
  hashSecret,
  parseClientKey,
} from "../security/client-keys.js";
import { recordAudit } from "./audit.js";
import { isUniqueViolation } from "./db-errors.js";
import { getApplication, notFound } from "./applications.js";
import type { Actor, DbHandle } from "./types.js";

/**
 * Client API key lifecycle: issue, list (metadata only), revoke, rotate, usage, and authentication.
 *
 * Invariants:
 * - The full key is returned once, by issueKey and rotateKey, and is never stored or logged.
 * - Only an HMAC of the secret is stored.
 * - A key belongs to exactly one application. Callers never pass an application ID to
 *   authenticateClientKey; the application comes from the key itself.
 */

export const KEY_REVOCATION_REASONS = ["manual", "rotated", "compromised"] as const;
export type KeyRevocationReason = (typeof KEY_REVOCATION_REASONS)[number];

export interface KeyMetadata {
  id: string;
  applicationId: string;
  publicId: string;
  name: string;
  status: "active" | "revoked" | "expired";
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  rotatedToKeyId: string | null;
}

type KeyRow = typeof clientApiKeys.$inferSelect;

/** Derive the effective status: a key past its expiry shows as "expired" even if still marked active. */
function toMetadata(row: KeyRow, now = new Date()): KeyMetadata {
  let status: KeyMetadata["status"] = row.status === "revoked" ? "revoked" : "active";
  if (status === "active" && row.expiresAt && row.expiresAt.getTime() <= now.getTime()) {
    status = "expired";
  }
  return {
    id: row.id,
    applicationId: row.applicationId,
    publicId: row.publicId,
    name: row.name,
    status,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    revokedReason: row.revokedReason,
    rotatedToKeyId: row.rotatedToKeyId,
  };
}

export interface IssueKeyInput {
  applicationId: string;
  name: string;
  expiresAt?: Date | null;
}

export interface IssuedKey {
  /** Shown to the operator once. Do not log, store or return again. */
  key: string;
  metadata: KeyMetadata;
}

const MAX_PUBLIC_ID_ATTEMPTS = 3;

async function insertKey(
  tx: DbHandle,
  pepper: string,
  input: { applicationId: string; name: string; expiresAt: Date | null; createdByAdminId: string | null },
): Promise<{ row: KeyRow; plaintext: string }> {
  // A public-ID collision is astronomically unlikely (48 bits), but retrying is cheap and keeps the unique index honest.
  for (let attempt = 1; attempt <= MAX_PUBLIC_ID_ATTEMPTS; attempt++) {
    const generated = generateClientKey(pepper);
    try {
      const [row] = await tx
        .insert(clientApiKeys)
        .values({
          applicationId: input.applicationId,
          publicId: generated.publicId,
          name: input.name,
          secretHash: generated.secretHash,
          status: "active",
          expiresAt: input.expiresAt,
          createdByAdminId: input.createdByAdminId,
        })
        .returning();
      if (!row) throw new Error("insert returned no row");
      return { row, plaintext: generated.plaintext };
    } catch (error) {
      if (!isUniqueViolation(error) || attempt === MAX_PUBLIC_ID_ATTEMPTS) throw error;
    }
  }
  throw new Error("unreachable");
}

function assertFutureExpiry(expiresAt: Date | null | undefined): void {
  if (expiresAt && expiresAt.getTime() <= Date.now()) {
    throw new GatewayError(
      400,
      "invalid_request_error",
      "validation_failed",
      "expiresAt must be in the future.",
    );
  }
}

export async function issueKey(
  db: DbHandle,
  pepper: string,
  input: IssueKeyInput,
  actor: Actor,
  requestId: string,
): Promise<IssuedKey> {
  assertFutureExpiry(input.expiresAt);
  return db.transaction(async (tx) => {
    // Lock the application row so a concurrent disable cannot race with issuing a key.
    const [app] = await tx
      .select()
      .from(applications)
      .where(eq(applications.id, input.applicationId))
      .for("update")
      .limit(1);
    if (!app) throw notFound("application");
    if (app.status !== "active") {
      throw new GatewayError(
        409,
        "invalid_request_error",
        "application_disabled",
        "Enable the application before issuing keys.",
      );
    }

    const { row, plaintext } = await insertKey(tx, pepper, {
      applicationId: input.applicationId,
      name: input.name,
      expiresAt: input.expiresAt ?? null,
      createdByAdminId: actor.type === "owner" ? actor.id : null,
    });

    await recordAudit(tx, {
      actor,
      action: "api_key.created",
      targetType: "api_key",
      targetId: row.id,
      requestId,
      metadata: {
        applicationId: input.applicationId,
        publicId: row.publicId,
        expires: row.expiresAt !== null,
      },
    });
    return { key: plaintext, metadata: toMetadata(row) };
  });
}

export async function listKeys(db: DbHandle, applicationId: string): Promise<KeyMetadata[]> {
  await getApplication(db, applicationId); // 404 if the application does not exist
  const rows = await db
    .select()
    .from(clientApiKeys)
    .where(eq(clientApiKeys.applicationId, applicationId))
    .orderBy(clientApiKeys.createdAt);
  const now = new Date();
  return rows.map((row) => toMetadata(row, now));
}

export async function getKey(db: DbHandle, keyId: string): Promise<KeyMetadata> {
  const [row] = await db.select().from(clientApiKeys).where(eq(clientApiKeys.id, keyId)).limit(1);
  if (!row) throw notFound("api_key");
  return toMetadata(row);
}

export async function revokeKey(
  db: DbHandle,
  keyId: string,
  reason: KeyRevocationReason,
  actor: Actor,
  requestId: string,
): Promise<KeyMetadata> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(clientApiKeys)
      .where(eq(clientApiKeys.id, keyId))
      .for("update")
      .limit(1);
    if (!row) throw notFound("api_key");
    if (row.status === "revoked") return toMetadata(row); // idempotent: already revoked

    const [updated] = await tx
      .update(clientApiKeys)
      .set({ status: "revoked", revokedAt: new Date(), revokedReason: reason, updatedAt: new Date() })
      .where(eq(clientApiKeys.id, keyId))
      .returning();
    if (!updated) throw notFound("api_key");

    await recordAudit(tx, {
      actor,
      action: "api_key.revoked",
      targetType: "api_key",
      targetId: keyId,
      requestId,
      metadata: { applicationId: row.applicationId, reason },
    });
    return toMetadata(updated);
  });
}

export interface RotateKeyInput {
  name?: string;
  expiresAt?: Date | null;
}

/**
 * Rotate: issue a replacement key for the same application and revoke the old one in the same transaction.
 * There is no overlap period. Clients must switch to the new key before the old one stops working,
 * which means rotation is a planned change, not an emergency tool (use revokeKey for emergencies).
 */
export async function rotateKey(
  db: DbHandle,
  pepper: string,
  keyId: string,
  input: RotateKeyInput,
  actor: Actor,
  requestId: string,
): Promise<IssuedKey> {
  assertFutureExpiry(input.expiresAt);
  return db.transaction(async (tx) => {
    const [old] = await tx
      .select()
      .from(clientApiKeys)
      .where(eq(clientApiKeys.id, keyId))
      .for("update")
      .limit(1);
    if (!old) throw notFound("api_key");
    if (old.status === "revoked") {
      throw new GatewayError(
        409,
        "invalid_request_error",
        "api_key_revoked",
        "A revoked key cannot be rotated. Issue a new key instead.",
      );
    }

    const [app] = await tx
      .select()
      .from(applications)
      .where(eq(applications.id, old.applicationId))
      .for("update")
      .limit(1);
    if (!app) throw notFound("application");
    if (app.status !== "active") {
      throw new GatewayError(
        409,
        "invalid_request_error",
        "application_disabled",
        "Enable the application before rotating keys.",
      );
    }

    // An inherited expiry that has already passed would create a key that is dead on arrival. Refuse it explicitly.
    const inheritedExpiry = input.expiresAt === undefined ? old.expiresAt : input.expiresAt;
    assertFutureExpiry(inheritedExpiry);

    const { row: replacement, plaintext } = await insertKey(tx, pepper, {
      applicationId: old.applicationId,
      name: input.name ?? old.name,
      expiresAt: inheritedExpiry,
      createdByAdminId: actor.type === "owner" ? actor.id : null,
    });

    await tx
      .update(clientApiKeys)
      .set({
        status: "revoked",
        revokedAt: new Date(),
        revokedReason: "rotated",
        rotatedToKeyId: replacement.id,
        updatedAt: new Date(),
      })
      .where(eq(clientApiKeys.id, keyId));

    await recordAudit(tx, {
      actor,
      action: "api_key.rotated",
      targetType: "api_key",
      targetId: keyId,
      requestId,
      metadata: { applicationId: old.applicationId, replacementKeyId: replacement.id },
    });
    return { key: plaintext, metadata: toMetadata(replacement) };
  });
}

export interface KeyUsageSummary {
  keyId: string;
  lastUsedAt: string | null;
  usageLast24Hours: { total: number; success: number; error: number; rejected: number };
  note: string;
}

export async function getKeyUsage(db: DbHandle, keyId: string): Promise<KeyUsageSummary> {
  const key = await getKey(db, keyId);
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ status: usageEvents.status, n: count() })
    .from(usageEvents)
    .where(and(eq(usageEvents.apiKeyId, keyId), gte(usageEvents.occurredAt, since)))
    .groupBy(usageEvents.status);

  const usage = { total: 0, success: 0, error: 0, rejected: 0 };
  for (const row of rows) {
    const n = Number(row.n);
    usage.total += n;
    if (row.status === "success") usage.success = n;
    if (row.status === "error") usage.error = n;
    if (row.status === "rejected") usage.rejected = n;
  }
  return {
    keyId,
    lastUsedAt: key.lastUsedAt,
    usageLast24Hours: usage,
    note: "Usage counts are zero until request logging is enabled (Phase 4).",
  };
}

/** Result of a successful application authentication. Contains no secrets. */
export interface AuthenticatedContext {
  application: { id: string; slug: string; name: string };
  key: { id: string; name: string };
}

/** Errors that disclose nothing about which part of the credential was wrong. */
export function invalidApiKeyError(): GatewayError {
  return new GatewayError(401, "authentication_error", "invalid_api_key", "The API key is invalid.");
}

const LAST_USED_THROTTLE_MS = 60_000;

/**
 * Authenticate a presented client key.
 *
 * Order of checks:
 * 1. Format (cheap, no database work).
 * 2. Lookup by public ID. Unknown IDs still run an HMAC so timing does not reveal existence.
 * 3. Constant-time secret comparison. Malformed, unknown and wrong-secret cases all return the same error.
 * 4. Only after the secret is proven: revoked, expired, and disabled-application checks.
 */
export async function authenticateClientKey(
  db: DbHandle,
  pepper: string,
  presented: string,
  now = new Date(),
): Promise<AuthenticatedContext> {
  const parsed = parseClientKey(presented);
  if (!parsed) {
    // Do the same hashing work as a real attempt so malformed input is not measurably faster.
    hashSecret(presented.slice(0, 64), pepper);
    throw invalidApiKeyError();
  }

  const [row] = await db
    .select({
      key: clientApiKeys,
      appId: applications.id,
      appSlug: applications.slug,
      appName: applications.name,
      appStatus: applications.status,
    })
    .from(clientApiKeys)
    .innerJoin(applications, eq(applications.id, clientApiKeys.applicationId))
    .where(eq(clientApiKeys.publicId, parsed.publicId))
    .limit(1);

  const computed = hashSecret(parsed.secret, pepper);
  if (!row) {
    digestsEqual(computed, dummySecretHash(pepper));
    throw invalidApiKeyError();
  }
  if (!digestsEqual(computed, row.key.secretHash)) {
    throw invalidApiKeyError();
  }

  // The secret is correct. From here on, the caller may learn why the key is not usable.
  if (row.key.status === "revoked") {
    throw new GatewayError(401, "authentication_error", "api_key_revoked", "This API key has been revoked.");
  }
  if (row.key.expiresAt && row.key.expiresAt.getTime() <= now.getTime()) {
    throw new GatewayError(401, "authentication_error", "api_key_expired", "This API key has expired.");
  }
  if (row.appStatus !== "active") {
    throw new GatewayError(403, "permission_error", "application_disabled", "This application is disabled.");
  }

  // Best-effort usage timestamps. A failure here must not block the request.
  void touchKeyAndApplication(db, row.key.id, row.appId, now).catch(() => undefined);

  return {
    application: { id: row.appId, slug: row.appSlug, name: row.appName },
    key: { id: row.key.id, name: row.key.name },
  };
}

async function touchKeyAndApplication(
  db: DbHandle,
  keyId: string,
  applicationId: string,
  now: Date,
): Promise<void> {
  const cutoff = new Date(now.getTime() - LAST_USED_THROTTLE_MS);
  await db
    .update(clientApiKeys)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(clientApiKeys.id, keyId),
        or(isNull(clientApiKeys.lastUsedAt), lt(clientApiKeys.lastUsedAt, cutoff)),
      ),
    );
  await db
    .update(applications)
    .set({ lastActivityAt: now })
    .where(
      and(
        eq(applications.id, applicationId),
        or(isNull(applications.lastActivityAt), lt(applications.lastActivityAt, cutoff)),
      ),
    );
}
