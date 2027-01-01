# API reference

Base URL in local development: `http://127.0.0.1:3000`. All examples use placeholder values. Replace them with your own. Never paste real keys or passwords into documents, tickets or chat.

There are three API surfaces. They use different credentials and must not be mixed:

| Surface         | Path prefix     | Credential                                        | Used by                                |
| --------------- | --------------- | ------------------------------------------------- | -------------------------------------- |
| Health          | `/health`       | none                                              | monitoring                             |
| Application API | `/v1`           | `Authorization: Bearer <client key>`              | internal RayneOps apps                 |
| Owner admin API | `/admin/api/v1` | HttpOnly session cookie (+ CSRF header on writes) | the owner, via the admin UI or scripts |

## Conventions

- **Content type:** JSON only (`Content-Type: application/json`). Other types return 400 `invalid_json`.
- **Body size:** limited by `BODY_LIMIT_BYTES` (default 1 MiB). Larger bodies return 413 `payload_too_large`.
- **Unknown fields:** rejected with 400 `validation_failed`. Clients cannot set fields such as `status` or `application_id` unless the endpoint documents them.
- **Request IDs:** every response has an `X-Request-Id` header. Send your own (8 to 64 characters of `A-Z a-z 0-9 _ -`) to correlate logs, or one is generated.
- **IDs:** UUIDs. Malformed IDs return 400 `validation_failed`.
- **Pagination:** `limit` (1 to 200, default 50) and `offset` (default 0).
- **Timestamps:** ISO 8601 in UTC.

### Error envelope

Every error has this shape:

```json
{
  "error": {
    "type": "authentication_error",
    "code": "invalid_api_key",
    "message": "The API key is invalid.",
    "request_id": "c6e63299-640e-46df-86d1-cf57d26cb951"
  }
}
```

| `type`                  | Typical status     | Meaning                                              |
| ----------------------- | ------------------ | ---------------------------------------------------- |
| `invalid_request_error` | 400, 404, 409, 413 | The request is wrong or conflicts with current state |
| `authentication_error`  | 401                | Credentials are missing or not accepted              |
| `permission_error`      | 403                | Credentials are valid but not allowed                |
| `not_found_error`       | 404                | Unknown resource or route                            |
| `rate_limit_error`      | 429                | Too many requests                                    |
| `internal_error`        | 500                | Unexpected failure. Details are logged, not returned |

Common `code` values:

| Code                               | Status                        | When                                                               |
| ---------------------------------- | ----------------------------- | ------------------------------------------------------------------ |
| `validation_failed`                | 400                           | Input is invalid. The message names fields but never echoes values |
| `invalid_json`                     | 400                           | Body is not valid JSON                                             |
| `route_not_found`                  | 404                           | No route matches                                                   |
| `missing_credentials`              | 401                           | `/v1` request without an `Authorization` header                    |
| `invalid_api_key`                  | 401                           | Malformed, unknown or wrong-secret key (deliberately identical)    |
| `api_key_revoked`                  | 401                           | Correct key, but revoked                                           |
| `api_key_expired`                  | 401                           | Correct key, but past its expiry                                   |
| `application_disabled`             | 403 (on /v1) / 409 (on admin) | Application is disabled                                            |
| `model_not_found`                  | 404                           | Unknown or disabled model alias                                    |
| `model_not_permitted`              | 403                           | Model exists but this application may not use it                   |
| `admin_authentication_required`    | 401                           | Admin route without a valid session                                |
| `csrf_token_invalid`               | 403                           | Admin write without a correct `X-CSRF-Token`                       |
| `origin_not_allowed`               | 403                           | Browser request from an origin not in `CORS_ALLOWED_ORIGINS`       |
| `invalid_credentials`              | 401                           | Owner login failed (wrong password, unknown email, or locked)      |
| `slug_conflict` / `model_conflict` | 409                           | Duplicate slug or alias                                            |
| `owner_exists`                     | 409                           | An owner account already exists                                    |
| `too_many_requests`                | 429                           | Login rate limit reached                                           |

---

## Health

### `GET /health`

No credentials. Returns coarse status only.

```bash
curl -i http://127.0.0.1:3000/health
```

```json
{ "status": "ok", "checks": { "database": "up" } }
```

