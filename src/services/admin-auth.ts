import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { adminSessions, adminUsers } from "../db/schema.js";
import { GatewayError } from "../lib/errors.js";
import { SESSION_ABSOLUTE_TTL_MS, SESSION_IDLE_TTL_MS, generateSessionTokens } from "../security/sessions.js";
import {
  assertPasswordPolicy,
  dummyPasswordHash,
  hashPassword,
  verifyPassword,
} from "../security/passwords.js";
import { sha256Hex } from "../security/client-keys.js";
import { recordAudit } from "./audit.js";
import { notFound } from "./applications.js";
import type { DbHandle } from "./types.js";

/**
 * Owner administration: a single owner account, password login, and server-side sessions.
 *
 * Lockout: after MAX_FAILED_LOGINS consecutive wrong passwords the account is locked for LOCKOUT_MS.
 * The response during lockout is identical to a wrong password, so the lock state is not revealed.
 * Per-IP rate limiting at the HTTP layer is a separate control (see routes/admin/auth.ts).
 */

export const MAX_FAILED_LOGINS = 10;
export const LOCKOUT_MS = 15 * 60 * 1000;

export interface AdminPrincipal {
  userId: string;
  email: string;
  sessionId: string;
}

export interface LoginResult {
  sessionToken: string;
  csrfToken: string;
  expiresAt: Date;
  admin: { id: string; email: string };
}

function invalidCredentials(): GatewayError {
  return new GatewayError(
    401,
    "authentication_error",
    "invalid_credentials",
    "Email or password is incorrect.",
  );
}

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function ownerExists(db: DbHandle): Promise<boolean> {
  const [row] = await db.select({ id: adminUsers.id }).from(adminUsers).limit(1);
  return row !== undefined;
}

/**
 * Create the one owner account. Called only from the local CLI (src/cli/create-owner.ts).
 * An advisory lock serialises concurrent attempts so two processes cannot both create an owner.
 */
