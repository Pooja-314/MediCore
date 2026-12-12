# Known limitations (honest status)

| Area | Status |
|---|---|
| Notifications | Outbox, worker, retries and recovery are implemented. Delivery uses a **sandbox provider that only logs**; no real email/SMS provider is integrated. |
| FHIR | Local R4-shaped facade and mappers; export to an external server is coded (`FHIR_SERVER_URL`) but **not tested against a live server**. Not validated against official FHIR profiles. |
| Embeddings / RAG / pgvector | Implemented: role-scoped hybrid retrieval over pgvector with citations, no-evidence refusal and evaluation. Default embeddings are a **deterministic lexical hashing model** (offline, free) — it measures the pipeline, not semantic quality. An OpenAI-compatible embedder is implemented but **not verified against a real provider** (no key). The knowledge base is 9 synthetic documents. |
| MCP server | Implemented (stdio). Not tested with a specific desktop client in this environment; tested with the SDK's in-memory transport against the real API. No HTTP/SSE transport. |
| LangGraph | Not used; a deterministic state machine provides the equivalent states, checkpoints and approval. |
| Live LLM | Implemented for OpenAI-compatible providers (OpenAI, Groq, OpenRouter, Gemini, Ollama, gateways) and native Anthropic. Tested against fake transports and a local OpenAI-compatible stand-in. **A real provider has not been called** (no API key available). Set `LLM_PROVIDER` and `LLM_API_KEY` to verify. |
| Streaming | The assistant uses **progressive client-side rendering** of the full response (not token streaming from the provider). Cancellation aborts the HTTP request. |
| Time zones | Doctor working hours use the doctor's IANA zone and slots are stored in UTC; the UI shows browser-local times. Working days are fixed (Mon–Sat). No holidays or leave calendar. |
| Prescriptions | Formulary and format validation only; **no drug-interaction or allergy checks** (and none should be inferred). |
| Sessions | Revocable access tokens (jti deny-list), rotating refresh tokens with reuse detection, logout, admin revoke. Tokens remain in `localStorage` (XSS exposure; mitigated by React escaping, no `dangerouslySetInnerHTML`, CSP from helmet on the API). An httpOnly-cookie design would need CSRF protection and a same-site API domain. The deny-list table has no scheduled purge yet (rows carry `expiresAt`). |
| Metrics | Backend: admin-only Prometheus text endpoint (per-instance, in-memory counters). AI service: JSON metrics. No Prometheus/Grafana deployment. |
| Docker images | Dockerfiles pass hadolint and Compose validates for both profiles. The production start commands were run locally: backend runtime with prod-only dependencies, the worker, the ai-service in production mode and the Next.js standalone server. **The images themselves were not built in my workspace, because Docker Hub is blocked there.** The CI `docker` job builds them and runs a health-check smoke test, but it has not run yet. |
| CI/CD | Workflows pass actionlint. The first GitHub run failed in the docker job; fixed on this branch, **re-run not yet observed**. No automatic deployment, by design. |
| Frontend API URL | `NEXT_PUBLIC_API_URL` is baked in at build time, so each environment needs its own frontend image build. |
| Prisma CLI | In the sandbox, Prisma's native engine download was blocked. Migration SQL was generated with Prisma's WASM schema engine (`prisma migrate diff`) and applied with `scripts/apply-migrations.ts`. `prisma migrate deploy` itself was not executed there. |
| Deployment, branch protection, staging | Deployed by the owner; I could not verify the live URLs (blocked from my workspace). Branch protection and staging are owner tasks. Backups: drill executed locally; scheduled backups not set up. Incident simulations: 8 drills executed (simulated, not production). |
| Frontend E2E | Committed Playwright suite (13 journeys) passes locally against a real API + seeded DB; the CI `e2e` job has not run on GitHub yet. |
| Compliance | No regulatory compliance is claimed. |
| Dependency advisories | `npm audit` reports high-severity advisories in zod 3 (DoS on crafted input; mitigated by the 200 kB body limit and bounded schemas), the Prisma 6 toolchain (`effect`, `deepmerge-ts` — build/CLI time) and Next 15 transitive packages; fixes require major upgrades (zod 4, Prisma 7, Next 16) that were out of scope. CI blocks on *critical*; reports are kept as artifacts; Dependabot proposes upgrades. `pip-audit`: no known vulnerabilities. |
| Evaluation | 30-case golden set; one known failure (`rag-09`) with the extractive generator. No human-labelled live-LLM evaluation yet. |
