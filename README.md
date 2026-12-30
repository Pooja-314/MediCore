# MediCore — Hospital, Appointment & Patient Care Management Platform

MediCore is a hospital operations platform built as an assessment MVP. Staff manage patients, doctors, departments, appointments, encounters, diagnoses, prescriptions, laboratory orders and results, billing, consent and audit logs. It also has an operations analytics service and an AI assistant that is optional and bounded.

> **Synthetic data only.** All names, identifiers and clinical values are fictional. MediCore is not a medical device and does **not** claim HIPAA, GDPR, ABDM or any other regulatory compliance.

---

## Problem

Hospital staff need the same patient record for different reasons, and most of them should see only part of it. MediCore combines scheduling, clinical notes, laboratory and billing with access rules, consent and an audit trail on every read.

**Demonstration video:** not published yet. The recording script is in [docs/demo-script.md](docs/demo-script.md); add the YouTube link here after uploading.

## 1. Project overview
| Capability | Where |
|---|---|
| Role-based dashboard for 7 roles (patient, receptionist, doctor, nurse, lab technician, billing officer, administrator) | `frontend/` (Next.js) |
| REST business API with RBAC, record-level authorization, consent checks and audit logging | `backend/` (Express + Prisma) |
| PostgreSQL schema with migrations, an exclusion constraint against double booking, CHECK constraints and an append-only audit trigger | `backend/prisma/` |
| Analytics service (utilization, wait times, lab turnaround, population) and the LLM provider boundary | `ai-service/` (FastAPI) |
| AI operations assistant with guardrails, sources and fallback; booking agent that needs human approval | backend `modules/ai`, `modules/agent` + ai-service `/ai/generate` |
| Role-scoped RAG over approved SOPs/policies (pgvector, citations, no-evidence refusal) and a golden-set evaluation gate | backend `modules/knowledge`, `knowledge/`, `evals/` + ai-service `app/knowledge` |
| MCP server exposing role-filtered, schema-validated tools as a real MediCore user | backend `src/mcp/server.ts` |
| Revocable sessions (rotating refresh tokens), admin metrics, backup/restore drill, executed incident drills | backend `modules/auth/sessions.ts`, `scripts/ops/`, `docs/incidents/` |
| Local FHIR R4-shaped facade (Patient, Appointment, Encounter, Observation) | backend `modules/fhir` |
| Docker Compose stack and GitHub Actions CI | `docker-compose.yml`, `.github/workflows/ci.yml` |

## 2. Technology stack
- **Frontend:** Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS, TanStack Query, React Hook Form, Zod, Lucide, Recharts. Tests use Vitest and Testing Library.
- **Backend:** Node.js 22, Express 4, TypeScript, Prisma 6 (Rust-free `engineType = "client"` + `@prisma/adapter-pg`), JWT, bcrypt, Zod, pino, helmet, express-rate-limit, Swagger UI. Tests use Vitest and Supertest against a real PostgreSQL.
- **Database:** PostgreSQL 16 (with `btree_gist` and `pgvector`). **Cache:** Redis 7. It is optional and caches dashboard stats with graceful degradation.
- **Python service:** Python 3.12+, FastAPI, Pydantic v2, pandas, psycopg 3, httpx. Tests use pytest.
- **AI:** provider abstraction in the ai-service. It supports OpenAI, Groq, OpenRouter, Gemini (OpenAI-compatible endpoint), Ollama, any OpenAI-compatible gateway, native Anthropic, and a deterministic mock. Keys come from the environment only.
- **DevOps:** Docker, Docker Compose, GitHub Actions (CI, Playwright E2E, AI eval gate, Trivy, CodeQL, Dependabot).

## 3. Architecture
```
Browser (Next.js) ──JWT──► Express API (/api/v1) ──Prisma──► PostgreSQL (system of record)
                               │   │                              ▲
                               │   └─ Redis (cache, optional)     │ read-only
                               └──service token──► FastAPI (analytics + LLM boundary) ──► external LLM provider (optional)
                         worker (notifications outbox, bounded retries)
```
See `docs/architecture.md` for service ownership, request flow and trade-offs.

