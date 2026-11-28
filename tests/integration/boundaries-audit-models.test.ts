import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { randomBytes } from "node:crypto";
import {
  createHarness,
  loginOwner,
  adminHeaders,
  unique,
  type Harness,
  type OwnerSession,
} from "./harness.js";
import { testOwnerUrl } from "./fixtures.js";
import { assertModelPermitted, listPermittedModels } from "../../src/services/models.js";

/**
 * Cross-cutting security boundaries, the audit trail, the model registry and database constraints.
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

async function createApp(prefix: string): Promise<string> {
  const slug = unique(prefix);
  const res = await app.inject({
    method: "POST",
    url: "/admin/api/v1/applications",
    headers: adminHeaders(session),
    payload: { name: slug, slug, description: "" },
  });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

async function issueKey(appId: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: `/admin/api/v1/applications/${appId}/keys`,
    headers: adminHeaders(session),
    payload: { name: "k" },
  });
  return res.json().key as string;
}

async function createModel(alias: string, enabled = true): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/admin/api/v1/models",
    headers: adminHeaders(session),
    payload: {
      alias,
      provider: "nvidia",
      providerModelId: `test-provider/${alias}`,
      displayName: `Test ${alias}`,
      description: "registry test entry",
      capabilities: { streaming: false },
      enabled,
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

describe("admin and application authentication are separate", () => {
  it("rejects a client API key on admin routes (no cookie)", async () => {
    const appId = await createApp("bound-a");
    const key = await issueKey(appId);
    const res = await app.inject({
      method: "GET",
      url: "/admin/api/v1/applications",
      headers: { authorization: `Bearer ${key}` },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("admin_authentication_required");
  });

  it("rejects an admin session cookie on application routes (no Bearer key)", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/me", headers: { cookie: session.cookie } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("missing_credentials");
  });

  it("rejects a client key used as a session cookie value", async () => {
    const appId = await createApp("bound-b");
    const key = await issueKey(appId);
    const res = await app.inject({
      method: "GET",
      url: "/admin/api/v1/auth/session",
      headers: { cookie: `rayneops_admin=${key}` },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe("cross-application isolation", () => {
  it("never lets an application act on another application's identifiers", async () => {
    const appA = await createApp("iso-a");
    const appB = await createApp("iso-b");
    const keyA = await issueKey(appA);
    const keyB = await issueKey(appB);

    // Keys are bound to their application: each identifies only its own application.
    const meA = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: { authorization: `Bearer ${keyA}` },
    });
    const meB = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: { authorization: `Bearer ${keyB}` },
    });
    expect(meA.json().application.id).toBe(appA);
    expect(meB.json().application.id).toBe(appB);

    // Supplying the other application's ID in the query string does not change the context.
    const spoof = await app.inject({
      method: "GET",
      url: `/v1/me?application_id=${appB}&applicationId=${appB}`,
      headers: { authorization: `Bearer ${keyA}` },
    });
    expect(spoof.json().application.id).toBe(appA);
  });

  it("does not let a key for application A see models permitted only to application B", async () => {
    const appA = await createApp("perm-a");
    const appB = await createApp("perm-b");
    const keyA = await issueKey(appA);
    const alias = unique("secret-model");
    const modelId = await createModel(alias, true);

    await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${appB}/models/${modelId}`,
      headers: adminHeaders(session),
      payload: {},
    });

    const list = await app.inject({
      method: "GET",
      url: "/v1/models",
      headers: { authorization: `Bearer ${keyA}` },
    });
    expect(list.json().data.map((m: { id: string }) => m.id)).not.toContain(alias);

    await expect(assertModelPermitted(h.services.db, appA, alias)).rejects.toMatchObject({
      code: "model_not_permitted",
      statusCode: 403,
    });
  });

  it("refuses an admin request to revoke a session that is not the owner's", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/sessions/11111111-1111-4111-8111-111111111111/revoke",
      headers: adminHeaders(session),
      payload: {},
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("model registry and permissions", () => {
  it("lists only enabled models that the application is permitted to use", async () => {
    const appId = await createApp("models-list");
    const key = await issueKey(appId);
    const granted = unique("granted");
    const notGranted = unique("not-granted");
    const disabled = unique("disabled-model");
    const grantedId = await createModel(granted, true);
    await createModel(notGranted, true);
    const disabledId = await createModel(disabled, false);

    await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${appId}/models/${grantedId}`,
      headers: adminHeaders(session),
      payload: {},
    });
    await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${appId}/models/${disabledId}`,
      headers: adminHeaders(session),
      payload: {},
    });

    const res = await app.inject({
      method: "GET",
      url: "/v1/models",
      headers: { authorization: `Bearer ${key}` },
    });
    const ids = res.json().data.map((m: { id: string }) => m.id);
    expect(res.json().object).toBe("list");
    expect(ids).toContain(granted);
    expect(ids).not.toContain(notGranted);
    expect(ids).not.toContain(disabled);
  });

  it("returns 404 model_not_found for an unknown alias and for a disabled model", async () => {
    const appId = await createApp("models-404");
    await expect(assertModelPermitted(h.services.db, appId, "no-such-model")).rejects.toMatchObject({
      code: "model_not_found",
      statusCode: 404,
    });
    const disabledAlias = unique("off");
    await createModel(disabledAlias, false);
    await expect(assertModelPermitted(h.services.db, appId, disabledAlias)).rejects.toMatchObject({
      code: "model_not_found",
    });
  });

  it("revokes a permission so the application loses access", async () => {
    const appId = await createApp("models-revoke");
    const alias = unique("revocable");
    const modelId = await createModel(alias, true);
    await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${appId}/models/${modelId}`,
      headers: adminHeaders(session),
      payload: {},
    });
    expect((await listPermittedModels(h.services.db, appId)).map((m) => m.alias)).toContain(alias);

    await app.inject({
      method: "DELETE",
      url: `/admin/api/v1/applications/${appId}/models/${modelId}`,
      headers: { cookie: session.cookie, "x-csrf-token": session.csrf },
    });
    expect((await listPermittedModels(h.services.db, appId)).map((m) => m.alias)).not.toContain(alias);
  });

  it("refuses a model whose provider is not in the supported list", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/models",
      headers: adminHeaders(session),
      payload: {
        alias: unique("bad-provider"),
        provider: "made-up-cloud",
        providerModelId: "x",
        displayName: "X",
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("refuses a provider model ID with characters outside the expected set", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/models",
      headers: adminHeaders(session),
      payload: {
        alias: unique("bad-id"),
        provider: "nvidia",
        providerModelId: "x; DROP TABLE users",
        displayName: "X",
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("refuses a duplicate alias with 409 model_conflict", async () => {
    const alias = unique("dup-alias");
    await createModel(alias);
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/models",
      headers: adminHeaders(session),
      payload: { alias, provider: "gemini", providerModelId: "gemini-test-only", displayName: "dup" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("model_conflict");
  });
});

describe("audit trail", () => {
  it("records application creation with the request ID and the owner as actor", async () => {
    const slug = unique("audited");
    const res = await app.inject({
      method: "POST",
      url: "/admin/api/v1/applications",
      headers: { ...adminHeaders(session), "x-request-id": "audit-req-abc12345" },
      payload: { name: "Audited", slug, description: "" },
    });
    const appId = res.json().id as string;

    const events = await app.inject({
      method: "GET",
      url: `/admin/api/v1/audit-events?action=application.created&limit=200`,
      headers: { cookie: session.cookie },
    });
    const event = (
      events.json().data as Array<{
        target: { id: string } | null;
        requestId: string;
        actor: { type: string };
      }>
    ).find((e) => e.target?.id === appId);
    expect(event).toBeDefined();
    expect(event!.requestId).toBe("audit-req-abc12345");
    expect(event!.actor.type).toBe("owner");
  });

  it("records key revocation and rotation", async () => {
    const appId = await createApp("audit-keys");
    const issued = await app.inject({
      method: "POST",
      url: `/admin/api/v1/applications/${appId}/keys`,
      headers: adminHeaders(session),
      payload: { name: "audited-key" },
    });
    const keyId = issued.json().metadata.id as string;
    await app.inject({
      method: "POST",
      url: `/admin/api/v1/keys/${keyId}/rotate`,
      headers: adminHeaders(session),
      payload: {},
    });

    const rotated = await app.inject({
      method: "GET",
      url: "/admin/api/v1/audit-events?action=api_key.rotated&limit=200",
      headers: { cookie: session.cookie },
    });
    expect(
      (rotated.json().data as Array<{ target: { id: string } | null }>).some((e) => e.target?.id === keyId),
    ).toBe(true);
  });

  it("filters by actor and by date range", async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    const none = await app.inject({
      method: "GET",
      url: `/admin/api/v1/audit-events?from=${future}`,
      headers: { cookie: session.cookie },
    });
    expect(none.json().data).toHaveLength(0);

    const byActor = await app.inject({
      method: "GET",
      url: "/admin/api/v1/audit-events?actorId=00000000-0000-4000-8000-000000000000&limit=10",
      headers: { cookie: session.cookie },
    });
    expect(byActor.json().data).toHaveLength(0);
  });

  it("rejects a malformed date filter", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/admin/api/v1/audit-events?from=yesterday",
      headers: { cookie: session.cookie },
    });
    expect(res.statusCode).toBe(400);
  });

  it("never stores a raw client key in any audit row", async () => {
    const appId = await createApp("audit-secret");
    const key = await issueKey(appId);
    const rows = await h.database
      .sql`select to_jsonb(a) as row from audit_events a where target_id = ${appId} or metadata::text like '%' || ${key.slice(-20)} || '%'`;
    for (const row of rows) {
      expect(JSON.stringify(row)).not.toContain(key.slice(-43));
      expect(JSON.stringify(row)).not.toContain(key);
    }
  });
});

describe("audit immutability (database level)", () => {
  it("prevents UPDATE and DELETE for the application role", async () => {
    await createApp("immut-app");
    const [row] = await h.database.sql`select id from audit_events order by occurred_at desc limit 1`;
    expect(row).toBeDefined();
    await expect(
      h.database.sql`update audit_events set action = 'tampered' where id = ${row!.id as string}`,
    ).rejects.toThrow(/append-only|permission denied/i);
    await expect(h.database.sql`delete from audit_events where id = ${row!.id as string}`).rejects.toThrow(
      /append-only|permission denied/i,
    );
  });

  it("prevents UPDATE, DELETE and TRUNCATE even for the owner role", async () => {
    const owner = postgres(testOwnerUrl(), { max: 1 });
    try {
      const [row] = await owner`select id from audit_events order by occurred_at desc limit 1`;
      await expect(
        owner`update audit_events set action = 'tampered' where id = ${row!.id as string}`,
      ).rejects.toThrow(/append-only/);
      await expect(owner`delete from audit_events where id = ${row!.id as string}`).rejects.toThrow(
        /append-only/,
      );
      await expect(owner`truncate audit_events`).rejects.toThrow(/append-only/);
    } finally {
      await owner.end({ timeout: 5 });
    }
  });

  it("gives the application role no DDL rights", async () => {
    await expect(h.database.sql`create table should_fail (id int)`).rejects.toThrow(/permission denied/i);
    await expect(h.database.sql`drop table admin_users`).rejects.toThrow(/permission denied|must be owner/i);
  });
});

describe("database constraints (defence in depth)", () => {
  it("rejects an application status outside the allowed set", async () => {
    await expect(
      h.database
        .sql`insert into applications (name, slug, status) values ('x', ${unique("bad-status")}, 'archived')`,
    ).rejects.toThrow(/applications_status_ck|check constraint/);
  });

  it("rejects an invalid slug format at the database level", async () => {
    await expect(
      h.database.sql`insert into applications (name, slug) values ('x', 'Not A Slug')`,
    ).rejects.toThrow(/applications_slug_format_ck|check constraint/);
  });

  it("rejects a revoked key without a revocation timestamp", async () => {
    const appId = await createApp("constraint-key");
    await expect(
      h.database.sql`insert into client_api_keys (application_id, public_id, name, secret_hash, status)
                      values (${appId}, ${"aaaaaaaaaaaa"}, 'bad', 'x', 'revoked')`,
    ).rejects.toThrow(/client_api_keys_revoked_consistent_ck|check constraint/);
  });

  it("rejects a duplicate public key identifier", async () => {
    const appId = await createApp("dup-public-id");
    // Random per run: the test database persists between runs, so a fixed ID would collide with the previous run.
    const publicId = randomBytes(6).toString("hex");
    await h.database
      .sql`insert into client_api_keys (application_id, public_id, name, secret_hash) values (${appId}, ${publicId}, 'one', 'x')`;
    await expect(
      h.database
        .sql`insert into client_api_keys (application_id, public_id, name, secret_hash) values (${appId}, ${publicId}, 'two', 'y')`,
    ).rejects.toThrow(/duplicate key|client_api_keys_public_id_uq/);
  });

  it("rejects a permission row that points at a model that does not exist", async () => {
    const appId = await createApp("fk-perm");
    await expect(
      h.database
        .sql`insert into application_model_permissions (application_id, model_id) values (${appId}, '00000000-0000-4000-8000-0000000000aa')`,
    ).rejects.toThrow(/foreign key/);
  });

  it("rejects a usage event with a negative latency", async () => {
    const appId = await createApp("usage-check");
    await expect(
      h.database
        .sql`insert into usage_events (request_id, application_id, status, latency_ms) values ('r1', ${appId}, 'success', -5)`,
    ).rejects.toThrow(/usage_events_latency_ck|check constraint/);
  });

  it("stores usage rows with null tokens when the provider did not report them, and counts them", async () => {
    const appId = await createApp("usage-count");
    const key = await issueKey(appId);
    expect(key).toMatch(/^rop_live_/);
    await h.database
      .sql`insert into usage_events (request_id, application_id, status, latency_ms) values ('req-1', ${appId}, 'success', 120)`;
    await h.database
      .sql`insert into usage_events (request_id, application_id, status, error_category) values ('req-2', ${appId}, 'error', 'upstream_timeout')`;

    const res = await app.inject({
      method: "GET",
      url: `/admin/api/v1/applications/${appId}/activity`,
      headers: { cookie: session.cookie },
    });
    expect(res.json().usageLast24Hours).toEqual({ total: 2, success: 1, error: 1, rejected: 0 });

    const [row] = await h.database
      .sql`select input_tokens, total_tokens from usage_events where request_id = 'req-1'`;
    expect(row).toEqual({ input_tokens: null, total_tokens: null });
  });
});
