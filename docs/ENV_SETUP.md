# Configuration

Copy .env.example to .env only for a new setup. Never replace an existing secret file. Use independent random base64url strings for both database passwords and 48 random bytes for CLIENT_KEY_PEPPER. Losing the pepper invalidates client key checks.

| Variable                                              | Purpose                                                                                                                            |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| NODE_ENV, HOST, PORT                                  | development, test or production. Defaults to development on 127.0.0.1 port 3000. Production uses secure cookies and excludes mock. |
| LOG_LEVEL, BODY_LIMIT_BYTES                           | Pino threshold and JSON limit, default info and 1048576                                                                            |
| DATABASE_URL, MIGRATION_DATABASE_URL                  | Runtime rayneops_app and migration rayneops_owner URLs for rayneops_gateway on localhost port 5433 in development                  |
| POSTGRES_OWNER_PASSWORD, APP_DB_PASSWORD              | Compose initialization passwords matching those URLs                                                                               |
| CLIENT_KEY_PEPPER                                     | Independent private HMAC key                                                                                                       |
| ADMIN_LOGIN_RATE_LIMIT                                | Attempts per IP per 15 minutes, default 10                                                                                         |
| CORS_ALLOWED_ORIGINS                                  | Comma-separated exact browser origins including scheme and port. Use http://127.0.0.1:3000 locally                                 |
| TRUST_PROXY                                           | Keep false unless all direct access is controlled                                                                                  |
| OPENROUTER_API_KEY, NVIDIA_API_KEY, GEMINI_API_KEY    | Optional server-only credentials                                                                                                   |
| OPENROUTER_BASE_URL, NVIDIA_BASE_URL, GEMINI_BASE_URL | Leave unset. Only built-in official URLs accepted                                                                                  |
| AUTHORIZED_FREE_MODELS                                | Empty by default. Comma-separated exact provider/model IDs, no whitespace                                                          |
| PROVIDER_TIMEOUT_MS, PROVIDER_MAX_RETRIES             | Deadline in ms and maximum extra fallback attempts, defaults 120000 and 2                                                          |
| TEST_LOG_LEVEL                                        | Optional integration logging override                                                                                              |

Production Compose generates both URLs from separate passwords. See DEPLOYMENT.md. Consumer variables are listed in INTEGRATION_GUIDE.md.