Returns `503` with `"status":"degraded"` when the database is unreachable.

---

## Application API (`/v1`)

Send the client key in the `Authorization` header:

```bash
curl -s http://127.0.0.1:3000/v1/me \
  -H "Authorization: Bearer rop_live_<12 hex>_<43 chars>"
```

The application is determined by the key. No request field can change it.

### `GET /v1/me`

```json
{
  "application": { "id": "2b1c...uuid", "slug": "crm-assistant", "name": "CRM Assistant" },
  "key": { "id": "9a7e...uuid", "name": "ci-runner" }
}
```

### `GET /v1/models`

Returns only enabled models this application is permitted to use. OpenAI-style list shape.

```json
{
  "object": "list",
  "data": [{ "id": "general-chat", "object": "model", "owned_by": "rayneops" }]
}
```

The `id` is the RayneOps alias, not a provider model ID.

### Authentication failures on `/v1`

| Situation                                              | Status | `code`                                                      |
| ------------------------------------------------------ | ------ | ----------------------------------------------------------- |
| No `Authorization` header                              | 401    | `missing_credentials` (includes `WWW-Authenticate: Bearer`) |
| Non-Bearer scheme, malformed, unknown, or wrong secret | 401    | `invalid_api_key`                                           |
| Correct secret, key revoked                            | 401    | `api_key_revoked`                                           |
| Correct secret, key expired                            | 401    | `api_key_expired`                                           |
| Correct secret, application disabled                   | 403    | `application_disabled`                                      |

`invalid_api_key` is identical for malformed, unknown and wrong-secret keys. The response never says which part was wrong.

---

## Owner admin API (`/admin/api/v1`)

### Session rules

- Sign in with `POST /auth/login`. The response sets an `HttpOnly`, `SameSite=Strict` cookie named `rayneops_admin`, scoped to `Path=/admin`. In production the cookie is also `Secure`.
- The login response includes a `csrfToken`. Keep it in memory (not in local storage). Send it as `X-CSRF-Token` on every `POST`, `PUT`, `PATCH` and `DELETE`.
- Sessions expire 8 hours after sign-in, or after 1 hour without use, whichever comes first.
- Client keys are not accepted on this surface.

### Authentication

#### `POST /auth/login` (rate limited per IP)

```bash
curl -i -X POST http://127.0.0.1:3000/admin/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"owner@example.com","password":"<your-owner-password>"}'
```

```json
{
  "admin": { "id": "6f0b...uuid", "email": "owner@example.com" },
  "csrfToken": "<43 characters>",
  "expiresAt": "2026-11-29T00:00:00.000Z"
}
```

Failure: `401 invalid_credentials`. The message is the same for a wrong password, an unknown email and a locked account.

#### `GET /auth/session`

Returns `{ "admin": { "id", "email" } }` for a valid session.

#### `POST /auth/logout`

Revokes the current session and clears the cookie. Returns `204`.

#### `POST /auth/csrf-token`

Rotates the CSRF token for the current session. The previous token stops working immediately. Returns `{ "csrfToken": "..." }`.

#### `POST /auth/password`

```json
{ "currentPassword": "<current>", "newPassword": "<at least 12 characters>" }
```

Returns `204`. Every other session of the owner is revoked. Wrong current password: `401 invalid_credentials`.

### Sessions

| Method | Path                   | Notes                                                        |
| ------ | ---------------------- | ------------------------------------------------------------ |
| GET    | `/sessions`            | Active sessions with `current` flag. No token or hash fields |
| POST   | `/sessions/:id/revoke` | Returns `204`. Unknown ID: `404`                             |

### Applications

| Method | Path                         | Body / query                                 | Response                                 |
| ------ | ---------------------------- | -------------------------------------------- | ---------------------------------------- |
| GET    | `/applications`              | `status=active\|disabled`, `limit`, `offset` | `{ data: [...] }`                        |
| POST   | `/applications`              | `{ name, slug, description? }`               | `201` application                        |
| GET    | `/applications/:id`          |                                              | application                              |
| PATCH  | `/applications/:id`          | `{ name?, description? }` (at least one)     | application                              |
| POST   | `/applications/:id/enable`   | `{}`                                         | application                              |
| POST   | `/applications/:id/disable`  | `{}`                                         | application                              |
| GET    | `/applications/:id/activity` |                                              | last activity, key counts, 24-hour usage |

