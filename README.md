# RayneOps AI Gateway

A private, multi-provider AI API Gateway for RayneOps. Internal RayneOps applications call the Gateway with **RayneOps-issued client keys**. The Gateway authenticates the request, checks the application's permissions, routes to an approved model, calls the provider with a **server-side** credential, and records usage.

> **Important:** The Gateway does not create provider (NVIDIA, OpenRouter or Gemini) credentials and does not grant free model access. Provider secrets stay on the server and never reach client apps or browsers.

**V1 development build.** [Start here](START_HERE.md) for the mock workflow, [status](docs/CAPABILITIES.md), [verification](docs/TESTING.md) and [deployment](docs/DEPLOYMENT.md). Set CORS_ALLOWED_ORIGINS=http://127.0.0.1:3000 to sign in at /admin locally.

---

## Documentation

See the [owner handoff and change inventory](docs/HANDOFF.md).

| Document                                       | What it covers                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------- |
| [docs/PHASE_2.md](docs/PHASE_2.md)             | What Phase 2 delivered, verification results, known limits          |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)   | System design, trust boundaries, data model, decisions              |
| [docs/API_REFERENCE.md](docs/API_REFERENCE.md) | Every endpoint, error codes, examples                               |
| [docs/SECURITY.md](docs/SECURITY.md)           | Security model, controls, accepted risks, pre-deployment checklist  |
| [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md)     | Owner tasks: create the owner, register apps, issue and rotate keys |

---

## Requirements

- Node.js **22 or newer** (developed on Node 24)
- npm
- PostgreSQL **16**, via Docker Compose (recommended) or a native install
- Docker Desktop, for the Compose database

---

## Quick start

All commands run from the project folder.

```powershell
# 1. Install dependencies
npm ci

# 2. Create your local environment file (never commit it)
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
#    Replace every CHANGE_ME_* value in .env with your own local value.
#    Generate a database password:  node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
#    Generate CLIENT_KEY_PEPPER:    node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"

# 3. Start the local PostgreSQL container (Docker Desktop must be running)
#    Exposed on host port 5433, because other local projects use 5432.
docker compose up -d --wait postgres

# 4. Apply database migrations (owner role)
npm run db:migrate

# 5. Create the owner account (once). You will be asked for a password. Input is hidden.
npm run admin:create-owner -- --email owner@example.com

# 6. Run the gateway
npm run dev
```

Check it:

```powershell
curl.exe -i http://127.0.0.1:3000/health
```

Expected: `200` with `{"status":"ok","checks":{"database":"up"}}`. If the database is unreachable: `503` with `"database":"down"`.

Then follow [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md) to register applications and issue keys.

### Native PostgreSQL alternative (no Docker)

1. Install PostgreSQL 16 for Windows from the official installer.
2. In `psql` as the `postgres` superuser, create:
   - database `rayneops_gateway`
   - role `rayneops_owner` (owns the schema; runs migrations; needs `CREATEDB` for the test suite)
   - role `rayneops_app` with `LOGIN`, no superuser, no `CREATEDB`, no `CREATEROLE`
   - `GRANT CONNECT ON DATABASE rayneops_gateway TO rayneops_app;`
   - `GRANT USAGE ON SCHEMA public TO rayneops_app;`
   - `ALTER DEFAULT PRIVILEGES FOR ROLE rayneops_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO rayneops_app;`
   - `ALTER DEFAULT PRIVILEGES FOR ROLE rayneops_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO rayneops_app;`
3. Put both connection strings in `.env`, with the port your server uses.
4. Continue from step 4 above.

---

## Commands

