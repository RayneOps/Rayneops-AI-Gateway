# Architecture

Audience: the founder and future maintainers. This document explains _why_ the Gateway is shaped the way it is. See the README for how to run it.

## 1. Shape of the system

A **modular monolith**: one Node.js (TypeScript) service, one PostgreSQL database. Modules are separated in code, not by network boundaries. Splitting into microservices would add deployment and debugging cost with no benefit at this stage.

```
Internal RayneOps app
   │  Authorization: Bearer <client key>        (Phase 2+)
   ▼
┌───────────────────── RayneOps AI Gateway ─────────────────────┐
│ API edge       HTTPS (at reverse proxy), body limit, request  │
│                ID, security headers, restrictive CORS         │
│ Auth/keys      (Phase 2) client key lookup + hash compare     │
│ Permissions    (Phase 2/4) app ↔ model alias                  │
│ Routing        (Phase 4) alias → verified provider model      │
│ Adapters       (Phase 3) NVIDIA adapter behind an interface   │
│ Usage ledger   (Phase 4) one row per request, no raw content  │
│ Admin          (Phase 2/5) separate session + CSRF + audit    │
│ Health         /health today; provider health later           │
└───────┬─────────────────────────────────────┬─────────────────┘
        │ server-side provider secret         │ least-privilege DB role
        ▼                                     ▼
   Provider API (allow-listed host)      PostgreSQL 16
```

## 2. Request lifecycle (target, after Phase 4)

1. Edge: reject oversized bodies, non-JSON content types, and requests with no request ID (a new one is generated).
2. Authenticate the client key: parse the public prefix, look up the row, compare the hash in constant time, check the key is not revoked or expired.
3. Check the application is active and permitted to use the requested model alias.
4. Validate the payload against the supported OpenAI-compatible subset. Unsupported fields are rejected with a clear error, not silently dropped.
5. Resolve the alias to a verified provider model ID. Unknown or disabled models fail here.
6. Call the provider adapter with a timeout, bounded retries and a circuit breaker. The provider secret is read from server configuration only.
7. Normalise the provider response. Record usage only if the provider returned token counts.
8. Write the usage event (request ID, app, key ID, provider, model, status, latency, error category). Never write raw keys or prompts.

## 3. Phase 1 decisions and why

| Decision                                             | Reason                                                                                                     |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Fastify over Express                                 | Built-in schema validation, fast, good plugin model for security headers and CORS.                         |
| Zod for configuration                                | Clear, typed validation that fails at startup instead of at the first request.                             |
| Pino with a redaction list                           | Structured JSON logs. Redaction is a safety net; the primary control is not logging sensitive data at all. |
| `genReqId` instead of Fastify's `requestIdHeader`    | Fastify would accept any incoming ID unchecked. Ours only accepts well-formed IDs, blocking log injection. |
| JSON-only body parser                                | Keeps route input predictable and blocks form/multipart surprises.                                         |
| Health returns status only                           | Monitoring needs yes/no. Versions and hostnames help attackers.                                            |
| Separate `DATABASE_URL` and `MIGRATION_DATABASE_URL` | The running service cannot alter the schema. A compromised request path cannot drop tables.                |
| Compose binds to `127.0.0.1`                         | The local database is never reachable from the network.                                                    |
| Drizzle over a heavier ORM                           | Thin layer over SQL; migrations are plain SQL files you can read and review.                               |

## 4. Trust boundaries

| Boundary                     | Trust                                  | Control                                                                                |
| ---------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------- |
| Internal app → Gateway       | Untrusted until authenticated          | Client key (Phase 2), payload validation, size limit                                   |
| Admin browser → admin routes | Separate from client keys              | Admin session cookie, CSRF, role checks, audit (Phase 2/5)                             |
| Gateway → provider           | Outbound only                          | Allow-listed host from trusted adapter code; no client-supplied URLs (SSRF prevention) |
| Gateway → database           | Least privilege                        | `rayneops_app` role has data-only rights                                               |
| Operator → secrets           | Local `.env` now; secret manager later | Never in chat, Git or logs                                                             |

## 5. Threat model (summary)

| Threat                                   | Mitigation                                                         | Status                        |
| ---------------------------------------- | ------------------------------------------------------------------ | ----------------------------- |
| Secrets committed to Git                 | `.gitignore`, `.env.example` placeholders only                     | In place                      |
| Secrets in logs                          | Redaction paths, no request-object logging, query strings stripped | In place, tested              |
| Log injection via request ID             | Only well-formed IDs accepted                                      | In place, tested              |
| Oversized payloads (resource exhaustion) | Body limit (413), request timeout                                  | In place, tested (limit)      |
| Browser-based data theft                 | CORS deny-by-default, security headers                             | In place, tested              |
| Stack traces leaking internals           | Generic 500 envelope, safe 4xx messages                            | In place, tested              |
| Schema tampering by the app              | Separate owner and app DB roles                                    | Written; verify once DB runs  |
| Revoked or wrong-app keys                | Key service                                                        | Phase 2                       |
| Provider credential exposure             | Server-side only, write-only in admin UI                           | Phase 3/5                     |
| SSRF via model/provider input            | Upstream URL fixed in adapter code                                 | Phase 3                       |
| Prompt injection / model-generated code  | Gateway never executes model output                                | By design (no tool execution) |
| Brute-force admin login                  | Rate limiting and lockout                                          | Phase 2                       |

## 6. Known limitations at Phase 1

- No database-backed test has been run yet (see the status section of the README).
- Admin login, client keys, providers and routing do not exist yet.
- No HTTPS termination is configured. Local development listens on `127.0.0.1` over plain HTTP. HTTPS is mandatory before any deployment.
- Development-only dependency advisory: `npm audit` reports four moderate findings in `esbuild` (pulled in by `drizzle-kit` for local tooling). They do not affect the production dependency set (`npm audit --omit=dev` reports none). The fix requires a breaking downgrade of `drizzle-kit`, so it is deferred and tracked for the next dependency review.

## 7. Data retention (planned, enforced from Phase 4)

| Data                  | Retention             | Reason                                          |
| --------------------- | --------------------- | ----------------------------------------------- |
| Request/usage events  | 90 days, configurable | Operational analysis and billing reconciliation |
| Audit events          | 1 year, configurable  | Security investigations                         |
| Health snapshots      | 30 days               | Trend review                                    |
| Prompts and responses | Not stored by default | Privacy and data minimisation                   |
