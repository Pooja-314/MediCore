# Known limitations (honest status)

| Area | Status |
|---|---|
| Notifications | Outbox, worker, retries and recovery are implemented. Delivery uses a **sandbox provider that only logs**; no real email/SMS provider is integrated. |
| FHIR | Local R4-shaped facade and mappers; export to an external server is coded (`FHIR_SERVER_URL`) but **not tested against a live server**. Not validated against official FHIR profiles. |
| Embeddings / RAG / pgvector | **Not implemented.** The assistant is grounded in structured, role-scoped database aggregates, not documents. |
| MCP server | **Not implemented**. A tool registry with schemas and roles exists. |
| LangGraph | Not used; a deterministic state machine provides the equivalent states, checkpoints and approval. |
| Live LLM | Implemented for OpenAI-compatible providers (OpenAI, Groq, OpenRouter, Gemini, Ollama, gateways) and native Anthropic. Tested against fake transports and a local OpenAI-compatible stand-in. **A real provider has not been called** (no API key available). Set `LLM_PROVIDER` and `LLM_API_KEY` to verify. |
| Streaming | The assistant uses **progressive client-side rendering** of the full response (not token streaming from the provider). Cancellation aborts the HTTP request. |
| Time zones | Doctor working hours use the doctor's IANA zone and slots are stored in UTC; the UI shows browser-local times. Working days are fixed (Mon–Sat). No holidays or leave calendar. |
| Prescriptions | Formulary and format validation only; **no drug-interaction or allergy checks** (and none should be inferred). |
| Sessions | Access token only (no refresh token, no revocation list); stored in `localStorage`. |
| Metrics | AI service exposes JSON metrics; backend has structured logs only (no Prometheus endpoint). |
| Docker images | Dockerfiles pass hadolint and Compose validates for both profiles. The production start commands were run locally: backend runtime with prod-only dependencies, the worker, the ai-service in production mode and the Next.js standalone server. **The images themselves were not built in my workspace, because Docker Hub is blocked there.** The CI `docker` job builds them and runs a health-check smoke test, but it has not run yet. |
| CI/CD | Workflows pass actionlint, but **they have not been run on GitHub** yet. No automatic deployment, by design. The image release workflow is manual and pushes to GHCR only. |
| Frontend API URL | `NEXT_PUBLIC_API_URL` is baked in at build time, so each environment needs its own frontend image build. |
| Prisma CLI | In the sandbox, Prisma's native engine download was blocked. Migration SQL was generated with Prisma's WASM schema engine (`prisma migrate diff`) and applied with `scripts/apply-migrations.ts`. `prisma migrate deploy` itself was not executed there. |
| Deployment, branch protection, staging, backups, incident simulation | Documented procedures (`deployment.md`, `change-review.md`, `incident-runbook.md`); **not executed**. |
| Frontend E2E | Manual Playwright smoke run for 7 roles (all nav pages loaded without errors) and a booking flow; no committed E2E suite. |
| Compliance | No regulatory compliance is claimed. |
