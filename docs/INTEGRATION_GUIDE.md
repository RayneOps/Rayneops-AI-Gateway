# Consumer setup

Follow START_HERE.md. Set RAYNEOPS_AI_BASE_URL to http://127.0.0.1:3000/v1 locally, RAYNEOPS_AI_API_KEY to the application key, RAYNEOPS_AI_CHAT_MODEL to rayneops-fast and RAYNEOPS_AI_EMBEDDING_MODEL to rayneops-embedding. Grant rayneops-rerank for the examples or set RAYNEOPS_AI_RERANK_MODEL to a different granted ranking alias. Use a trusted server process and private networking. Run python examples/client.py, npx tsx examples/client.ts, sh examples/client.sh or ./examples/client.ps1. PowerShell buffers SSE. These demonstrations print synthetic responses, so remove output logging before handling real content.

- ProspectOS should embed documents and queries in the same versioned index, retrieve a tenant-filtered shortlist, then rerank and use result indices to assemble context. Reindex before changing dimensions or models. Never persist mock vectors in a real index.
- CharAgent should send bounded conversation history and consume SSE incrementally. Stop on interruption and show a retry choice. Never automatically replay partial output.
- RayneOps Social should request json_object for draft classification and validate business fields locally. Require human approval before publishing.

Use distinct applications and keys per product and environment, including EduHub, VenturePilot, ForgeMind, hotel reception, real estate, business operations, geopolitical news and internal testing. Rotate credentials through the owner API. Use the request ID for support. Retry 429 only after cooldown and within the caller deadline. Do not retry policy failures.
