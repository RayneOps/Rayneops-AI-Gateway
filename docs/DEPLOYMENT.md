# Contabo VPS 6 runbook

Release is blocked until the checks in CAPABILITIES.md pass. These commands are for an owner-controlled Ubuntu host with Docker Engine and Compose v2 installed. Allocate a separate project directory, private network and backup destination. No GPU or Redis is needed.

1. Copy this reviewed source without .env, .git or node_modules to /opt/rayneops-gateway. Keep the host firewall closed to 3000, 3300 and 5432. Only the private proxy needs access.
2. Run the following in Bash. Use three independent random base64url values from a secret manager for the owner password, app password and pepper. Set the exact HTTPS origin of the private admin site. Leave provider secrets and the allowlist empty initially.

```sh
cd /opt/rayneops-gateway
umask 077
test -e .env.production || cp production.env.example .env.production
chmod 600 .env.production
editor .env.production
dc() { docker compose -p rayneops-gateway --env-file .env.production -f compose.production.yaml "$@"; }
dc config -q
dc build gateway
dc up -d --wait postgres
dc run --rm migrate
dc run --rm --no-deps gateway node dist/cli/create-owner.js --email owner@example.com
dc up -d gateway
dc ps
curl -fsS http://127.0.0.1:3300/ready
```

Replace the email before use. Run owner creation only once. The terminal prompts for the password. Migration runs again idempotently before service start. A healthy database does not establish upstream availability. Test access with synthetic data only after authorization. On updates back up first, stop gateway, rebuild, run migrations, then recreate and check readiness. Retain the previous image digest and matching database snapshot for rollback. Never remove volumes during an upgrade.

## Ingress

Keep consumer traffic on an isolated service network. A host proxy can forward to 127.0.0.1:3300. Deny all paths by default and allow only /v1/ to trusted application networks. Serve /admin and /admin/ only on a separate VPN-restricted HTTPS virtual host. Enforce TLS, strip incoming forwarding headers, disable proxy buffering for SSE and set read timeout above the gateway deadline. Do not publish PostgreSQL. Keep TRUST_PROXY false unless access is exclusively through a controlled proxy.

## Coolify

Create a private Docker Compose resource from the reviewed repository, select compose.production.yaml, set the variables from production.env.example in the environment manager and verify that the init SQL mount is present. Build the shared image before starting the one-shot migrate service. Keep automatic public domains disabled. Attach only gateway to a restricted proxy network for internal clients at http://gateway:3000/v1. Run the owner command inside the gateway terminal, configure private TLS ingress, then verify readiness, login, backups and restart persistence. Validate the platform's support for one-shot dependencies and the loopback port before rollout.