## 4. Project structure
```
medicore/
├── frontend/          Next.js app: src/app (18 pages), src/features, src/components, src/lib, src/hooks; e2e/ (Playwright)
├── backend/           Express API: src/modules/{auth,patients,doctors,departments,staff,appointments,encounters,
│                      prescriptions,laboratory,billing,consent,audit,fhir,notifications,dashboard,analytics,ai,agent,knowledge}
│                      src/mcp (MCP server), knowledge/ (approved docs), evals/ (golden set + reports),
│                      prisma/ (schema, migrations, seed), scripts/, tests/
├── ai-service/        FastAPI: app/{api,analytics,knowledge,services,schemas}, scripts/ (batch ingest, LLM smoke), tests/
├── scripts/ops/       backup.sh, restore-verify.sh (guarded, local scratch DB only)
├── docs/              architecture, database design (ER), API, security, AI workflow, limitations,
│                      assessment matrix, incident runbook, deployment, Postman + OpenAPI
├── docker-compose.yml, .env.example, .github/workflows/ci.yml
```

## 5. Features
- **Patients:** list, search (name, MRN, phone), filters (gender, blood group), registration, profile, edit, soft-delete archive, and appointment, encounter, lab and consent history. What each role sees is filtered by the backend.
- **Appointments:** booking from free slots computed in the doctor's time zone, reschedule, cancel (the freed slot is offered to the waiting list), check-in, confirm, no-show and a status state machine. Conflicts are prevented by an advisory lock, an in-transaction check and a PostgreSQL `EXCLUDE` constraint. Bookings accept an `Idempotency-Key`.
- **Clinical:** encounter lifecycle (`PLANNED → IN_PROGRESS → COMPLETED/CANCELLED`), vitals with range validation, ICD-10-shaped diagnoses entered by the clinician, and prescriptions from a formulary. Prescriptions check dosage format and duration, block duplicate active prescriptions and are only allowed while an encounter is open. A diagnosis is required before an encounter can be completed. TREATMENT consent is enforced.
- **Laboratory:** catalog with units and reference ranges, orders with duplicate protection, state machine (`ORDERED → SAMPLE_COLLECTED → IN_PROGRESS → COMPLETED`) and result entry. Result entry validates units, sets flags (LOW/HIGH/CRITICAL) and verifies the patient association.
- **Billing:** invoices with line items and tax, outstanding balances, payments with a required idempotency key, row-locked updates, overpayment prevention and voiding of unpaid invoices.
- **Consent:** grant, revoke and re-grant for TREATMENT, DATA_SHARING, AI_PROCESSING and RESEARCH. Consent is enforced server-side for clinical actions and for FHIR.
- **Audit:** append-only (enforced by a database trigger). It records logins, failed logins, denials, sensitive reads, every write, AI queries and refusals, and agent approvals. Each entry carries a request ID.
- **Analytics:** a FastAPI service reached through an authenticated backend proxy, shown in Recharts dashboards.
- **AI assistant:** operational Q&A grounded in records the user's role may see, with sources, feedback, cancellation, progressive rendering, guardrails and a deterministic fallback.
- **Knowledge base & RAG:** approved Markdown SOPs/policies with role front matter are chunked, injection-screened and embedded (`vector(256)`, HNSW). Retrieval is role-scoped **in SQL** plus a post-filter, uses a hybrid semantic + lexical relevance gate and falls back to full-text search. Policy questions are answered only from retrieved passages with `[n]` citations that deep-link to the source, or with a fixed "could not find this in the approved documents" answer. Restricted documents are invisible (404) to other roles.
- **Evaluation:** a 30-case golden set runs through the real pipeline and gates CI on task success, refusal accuracy, citation precision/recall, groundedness, latency and **zero restricted-document leaks** (`docs/ai-evaluation.md`).
- **MCP:** a stdio MCP server lets an MCP client act as a specific MediCore user, with the same RBAC and audit; the booking tool only proposes (`docs/mcp.md`).
- **Booking agent:** an explicit state machine that validates input, checks availability, proposes slots and waits for **human approval** before booking. It is idempotent and escalates when slots keep conflicting.
- **FHIR:** searchset bundles and reads for consenting patients, a CapabilityStatement, and an export transaction bundle (a mock adapter unless `FHIR_SERVER_URL` is set).
- **Notifications:** an email/SMS outbox. The provider is a **sandbox** that only logs. Delivery has bounded retries, a worker process and a "retry failed" recovery endpoint.

