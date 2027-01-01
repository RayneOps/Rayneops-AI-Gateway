# Owner guide

For the founder and anyone operating the Gateway locally. Commands use PowerShell on Windows. Placeholders are in angle brackets. Replace them with your own values, and never paste real passwords or keys into chat, tickets or documents.

Before starting, the database must be running and migrated. See the README quick start.

## 1. Create the owner account (once)

The owner account is created from the local machine. The Gateway has no public sign-up.

```powershell
cd "C:\Users\USER\Desktop\RayneOps\RayneOps AI Gateway"
npm run admin:create-owner -- --email <your-email@example.com>
```

You will be asked for a password twice. Input is hidden. Choose a passphrase of at least 12 characters. It must not contain the part of your email before `@` when that part is three or more characters.

Non-interactive option (for example, scripted setup on a private machine). Store the password file outside the project folder and delete it immediately after use:

```powershell
npm run admin:create-owner -- --email <your-email@example.com> --password-file "<path outside the repo>\owner-password.txt"
```

The command refuses to run if an owner already exists. This phase supports exactly one owner.

**Forgotten password:** there is no web reset. Recovery requires local access. Use the password change endpoint if you still have a session. If you have no session and no password, the account must be reset by an operator with database access. Document that procedure before you rely on it.

## 2. Sign in

Visit /admin on the configured origin. The browser keeps CSRF state in memory, so reloading requires sign-in. For CLI access use the following request.

```powershell
$body = @{ email = "<your-email@example.com>"; password = "<your-password>" } | ConvertTo-Json
$login = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/admin/api/v1/auth/login" -ContentType "application/json" -Body $body -SessionVariable session
$csrf = $login.csrfToken
```

