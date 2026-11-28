# Architecture

Audience: the founder and future maintainers. This document explains _why_ the Gateway is shaped the way it is. For how to run it, see the README. For the security controls in detail, see [SECURITY.md](SECURITY.md).

## 1. Shape of the system

A **modular monolith**: one Node.js (TypeScript) service and one PostgreSQL database. Modules are separated in code, not by network boundaries. Microservices would add deployment and debugging cost without benefit at this stage.

```
Internal RayneOps app                          Owner (browser or script)
   │  Authorization: Bearer <client key>         │  HttpOnly session cookie
   │  (/v1)                                      │  + X-CSRF-Token on writes
   ▼                                             ▼  (/admin/api/v1)
┌──────────────────────── RayneOps AI Gateway ─────────────────────────┐
│ Edge         body limit, JSON only, request ID, security headers,    │
│              restrictive CORS, origin check on admin writes          │
│ App auth     requireApplicationKey: Bearer only, never cookies       │
│ Admin auth   requireAdminSession: cookie only, CSRF on writes        │
│ Services     applications · client keys · owner auth · models        │
│              permissions · audit                                     │
│ Health       GET /health (coarse status)                             │
│ Routing      (Phase 3/4) alias → verified provider model             │
│ Adapters     (Phase 3) provider adapters behind one interface        │
│ Usage        (Phase 4) one row per request, no raw content           │
└───────┬──────────────────────────────────────────────┬──────────────┘
        │ provider secret (server-side only)           │ least-privilege DB role
        ▼                                              ▼
   Provider API (allow-listed host)            PostgreSQL 16
```

## 2. Request flows

### 2.1 Application request (`/v1`)

1. Edge: body limit, JSON-only parsing, request ID.
2. `requireApplicationKey`: the header must be `Bearer <key>`. Missing header returns `missing_credentials`. Any other shape returns `invalid_api_key`.
3. `authenticateClientKey`:
   1. Parse the key format. Malformed input fails before any database work.
   2. Look up the row by public ID. An unknown ID still runs an HMAC, so timing does not reveal whether it exists.
   3. Compare the HMAC of the secret with the stored hash in constant time. Wrong secret fails with the same error as unknown.
   4. Only after the secret is proven: check revoked, then expired, then application disabled.
4. Attach `request.gateway` (application and key identifiers only). Route handlers take the application from here, never from input.
5. Route logic. Today: `/v1/me` and `/v1/models`. Phase 3 adds chat completions.

### 2.2 Owner request (`/admin/api/v1`)

1. `requireAllowedOriginForUnsafeMethods`: a browser `Origin` that is not allowed is refused on writes. No `Origin` header passes through.
2. `requireAdminSession`: the cookie is read and hashed, and the session is looked up. Revoked, expired and idle sessions fail. The disabled-account check also runs here.
3. For `POST`, `PUT`, `PATCH` and `DELETE`: `X-CSRF-Token` must match the stored hash, compared in constant time.
4. Input is validated with a strict schema. The service runs in a transaction and writes an audit row in the same transaction.

### 2.3 Owner login

1. Per-IP rate limit (`ADMIN_LOGIN_RATE_LIMIT` per 15 minutes).
2. Look up the account. Run one Argon2id verification whether or not the account exists (dummy hash for unknown emails).
3. Lockout check: 10 consecutive failures lock the account for 15 minutes. The response is the same as a wrong password.
4. On success: reset the failure counter, insert a session (hashed token and CSRF hash), set the cookie, write `owner.login`.
5. On failure: increment the counter, write `owner.login_failed` with a digest of the attempted email.

## 3. Decisions and why

