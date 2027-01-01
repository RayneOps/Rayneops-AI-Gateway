# Recovery

Use the dc function from DEPLOYMENT.md. In Bash, write backups outside the source directory to protected storage. Encrypt and replicate off-host. Back up the pepper separately. Retain daily snapshots according to your approved retention policy.

```sh
umask 077
file=/secure-backups/gateway-$(date -u +%Y%m%dT%H%M%SZ).dump
dc exec -T postgres pg_dump -U rayneops_owner -Fc rayneops_gateway > "$file"
dc exec -T postgres pg_restore --list < "$file" >/dev/null
```

Restore to a new isolated database on a host with the same roles. Never restore over live data.

```sh
dc exec -T postgres createdb -U rayneops_owner gateway_drill
dc exec -T postgres pg_restore --exit-on-error --single-transaction -U rayneops_owner -d gateway_drill < "$file"
dc exec -T postgres psql -U rayneops_owner -d gateway_drill -c 'select count(*) from usage_events'
```

Verify the audit trigger, role grants, migrations, application permissions and owner login in isolation. Prior to cutover, block ingress, invalidate restored sessions and reapply revocations made since the snapshot. Rotate compromised upstream credentials, client keys and database passwords. Preserve evidence, document missing events and approve the recovery point before switching both database URLs. Resume gradually after health and synthetic inference checks.
