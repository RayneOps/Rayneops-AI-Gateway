# Development binding

Application key → strict chat input → enabled/granted alias → quota and policy → adapter capability → NVIDIA object → metered event.

|Capability|Requirements|
|---|---|
|Chat and SSE|Existing chat and stream gates unchanged|
|JSON object|Chat, json, configured NVIDIA, no stream, no fallback|
|Schema or images in object mode|Unsupported|

Use a dedicated development database and Gateway owner. With fresh isolated database URLs, application role and pepper configured per README, run npm.cmd run db:migrate and npm.cmd run admin:create-owner. Do not point these at existing stores. Create one active application slug forgemind and issue its own key in the dashboard. Keep NVIDIA_API_KEY on Gateway only. Confirm free eligibility independently before adding the exact key below to the existing list and enabling external access for that application. Catalogue presence proves neither pricing nor reliability.

~~~powershell
$env:PORT='4100'
$env:PROVIDER_TIMEOUT_MS='45000'
$env:AUTHORIZED_FREE_MODELS=(@($env:AUTHORIZED_FREE_MODELS,'nvidia/nvidia/nemotron-3-ultra-550b-a55b') | Where-Object {$_}) -join ','
npm.cmd run dev
# Separate console
.\scripts\engineer.ps1
.\scripts\engineer.ps1 -Apply -FreeVerified
.\scripts\engineer.ps1
~~~

Load the previous allowlist into the process first if using a private dotenv file. Restart after environment changes with Ctrl+C in that console then npm.cmd run dev. Registry and grant changes take effect immediately. Preview requires an owner session but changes no application settings. Use the admin dashboard to revoke only the new grant and disable only a newly created unused binding. Restore prior process environment and restart. Do not disable shared controls.

|Symptom|Recovery|
|---|---|
|Unavailable|Check key, grant, exact repeated vendor segment, external policy and controls|
|finish_length or malformed_content|Reduce context and inspect sanitized operations usage|
|Schema mismatch or invalid graph|Revise inputs in ForgeMind|
|Failed simulation|Inspect solver evidence and revise design|

Run .\scripts\verify-engineer.ps1 with dependencies installed and Docker running with local postgres:16-alpine. A fresh loopback cluster and random credentials serve the suite. See the emitted temporary matrix. For a two-minute demonstration use the loaded divider in ForgeMind docs, review and apply, then compare the operations request ID, actual model and usage with .\scripts\engineer.ps1 -AuditIds ID1,ID2. No live run is part of verification.