| Decision                                                         | Reason                                                                                                                                                                        |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fastify over Express                                             | Built-in schema support, performance, and a plugin model for security headers, CORS, cookies and rate limits.                                                                 |
| Zod for input and configuration                                  | Typed validation that fails at startup or at the boundary, with messages that name fields but never echo values.                                                              |
| Strict request schemas (unknown fields rejected)                 | A client cannot smuggle in `status`, `application_id` or other fields the endpoint does not document.                                                                         |
| Pino with redaction                                              | Structured logs. Redaction is a safety net; the primary control is not logging sensitive data.                                                                                |
| HMAC-SHA-256 with a server pepper for client keys                | Argon2 is for low-entropy passwords. Keys already carry 256 random bits, so a fast keyed hash is correct. The pepper stops a stolen database from being used to test guesses. |
| SHA-256 for session and CSRF tokens                              | Same reasoning: 256 random bits, no need for a slow hash. Stored as hashes so a database read does not yield live sessions.                                                   |
| Argon2id for the owner password                                  | Human-chosen secret; memory-hard hashing is the right tool. Parameters are stored per hash, so they can be raised later.                                                      |
| Separate `/v1` and `/admin/api/v1` auth middlewares              | No code path can accept the wrong kind of credential. Tested in both directions.                                                                                              |
| Application identity from the key, never from input              | Prevents cross-application access by changing an identifier. Tested.                                                                                                          |
| Deny-by-default model permissions                                | A model is usable only with an explicit grant row and an enabled model.                                                                                                       |
| Constant-time comparisons everywhere a secret is compared        | Prevents timing side channels on keys, CSRF tokens and token hashes.                                                                                                          |
| Lockout response identical to a wrong password                   | Stops account enumeration through lock state.                                                                                                                                 |
| Audit writes in the same transaction as the change               | No change without its evidence, and no evidence for a change that did not happen.                                                                                             |
| Audit table append-only at the database level (trigger + grants) | Application code bugs and compromised app credentials cannot rewrite history. Even the owner role is blocked by the trigger.                                                  |
| Metadata guard in the audit writer                               | A developer mistake that puts a secret in metadata fails tests and cannot reach the table.                                                                                    |
| Drizzle over a heavier ORM                                       | Thin layer over SQL. Migrations are plain SQL files you can review. Driver errors are wrapped, so error handling checks SQLSTATE codes in `cause`.                            |
| CHECK constraints in addition to application validation          | The database refuses invalid status values and inconsistent key state even if application code has a gap.                                                                     |
| Separate migration and application database roles                | The running service cannot change the schema. Phase 2 migrations were applied with the owner role only.                                                                       |
| Test database on the same server, created by the test setup      | Realistic integration tests without touching the development data. Owner role creates it; app role is granted the same privileges as production.                              |
| Rotation revokes the old key in the same transaction             | Simple and auditable. It has no overlap window, which is documented as a planned-change operation.                                                                            |
| Usage columns nullable; no pricing                               | Only provider-reported values are stored, so no token count or cost is invented.                                                                                              |

## 4. Trust boundaries

| Boundary                            | Trust                                  | Control                                                                        |
| ----------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------ |
| Internal app → Gateway (`/v1`)      | Untrusted until the key is proven      | Bearer key, constant-time hash, status checks, payload validation, size limit  |
| Owner → admin API (`/admin/api/v1`) | Untrusted until the session is proven  | HttpOnly cookie, idle and absolute expiry, CSRF on writes, origin check, audit |
| Gateway → provider (Phase 3)        | Outbound only                          | Host fixed in adapter code; no client-supplied URLs                            |
| Gateway → database                  | Least privilege                        | `rayneops_app`: data read/write, no DDL; audit table insert/select only        |
| Operator → secrets                  | Local `.env` now; secret manager later | Git-ignored; never in chat, documents or logs                                  |

## 5. Data model (after Phase 2)

| Table                           | Purpose                                     | Key constraints                                                                                                 |
| ------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `app_meta`                      | Phase 1 baseline                            | Unchanged                                                                                                       |
| `admin_users`                   | The single owner account                    | Unique email; role limited to `owner`; failure count ≥ 0                                                        |
| `admin_sessions`                | Server-side sessions (hashes only)          | Unique token hash; expiry; revocation timestamp; cascade-restricted to user                                     |
| `applications`                  | Registered internal applications            | Unique slug with format CHECK; status limited to `active` / `disabled`                                          |
| `client_api_keys`               | Keys issued to applications (hash only)     | Unique public ID with hex-format CHECK; status limited; "revoked" ⇔ `revoked_at` set                            |
| `models`                        | Model registry: alias → provider model ID   | Unique alias (format CHECK); unique provider + provider model ID; provider limited to the three supported names |
| `application_model_permissions` | Which application may use which model       | Composite primary key; cascades on delete                                                                       |
| `usage_events`                  | Request usage ledger (written from Phase 4) | Status limited; non-negative latency and token counts; tokens nullable                                          |
| `audit_events`                  | Append-only audit trail                     | Trigger blocks UPDATE, DELETE and TRUNCATE; app role has insert and select only                                 |

Migrations:

- `0000_baseline`: `app_meta` (Phase 1).
- `0001_phase2_identity_and_registry`: generated from `src/db/schema.ts`. Creates the tables above, constraints, indexes and foreign keys.
- `0002_audit_immutability`: hand-written. Adds the trigger and the role-specific grant. Written as a separate migration so the generated one stays a faithful record.