## 6. Database design
There are 26 tables, including Role, User, Patient, Doctor, Staff, Department, Appointment, WaitlistEntry, Encounter, Diagnosis, Medication, Prescription, LabOrder, LabResult, Invoice, InvoiceItem, Payment, Consent, AuditLog, Notification, AgentWorkflow, AiInteraction, KnowledgeDocument, KnowledgeChunk (pgvector), RefreshToken and RevokedToken. Keys are UUIDs, statuses are enums, and frequently queried fields are indexed. The ER diagram and the constraint list are in `docs/database-design.md`.

## 7. Authentication & authorization
- Passwords are hashed with bcrypt. Logins issue a JWT access token (`JWT_EXPIRES_IN`, default 8h, with a `jti`) plus an opaque **refresh token** (`REFRESH_TOKEN_TTL_DAYS`, default 7; stored only as a SHA-256 hash). Refresh tokens rotate on every use and reuse of an old one revokes the whole family. `POST /auth/logout` revokes the access token immediately; admins can revoke all sessions of a user. The user is reloaded on every request, so deactivation takes effect immediately. Tokens issued before this change keep working until they expire. The frontend refreshes once on `TOKEN_EXPIRED`, otherwise sends the user to `/login?expired=1`.
- A route-level permission matrix (`backend/src/config/permissions.ts`) works together with record-level checks (`modules/access.ts`):
  - Patients can only access themselves.
  - Doctors can only access patients they have an appointment or encounter with.
  - Receptionists, billing officers, lab technicians and administrators get demographics only. Clinical data is restricted to doctors, nurses and the patient.
- Denials return 403 and write a `DENIED` audit event. Hiding something in the frontend is not treated as security. See `docs/security.md`.

## 8. Environment variables
All variables are documented in `.env.example`; it contains placeholders only. Copy it to `.env` and set real values locally or in your secret manager. Never commit `.env` files.

| Variable | Used by | Notes |
|---|---|---|
| `DATABASE_URL` | backend, ai-service | PostgreSQL connection string. For Neon add `?sslmode=require`; use the **direct** (non `-pooler`) endpoint for `prisma migrate deploy` |
| `AI_DATABASE_URL` | ai-service (compose) | Optional read-only role for analytics; falls back to `DATABASE_URL` |
| `TEST_DATABASE_URL` | backend tests | **Local** database whose name contains `test`. Neon and other remote hosts are refused |
| `REFRESH_TOKEN_TTL_DAYS` | backend | Refresh-token lifetime (default 7) |
| `EMBEDDING_PROVIDER`, `EMBEDDING_BASE_URL`, `EMBEDDING_API_KEY`, `EMBEDDING_MODEL` | ai-service only | `mock` (default, offline) or `openai`/`openai-compatible` (256-dim). Changing it requires `npm run knowledge:ingest -- --reindex` |
| `LLM_DAILY_TOKEN_BUDGET`, `PROMPT_VERSION_OVERRIDE` | ai-service | Cost guard (0 = unlimited) and prompt rollback pin |
| `JWT_SECRET`, `JWT_EXPIRES_IN` | backend | In production the secret must be ≥32 characters and not a placeholder, or the server refuses to start |
| `CORS_ORIGINS` | backend | Comma-separated exact origins and/or patterns such as `https://*.vercel.app`; `*` is rejected in production |
| `TRUST_PROXY` | backend | Number of reverse-proxy hops (for correct client IPs in rate limiting) |
| `REDIS_URL` | backend | Optional cache |
| `AI_SERVICE_URL`, `AI_SERVICE_TOKEN` | backend ↔ ai-service | Shared internal token (`SERVICE_TOKEN` in the ai-service). Must be strong in production |
| `AI_ENABLED`, `AI_TIMEOUT_MS` | backend | `AI_ENABLED=false` turns off model calls. `AI_TIMEOUT_MS` (default 30000) must exceed `LLM_TOTAL_TIMEOUT_SECONDS` |
| `LLM_PROVIDER`, `LLM_MODEL`, `LLM_BASE_URL`, `LLM_API_KEY` | ai-service only | See [Live LLM setup](docs/llm-setup.md). The key is never sent to the frontend or logged |
| `LLM_TIMEOUT_SECONDS`, `LLM_TOTAL_TIMEOUT_SECONDS` | ai-service | Per-attempt and overall LLM deadlines (15 s / 25 s) |
| `SEED_ON_START` | compose `migrate` | Default `false`. The seed only runs against local databases |
| `NEXT_PUBLIC_API_URL` | frontend (build time) | Public API base URL, baked into the browser bundle. Never put secrets in `NEXT_PUBLIC_*` |

