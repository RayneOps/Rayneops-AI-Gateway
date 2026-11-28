import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  createHarness,
  loginOwner,
  adminHeaders,
  unique,
  type Harness,
  type OwnerSession,
} from "./harness.js";
import { authenticateClientKey } from "../../src/services/client-keys.js";
import { GatewayError } from "../../src/lib/errors.js";

/**
 * Application registry, client key lifecycle, and application authentication (HTTP + service level).
 */

let h: Harness;
let app: FastifyInstance;
let session: OwnerSession;

beforeAll(async () => {
  h = await createHarness();
  app = h.app;
  session = await loginOwner(app);
});

afterAll(async () => {
  await h?.close();
});

async function createApp(name: string, slug: string): Promise<{ id: string; slug: string }> {
  const res = await app.inject({
    method: "POST",
    url: "/admin/api/v1/applications",
    headers: adminHeaders(session),
    payload: { name, slug, description: "test application" },
  });
  expect(res.statusCode).toBe(201);
  return res.json();
}

async function issueKey(appId: string, name = "primary"): Promise<{ key: string; metadata: { id: string } }> {
  const res = await app.inject({
    method: "POST",
    url: `/admin/api/v1/applications/${appId}/keys`,
    headers: adminHeaders(session),
    payload: { name },
  });
  expect(res.statusCode).toBe(201);
  return res.json();
}

function bearer(key: string) {
  return { authorization: `Bearer ${key}` };
}

