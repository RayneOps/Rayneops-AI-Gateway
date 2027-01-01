# Verification

Use a local development environment only. The integration setup creates rayneops_gateway_test on the configured server, migrates it and resets its test owner and sessions. Never point these URLs at production. The browser test uses the same database and requires Edge on Windows or Playwright Chromium elsewhere. Run checks sequentially.

```sh
npm ci
docker compose up -d --wait postgres
npm run typecheck
npm run build
npm run lint
npm run format:check
npm test
npm run test:browser
node --import tsx tests/e2e/clients.ts
npm audit --omit=dev
npm audit
docker compose config -q
docker compose --env-file production.env.example -f compose.production.yaml config -q
docker build -t rayneops-gateway:review .
```

The provider tests stub HTTP requests. The inference integration tests use only the local adapter. No authorized live-provider checks were run. The browser scenario tests owner login, navigation and logout. It does not cover every mutation. No restore or host reboot drill has been performed.

## Results on 30 December 2026

- Baseline 144 passed. Final Vitest run 155 passed across 10 files, including 69 unit and 86 PostgreSQL integration cases. Migration 0003 applied and subsequent runs reused the schema.
- Type checking, production TypeScript build and lint passed.
- Development and production Compose configurations validated. Browser navigation passed on Edge after the SQL fix.
- The runtime npm audit found zero vulnerabilities. Four moderate development findings remain in the Drizzle Kit dependency tree.
- Final source-only Gitleaks scan found no leaks. GitHub main matched the 11-commit history scanned locally. See BUILD_LOG.md for fixture findings.

## Final local checks

The Python, TypeScript, curl and PowerShell clients each passed synthetic chat, SSE, object JSON, embedding and ranking checks with a temporary application key. The runner revoked it after use. Run the full integration suite before this check to create the fixture aliases. Windows uses Git Bash, Python, PowerShell and Edge. Linux needs sh, curl, Python 3, pwsh and Playwright Chromium.

Docker built rayneops-gateway:review from the updated source using npm ci. The image loaded the Fastify app, contained the UI and migration, and ran as non-root. A read-only container with no published ports connected to the isolated test database. GET /ready and GET /admin returned 200. GET /admin/api/v1/operations and GET /v1/me returned 401 without credentials. Shutdown completed. Build from the checked-out Dockerfile for deployment. The earlier local tag came from an intermediate build.

These checks establish local behavior only. All provider responses were synthetic.