| Command                                           | Purpose                                               |
| ------------------------------------------------- | ----------------------------------------------------- |
| `npm run dev`                                     | Run the gateway with auto-reload                      |
| `npm run build` / `npm start`                     | Compile to `dist/`, then run the compiled build       |
| `npm run typecheck`                               | TypeScript type check, no output                      |
| `npm test`                                        | All tests: unit and integration                       |
| `npm run test:unit`                               | Unit tests only (no database needed)                  |
| `npm run test:integration`                        | Integration tests against `rayneops_gateway_test`     |
| `npm run lint`                                    | ESLint                                                |
| `npm run format` / `npm run format:check`         | Prettier                                              |
| `npm run db:migrate`                              | Apply pending migrations (owner role)                 |
| `npm run db:generate`                             | Generate a migration after editing `src/db/schema.ts` |
| `npm run admin:create-owner -- --email <address>` | Create the single owner account                       |

---

## Configuration

Configuration comes from environment variables, validated at startup. The process refuses to start with an invalid configuration and reports variable **names only**, never values.

See [.env.example](.env.example) for every variable with a placeholder.

| Variable                 | Purpose                                                                                                                                                            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`           | Runtime connection (least-privilege `rayneops_app` role)                                                                                                           |
| `MIGRATION_DATABASE_URL` | Schema-change connection (`rayneops_owner`). Used only by migrations and the test setup                                                                            |
| `CLIENT_KEY_PEPPER`      | Server-side secret used to hash client API keys. At least 32 characters. Changing it invalidates every key. Refused if it still contains `CHANGE_ME` in production |
| `ADMIN_LOGIN_RATE_LIMIT` | Owner login attempts per IP per 15 minutes (default 10)                                                                                                            |
| `HOST` / `PORT`          | Listen address. Default `127.0.0.1:3000`                                                                                                                           |
| `BODY_LIMIT_BYTES`       | Maximum request body size (default 1 MiB)                                                                                                                          |
| `CORS_ALLOWED_ORIGINS`   | Comma-separated browser origins allowed for CORS and admin writes. Empty means none                                                                                |
| `TRUST_PROXY`            | Set `true` only behind a trusted reverse proxy                                                                                                                     |
| `LOG_LEVEL`              | `info` by default                                                                                                                                                  |
| `NODE_ENV`               | `production` enables `Secure` cookies and HSTS, and refuses placeholders                                                                                           |

Secrets belong in your local `.env` (git-ignored) or, later, a secret manager. Never in chat, documents or commits.

---

## Testing

```powershell
npm test
```

Current results (run on this machine): **144 tests, all passing**.

| Project       | Files | Tests | Needs database                | Covers                                                                                                                                                                                                                                                                                  |
| ------------- | ----- | ----- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unit`        | 5     | 64    | no                            | Configuration, redaction, health, request IDs, error envelope, CORS, client key format and hashing, Argon2id policy, session cookies, audit metadata guard, input validation                                                                                                            |
| `integration` | 3     | 80    | yes (`rayneops_gateway_test`) | Application registry, key issue/revoke/rotate/expiry, application authentication, owner login, lockout, sessions, CSRF, origin checks, password change, rate limiting, cross-application isolation, model permissions, audit trail and immutability, database constraints, usage counts |

**Integration setup:** the first run creates a separate database, `rayneops_gateway_test`, on the same PostgreSQL server. It applies the migrations, mirrors the production privileges, and resets the test owner account. It never drops or modifies `rayneops_gateway`. Test data accumulates between runs (the audit table cannot be truncated, by design), so tests use unique names.

Run one project at a time:

```powershell
npm run test:unit
npm run test:integration
```

To see server-side error details while debugging a failing integration test:

```powershell
$env:TEST_LOG_LEVEL = "error"; npm run test:integration; Remove-Item Env:TEST_LOG_LEVEL
```

---

## Troubleshooting

