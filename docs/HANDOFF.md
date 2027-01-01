# Owner handoff

Start with [the local walkthrough](../START_HERE.md). Use [status](CAPABILITIES.md) for the release decision and [testing](TESTING.md) for evidence. See [operations](ADMIN_GUIDE.md), [endpoint inventory](API_REFERENCE.md), [configuration](ENV_SETUP.md), [Contabo and Coolify](DEPLOYMENT.md) and [integration](INTEGRATION_GUIDE.md).

Playwright was added for browser tests. The [dependency inventory](DEPENDENCIES.md) lists resolved versions. The lockfile also includes compatible security updates. The runtime audit is separate from the four moderate findings in the Drizzle Kit development dependency chain. Avoid forced downgrades without testing migrations.

Optional owner review commands

```sh
git status -sb -uall
git diff --stat
git diff --check
git diff
```

Git diff excludes new files. Inspect the following untracked paths separately.

## File inventory

Local main at 83de7d0. No staged changes. M means modified and ?? means new.

```text
 M .env.example
 M README.md
 M docs/ADMIN_GUIDE.md
 M docs/API_REFERENCE.md
 M docs/ARCHITECTURE.md
 M docs/SECURITY.md
 M package-lock.json
 M package.json
 M src/app.ts
 M src/config/env.ts
 M src/db/migrations/meta/_journal.json
 M src/db/schema.ts
 M src/providers/gemini/gemini-adapter.ts
 M src/providers/interfaces/base-adapter.ts
 M src/providers/interfaces/errors.ts
 M src/providers/interfaces/types.ts
 M src/providers/normalisation/transformers.ts
 M src/providers/nvidia/nvidia-adapter.ts
 M src/providers/openrouter/openrouter-adapter.ts
 M src/providers/providers.ts
 M src/providers/registry/provider-registry.ts
 M src/routes/admin/resources.ts
 M src/routes/chat.ts
 M src/routes/health.ts
 M src/routes/schemas.ts
 M src/server.ts
 M src/services/audit.ts
 M src/services/index.ts
 M src/services/models.ts
 M src/services/usage.ts
 M tests/integration/harness.ts
?? .dockerignore
?? Dockerfile
?? START_HERE.md
?? compose.production.yaml
?? docs/BACKUP_RECOVERY.md
?? docs/BUILD_LOG.md
?? docs/CAPABILITIES.md
?? docs/DECISIONS.md
?? docs/DEPENDENCIES.md
?? docs/DEPLOYMENT.md
?? docs/ENV_SETUP.md
?? docs/HANDOFF.md
?? docs/INTEGRATION_GUIDE.md
?? docs/PROVIDERS.md
?? docs/TESTING.md
?? examples/client.ps1
?? examples/client.py
?? examples/client.sh
?? examples/client.ts
?? production.env.example
?? src/admin/index.html
?? src/admin/ui.css
?? src/admin/ui.js
?? src/db/migrations/0003_inference.sql
?? src/db/migrations/meta/0003_snapshot.json
?? src/providers/mock.ts
?? src/routes/admin/operations.ts
?? src/routing/router.ts
?? src/services/policy.ts
?? tests/e2e/clients.ts
?? tests/e2e/dashboard.ts
?? tests/integration/inference.test.ts
?? tests/unit/providers.test.ts
```