Keep `$csrf` only for the current shell session. Every write request needs it in an `X-CSRF-Token` header. Log out when finished:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/admin/api/v1/auth/logout" -WebSession $session -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" -Body "{}"
```

Login attempts from one IP are limited to `ADMIN_LOGIN_RATE_LIMIT` per 15 minutes (default 10); further attempts return `429` until the window resets. Ten consecutive wrong passwords lock the account for 15 minutes.

## 3. Register an application

Register each internal application once. The three expected applications are:

1. AI Business Operations Assistant
2. AI Hotel Receptionist
3. AI Real Estate Sales Agent

Any other application can be added the same way.

```powershell
$app = @{ name = "AI Business Operations Assistant"; slug = "ai-business-operations"; description = "Internal business operations copilot" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/admin/api/v1/applications" -WebSession $session -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" -Body $app
```

The slug is permanent. Choose it carefully: lowercase letters, digits and single hyphens. List applications with `GET /admin/api/v1/applications`.

## 4. Issue a client API key

Each application can have several keys, for example one per environment or per deployment.

```powershell
$appId = "<application id from step 3>"
$key = @{ name = "ops-assistant-production-2026-11" } | ConvertTo-Json
$issued = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/admin/api/v1/applications/$appId/keys" -WebSession $session -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" -Body $key
$issued.key   # shown ONCE. Copy it straight into the application's secret store.
```

**Important:**

- The full key appears only in this response. The Gateway cannot show it again.
- Store it in the application's secret store or local `.env`, never in a shared document, chat, ticket, screenshot or Git commit.
- If the key is lost, revoke it and issue a new one. Recovery is not possible.
- Name keys so you can tell them apart later (environment, date, deployment).

Check the key works (this uses the key, not your admin session):

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:3000/v1/me" -Headers @{ Authorization = "Bearer $($issued.key)" }
```

## 5. Revoke a key

Use revocation when a key may have been exposed, or when the application no longer needs it.

```powershell
$keyId = "<key id from metadata>"
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/admin/api/v1/keys/$keyId/revoke" -WebSession $session -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" -Body '{"reason":"compromised"}'
```

Reasons: `manual` (default) or `compromised`. Revocation takes effect on the next request. Revoking twice is safe.

## 6. Rotate a key

Use rotation for planned changes, such as a scheduled rotation or a new environment. It issues a replacement and revokes the old key in the same step.

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/admin/api/v1/keys/$keyId/rotate" -WebSession $session -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" -Body '{}'
```

The old key stops working immediately, with no overlap. Plan the change so the new key is deployed to the application straight after you issue it: issue the key, copy it into the application's secret store, restart or reload the application, then confirm it works with `GET /v1/me`. Rotating a revoked key is refused.

## 7. Disable and enable an application

Disabling stops every key for that application on the next request. Use it for incidents or when a product is retired.

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/admin/api/v1/applications/$appId/disable" -WebSession $session -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" -Body '{}'
```

Re-enable with `/enable`. Keys are not changed by disabling, so they work again once the application is enabled.

## 8. Register a model and grant access

**Step 1: get the provider model ID from the provider's own documentation or account listing.** Do not guess it, and do not use names from memory. Provider model IDs change. Confirm them before creating a model. Read PROVIDERS.md before authorizing any external model.

**Step 2: register the model with an alias.** The alias is what applications will request.

```powershell
$model = @{
  alias = "general-chat"
  provider = "nvidia"          # one of: openrouter, nvidia, gemini
  providerModelId = "<exact ID from provider docs>"
  displayName = "General chat"
  description = "Default chat model"
  capabilities = @{ streaming = $false }
  enabled = $false             # enable after verification
} | ConvertTo-Json -Depth 4
$created = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/admin/api/v1/models" -WebSession $session -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" -Body $model
```

**Step 3: enable the model** when it is verified:

```powershell
Invoke-RestMethod -Method Patch -Uri "http://127.0.0.1:3000/admin/api/v1/models/$($created.id)" -WebSession $session -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" -Body '{"enabled":true}'
```

**Step 4: grant the model to an application.** Access is deny-by-default.

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/admin/api/v1/applications/$appId/models/$($created.id)" -WebSession $session -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" -Body '{}'
```

Revoke with `DELETE` on the same path.

## 9. Review activity and the audit log

Application activity (key counts; usage counts):

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:3000/admin/api/v1/applications/$appId/activity" -WebSession $session
```

Audit log, filtered by action and date:

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:3000/admin/api/v1/audit-events?action=api_key.revoked&limit=50" -WebSession $session
Invoke-RestMethod -Uri "http://127.0.0.1:3000/admin/api/v1/audit-events?from=2026-11-01T00:00:00Z" -WebSession $session
```

Audit records are permanent and cannot be edited or deleted, even by the database owner role.

## 10. Change your password

Changing the password signs out every other session.

```powershell
$change = @{ currentPassword = "<current>"; newPassword = "<new passphrase, 12+ characters>" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/admin/api/v1/auth/password" -WebSession $session -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" -Body $change
```

Also change the password immediately if you suspect any exposure, and review sessions:

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:3000/admin/api/v1/sessions" -WebSession $session
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/admin/api/v1/sessions/<session id>/revoke" -WebSession $session -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" -Body '{}'
```

## 11. Emergency checklist

If a key or your password may be exposed:

1. Revoke the affected key (reason `compromised`). Takes effect immediately.
2. If the exposure is wider, disable the application.
3. Change your password, which signs out every other session.
4. Review `api_key.*` and `owner.*` events in the audit log since the suspected exposure.
5. Rotate the `CLIENT_KEY_PEPPER` only if the pepper itself may be exposed. This invalidates **all** client keys, so every application must be re-issued keys. Plan for it.
6. Record what happened in your incident notes. Do not copy secrets into them.

## 12. Things the owner must never do

- Paste a key, password or pepper into chat, email or a ticket.
- Commit `.env` or any file containing secrets. Check with `git status` before every commit.
- Use a shared computer or shared browser for the admin session.
- Give a client application the owner session cookie. Applications use their own keys only.

## Operations

Use Applications to select a record, grant or revoke aliases, or disable all its keys indirectly by disabling the application. API Keys supports issuance, rotation and revocation. Enter expiry as an ISO timestamp with timezone. Save new secrets immediately. Models accepts capability JSON. Budgets and Limits replaces the application's policy. Settings can pause routing globally or disable provider IDs. Credentials are changed outside the UI. The playground lists enabled mock aliases and requires a separately issued, budgeted application key. Use synthetic prompts only. Usage Analytics filters and exports the latest 500 records. Applications lists up to 200, with further pages available through the API.
