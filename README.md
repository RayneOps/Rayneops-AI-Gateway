# RayneOps AI Gateway

A private, multi-provider AI API Gateway for RayneOps. Internal RayneOps applications call the Gateway with **RayneOps-issued client keys**. The Gateway authenticates the request, checks the application's permissions, routes to an approved model, calls the provider with a **server-side** credential, and records usage.

> **Important:** The Gateway does not create provider (NVIDIA/OpenAI) credentials and does not grant free model access. Provider secrets stay on the server and never reach client apps or browsers.

**Status: Phase 1 (foundation).** Applications, client keys, providers and model routing are not implemented yet. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the roadmap.

---

## What exists today (Phase 1)

| Area                                                                   | Status                                                       |
| ---------------------------------------------------------------------- | ------------------------------------------------------------ |
| Strict TypeScript project                                              | Done                                                         |
| Startup configuration validation (Zod)                                 | Done, tested                                                 |
| `GET /health` (non-sensitive)                                          | Done, tested                                                 |
| Request IDs (generated or validated, echoed in `X-Request-Id`)         | Done, tested                                                 |
| Redacted structured logging (Pino)                                     | Done, tested                                                 |
| Documented JSON error envelope                                         | Done, tested                                                 |
| Body size limit, JSON-only parsing, restrictive CORS, security headers | Done, tested                                                 |
| Database connection and baseline migration (`app_meta` table)          | Written; **not yet run against a live database** (see below) |
| Docker Compose PostgreSQL with least-privilege app role                | Written; **not yet run** (Docker engine was not running)     |
| Client keys, admin login, providers, routing                           | Not started (later phases)                                   |

---

## Requirements

- Node.js **22 or newer** (developed on Node 24)
- npm
- PostgreSQL **16** (via Docker Compose, or native install)
- Docker Desktop (optional, recommended for repeatable local databases)

---

## Quick start

All commands run from the project folder.

```powershell
# 1. Install dependencies
npm install

# 2. Create your local environment file (never commit it)
Copy-Item .env.example .env
#    Then edit .env and replace every CHANGE_ME_* value with a local-only password.
#    Generate one with:  node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"

# 3. Start the local PostgreSQL container (requires Docker Desktop running)
#    Exposed on host port 5433 (not 5432), because other local projects use 5432.
docker compose up -d

# 4. Apply database migrations (uses the owner role in MIGRATION_DATABASE_URL)
npm run db:migrate

# 5. Run the gateway in development mode
npm run dev
```

Then check it:

```powershell
curl.exe -i http://127.0.0.1:3000/health
```

Expected response when the database is up: `200` with `{"status":"ok","checks":{"database":"up"}}`.
If the database is down: `503` with `{"status":"degraded","checks":{"database":"down"}}`.

### Native PostgreSQL alternative (no Docker)

1. Install PostgreSQL 16 for Windows from the official installer.
2. In `psql` as the `postgres` superuser, create:
   - database `rayneops_gateway`
   - role `rayneops_owner` (owns the schema; runs migrations)
   - role `rayneops_app` with `LOGIN`, no superuser, no `CREATEDB`, no `CREATEROLE`
   - `GRANT CONNECT ON DATABASE rayneops_gateway TO rayneops_app;`
   - `GRANT USAGE ON SCHEMA public TO rayneops_app;`
   - `ALTER DEFAULT PRIVILEGES FOR ROLE rayneops_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO rayneops_app;`
   - `ALTER DEFAULT PRIVILEGES FOR ROLE rayneops_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO rayneops_app;`
3. Put the two connection strings in `.env` (see `.env.example`). Use strong passwords.
4. Continue from step 4 above.

---

## Commands

| Command                                   | Purpose                                                                                                           |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                             | Run the gateway with auto-reload                                                                                  |
| `npm run build`                           | Compile TypeScript to `dist/`                                                                                     |
| `npm start`                               | Run the compiled build (`node dist/server.js`)                                                                    |
| `npm run typecheck`                       | TypeScript type check, no output                                                                                  |
| `npm test`                                | Run the automated test suite (Vitest)                                                                             |
| `npm run lint`                            | ESLint                                                                                                            |
| `npm run format` / `npm run format:check` | Prettier                                                                                                          |
| `npm run db:migrate`                      | Apply pending migrations                                                                                          |
| `npm run db:generate`                     | Generate a new migration after editing `src/db/schema.ts` (name it with `npx drizzle-kit generate --name <name>`) |