## 9. Database safety (Neon)
Your real MediCore data may live in Neon. Destructive tooling is guarded in code:
- **Seed:** `prisma/seed.ts` TRUNCATEs the demo tables. It refuses managed-cloud hosts such as `*.neon.tech` unconditionally. Any other non-local host needs `MEDICORE_ALLOW_DESTRUCTIVE_DB=I_UNDERSTAND_THIS_DELETES_DATA`.
- **Migration reset:** `npm run db:migrate:fallback -- --reset` (`DROP SCHEMA`) has the same guard.
- **Tests:** they use only `TEST_DATABASE_URL`, which must be a local database named `*test*`. `DATABASE_URL` is ignored by the test suite.
- **Compose:** the local PostgreSQL container is opt-in (`--profile local-db`). With the default profile no local database starts and **no migrations run automatically** against your external database.

Non-destructive commands like `prisma migrate deploy` (which applies pending migrations) still change the schema. Run them against Neon only deliberately, and after a Neon branch or backup.

## 10–15. Installation & local development
Prerequisites: Node 22, Python 3.11+ (3.12 recommended), a **local** PostgreSQL 16 for tests, and optionally Redis 7.
```bash
# Backend
cd backend
cp .env.example .env          # DATABASE_URL (your DB), JWT_SECRET, AI_SERVICE_TOKEN …
npm ci
npx prisma generate
npx prisma migrate deploy     # applies pending migrations to DATABASE_URL (non-destructive; be deliberate on Neon)
npm run db:seed               # LOCAL databases only — refuses Neon (also ingests knowledge/)
npm run knowledge:ingest      # non-destructive upsert of knowledge/*.md (safe for Neon after migrating)
npm run dev                   # http://localhost:4000  (Swagger: /api/docs)
npm run dev:worker            # optional notification worker

# AI / analytics service
cd ../ai-service
python -m venv .venv && . .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env          # DATABASE_URL, SERVICE_TOKEN (= AI_SERVICE_TOKEN), LLM_*
uvicorn app.main:app --port 8000

# Frontend
cd ../frontend
cp .env.example .env.local    # NEXT_PUBLIC_API_URL
npm ci && npm run dev         # http://localhost:3000
```
Production build of the frontend: `npm run build && node .next/standalone/server.js`. Copy `.next/static` and `public` next to it, as the Dockerfile does.

If Prisma's engine download is blocked on your network, `npm run db:migrate:fallback` applies the same SQL migrations with node-postgres.

## 16. Docker
```bash
cp .env.example .env
# A) External DB (e.g. Neon): set DATABASE_URL (+ secrets). No local DB, no automatic migrations:
docker compose up --build
#    apply migrations deliberately:   docker compose --profile migrate run --rm migrate
# B) Disposable local DB with synthetic seed data:
#    DATABASE_URL=postgresql://medicore:<POSTGRES_PASSWORD>@postgres:5432/medicore  and  SEED_ON_START=true
docker compose --profile local-db up --build
```
| Service | Notes |
|---|---|
| `frontend` | Next.js standalone, uid 1000, port 3000 |
| `backend` | Express API, uid 1000, port 4000, health check on `/ready` |
| `worker` | Notification worker; health check reads a heartbeat file |
| `ai-service` | uid 10001; no host port; reaches the LLM provider through the `app` network |
| `redis` | Cache on the internal network |
| `postgres` | `local-db` profile only; persistent volume; internal network; no host port |
| `migrate` | One-shot `prisma migrate deploy` (+ seed only if `SEED_ON_START=true` and the database is local) |

All services drop Linux capabilities, set `no-new-privileges`, have resource limits and health checks. Images take no secrets at build time. The frontend only receives the public `NEXT_PUBLIC_API_URL` build argument.