describe("application registry", () => {
  it("creates an application with the required fields and no secrets", async () => {
    const slug = unique("crm");
    const created = await createApp("CRM", slug);
    expect(created).toMatchObject({ name: "CRM", slug, status: "active" });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created).toHaveProperty("lastActivityAt", null);
  });

  it("rejects a duplicate slug with 409 slug_conflict", async () => {
    const slug = unique("dup");
    await createApp("First", slug);
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/applications",
      headers: adminHeaders(session),
      payload: { name: "Second", slug, description: "" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("slug_conflict");
  });

  it.each([
    ["uppercase slug", "Bad-Slug"],
    ["slug with spaces", "has space"],
    ["leading hyphen", "-bad"],
    ["double hyphen", "bad--slug"],
  ])("rejects an invalid slug (%s)", async (_label, slug) => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/applications",
      headers: adminHeaders(session),
      payload: { name: "X", slug, description: "" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("validation_failed");
  });

  it("rejects unknown fields such as a client-supplied status", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/applications",
      headers: adminHeaders(session),
      payload: { name: "X", slug: unique("strict"), description: "", status: "disabled" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("lists applications with a status filter", async () => {
    const slug = unique("listed");
    const created = await createApp("Listed", slug);
    await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${created.id}/disable`,
      headers: adminHeaders(session),
      payload: {},
    });
    const res = await app.inject({
      method: "GET",
      url: "/admin/api/v1/applications?status=disabled&limit=200",
      headers: { cookie: session.cookie },
    });
    expect(res.statusCode).toBe(200);
    const ids = (res.json().data as Array<{ id: string; status: string }>).map((a) => a.id);
    expect(ids).toContain(created.id);
    expect(res.json().data.every((a: { status: string }) => a.status === "disabled")).toBe(true);
  });

  it("updates name and description, and records only the changed field names in the audit trail", async () => {
    const created = await createApp("Before", unique("upd"));
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/api/v1/applications/${created.id}`,
      headers: adminHeaders(session),
      payload: { name: "After" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().name).toBe("After");

    const audit = await app.inject({
      method: "GET",
      url: `/admin/api/v1/audit-events?action=application.updated&limit=200`,
      headers: { cookie: session.cookie },
    });
    const event = (
      audit.json().data as Array<{ target: { id: string } | null; metadata: { changedFields: string[] } }>
    ).find((e) => e.target?.id === created.id);
    expect(event?.metadata.changedFields).toEqual(["name"]);
  });

  it("refuses an empty update", async () => {
    const created = await createApp("Empty", unique("empty"));
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/api/v1/applications/${created.id}`,
      headers: adminHeaders(session),
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 404 for an unknown application ID and 400 for a malformed one", async () => {
    const unknown = await app.inject({
      method: "GET",
      url: "/admin/api/v1/applications/00000000-0000-4000-8000-000000000000",
      headers: { cookie: session.cookie },
    });
    expect(unknown.statusCode).toBe(404);

    const malformed = await app.inject({
      method: "GET",
      url: "/admin/api/v1/applications/not-a-uuid",
      headers: { cookie: session.cookie },
    });
    expect(malformed.statusCode).toBe(400);
  });

  it("reports activity with key counts and zero usage until logging is enabled", async () => {
    const created = await createApp("Activity", unique("activity"));
    await issueKey(created.id, "one");
    const res = await app.inject({
      method: "GET",
      url: `/admin/api/v1/applications/${created.id}/activity`,
      headers: { cookie: session.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().keys).toEqual({ active: 1, revoked: 0 });
    expect(res.json().usageLast24Hours.total).toBe(0);
  });
});

describe("disabling and enabling applications", () => {
  it("blocks a disabled application's existing key and re-allows it after enabling", async () => {
    const created = await createApp("Toggle", unique("toggle"));
    const { key } = await issueKey(created.id);

    expect((await app.inject({ method: "GET", url: "/v1/me", headers: bearer(key) })).statusCode).toBe(200);

    await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${created.id}/disable`,
      headers: adminHeaders(session),
      payload: {},
    });
    const blocked = await app.inject({ method: "GET", url: "/v1/me", headers: bearer(key) });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe("application_disabled");

    await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${created.id}/enable`,
      headers: adminHeaders(session),
      payload: {},
    });
    expect((await app.inject({ method: "GET", url: "/v1/me", headers: bearer(key) })).statusCode).toBe(200);
  });

  it("refuses to issue a key for a disabled application", async () => {
    const created = await createApp("NoKeys", unique("nokeys"));
    await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${created.id}/disable`,
      headers: adminHeaders(session),
      payload: {},
    });
    const res = await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${created.id}/keys`,
      headers: adminHeaders(session),
      payload: { name: "blocked" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("application_disabled");
  });
});

describe("client API key issue and listing", () => {
  it("returns the full key once at issue time, and never in listings or metadata", async () => {
    const created = await createApp("Issue", unique("issue"));
    const issued = await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${created.id}/keys`,
      headers: adminHeaders(session),
      payload: { name: "ci-runner" },
    });
    expect(issued.statusCode).toBe(201);
    expect(issued.headers["cache-control"]).toBe("no-store");
    const { key, metadata } = issued.json();
    expect(key).toMatch(/^rop_live_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
    expect(metadata).toMatchObject({ name: "ci-runner", status: "active", applicationId: created.id });
    // The secret is the last 43 characters of the key. It must not appear in the metadata.
    expect(JSON.stringify(metadata)).not.toContain(key.slice(-43));

    const listed = await app.inject({
      method: "GET",
      url: `/admin/api/v1/applications/${created.id}/keys`,
      headers: { cookie: session.cookie },
    });
    const body = listed.body;
    expect(body).not.toContain(key);
    expect(body).not.toContain("secretHash");
    expect(body).not.toContain("secret_hash");
    expect(listed.json().data).toHaveLength(1);
  });

  it("rejects an expiry date in the past", async () => {
    const created = await createApp("PastExpiry", unique("past"));
    const res = await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${created.id}/keys`,
      headers: adminHeaders(session),
      payload: { name: "old", expiresAt: "2001-01-01T00:00:00Z" },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("application authentication (/v1)", () => {
  let appId: string;
  let key: string;

  beforeAll(async () => {
    const created = await createApp("Auth", unique("auth"));
    appId = created.id;
    key = (await issueKey(appId, "auth-test")).key;
  });

  it("accepts a valid key and returns only identifiers", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/me", headers: bearer(key) });
    expect(res.statusCode).toBe(200);
    expect(res.json().application.id).toBe(appId);
    expect(res.body).not.toMatch(/secret|hash|rop_live_/i);
  });

  it("returns 401 missing_credentials with a WWW-Authenticate challenge when no header is sent", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("missing_credentials");
    expect(res.headers["www-authenticate"]).toContain("Bearer");
  });

  it("returns the same invalid_api_key error for malformed, unknown and wrong-secret keys", async () => {
    const malformed = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: { authorization: "Bearer nonsense" },
    });
    const unknown = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: bearer("rop_live_ffffffffffff_" + "A".repeat(43)),
    });
    const wrongSecret = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: bearer(key.slice(0, -43) + "B".repeat(43)),
    });

    for (const res of [malformed, unknown, wrongSecret]) {
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("invalid_api_key");
      expect(res.json().error.message).toBe("The API key is invalid.");
    }
  });

  it("rejects a Basic or otherwise non-Bearer authorization scheme as invalid_api_key", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: { authorization: "Basic dXNlcjpwYXNz" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("invalid_api_key");
  });

  it("records last-used time after a successful authentication", async () => {
    const created = await createApp("LastUsed", unique("lastused"));
    const issued = await issueKey(created.id, "lu");
    expect(issued.metadata).toHaveProperty("id");
    await app.inject({ method: "GET", url: "/v1/me", headers: bearer(issued.key) });
    // The timestamp is written asynchronously; allow a short moment for it to land.
    await new Promise((r) => setTimeout(r, 200));
    const listed = await app.inject({
      method: "GET",
      url: `/admin/api/v1/applications/${created.id}/keys`,
      headers: { cookie: session.cookie },
    });
    expect(listed.json().data[0].lastUsedAt).not.toBeNull();
  });
});

describe("revocation, expiry and rotation", () => {
  it("revokes a key: later requests fail with api_key_revoked; a second revoke is idempotent", async () => {
    const created = await createApp("Revoke", unique("revoke"));
    const { key, metadata } = await issueKey(created.id);

    const first = await app.inject({
      method: "POST",
      url: `/admin/api/v1/keys/${metadata.id}/revoke`,
      headers: adminHeaders(session),
      payload: { reason: "manual" },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().status).toBe("revoked");

    const second = await app.inject({
      method: "POST",
      url: `/admin/api/v1/keys/${metadata.id}/revoke`,
      headers: adminHeaders(session),
      payload: {},
    });
    expect(second.statusCode).toBe(200);

    const used = await app.inject({ method: "GET", url: "/v1/me", headers: bearer(key) });
    expect(used.statusCode).toBe(401);
    expect(used.json().error.code).toBe("api_key_revoked");
  });

  it("refuses 'rotated' as a manual revocation reason (only the rotation operation may set it)", async () => {
    const created = await createApp("RevReason", unique("revreason"));
    const { metadata } = await issueKey(created.id);
    const res = await app.inject({
      method: "POST",
      url: `/admin/api/v1/keys/${metadata.id}/revoke`,
      headers: adminHeaders(session),
      payload: { reason: "rotated" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("treats a key past its expiry as expired, using the service clock", async () => {
    const created = await createApp("Expire", unique("expire"));
    const future = new Date(Date.now() + 60 * 60 * 1000);
    const res = await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${created.id}/keys`,
      headers: adminHeaders(session),
      payload: { name: "short", expiresAt: future.toISOString() },
    });
    const { key } = res.json();

    // Works before expiry.
    const ok = await authenticateClientKey(h.services.db, h.services.clientKeyPepper, key, new Date());
    expect(ok.application.id).toBe(created.id);

    // Rejected after expiry, without sleeping.
    const later = new Date(future.getTime() + 1000);
    await expect(
      authenticateClientKey(h.services.db, h.services.clientKeyPepper, key, later),
    ).rejects.toMatchObject({
      code: "api_key_expired",
      statusCode: 401,
    });
  });

  it("rotates a key: the new key works, the old key is revoked, and the link is recorded", async () => {
    const created = await createApp("Rotate", unique("rotate"));
    const original = await issueKey(created.id, "rotating");

    const rotated = await app.inject({
      method: "POST",
      url: `/admin/api/v1/keys/${original.metadata.id}/rotate`,
      headers: adminHeaders(session),
      payload: {},
    });
    expect(rotated.statusCode).toBe(201);
    expect(rotated.headers["cache-control"]).toBe("no-store");
    const { key: newKey, metadata: newMeta } = rotated.json();
    expect(newKey).not.toBe(original.key);
    expect(newMeta.name).toBe("rotating");

    expect((await app.inject({ method: "GET", url: "/v1/me", headers: bearer(newKey) })).statusCode).toBe(
      200,
    );
    const old = await app.inject({ method: "GET", url: "/v1/me", headers: bearer(original.key) });
    expect(old.json().error.code).toBe("api_key_revoked");

    const oldMeta = await app.inject({
      method: "GET",
      url: `/admin/api/v1/keys/${original.metadata.id}/usage`,
      headers: { cookie: session.cookie },
    });
    expect(oldMeta.statusCode).toBe(200);
  });

  it("refuses to rotate a revoked key", async () => {
    const created = await createApp("RotRevoked", unique("rotrev"));
    const { metadata } = await issueKey(created.id);
    await app.inject({
      method: "POST",
      url: `/admin/api/v1/keys/${metadata.id}/revoke`,
      headers: adminHeaders(session),
      payload: {},
    });
    const res = await app.inject({
      method: "POST",
      url: `/admin/api/v1/keys/${metadata.id}/rotate`,
      headers: adminHeaders(session),
      payload: {},
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("api_key_revoked");
  });

  it("returns usage metadata for a key without revealing secrets", async () => {
    const created = await createApp("Usage", unique("usage"));
    const { metadata } = await issueKey(created.id);
    const res = await app.inject({
      method: "GET",
      url: `/admin/api/v1/keys/${metadata.id}/usage`,
      headers: { cookie: session.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().usageLast24Hours).toEqual({ total: 0, success: 0, error: 0, rejected: 0 });
    expect(res.body).not.toContain("secretHash");
  });
});

describe("error type consistency", () => {
  it("authentication failures are GatewayError instances with the authentication_error type", async () => {
    const err = await authenticateClientKey(h.services.db, h.services.clientKeyPepper, "bad").catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(GatewayError);
    expect((err as GatewayError).type).toBe("authentication_error");
  });
});
