# RayneOps AI Gateway

Use the [README quick start](README.md) and [environment guide](docs/ENV_SETUP.md). Keep the upstream key fields empty. Open http://127.0.0.1:3000/admin using the exact origin configured for the owner.

1. Register a development application such as ProspectOS. Create three models using provider mock. Pair rayneops-fast with echo, rayneops-embedding with embedding and rayneops-rerank with rerank. Select each model, enable it and save. Grant each to the application. Review its budgets.
2. Issue a short-lived key. Store the one-time value in the consuming backend's secret manager. Follow the [integration guide](docs/INTEGRATION_GUIDE.md).
3. For example, the Python client's first POST to /v1/chat/completions carries rayneops-fast and a synthetic greeting request. The key's public ID locates the hashed secret. The gateway checks the secret, key lifetime and application, validates messages, and reads the enabled alias and grant from PostgreSQL. A transaction locks the application, checks rolling limits and inserts a pending usage event. The router checks provider and environment policy. Local echo returns the user's text, measuring UTF-8 bytes as fixture units. The handler stores the result counts and latency, then returns the alias, assistant message, finish_reason and usage. Check Overview or /v1/usage. The echo response has no language intelligence.

## Directory map

- src/app.ts and server.ts build Fastify and manage process lifetime.
- src/config, auth, security and lib validate configuration, credentials and safe errors.
- src/db contains the Drizzle schema, SQL history and migration runner.
- src/routes and routes/admin separate bearer requests from owner sessions.
- src/services owns identity, registry, audit, limits and usage.
- src/routing checks candidate permissions and cooldowns.
- src/providers contains adapters, the registry and output normalization.
- src/admin holds the dashboard. src/cli provisions the first owner.
- infra/postgres initializes the restricted runtime role. Root Compose files select development or production.
- tests/unit, integration and e2e cover fixtures, a separate database and a browser.
- examples contains four backend clients. docs contains the operating guides.

Read [capabilities](docs/CAPABILITIES.md), [providers](docs/PROVIDERS.md), [API](docs/API_REFERENCE.md), [security](docs/SECURITY.md), [decisions](docs/DECISIONS.md), [dependencies](docs/DEPENDENCIES.md), [recovery](docs/BACKUP_RECOVERY.md) and the [build log](docs/BUILD_LOG.md) before release.
