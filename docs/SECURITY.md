# Security model

This document describes what the Gateway protects, how, and what it does not yet do. It is written for the founder and for anyone who maintains the Gateway.

## 1. Assets

| Asset                        | Why it matters                                            | Where it lives                                                           |
| ---------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------ |
| Client API keys              | Let an internal app spend capacity and reach models       | Only as HMAC hashes in `client_api_keys`; plaintext shown once           |
| Owner password               | Controls all administration                               | Argon2id hash in `admin_users`                                           |
| Admin session tokens         | Equivalent to being signed in as the owner                | SHA-256 hashes in `admin_sessions`; plaintext only in the browser cookie |
| CSRF tokens                  | Protect owner writes from cross-site forgery              | SHA-256 hash in `admin_sessions`                                         |
| Pepper (`CLIENT_KEY_PEPPER`) | Makes stolen key hashes useless without the server secret | Local `.env` now; secret manager in production                           |
| Provider credentials         | Access to NVIDIA, OpenRouter, Gemini                      | Environment only                                                         |
| Audit log                    | Evidence of who did what                                  | `audit_events`, append-only                                              |
| Application metadata         | Business-sensitive names and descriptions                 | `applications`                                                           |

## 2. Trust boundaries

1. **Internal app to Gateway (`/v1`)**: the client is trusted only once its key is proven. Only `Authorization: Bearer` is accepted here.
2. **Owner browser or script to admin API (`/admin/api/v1`)**: trusted only with a valid session cookie. Bearer tokens are ignored here.
3. **Gateway to database**: the application role can read and write data but cannot change the schema. Only the owner role runs migrations.
4. **Operator to secrets**: secrets come from a local `.env` (git-ignored) or a secret manager. They are never typed into chat or committed.

Application and admin authentication share no code path. `requireApplicationKey` never reads cookies. `requireAdminSession` never reads the Authorization header.

## 3. Client API keys

**Format:** `rop_live_<public_id>_<secret>`

- `public_id`: 12 lowercase hex characters (48 random bits). Stored in plaintext as a lookup handle. Not a secret.
- `secret`: 43 base64url characters (256 random bits) from `crypto.randomBytes`.
- The prefix identifies the key type. It is never used to authenticate.

**Storage:** `secret_hash = HMAC-SHA-256(CLIENT_KEY_PEPPER, secret)`. The full key is never stored, logged or returned after issue.

**Why a pepper:** a database backup alone does not let an attacker test guesses against the secret. Changing the pepper invalidates every key, so treat it as a root secret.

**Verification:** `timingSafeEqual` on equal-length digests. An unknown public ID still computes a dummy HMAC, so the response time does not reveal whether a key exists.

**Error disclosure:**

- Malformed, unknown and wrong-secret cases return the same `401 invalid_api_key` body.
- Revoked, expired and disabled-application cases are reported only after the secret is proven correct. A person who has a valid-looking key can learn its state, but cannot learn anything about other keys.

**Lifecycle:**

- Issue: one key shown once, `Cache-Control: no-store`.
- Revoke: immediate. Idempotent.
- Rotate: a new key is issued and the old one revoked in one transaction. There is no overlap window. Rotation is for planned changes; use revoke for emergencies.
- Expire: optional `expiresAt`. Checked on every request.
- Last used: recorded at most once a minute per key, so authentication does not write to the database on every request.

## 4. Owner authentication

**Password storage:** Argon2id with 19 MiB memory, 2 iterations and parallelism 1 (the OWASP minimum). Parameters are stored in each hash, so they can be raised later without breaking existing hashes.

**Password policy:** 12 to 128 characters. The account name is not allowed inside the password when it is at least three characters long. No complexity rules, because length matters more.

**Login protections:**

- **Per-IP rate limit:** `ADMIN_LOGIN_RATE_LIMIT` attempts per 15 minutes (default 10). Returns `429`.
- **Account lockout:** after 10 consecutive wrong passwords, the account is locked for 15 minutes. The response during lockout is identical to a wrong password, so the lock state is not revealed.
- **Timing:** when the email is unknown, an Argon2 verification still runs against a dummy hash.
- **Audit:** every failure is recorded with a SHA-256 digest of the attempted email, never the email itself or the password.

**Sessions:**

- Token: 256 random bits, sent only in an `HttpOnly` cookie.
- Storage: SHA-256 hash only. Acceptable because the token is already high entropy.
- Fixation: a new token is issued on every login. Tokens presented before login are never accepted.
- Lifetime: 8 hours absolute, 1 hour idle.
- Revocation: logout, individual revocation, and all other sessions on password change.
- Cookie attributes: `HttpOnly`, `SameSite=Strict`, `Path=/admin`, `Secure` in production.

**CSRF:**

