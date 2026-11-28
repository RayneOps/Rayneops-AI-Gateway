# Phase 2: applications, client keys and owner administration

Phase 2 builds the identity and control layer of the Gateway. It does not call any AI provider. Phase 3 (provider integration) starts only after founder approval.

## 1. What was delivered

| Area                        | Delivered                                                                                                                                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application registry        | Create, list (with status filter), view, update name and description, enable, disable, activity summary. Slug is permanent. Any number of applications; none are hard-coded                              |
| Client API keys             | Issue (shown once), list metadata, view, usage metadata, revoke (idempotent), rotate (replacement issued and old key revoked in one transaction), optional expiry, descriptive names, last-used tracking |
| Application authentication  | Bearer middleware for `/v1`. Verified against the full secret with a pepper-keyed HMAC and constant-time comparison. Same error for malformed, unknown and wrong-secret keys                             |
| Owner authentication        | Single owner account created by a local CLI. Argon2id hashing. Login, logout, session list and revocation, password change (revokes other sessions), CSRF rotation                                       |
| Session security            | Random 256-bit tokens, hashed in the database, `HttpOnly`, `SameSite=Strict`, `Path=/admin`, `Secure` in production, 8-hour absolute and 1-hour idle expiry                                              |
| CSRF and origin             | Synchronizer token on every admin write (constant-time), origin allow-list for browser writes                                                                                                            |
| Brute-force protection      | Per-IP rate limit on login (default 10 per 15 minutes) and account lockout after 10 consecutive failures (15 minutes). Identical responses during lockout                                                |
| Model registry (foundation) | Aliases mapped to provider model IDs for `openrouter`, `nvidia` and `gemini`. Enabled flag. Capability flags. Admin create and update. No provider calls                                                 |
| Model permissions           | Deny by default. Grant and revoke per application. Enabled-and-permitted list for `/v1/models`                                                                                                           |
| Usage foundation            | `usage_events` table with nullable token and latency columns and CHECK constraints. Activity and usage endpoints read from it. No rows are written yet (Phase 4)                                         |
| Audit trail                 | Append-only table written in the same transaction as each sensitive change. Filter by action, actor and date. Secret-like metadata refused by a guard                                                    |
| Audit immutability          | Trigger blocks UPDATE, DELETE and TRUNCATE for every role, including the owner. Application role has insert and select only                                                                              |

## 2. Database changes

