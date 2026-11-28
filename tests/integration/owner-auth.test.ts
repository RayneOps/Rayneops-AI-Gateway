import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createHarness, loginOwner, adminHeaders, type Harness } from "./harness.js";
import { TEST_OWNER_EMAIL, TEST_OWNER_PASSWORD, TEST_OWNER_NEW_PASSWORD } from "./fixtures.js";
import {
  validateSession,
  createOwner,
  ownerExists,
  MAX_FAILED_LOGINS,
  LOCKOUT_MS,
} from "../../src/services/admin-auth.js";
import {
  SESSION_ABSOLUTE_TTL_MS,
  SESSION_IDLE_TTL_MS,
  SESSION_COOKIE_NAME,
} from "../../src/security/sessions.js";
import { sha256Hex } from "../../src/security/client-keys.js";

/**
 * Owner authentication: login, lockout, sessions, CSRF, origin checks, password change, rate limiting.
 *
 * The test database has exactly one owner account. Tests that change its password always change it back.
 */

let h: Harness;
let app: FastifyInstance;

beforeAll(async () => {
  h = await createHarness({ allowedOrigins: ["https://admin.test.example"] });
  app = h.app;
});

afterAll(async () => {
  await h?.close();
});

async function login(email = TEST_OWNER_EMAIL, password = TEST_OWNER_PASSWORD) {
  return app.inject({ method: "POST", url: "/admin/api/v1/auth/login", payload: { email, password } });
}

/** Clear lockout state for the owner (test-only, via the application role). */
async function clearLockout(): Promise<void> {
  await h.database
    .sql`update admin_users set failed_login_count = 0, locked_until = null where email = ${TEST_OWNER_EMAIL}`;
}

describe("owner login", () => {
  it("returns a session cookie and CSRF token for correct credentials", async () => {
    const res = await login();
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.admin.email).toBe(TEST_OWNER_EMAIL);
    expect(body.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.expiresAt).toBeDefined();
    expect(res.body).not.toContain(TEST_OWNER_PASSWORD);
  });

  it("sets an HttpOnly, SameSite=Strict, admin-scoped cookie", async () => {
    const res = await login();
    const cookie = String(res.headers["set-cookie"]);
    expect(cookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toContain("Path=/admin");
    // Not secure in tests (secureCookies=false); production sets it, verified separately below.
    expect(cookie).not.toMatch(/; Secure/);
  });

  it("returns the identical error for a wrong password and an unknown email", async () => {
    const wrongPassword = await login(TEST_OWNER_EMAIL, "definitely-not-the-password");
    const unknownEmail = await login("nobody@test.example", "definitely-not-the-password");
    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    // Compare code and message. request_id differs by design (it identifies each request).
    const a = wrongPassword.json().error;
    const b = unknownEmail.json().error;
    expect({ type: a.type, code: a.code, message: a.message }).toEqual({
      type: b.type,
      code: b.code,
      message: b.message,
    });
    expect(a.code).toBe("invalid_credentials");
  });

  it("normalises email case", async () => {
    const res = await login(TEST_OWNER_EMAIL.toUpperCase(), TEST_OWNER_PASSWORD);
    expect(res.statusCode).toBe(200);
  });

  it("rejects a request with no email or password field", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/auth/login",
      payload: { email: TEST_OWNER_EMAIL },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("password_hash");
  });

  it("locks the account after repeated failures, then refuses even the correct password until the lock expires", async () => {
    await clearLockout();
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      expect((await login(TEST_OWNER_EMAIL, "wrong-password-attempt")).statusCode).toBe(401);
    }
    // Locked: the correct password is refused with the same generic error.
    const locked = await login();
    expect(locked.statusCode).toBe(401);
    expect(locked.json().error.code).toBe("invalid_credentials");

    // Confirm the lock window is set in the future (about 15 minutes).
    const [row] = await h.database
      .sql`select locked_until from admin_users where email = ${TEST_OWNER_EMAIL}`;
    const lockedUntil = new Date(row!.locked_until as string).getTime();
    expect(lockedUntil - Date.now()).toBeGreaterThan(LOCKOUT_MS - 60_000);

    await clearLockout();
    expect((await login()).statusCode).toBe(200);
  });

  it("records failed logins in the audit trail with a hashed email, never the attempted value", async () => {
    await login(TEST_OWNER_EMAIL, "wrong-password-for-audit");
    const rows = await h.database.sql`
      select metadata from audit_events
      where action = 'owner.login_failed'
      order by occurred_at desc limit 1`;
    const metadata = rows[0]!.metadata as { attemptedEmailDigest: string };
    expect(metadata.attemptedEmailDigest).toBe(sha256Hex(TEST_OWNER_EMAIL));
    expect(JSON.stringify(rows[0])).not.toContain("wrong-password-for-audit");
    expect(JSON.stringify(rows[0])).not.toContain(TEST_OWNER_EMAIL);
  });

  it("refuses a second owner account", async () => {
    expect(await ownerExists(h.services.db)).toBe(true);
    await expect(
      createOwner(h.services.db, "second@test.example", "another-long-passphrase-2026"),
    ).rejects.toMatchObject({
      code: "owner_exists",
      statusCode: 409,
    });
  });
});

