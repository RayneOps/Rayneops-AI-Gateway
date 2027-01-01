# Build log, 30 December 2026

1. Confirmed clean main and GitHub main at 83de7d0. Inspected tracked source, package manifests, SQL, tests and phase documentation. Baseline TypeScript passed. The initial sandbox denied PostgreSQL access and the host had no listener on port 5433. Started the local development database and ran 144 passing tests. The suite excludes tests from the production tsconfig, which hid the missing provider registry in the harness.
2. Found the model map populated before registration, unchecked chat input, missing usage settlement and fallback, and no production application image or dashboard. Gemini already supported inline bytes but remote image links became text. Removed the placeholder behavior and restricted input to inline data.
3. Updated compatible lockfile dependencies. Gitleaks reported three test literals across 11 local commits. Reviewed tests/unit/security.test.ts line 42 and tests/unit/client-keys.test.ts lines 52 and 53. These are synthetic password and malformed-key test cases. No real credential was identified. No history changes.
4. Generated migration 0003 and reran all 144 baseline checks. Added provider adapters and policy checks, synthetic vectors, ranking, JSON, SSE and usage accounting. The first concurrency run passed 147 of 148 checks. Pending reservations had inherited rejected status, so another transaction could miss them. Changed the insert to count pending work. All 148 passed.
5. Implemented owner UI, analytics, policy controls, container and integration examples. Browser sign-in succeeded but the overview failed because PostgreSQL rejected the daily aggregate alias. Reproduced the SQL error and replaced it with usage_day. Added authenticated and unauthenticated operations coverage. Headless Edge then passed navigation and logout. Full suite passed 154 tests.
6. Added disconnect cancellation, interrupted stream coverage and capture of supplied OpenRouter cost in microdollars. Left missing live cost unknown. Prepared operating guides and local image verification. See TESTING.md for final results.

## Final local checks

The Python, TypeScript, curl and PowerShell clients each passed synthetic chat, SSE, object JSON, embedding and ranking checks with a temporary application key. The runner revoked it after use. Run the full integration suite before this check to create the fixture aliases. Windows uses Git Bash, Python, PowerShell and Edge. Linux needs sh, curl, Python 3, pwsh and Playwright Chromium.

Docker built rayneops-gateway:review from the updated source using npm ci. The image loaded the Fastify app, contained the UI and migration, and ran as non-root. A read-only container with no published ports connected to the isolated test database. GET /ready and GET /admin returned 200. GET /admin/api/v1/operations and GET /v1/me returned 401 without credentials. Shutdown completed. Build from the checked-out Dockerfile for deployment. The earlier local tag came from an intermediate build.

These checks establish local behavior only. All provider responses were synthetic.