- Each session has a CSRF token. The browser must send it as `X-CSRF-Token` on every write. It is compared in constant time with a stored hash.
- Rotatable at any time (`POST /auth/csrf-token`).
- `SameSite=Strict` is the first defence; the header is the second.
- **Origin check:** browser requests from an origin outside `CORS_ALLOWED_ORIGINS` are refused on writes. Requests with no `Origin` header (scripts, curl) pass this check but still need the session and CSRF token.

**Single owner:** creation is refused if any owner exists. Creation takes a PostgreSQL advisory lock, so two processes cannot create two owners at once.

## 5. Authorization

- Every admin route requires the owner session. There is one owner, so object-level checks are existence checks. When more administrators are added, each route will also need role and scope checks.
- Application routes derive the application from the key only. A request can supply another application's ID in a query string or body, and the context is still the key's application. This is tested.
- Model access is deny-by-default. An application may use a model only when an `application_model_permissions` row exists and the model is enabled. Unknown or disabled aliases return 404; known but not permitted returns 403. The 404 for unknown aliases can reveal that an alias exists to an application that is not permitted it, so the response is not uniform. This is a known, accepted trade-off.
- Session revocation is scoped to the owner's own sessions. Another user's session ID (or a random UUID) returns 404.

## 6. Audit

- Append-only at the database level. Migration 0002 adds a trigger that rejects `UPDATE`, `DELETE` and `TRUNCATE` for every role, including the owner. The application role has only `SELECT` and `INSERT`.
- Metadata passes a guard that refuses keys matching `secret`, `password`, `token`, `hash`, `apikey`, `credential`, `prompt`, `content` or `message`, and refuses long values. The guard throws, so a developer mistake fails in tests rather than leaking data.
- Each row records actor type and ID, action, target, request ID and time.

## 7. Input handling and SQL injection

- Every body is validated with a strict Zod schema. Unknown fields are rejected.
- Error messages list field names only, never submitted values.
- All queries use Drizzle's parameterised builders. The only raw SQL is in migrations and in the test harness with fixed constants.
- Database CHECK constraints back up the application checks: status values, slug format, key-status consistency, provider names and non-negative counters.
- Oversized bodies are rejected before parsing (1 MiB by default).
- UUID path parameters are validated before they reach PostgreSQL.

## 8. Logging

- Pino redacts configured field names at any depth one level from the root and in request headers (`authorization`, `cookie`, `x-csrf-token`, `set-cookie`).
- Request objects are not logged. Only the method and path (without query string) are.
- Prompts and message content are redacted by default.
- The database health check logs the error class and message only, never the connection string.

## 9. Known gaps and accepted risks

| Gap                                                   | Risk                                                        | Plan                                                               |
| ----------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------ |
| No HTTPS termination in local development             | Credentials travel in clear text on the local loopback only | HTTPS is mandatory before any deployment (Phase 8)                 |
| Rate limiting is per process and in memory            | Limits reset on restart; not shared across instances        | Move to shared storage when hosting is decided                     |
| `rotated_to_key_id` has no foreign key                | A typo in code could store a dangling reference             | Add a self-referencing foreign key in a later migration            |
| Owner password reset requires local CLI access        | Lost password needs a server-side reset                     | Documented in the admin guide; a recovery code is a later decision |
| Single owner, no MFA                                  | Password theft gives full access                            | MFA is a founder decision for Phase 5                              |
| Development-only `esbuild` advisory via `drizzle-kit` | No production exposure                                      | Review when upgrading `drizzle-kit`                                |
| No IP-based lockout across accounts                   | A distributed attack could try many passwords slowly        | Accepted for one owner account; revisit with more administrators   |

## 10. Checklist before any deployment

- [ ] `NODE_ENV=production`, so cookies are `Secure` and HSTS is set.
- [ ] `CLIENT_KEY_PEPPER` generated fresh, stored in a secret manager, and not equal to the placeholder (the app refuses placeholders in production).
- [ ] `CORS_ALLOWED_ORIGINS` lists only the admin UI origin.
- [ ] `TRUST_PROXY=true` only behind the reverse proxy you control.
- [ ] Application role has no DDL rights; owner role used only for migrations.
- [ ] HTTPS terminated at a reverse proxy with a valid certificate.
- [ ] Backups tested with a restore drill.
- [ ] `npm audit --omit=dev` clean; development advisories reviewed.

## V1 release gates

Bind to loopback or an isolated network. Restrict the entire /admin prefix to the owner VPN at ingress. Keep CORS exact and never expose PostgreSQL. The runtime uses a separate DML role. Use verified TLS for any remote database. Protect container environment access. Provider redirects are refused and remote image URLs are rejected. No model output is rendered as HTML. Do not put secrets in metadata or URLs. Export audit logs to separate secured storage for stronger tamper resistance.

The spend gate depends on operator attestation and upstream account restrictions. Do not configure accounts that could accrue charges. No automated license, residency, data classification or billing verification exists. Use synthetic inputs only pending review. Treat provider response size, client disconnect handling, per-process cooldowns and high-volume usage queries as release review items.