Slugs are lowercase letters, digits and single hyphens, 2 to 64 characters. The slug cannot be changed after creation.

```bash
curl -s -X POST http://127.0.0.1:3000/admin/api/v1/applications \
  -H "Cookie: rayneops_admin=<session cookie value>" \
  -H "X-CSRF-Token: <csrf token>" \
  -H "Content-Type: application/json" \
  -d '{"name":"CRM Assistant","slug":"crm-assistant","description":"Internal CRM copilot"}'
```

### Client API keys

| Method | Path                     | Body                                     | Response                                                                |
| ------ | ------------------------ | ---------------------------------------- | ----------------------------------------------------------------------- |
| GET    | `/applications/:id/keys` |                                          | `{ data: [metadata] }`. Never includes the key or its hash              |
| POST   | `/applications/:id/keys` | `{ name, expiresAt? }`                   | `201 { key, metadata }`. `key` is shown once. `Cache-Control: no-store` |
| GET    | `/keys/:id`              |                                          | metadata                                                                |
| GET    | `/keys/:id/usage`        |                                          | last used time and 24-hour usage                                        |
| POST   | `/keys/:id/revoke`       | `{ reason?: "manual" \| "compromised" }` | metadata (idempotent)                                                   |
| POST   | `/keys/:id/rotate`       | `{ name?, expiresAt? }`                  | `201 { key, metadata }`. Old key revoked in the same step               |

Example: issue a key (the response contains the only copy of the secret).

```bash
curl -s -X POST http://127.0.0.1:3000/admin/api/v1/applications/<application-id>/keys \
  -H "Cookie: rayneops_admin=<session cookie value>" \
  -H "X-CSRF-Token: <csrf token>" \
  -H "Content-Type: application/json" \
  -d '{"name":"crm-production-2026-11"}'
```

Metadata shape:

```json
{
  "id": "9a7e...uuid",
  "applicationId": "2b1c...uuid",
  "publicId": "0123456789ab",
  "name": "crm-production-2026-11",
  "status": "active",
  "createdAt": "2026-11-28T17:00:00.000Z",
  "lastUsedAt": null,
  "expiresAt": null,
  "revokedAt": null,
  "revokedReason": null,
  "rotatedToKeyId": null
}
```

`status` is `active`, `revoked`, or `expired` (active but past `expiresAt`). Refusals: rotating a revoked key returns `409 api_key_revoked`; issuing or rotating for a disabled application returns `409 application_disabled`; an expiry in the past returns `400`.

### Model registry and permissions

| Method | Path                                | Body                                                      | Response                                |
| ------ | ----------------------------------- | --------------------------------------------------------- | --------------------------------------- |
| GET    | `/models`                           |                                                           | `{ data: [model] }`                     |
| POST   | `/models`                           | see below                                                 | `201` model                             |
| PATCH  | `/models/:id`                       | `{ displayName?, description?, capabilities?, enabled? }` | model                                   |
| GET    | `/applications/:id/models`          |                                                           | enabled models this application may use |
| POST   | `/applications/:id/models/:modelId` | `{}`                                                      | `204` (grants permission; idempotent)   |
| DELETE | `/applications/:id/models/:modelId` |                                                           | `204` (revokes permission; idempotent)  |

Create a model. **`providerModelId` must be copied from the provider's documentation or your account listing.** The Gateway does not generate or guess it.

```json
{
  "alias": "general-chat",
  "provider": "nvidia",
  "providerModelId": "<exact ID from NVIDIA documentation>",
  "displayName": "General chat",
  "description": "Default chat model",
  "capabilities": { "streaming": false },
  "enabled": false
}
```

`provider` must be one of `mock`, `openrouter`, `nvidia`, `gemini`. Models are created disabled unless you set `enabled: true`. Sending an empty or invented `providerModelId` is your responsibility to avoid; verify the upstream account and exact model yourself.

### Audit log (read only)

`GET /audit-events?action=&actorId=&from=&to=&limit=&offset=`