export async function createOwner(
  db: DbHandle,
  email: string,
  password: string,
  requestId: string | null = null,
): Promise<{ id: string; email: string }> {
  const normalised = normaliseEmail(email);
  if (!z.email().max(254).safeParse(normalised).success) {
    throw new GatewayError(
      400,
      "invalid_request_error",
      "validation_failed",
      "The owner email address is not valid.",
    );
  }
  assertPasswordPolicy(password, normalised);
  const passwordHash = await hashPassword(password);

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('rayneops-owner-creation'))`);
    if (await ownerExists(tx)) {
      throw new GatewayError(
        409,
        "invalid_request_error",
        "owner_exists",
        "An owner account already exists.",
      );
    }
    const [row] = await tx
      .insert(adminUsers)
      .values({ email: normalised, passwordHash, role: "owner" })
      .returning({ id: adminUsers.id, email: adminUsers.email });
    if (!row) throw new Error("insert returned no row");
    await recordAudit(tx, {
      actor: { type: "system", id: null },
      action: "owner.created",
      targetType: "admin_user",
      targetId: row.id,
      requestId,
    });
    return row;
  });
}

export async function login(
  db: DbHandle,
  email: string,
  password: string,
  requestId: string | null,
  now = new Date(),
): Promise<LoginResult> {
  const normalised = normaliseEmail(email);
  const [user] = await db.select().from(adminUsers).where(eq(adminUsers.email, normalised)).limit(1);

  // Always run one Argon2 verification, even for unknown accounts, so response time does not reveal existence.
  const storedHash = user?.passwordHash ?? (await dummyPasswordHash());
  const passwordOk = await verifyPassword(storedHash, password);

  const locked = user?.lockedUntil !== null && user?.lockedUntil !== undefined && user.lockedUntil > now;
  const disabled = user?.disabledAt !== null && user?.disabledAt !== undefined;

  if (!user || locked || disabled || !passwordOk) {
    if (user && !disabled) {
      const failures = user.failedLoginCount + 1;
      const lockNow = failures >= MAX_FAILED_LOGINS;
      await db
        .update(adminUsers)
        .set({
          failedLoginCount: lockNow ? 0 : failures,
          lockedUntil: lockNow ? new Date(now.getTime() + LOCKOUT_MS) : user.lockedUntil,
          updatedAt: now,
        })
        .where(eq(adminUsers.id, user.id));
    }
    await recordAudit(db, {
      actor: { type: "anonymous", id: null },
      action: "owner.login_failed",
      targetType: "admin_user",
      targetId: user?.id ?? null,
      requestId,
      // Hash the attempted address so the log is not a list of guessed emails, but failures can still be correlated.
      metadata: { attemptedEmailDigest: sha256Hex(normalised), reason: locked ? "locked" : "credentials" },
    });
    throw invalidCredentials();
  }

  const tokens = generateSessionTokens();
  const expiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_TTL_MS);

  return db.transaction(async (tx) => {
    await tx
      .update(adminUsers)
      .set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: now, updatedAt: now })
      .where(eq(adminUsers.id, user.id));
    await tx.insert(adminSessions).values({
      adminUserId: user.id,
      tokenHash: tokens.tokenHash,
      csrfTokenHash: tokens.csrfTokenHash,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
    });
    await recordAudit(tx, {
      actor: { type: "owner", id: user.id },
      action: "owner.login",
      targetType: "admin_user",
      targetId: user.id,
      requestId,
    });
    return {
      sessionToken: tokens.token,
      csrfToken: tokens.csrfToken,
      expiresAt,
      admin: { id: user.id, email: user.email },
    };
  });
}

/**
 * Validate a session token from a cookie. Returns the principal or null.
 * Updates last_seen_at at most once a minute to avoid a write on every admin request.
 */
export async function validateSession(
  db: DbHandle,
  token: string,
  now = new Date(),
): Promise<(AdminPrincipal & { csrfTokenHash: string }) | null> {
  const tokenHash = sha256Hex(token);
  const idleCutoff = new Date(now.getTime() - SESSION_IDLE_TTL_MS);

  const [row] = await db
    .select({
      sessionId: adminSessions.id,
      lastSeenAt: adminSessions.lastSeenAt,
      csrfTokenHash: adminSessions.csrfTokenHash,
      userId: adminUsers.id,
      email: adminUsers.email,
      disabledAt: adminUsers.disabledAt,
    })
    .from(adminSessions)
    .innerJoin(adminUsers, eq(adminUsers.id, adminSessions.adminUserId))
    .where(
      and(
        eq(adminSessions.tokenHash, tokenHash),
        isNull(adminSessions.revokedAt),
        gt(adminSessions.expiresAt, now),
        gt(adminSessions.lastSeenAt, idleCutoff),
      ),
    )
    .limit(1);

  if (!row || row.disabledAt !== null) return null;

  if (now.getTime() - row.lastSeenAt.getTime() > 60_000) {
    await db.update(adminSessions).set({ lastSeenAt: now }).where(eq(adminSessions.id, row.sessionId));
  }
  return { userId: row.userId, email: row.email, sessionId: row.sessionId, csrfTokenHash: row.csrfTokenHash };
}

export async function logout(
  db: DbHandle,
  sessionId: string,
  principal: AdminPrincipal,
  requestId: string,
): Promise<void> {
  await db
    .update(adminSessions)
    .set({ revokedAt: new Date(), revokedReason: "logout" })
    .where(and(eq(adminSessions.id, sessionId), isNull(adminSessions.revokedAt)));
  await recordAudit(db, {
    actor: { type: "owner", id: principal.userId },
    action: "owner.logout",
    targetType: "admin_session",
    targetId: sessionId,
    requestId,
  });
}

/** Rotate the CSRF token for the current session. The old value stops working immediately. */
export async function rotateCsrfToken(
  db: DbHandle,
  principal: AdminPrincipal,
  requestId: string,
): Promise<string> {
  const { csrfToken, csrfTokenHash } = generateSessionTokens();
  await db.update(adminSessions).set({ csrfTokenHash }).where(eq(adminSessions.id, principal.sessionId));
  await recordAudit(db, {
    actor: { type: "owner", id: principal.userId },
    action: "owner.csrf_rotated",
    targetType: "admin_session",
    targetId: principal.sessionId,
    requestId,
  });
  return csrfToken;
}

export interface SessionView {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
}

export async function listSessions(
  db: DbHandle,
  principal: AdminPrincipal,
  now = new Date(),
): Promise<SessionView[]> {
  const rows = await db
    .select()
    .from(adminSessions)
    .where(
      and(
        eq(adminSessions.adminUserId, principal.userId),
        isNull(adminSessions.revokedAt),
        gt(adminSessions.expiresAt, now),
      ),
    )
    .orderBy(desc(adminSessions.createdAt));
  return rows.map((row) => ({
    id: row.id,
    current: row.id === principal.sessionId,
    createdAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  }));
}

/**
 * Revoke a session. Only sessions belonging to the authenticated owner can be revoked (IDOR protection).
 * The owner can revoke the current session too; that is equivalent to logout.
 */
export async function revokeSession(
  db: DbHandle,
  sessionId: string,
  principal: AdminPrincipal,
  requestId: string,
): Promise<void> {
  const [row] = await db
    .update(adminSessions)
    .set({ revokedAt: new Date(), revokedReason: "admin_revoked" })
    .where(
      and(
        eq(adminSessions.id, sessionId),
        eq(adminSessions.adminUserId, principal.userId),
        isNull(adminSessions.revokedAt),
      ),
    )
    .returning({ id: adminSessions.id });
  if (!row) throw notFound("session");
  await recordAudit(db, {
    actor: { type: "owner", id: principal.userId },
    action: "admin_session.revoked",
    targetType: "admin_session",
    targetId: sessionId,
    requestId,
    metadata: { current: sessionId === principal.sessionId },
  });
}

/**
 * Change the owner's password. Requires the current password.
 * Every other session is revoked, so a stolen cookie stops working after a password change.
 */
export async function changePassword(
  db: DbHandle,
  principal: AdminPrincipal,
  currentPassword: string,
  newPassword: string,
  requestId: string,
): Promise<void> {
  const [user] = await db.select().from(adminUsers).where(eq(adminUsers.id, principal.userId)).limit(1);
  if (!user) throw notFound("account");

  if (!(await verifyPassword(user.passwordHash, currentPassword))) {
    await recordAudit(db, {
      actor: { type: "owner", id: principal.userId },
      action: "owner.login_failed",
      targetType: "admin_user",
      targetId: principal.userId,
      requestId,
      metadata: { reason: "password_change_current_password_wrong" },
    });
    throw new GatewayError(
      401,
      "authentication_error",
      "invalid_credentials",
      "The current password is incorrect.",
    );
  }

  assertPasswordPolicy(newPassword, user.email);
  const passwordHash = await hashPassword(newPassword);
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx
      .update(adminUsers)
      .set({ passwordHash, passwordChangedAt: now, updatedAt: now })
      .where(eq(adminUsers.id, principal.userId));
    await tx
      .update(adminSessions)
      .set({ revokedAt: now, revokedReason: "password_changed" })
      .where(
        and(
          eq(adminSessions.adminUserId, principal.userId),
          ne(adminSessions.id, principal.sessionId),
          isNull(adminSessions.revokedAt),
        ),
      );
    await recordAudit(tx, {
      actor: { type: "owner", id: principal.userId },
      action: "owner.password_changed",
      targetType: "admin_user",
      targetId: principal.userId,
      requestId,
      metadata: { otherSessionsRevoked: true },
    });
  });
}
