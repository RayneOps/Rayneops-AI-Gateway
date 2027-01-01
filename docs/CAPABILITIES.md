# Owner status

**Release decision is hold.** Local mock development is the supported use. No external deployment or paid execution was performed.

| Area                            | Status      | Boundary                                                                                                                                                                               |
| ------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Administration and applications | Implemented | Single owner, application status and policy, independent expiring keys, permissions and immutable audit                                                                                |
| Routing                         | Partial     | Fresh grants, explicit ordered transient fallback, deadline, jitter and local cooldown. No distributed provider state or replay after streaming                                        |
| Providers                       | Partial     | One credential per provider. No credential inventory, automated license checks, regional enforcement or live verification                                                              |
| Inference                       | Partial     | Chat, SSE and object JSON. Local-only vectors and ranking. No tools, audio or image generation. Inline vision transport has fixture coverage only                                      |
| Limits                          | Partial     | Per-app rolling requests, token reservations, concurrency, output caps, environment and emergency controls. No provider quotas, warning thresholds or guaranteed tokenizer upper bound |
| Cost                            | Blocked     | Zero-paid policy only. OpenRouter cost is captured when supplied. No per-model billing reconciliation, paid budget ledger or independently verified upstream price. No paid approvals  |
| Usage                           | Partial     | Application statistics, per-event metering, recent CSV, latency and daily trends. Unknown token usage stays null. No full historical grouping or per-attempt metering                  |
| Dashboard                       | Partial     | Owner workflows and mock playground. Limited pagination, no active provider probe or secret editing                                                                                    |
| Consumers                       | Partial     | Source examples and synthetic scenarios. Product repositories unchanged. Real RAG needs a pinned, verified embedding space                                                             |
| Security                        | Partial     | See SECURITY.md. Require ingress review, recovery drill, account restrictions and development dependency review                                                                        |
| Deployment                      | Prepared    | See TESTING.md for local checks. Real VPS, proxy, recovery, production environment and provider validation remain release gates                                                        |

Do not use customer data. Prioritize metering, account-level authorization, fallback safety review and live smoke tests on explicitly approved non-billable accounts before production.
