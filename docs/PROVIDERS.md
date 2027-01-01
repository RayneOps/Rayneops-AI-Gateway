# Compatibility register

| Adapter    | Implemented surface                                                            | Verification              |
| ---------- | ------------------------------------------------------------------------------ | ------------------------- |
| mock       | echo, byte-metered JSON and SSE, embedding, rerank, outage and denied fixtures | Development and test only |
| NVIDIA NIM | Text chat and SSE                                                              | Synthetic fixtures only   |
| OpenRouter | Chat, SSE, conditional JSON and vision                                         | Synthetic fixtures only   |
| Gemini     | generateContent, SSE, conditional JSON and inline images                       | Synthetic fixtures only   |

No production model has been approved. Review [NVIDIA model catalog](https://build.nvidia.com/meta/llama-3_1-8b-instruct), [OpenRouter variants](https://openrouter.ai/docs/guides/routing/model-variants/free) and [Google image inputs](https://ai.google.dev/gemini-api/docs/image-understanding) against the current account. Do not infer entitlement from a catalog page. Avoid dynamic routers. Record the exact ID, allowed use, region, retention, licensing, eligibility, commercial authorization and enforceable zero billing outside the gateway before enabling anything.

One environment credential per adapter. Disable the provider in Settings, revoke and replace the secret in the deployment manager, record the rotation without values, recreate the gateway and verify before re-enabling. Credential changes have no built-in rotation audit. Never pool accounts.

Live access requires a credential, the exact AUTHORIZED_FREE_MODELS entry, matching application environment with external enabled, an enabled and granted model, and capabilities such as {"chat":true,"free":true,"environment":"development","stream":true,"maxOutput":1024,"context":8192}. Add json or vision only when verified. The fallback string is an ordered comma-separated list of separately granted aliases. Transient non-stream chat failures can advance to the next candidate. No mock-to-live transition. Missing or disabled providers fail closed. Health timestamps reflect local observations, not provider guarantees.

Suggested alias roles are rayneops-fast, rayneops-general, rayneops-reasoning, rayneops-classifier, rayneops-embedding, rayneops-rerank, rayneops-vision and rayneops-image. Aliases are configured by the owner. No live mappings are seeded.