| Migration                           | Contents                                                                                                                                                                                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0000_baseline`                     | `app_meta` (Phase 1, unchanged)                                                                                                                                                                                                               |
| `0001_phase2_identity_and_registry` | Generated from `src/db/schema.ts`: `admin_users`, `admin_sessions`, `applications`, `client_api_keys`, `models`, `application_model_permissions`, `usage_events`, `audit_events`. Includes CHECK constraints, unique indexes and foreign keys |
| `0002_audit_immutability`           | Hand-written: append-only trigger functions and triggers on `audit_events`, and a guarded role-specific grant for `rayneops_app`                                                                                                              |

Migration 0000 and 0001 were not edited after they were applied. Phase 2 added new migrations only.

Applied to the development database (`rayneops_gateway`) with the owner role: yes. The re-run reports no change.

## 3. Endpoints added

Full detail is in [API_REFERENCE.md](API_REFERENCE.md).

- Application API (`/v1`): `GET /me`, `GET /models`
- Owner API (`/admin/api/v1`): auth (login, logout, session, CSRF token, password), sessions (list, revoke), applications (list, create, view, update, enable, disable, activity, permitted models, grant and revoke model permission), keys (list, issue, view, usage, revoke, rotate), models (list, create, update), audit events (list)

## 4. Verification

All commands were run in this session. Results are from the final run.

| Check                        | Command                                                | Result                                                                                                                      |
| ---------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Type check                   | `npm run typecheck`                                    | Passed (exit 0)                                                                                                             |
| Lint                         | `npm run lint`                                         | Passed (exit 0)                                                                                                             |
| Format                       | `npx prettier --check .`                               | Passed                                                                                                                      |
| Unit tests                   | `npm run test:unit`                                    | 64 of 64 passed (5 files)                                                                                                   |
| Integration tests            | `npm run test:integration`                             | 80 of 80 passed (3 files)                                                                                                   |
| All tests                    | `npm test`                                             | **144 of 144 passed** (8 files)                                                                                             |
| Migrations, dev database     | `npm run db:migrate`                                   | Applied; re-run is a no-op                                                                                                  |
| Dependency audit, production | `npm audit --omit=dev`                                 | 0 vulnerabilities                                                                                                           |
| Dependency audit, all        | `npm audit`                                            | 4 moderate, development-only (`esbuild` via `drizzle-kit`), unchanged from Phase 1                                          |
| Live server smoke test       | `Invoke-RestMethod` / `curl.exe` against `npm run dev` | `/health` 200; admin without cookie 401; `/v1` without key 401 with `WWW-Authenticate`; malformed key 401 `invalid_api_key` |

Integration tests use real PostgreSQL in a separate database (`rayneops_gateway_test`). They cover the cases listed in the phase specification:

- application creation, updates, disabling and enabling
- key issue, verification, invalid, revoked, expired and disabled-application cases
- key rotation and its audit trail
- owner login, invalid login, lockout, session expiry (absolute and idle), session revocation, logout
- unauthorised admin access, admin cookie on application routes, client key on admin routes
- cross-application access attempts and model permission checks
- audit record creation, filters, secret exclusion, and immutability for the application role and the owner role
- database constraints (status, slug, key consistency, duplicate public IDs, foreign keys, usage counters)

Unit tests cover key format and parsing, hashing, digest comparison, password policy and hashing, session cookie parsing, the audit metadata guard, and input validation.

## 5. Deviations and decisions to review

1. **Phase 1 test fixtures changed.** `tests/app.test.ts` and `tests/config.test.ts` now include a test-only `CLIENT_KEY_PEPPER`, because the setting is required. The 21 original assertions are unchanged.
2. **Model admin endpoints added.** The specification asked for the model registry foundation. I also added admin endpoints to create, update and permission models, so the registry can be exercised end to end. Provider calls remain out of scope.
3. **Local pepper generated.** A random `CLIENT_KEY_PEPPER` was written to your local `.env`. The value was not printed. `.env.example` has a placeholder that the production configuration refuses.
4. **Owner account not created on the development database.** Creating it needs a password you choose. Run `npm run admin:create-owner -- --email <address>` yourself (see the admin guide). The CLI was not run against the development database during this phase.
5. **Owner CLI verified indirectly.** The creation logic is tested through the service layer. The interactive prompt itself was not exercised end to end, because that needs a human to type a password.
6. **Rotation has no overlap window.** Revoking the old key at rotation is simpler and easier to audit, but it means a planned change must be coordinated. The admin guide describes the procedure.
7. **Usage counts are zero.** Activity and usage endpoints read from `usage_events`, which no code writes yet. This is intended until Phase 4.

## 6. Issues found during inspection and how they were handled

| Finding                                                                                     | Handling                                                                                  |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| An append-only audit log needs protection that does not depend on application code          | Added a database trigger that applies to every role, including the owner (migration 0002) |
| Default privileges from Phase 1 grant UPDATE and DELETE on all new tables                   | Revoked on `audit_events` in migration 0002; tests confirm the restriction                |
| `pingDatabase` swallowed errors silently                                                    | Now logs the error class and message (no connection string)                               |
| Drizzle wraps driver errors, so checks on the top-level error code missed unique violations | Error helpers now check the wrapped cause                                                 |
| Raw SQL with a Date parameter failed silently in the last-used update                       | Replaced with typed Drizzle operators                                                     |
| A metadata guard flagged a legitimate digest field name                                     | Renamed the field to `attemptedEmailDigest`; the guard is unchanged                       |
| The password rule rejected any password containing a one-letter account name                | Rule applies only to names of three or more characters                                    |
| The revocation reason accepted `rotated`, which only the rotation operation should set      | API accepts `manual` and `compromised` only; tested                                       |
| `rotated_to_key_id` has no foreign key                                                      | Recorded as a known gap; to be added once the chain is exercised                          |

## 7. Known limits

- No provider calls, no chat completions endpoint (Phase 3).
- No usage rows written; activity and usage counts are zero (Phase 4).
- Rate limits are in memory and reset on restart. Lockout state is stored in the database.
- One owner, no MFA. Password recovery needs local access.
- HTTPS is not terminated locally. Required before deployment.
- The four development-only audit findings remain (see section 4).
- The admin UI is not built (Phase 5). The admin API is usable from scripts and tools that handle the session cookie and CSRF token.

## 8. How to test Phase 2

```powershell
cd "C:\Users\USER\Desktop\RayneOps\RayneOps AI Gateway"
docker compose up -d                 # PostgreSQL on 127.0.0.1:5433
npm install
npm run db:migrate                   # applies 0000, 0001, 0002 to rayneops_gateway
npm test                             # unit + integration (creates rayneops_gateway_test)
npm run typecheck
npm run lint
```

Manual check against the running server (after creating the owner):

```powershell
npm run dev
# In another window: see docs/ADMIN_GUIDE.md sections 2 to 4 for sign-in, registering an application, and issuing a key.
Invoke-RestMethod -Uri "http://127.0.0.1:3000/v1/me" -Headers @{ Authorization = "Bearer <issued key>" }
```

## 9. Founder decisions still open

1. Create the owner account on the development database (you run the command and choose the password).
2. Choose the owner recovery procedure before relying on the system.
3. Decide on MFA for the owner account (planned for Phase 5).
4. Confirm the production hosting direction before Phase 8 (see the phase plan).
5. Approve the start of Phase 3 (NVIDIA adapter), which needs your verified NVIDIA account and a secret entered locally.