Known gap: `client_api_keys.rotated_to_key_id` has no foreign key. A key references its replacement by ID only. Add the constraint in a later migration once the rotation chain is exercised in production.

## 6. Threat model (summary)

| Threat                                  | Mitigation                                                                                                                    | Status                                  |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Secrets committed to Git                | `.gitignore`, placeholder-only `.env.example`                                                                                 | In place                                |
| Secrets in logs                         | Redaction (headers, secret field names, prompt/content), no request-object logging, query strings stripped                    | In place, tested                        |
| Log injection via request ID            | Only well-formed IDs accepted                                                                                                 | In place, tested                        |
| Oversized payloads                      | Body limit (413), request timeout                                                                                             | In place, tested                        |
| Browser data theft                      | CORS deny-by-default with explicit allow-list; security headers                                                               | In place, tested                        |
| Stack trace leakage                     | Generic 500 envelope, safe 4xx messages                                                                                       | In place, tested                        |
| Stolen key hashes                       | HMAC with server pepper                                                                                                       | In place, tested                        |
| Key guessing / existence probing        | Constant-time compare, dummy HMAC for unknown IDs, identical error for malformed, unknown and wrong secret                    | In place, tested                        |
| Revoked, expired or wrong-app keys      | Status and expiry checks after proof; application from key only                                                               | In place, tested                        |
| Disabled applications                   | Status checked on every request                                                                                               | In place, tested                        |
| Admin access with client keys           | Separate middleware; cookie only                                                                                              | In place, tested both directions        |
| Session theft or fixation               | Random token per login; hashed storage; HttpOnly, SameSite=Strict, Secure in production; idle and absolute expiry; revocation | In place, tested                        |
| CSRF on admin writes                    | Synchronizer token (hashed), origin check, SameSite=Strict                                                                    | In place, tested                        |
| Brute-force owner login                 | Per-IP rate limit; account lockout after 10 failures; identical responses                                                     | In place, tested                        |
| Account enumeration                     | Dummy Argon2 verification; identical error text; lockout response mirrors wrong password                                      | In place, tested                        |
| Cross-application access                | Identity from key; model permissions deny-by-default                                                                          | In place, tested                        |
| Audit tampering                         | Trigger (all roles); app role grants restricted                                                                               | In place, tested (including owner role) |
| Secrets in audit metadata               | Guard throws on secret-like keys; string length limit                                                                         | In place, tested                        |
| Schema tampering by the app             | Separate owner and application DB roles; app role has no DDL                                                                  | In place, tested                        |
| Provider credential exposure            | Server-side only                                                                                                              | Phase 3                                 |
| SSRF via model input                    | Upstream URL fixed in adapter code                                                                                            | Phase 3                                 |
| Prompt injection / model-generated code | Gateway never executes model output                                                                                           | By design                               |

## 7. Known limitations after Phase 2

- No provider calls yet. Model aliases can be registered and permissioned, but no request is routed. This is deliberate (Phase 3).
- No usage rows are written yet. Activity and usage endpoints return zeros until Phase 4.
- No HTTPS termination in local development. HTTPS is mandatory before any deployment.
- Rate limiting and lockout state are per process and per database row respectively. Rate-limit counters reset on restart. A shared limiter is needed for multiple instances.
- One owner account, no MFA. A founder decision for Phase 5.
- Owner password recovery needs local access (CLI or direct database operator action).
- Development-only dependency advisory: `npm audit` reports four moderate findings in `esbuild`, pulled in by `drizzle-kit`. The production dependency set has none (`npm audit --omit=dev`). The fix is a breaking downgrade of `drizzle-kit`, deferred to the next dependency review.

## 8. Data retention (planned)

| Data                        | Retention             | Reason                                          | Enforced from                                           |
| --------------------------- | --------------------- | ----------------------------------------------- | ------------------------------------------------------- |
| Request/usage events        | 90 days, configurable | Operational analysis and billing reconciliation | Phase 4                                                 |
| Audit events                | 1 year, configurable  | Security investigations                         | Phase 6 (deletion job; the table itself is append-only) |
| Expired or revoked sessions | 30 days after expiry  | Investigation window, then removal              | Phase 6                                                 |
| Health snapshots            | 30 days               | Trend review                                    | Phase 4                                                 |
| Prompts and responses       | Not stored by default | Privacy and data minimisation                   | Phase 3 policy                                          |

Deleting audit rows is not possible through the application or the owner role. The retention job will need a deliberate, documented procedure (for example, dropping and recreating partitions under change control). That decision is deferred to Phase 6.