---

## Configuration

All configuration comes from environment variables, validated at startup. The process refuses to start with an invalid configuration and reports variable **names only**, never values.

See [.env.example](.env.example) for every variable with a placeholder value. Key variables:

| Variable                 | Purpose                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------- |
| `DATABASE_URL`           | Runtime connection (least-privilege `rayneops_app` role)                            |
| `MIGRATION_DATABASE_URL` | Schema-change connection (`rayneops_owner`); used only by migrations                |
| `HOST` / `PORT`          | Listen address. Default `127.0.0.1:3000` (local only)                               |
| `BODY_LIMIT_BYTES`       | Maximum request body size (default 1 MiB)                                           |
| `CORS_ALLOWED_ORIGINS`   | Comma-separated allowed browser origins. Empty = none. `*` is refused in production |
| `TRUST_PROXY`            | Set `true` only behind a trusted reverse proxy                                      |
| `LOG_LEVEL`              | `info` by default                                                                   |

---

## Troubleshooting

| Symptom                                                        | Cause                                                                     | Fix                                                                                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health` returns `503` with `"database":"down"`           | Gateway cannot reach PostgreSQL, or the URL points at the wrong port      | Check `docker ps` shows `rayneops-gateway-db (healthy)` with `127.0.0.1:5433->5432`. Check the port in `DATABASE_URL` is `5433`. Check the server log, which names the error class |
| `Bind for 127.0.0.1:5432 failed: port is already allocated`    | Another container or program already uses host port 5432                  | This project uses 5433. Do not stop the other project's database unless you own it                                                                                                 |
| `MIGRATION_DATABASE_URL is not set`                            | `.env` is missing the owner URL, or the file is not in the project folder | Copy `.env.example` to `.env` and fill it in                                                                                                                                       |
| `npm run dev` appears to run but `/health` shows old behaviour | An older dev server is still listening on port 3000                       | Find it with `Get-NetTCPConnection -LocalPort 3000`, then stop that process                                                                                                        |
| Port 3000 in use when starting                                 | Another instance of the gateway is running                                | Stop the old instance first, or set `PORT` in `.env`                                                                                                                               |

To verify the database by hand (the password is read from the container's environment, never typed into the command):

```powershell
docker exec rayneops-gateway-db psql -U rayneops_owner -d rayneops_gateway -c "\dt"
```

## Testing

```powershell
npm test
```

Current suite (21 tests, all passing) covers:

- **Configuration:** defaults, invalid values, no secret echo in error messages, wildcard CORS refused in production.
- **Redaction:** authorization headers, cookies, API keys, provider secrets and prompt/message content never appear in log output.
- **Health:** `200` when healthy, `503` when the database is down, no version or connection detail exposed.
- **Request IDs:** generated when absent, reused when well-formed, replaced when malformed (log-injection defence).
- **Error envelope:** documented 404, malformed JSON (400), oversized body (413), no stack traces.
- **Headers and CORS:** `nosniff`, frame protection, no CORS for unknown origins, explicit allow-list only.

The tests use a fake database probe. They do **not** require PostgreSQL. Database-backed behaviour (migrations, the live health check) is verified separately, as described in the status section.

---

## Project structure

```
src/
  server.ts          Process entry point: config -> database -> app -> listen; graceful shutdown
  app.ts             Fastify application factory (security, CORS, errors, request IDs)
  config/env.ts      Environment validation
  db/
    client.ts        Connection pool and ping probe
    schema.ts        Drizzle table definitions
    migrate.ts       Migration runner (owner role)
    migrations/      Generated SQL migrations (review before applying)
  lib/
    logger.ts        Redacted structured logging
    errors.ts        Error envelope and GatewayError
  routes/
    health.ts        GET /health
tests/               Vitest suites (no real database or provider calls)
infra/postgres/      Database bootstrap script (least-privilege role)
docs/                Architecture and further documentation
```

---

## Security notes for contributors

- Never commit `.env`, provider keys, client keys, passwords or private keys. `.gitignore` covers these.
- Never log `Authorization` headers, raw keys, provider secrets or prompt content. Use the logger; do not log whole request objects.
- Do not add routes that accept client keys on admin paths (Phase 2 will enforce this).
- Do not let client input choose an upstream URL. Provider URLs come from trusted adapter code only.
- Run `npm audit --omit=dev` before adding dependencies. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the current known-risk list.