## 17. Testing
```bash
cd backend    && npm test        # 17 files / 134 tests (needs TEST_DATABASE_URL → local *_test DB with pgvector)
cd backend    && npm run eval    # golden-set evaluation (also part of npm test)
cd ai-service && pytest -q       # 62 tests (forced mock provider, fake HTTP transports)
cd frontend   && npm test        # 18 tests
cd frontend   && npm run e2e:build && npm run e2e   # 13 Playwright journeys (local disposable DB; PW_CHROME_PATH optional)
```
CI (`.github/workflows/ci.yml`) runs lint, type checks, all tests, migration application, production builds, a runtime dependency check, Playwright E2E, the AI evaluation through the real AI service, dependency audits, a Trivy image scan and a Docker build plus health-check smoke test; CodeQL runs separately. See `docs/ci-cd.md`. The latest local run is recorded in `docs/test-evidence.md`.

### Live LLM
The assistant works without any key (deterministic mock, clearly labelled "Mock (no LLM configured)"). To use a real model, set `LLM_PROVIDER`, `LLM_API_KEY` and optionally `LLM_MODEL` for the ai-service. Then verify with `python -m scripts.llm_smoke` or **Settings → Run live LLM check** (admin). Full guide: `docs/llm-setup.md`.

## 18. API documentation (regenerate with `cd backend && npm run docs:api`)
- Swagger UI: `http://localhost:4000/api/docs`. Raw spec: `/api/openapi.json` (copy in `docs/openapi.json`).
- Postman: `docs/postman/MediCore.postman_collection.json`. Running *Auth → login* stores the token.
- Reference with examples and error codes: `docs/api-documentation.md`.

## 19. Deployment
See `docs/deployment.md` (production checklist) and `docs/ci-cd.md` (manual GHCR image release) for the HTTPS reverse proxy, secret management, backups and restore validation, monitoring and audit retention.

## 20. Demo credentials (synthetic)
A scripted walkthrough with expected results and evidence links is in `docs/demo-checklist.md`; screenshots are in `docs/evidence/screenshots/`.

All accounts use the password **`Password123!`**

| Role | Email |
|---|---|
| Administrator | admin@medicore.test |
| Receptionist | reception@medicore.test |
| Doctor | dr.sharma@medicore.test (also dr.iyer, dr.khan, dr.nair, dr.bose, dr.gupta) |
| Nurse | nurse@medicore.test |
| Lab technician | lab@medicore.test |
| Billing officer | billing@medicore.test |
| Patient | patient@medicore.test (also patient2@medicore.test) |

## 21. Known limitations
See `docs/limitations.md` and the honest status of each assessment in `docs/assessment-matrix.md`. In short:
- Notifications go to a sandbox. They are logged, not delivered.
- FHIR is a local facade. External exchange only happens when `FHIR_SERVER_URL` is configured, and it has not been tested against a live server.
- RAG uses a deterministic lexical embedder by default; a real embedding provider is implemented but not verified (no key). The knowledge base holds 9 synthetic documents.
- The agent is a deterministic state machine, not LangGraph.
- Live LLM answers are implemented and tested against fake HTTP providers. **They have not been verified against a real provider, because that needs your API key.**
- The Docker images have not been built in my workspace (Docker Hub is blocked there). The CI `docker` job failed on its first GitHub run; the fix is on this branch and has not been observed passing yet.
- Incident simulations and a backup/restore drill were **executed** locally (`docs/incidents/drill-report.md`, `docs/backup-restore.md`); branch protection, staging and scheduled backups are owner tasks.

## Evaluation results

| Run | Cases passed | Restricted documents leaked | What it shows |
|---|---:|---:|---|
| Backend fallback | 30/30 | 0 | Rules and retrieval without any AI service |
| AI service, **mock** model | 30/30 | 0 | The full pipeline without a real model |
| AI service, **live** model | not run yet | – | Needs a provider key |

A live run (`EVAL_AI_SERVICE_URL=… EVAL_AI_SERVICE_TOKEN=… npm run eval` in `backend/`) writes its own `ai-service-live` report, so it cannot be mistaken for the mock one.

## What is simulated

| Area | Status | What it really does |
|---|---|---|
| Appointments, records, laboratory, billing, consent, audit | Real | PostgreSQL. All patients are fictional. |
| Notifications | **Simulated** | Logged, not delivered |
| FHIR | Local facade | FHIR-shaped responses. Not tested against an external server. |
| LLM | **Simulated** by default | Deterministic mock, labelled as such in the interface |
| Embeddings | **Simulated** by default | Word hashing. It matches words, not meaning. |
| Booking agent | Real workflow | A state machine that needs human approval |