describe("sessions", () => {
  it("accepts a valid session and rejects a request without a cookie", async () => {
    const session = await loginOwner(app);
    const ok = await app.inject({
      method: "GET",
      url: "/admin/api/v1/auth/session",
      headers: { cookie: session.cookie },
    });
    expect(ok.statusCode).toBe(200);

    const none = await app.inject({ method: "GET", url: "/admin/api/v1/auth/session" });
    expect(none.statusCode).toBe(401);
    expect(none.json().error.code).toBe("admin_authentication_required");
  });

  it("expires a session after the absolute lifetime, using the service clock", async () => {
    const res = await login();
    const token = String(res.headers["set-cookie"]).split(";")[0]!.split("=")[1]!;
    const issuedAt = Date.now();
    expect(await validateSession(h.services.db, token, new Date(issuedAt))).not.toBeNull();
    expect(
      await validateSession(h.services.db, token, new Date(issuedAt + SESSION_ABSOLUTE_TTL_MS + 1000)),
    ).toBeNull();
  });

  it("expires a session after the idle timeout", async () => {
    const res = await login();
    const token = String(res.headers["set-cookie"]).split(";")[0]!.split("=")[1]!;
    const issuedAt = Date.now();
    expect(
      await validateSession(h.services.db, token, new Date(issuedAt + SESSION_IDLE_TTL_MS + 1000)),
    ).toBeNull();
  });

  it("stores only a hash of the session token", async () => {
    const res = await login();
    const token = String(res.headers["set-cookie"]).split(";")[0]!.split("=")[1]!;
    const rows = await h.database
      .sql`select token_hash from admin_sessions where token_hash = ${sha256Hex(token)}`;
    expect(rows).toHaveLength(1);
    const all = await h.database
      .sql`select to_jsonb(s) as row from admin_sessions s where token_hash = ${sha256Hex(token)}`;
    expect(JSON.stringify(all[0])).not.toContain(token);
  });

  it("logs out, clears the cookie, and makes the old cookie unusable", async () => {
    const session = await loginOwner(app);
    const out = await app.inject({
      method: "POST",
      url: "/admin/api/v1/auth/logout",
      headers: adminHeaders(session),
      payload: {},
    });
    expect(out.statusCode).toBe(204);
    expect(String(out.headers["set-cookie"])).toMatch(/rayneops_admin=;/);

    const after = await app.inject({
      method: "GET",
      url: "/admin/api/v1/auth/session",
      headers: { cookie: session.cookie },
    });
    expect(after.statusCode).toBe(401);
  });

  it("lists sessions and revokes another session by ID", async () => {
    const current = await loginOwner(app);
    const other = await loginOwner(app);

    const listed = await app.inject({
      method: "GET",
      url: "/admin/api/v1/sessions",
      headers: { cookie: current.cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.body).not.toMatch(/token_hash|csrf|tokenHash/i);
    const ids = listed.json().data as Array<{ id: string; current: boolean }>;
    expect(ids.some((s) => s.current)).toBe(true);

    // Find the other session: the one that is not current. Revoke it.
    const otherRow = ids.find((s) => !s.current);
    expect(otherRow).toBeDefined();
    const revoked = await app.inject({
      method: "POST",
      url: `/admin/api/v1/sessions/${otherRow!.id}/revoke`,
      headers: adminHeaders(current),
      payload: {},
    });
    expect(revoked.statusCode).toBe(204);
    const rejected = await app.inject({
      method: "GET",
      url: "/admin/api/v1/auth/session",
      headers: { cookie: other.cookie },
    });
    expect(rejected.statusCode).toBe(401);
  });

  it("returns 404 when revoking a session ID that does not exist", async () => {
    const session = await loginOwner(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/sessions/00000000-0000-4000-8000-000000000001/revoke",
      headers: adminHeaders(session),
      payload: {},
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("CSRF and origin protection", () => {
  it("rejects a state-changing request with no CSRF token", async () => {
    const session = await loginOwner(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/applications",
      headers: { cookie: session.cookie, "content-type": "application/json" },
      payload: { name: "No CSRF", slug: "no-csrf-app", description: "" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("csrf_token_invalid");
  });

  it("rejects a wrong CSRF token", async () => {
    const session = await loginOwner(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/applications",
      headers: { cookie: session.cookie, "x-csrf-token": "x".repeat(43), "content-type": "application/json" },
      payload: { name: "Wrong CSRF", slug: "wrong-csrf-app", description: "" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("does not require a CSRF token for safe (GET) requests", async () => {
    const session = await loginOwner(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/api/v1/applications",
      headers: { cookie: session.cookie },
    });
    expect(res.statusCode).toBe(200);
  });

  it("rotates the CSRF token and invalidates the previous one", async () => {
    const session = await loginOwner(app);
    const rotated = await app.inject({
      method: "POST",
      url: "/admin/api/v1/auth/csrf-token",
      headers: adminHeaders(session),
      payload: {},
    });
    expect(rotated.statusCode).toBe(200);
    const newToken = rotated.json().csrfToken as string;
    expect(newToken).not.toBe(session.csrf);

    const old = await app.inject({
      method: "POST",
      url: "/admin/api/v1/applications",
      headers: adminHeaders(session),
      payload: { name: "Old token", slug: "old-token-app", description: "" },
    });
    expect(old.statusCode).toBe(403);

    const fresh = await app.inject({
      method: "POST",
      url: "/admin/api/v1/applications",
      headers: { cookie: session.cookie, "x-csrf-token": newToken, "content-type": "application/json" },
      payload: { name: "New token", slug: "new-token-app-" + Date.now().toString(36), description: "" },
    });
    expect(fresh.statusCode).toBe(201);
  });

  it("refuses a browser request from an origin that is not allowed", async () => {
    const session = await loginOwner(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/applications",
      headers: { ...adminHeaders(session), origin: "https://evil.example" },
      payload: { name: "Evil", slug: "evil-origin-app", description: "" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("origin_not_allowed");
  });

  it("allows a request from an explicitly allowed origin", async () => {
    const session = await loginOwner(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/applications",
      headers: { ...adminHeaders(session), origin: "https://admin.test.example" },
      payload: { name: "Allowed", slug: "allowed-origin-" + Date.now().toString(36), description: "" },
    });
    expect(res.statusCode).toBe(201);
  });
});

describe("password change", () => {
  it("requires the current password, revokes other sessions, and keeps the current one", async () => {
    const current = await loginOwner(app);
    const other = await loginOwner(app);

    const wrong = await app.inject({
      method: "POST",
      url: "/admin/api/v1/auth/password",
      headers: adminHeaders(current),
      payload: { currentPassword: "not-the-current-one", newPassword: TEST_OWNER_NEW_PASSWORD },
    });
    expect(wrong.statusCode).toBe(401);

    const changed = await app.inject({
      method: "POST",
      url: "/admin/api/v1/auth/password",
      headers: adminHeaders(current),
      payload: { currentPassword: TEST_OWNER_PASSWORD, newPassword: TEST_OWNER_NEW_PASSWORD },
    });
    expect(changed.statusCode).toBe(204);

    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/api/v1/auth/session",
          headers: { cookie: current.cookie },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/api/v1/auth/session",
          headers: { cookie: other.cookie },
        })
      ).statusCode,
    ).toBe(401);

    // Old password no longer works; new one does.
    expect((await login(TEST_OWNER_EMAIL, TEST_OWNER_PASSWORD)).statusCode).toBe(401);
    const renewed = await login(TEST_OWNER_EMAIL, TEST_OWNER_NEW_PASSWORD);
    expect(renewed.statusCode).toBe(200);

    // Restore the original password so other test files keep working.
    const restoreSession = await loginOwner(app, TEST_OWNER_EMAIL, TEST_OWNER_NEW_PASSWORD);
    const restored = await app.inject({
      method: "POST",
      url: "/admin/api/v1/auth/password",
      headers: adminHeaders(restoreSession),
      payload: { currentPassword: TEST_OWNER_NEW_PASSWORD, newPassword: TEST_OWNER_PASSWORD },
    });
    expect(restored.statusCode).toBe(204);
  });

  it("rejects a new password shorter than the policy minimum", async () => {
    const session = await loginOwner(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/auth/password",
      headers: adminHeaders(session),
      payload: { currentPassword: TEST_OWNER_PASSWORD, newPassword: "short" },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("login rate limiting (HTTP layer)", () => {
  it("returns 429 with the standard envelope after the configured number of attempts", async () => {
    const limited = await createHarness({ adminLoginRateLimit: 3 });
    try {
      let last = 0;
      for (let i = 0; i < 4; i++) {
        const res = await limited.app.inject({
          method: "POST",
          url: "/admin/api/v1/auth/login",
          payload: { email: TEST_OWNER_EMAIL, password: "wrong-password-for-rate-test" },
        });
        last = res.statusCode;
        if (res.statusCode === 429) {
          expect(res.json().error.type).toBe("rate_limit_error");
          expect(res.json().error.code).toBe("too_many_requests");
        }
      }
      expect(last).toBe(429);
    } finally {
      await limited.close();
      await clearLockout();
    }
  });
});

describe("production cookie configuration", () => {
  it("marks the session cookie Secure when secure cookies are enabled", async () => {
    const secure = await createHarness({ secureCookies: true });
    try {
      const res = await secure.app.inject({
        method: "POST",
        url: "/admin/api/v1/auth/login",
        payload: { email: TEST_OWNER_EMAIL, password: TEST_OWNER_PASSWORD },
      });
      expect(String(res.headers["set-cookie"])).toMatch(/; Secure/);
    } finally {
      await secure.close();
    }
  });
});