```json
{
  "data": [
    {
      "id": "...",
      "occurredAt": "2026-11-28T17:00:00.000Z",
      "actor": { "type": "owner", "id": "6f0b...uuid" },
      "action": "api_key.created",
      "target": { "type": "api_key", "id": "9a7e...uuid" },
      "requestId": "c6e63299-640e-46df-86d1-cf57d26cb951",
      "metadata": { "applicationId": "2b1c...uuid", "publicId": "0123456789ab", "expires": false }
    }
  ],
  "limit": 50,
  "offset": 0
}
```

Filters: `action` (exact match), `actorId` (UUID), `from` and `to` (ISO 8601). Audit rows never contain secrets, passwords, tokens or prompts.

Recorded actions: `application.created`, `application.updated`, `application.enabled`, `application.disabled`, `api_key.created`, `api_key.revoked`, `api_key.rotated`, `model.created`, `model.updated`, `model.permission_granted`, `model.permission_revoked`, `owner.created`, `owner.login`, `owner.login_failed`, `owner.logout`, `owner.password_changed`, `owner.csrf_rotated`, `admin_session.revoked`.

---

## Client example (Node.js 22+)

Use an environment variable for the key. Never hard-code it.

```js
// client.mjs: calls the Gateway with a RayneOps client key from the environment.
const baseUrl = process.env.RAYNEOPS_GATEWAY_URL ?? "http://127.0.0.1:3000";
const apiKey = process.env.RAYNEOPS_GATEWAY_KEY;
if (!apiKey) throw new Error("Set RAYNEOPS_GATEWAY_KEY in your environment.");

const res = await fetch(`${baseUrl}/v1/models`, {
  headers: { Authorization: `Bearer ${apiKey}` },
});
const body = await res.json();
if (!res.ok) {
  // Log the request ID so the operator can find the server-side record. Never log the key.
  console.error(`Gateway error ${res.status} ${body.error?.code} request_id=${body.error?.request_id}`);
  process.exit(1);
}
console.log(body.data.map((m) => m.id));
```

Run: `RAYNEOPS_GATEWAY_KEY=<your key> node client.mjs`

## Inference and operations

GET /ready checks database connectivity and returns ready with 200 or 503. GET /admin serves the sign-in page. The following /v1 paths require a client bearer key.

| Method and path             | Body or result                                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- |
| GET /v1/capabilities        | Per-grant adapter and model feature intersection. Runtime policy and availability are checked during execution. |
| GET /v1/usage               | Rolling 30-day request counts, measured tokens and average latency for the authenticated application            |
| POST /v1/chat/completions   | {"model":"rayneops-fast","messages":[{"role":"user","content":"Hello"}],"max_tokens":128}                       |
| POST /v1/embeddings         | {"model":"rayneops-embedding","input":["one","two"]} returns indexed 16-dimensional mock vectors                |
| POST /v1/rerank             | {"model":"rayneops-rerank","query":"one","documents":["one","two"],"top_n":1} returns indexed relevance scores  |
| POST /v1/images/generations | 503 unavailable                                                                                                 |

Chat allows system, user and assistant text. User parts accept text or image_url with inline base64 PNG, JPEG or WebP only. Optional temperature 0 to 2, top_p 0 to 1, max_tokens 1 to 100000 (default 512), stop, stream and response_format {"type":"json_object"}. Camel spellings topP, maxTokens, responseFormat and imageUrl also work. Do not send both spellings. JSON mode validates a complete object and excludes streaming. No tools, audio or schema enforcement. SSE emits data lines followed by [DONE] on success. Treat an error event or missing terminator as incomplete. Usage may be absent. 429 indicates quota or upstream throttling. 503 indicates unavailable routing. See examples/ for executable calls.

Owner endpoints under /admin/api/v1 require session authentication and CSRF on mutations. GET /operations returns totals, daily trends, recent usage, provider state and settings. PATCH /settings replaces {"paused":false,"disabled":[]}. GET and PATCH /applications/:id/policy read and replace application limits. Omitted fields revert to defaults. Defaults are {"environment":"development","external":false,"rpm":60,"rpd":5000,"tpm":200000,"tpd":2000000,"monthly":10000000,"maxOutput":4096,"concurrency":4}. Daily and monthly windows roll over 24 hours and 30 days. A zero limit blocks that resource.