| Symptom                                                     | Cause                                                                     | Fix                                                                                                                                                              |
| ----------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health` returns `503` with `"database":"down"`        | Gateway cannot reach PostgreSQL, or the URL points at the wrong port      | Check `docker ps` shows `rayneops-gateway-db (healthy)` with `127.0.0.1:5433->5432`. Check `DATABASE_URL` uses port `5433`. The server log names the error class |
| `Bind for 127.0.0.1:5432 failed: port is already allocated` | Another container already uses host port 5432                             | This project uses 5433. Do not stop another project's database unless you own it                                                                                 |
| `MIGRATION_DATABASE_URL is not set`                         | `.env` is missing the owner URL, or the file is not in the project folder | Copy `.env.example` to `.env` and fill it in                                                                                                                     |
| `CLIENT_KEY_PEPPER` error at startup                        | Pepper missing or shorter than 32 characters                              | Generate one (see Quick start) and add it to `.env`                                                                                                              |
| `/health` shows old behaviour after a change                | An older dev server still listens on port 3000                            | `Get-NetTCPConnection -LocalPort 3000 -State Listen`, then stop that process                                                                                     |
| `Failed: An owner account already exists`                   | The owner was created before                                              | Sign in with the existing password, or use the password change endpoint                                                                                          |
| Integration tests fail with `CLIENT_KEY_PEPPER is not set`  | `.env` missing the pepper                                                 | Add the line from the Quick start                                                                                                                                |
| Integration tests fail with `connect ECONNREFUSED`          | Database container not running                                            | `docker compose up -d`                                                                                                                                           |

To check the database by hand (the password comes from the container, never typed into the command):

```powershell
docker exec rayneops-gateway-db psql -U rayneops_owner -d rayneops_gateway -c "\dt"
```

---

## Project structure

```
src/
  server.ts                 Entry point: config -> database -> services -> app -> listen
  app.ts                    Fastify factory: security headers, CORS, error envelope, route mounting
  cli/create-owner.ts       Local command to create the single owner account
  config/env.ts            Environment validation (Zod)
  auth/
    application-auth.ts     Bearer key middleware for /v1 (never reads cookies)
    admin-auth.ts           Session cookie + CSRF + origin middleware for /admin/api/v1
  security/
    client-keys.ts          Key format, HMAC hashing with pepper, constant-time comparison
    passwords.ts            Argon2id hashing, password policy
    sessions.ts             Session and CSRF tokens, cookie parsing
  services/
    applications.ts         Application registry and activity
    client-keys.ts          Key issue, revoke, rotate, usage, authentication
    admin-auth.ts           Owner creation, login, lockout, sessions, password change
    models.ts               Model registry and application permissions
    audit.ts                Append-only audit writer, guard and query
    index.ts                Service container
  routes/
    health.ts               GET /health
    v1.ts                   /v1/me, /v1/models
    admin/auth.ts           /admin/api/v1 login, logout, sessions, password
    admin/resources.ts      /admin/api/v1 applications, keys, models, audit
    schemas.ts              Strict request body schemas
  db/
    schema.ts               Drizzle table definitions
    migrations/             0000 baseline, 0001 Phase 2 tables, 0002 audit immutability, 0003 inference
    client.ts, migrate.ts   Connection pool and migration runner
tests/
  unit/                     Pure logic (no database)
  integration/              Real PostgreSQL via rayneops_gateway_test
  *.test.ts                 Phase 1 tests (configuration, logging, app)
infra/postgres/init.sql     Creates the least-privilege application role
docs/                       Architecture, API, security, admin guide, Phase 2 record
```

---

## Security notes for contributors

- Never commit `.env`, client keys, provider keys, passwords, the pepper or private keys. `.gitignore` covers these. Check `git status` before every commit.
- Never log `Authorization` headers, raw keys, passwords, tokens, provider secrets or prompt content. Use the logger; do not log whole request objects.
- Application routes (`/v1`) accept only Bearer keys. Admin routes (`/admin/api/v1`) accept only the session cookie. Keep them separate.
- Derive the application from the authenticated key, never from client input.
- Audit metadata must not contain secret-like keys. The guard enforces this and tests cover it.
- Do not let client input choose an upstream URL. Provider URLs come from trusted adapter code only.
- Run `npm audit --omit=dev` before adding dependencies. Known development-only findings are listed in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

[Nemotron Ultra setup, controls and rollback](docs/ENGINEER.md)
