# Architecture

## Services and ownership
| Service | Responsibility | Owns (writes) | Reads |
|---|---|---|---|
| **frontend** (Next.js) | UI only; no business rules are trusted here | — | backend API |
| **backend** (Express, `/api/v1`) | Primary business API: auth, RBAC, record-level authorization, consent, workflows, audit, AI orchestration, agent workflow, FHIR facade | **All** business entities in PostgreSQL | PostgreSQL, Redis, ai-service |
| **worker** (same image as backend) | Notification outbox delivery with bounded retries | `Notification.status/attempts` | PostgreSQL |
| **ai-service** (FastAPI) | Operational analytics; LLM provider boundary (prompts, retries, fallback) | nothing (read-only DB transaction) | PostgreSQL (read-only) |
| **PostgreSQL** | System of record | — | — |
| **Redis** | 30 s cache of dashboard aggregates (optional; failures → no cache) | — | — |

The ai-service does not duplicate authoritative data. Analytics read the backend's tables in read-only transactions with a statement timeout. AI answers only use context that the backend has already authorized and minimised.

## Request flow (example: book appointment)
1. The UI requests `GET /doctors/:id/availability?date=` and receives free slots, computed in the doctor's IANA time zone.
2. The UI sends `POST /appointments` with an `Idempotency-Key`. The server then:
   1. Validates the body with Zod.
   2. Checks the RBAC permission `appointment:manage`, and if the caller is a patient, that the booking is for themselves.
   3. Checks working hours in the doctor's time zone.
3. Inside one transaction the server:
   1. Takes `pg_advisory_xact_lock(hashtext(doctorId))` to serialize bookings per doctor.
   2. Checks for overlaps with the doctor's and the patient's existing appointments.
   3. Inserts the appointment. The `EXCLUDE USING gist (doctorId =, tstzrange &&)` constraint is the last line of defence.
   4. Writes an audit row.
   5. Inserts an outbox notification with a unique key.
4. The worker delivers the notification through the sandbox provider, with up to 3 attempts. Rows that still fail become `FAILED`, and an admin can re-queue them with `/notifications/retry-failed`.

## AI flow
`UI → POST /ai/chat → guardrails → intent → allow-listed read-only tools (role-scoped) → redaction → ai-service /ai/generate (provider or mock, timeout + retries) → output sanitisation → response with sources → AiInteraction + AuditLog`

If the ai-service is down or `AI_ENABLED=false`, the backend renders a deterministic answer from the same authorized data (`degraded: true`). See `ai-workflow.md`.

**RAG flow (policy/procedure questions):**
```
question → guardrails → intent KNOWLEDGE → embed query (ai-service /knowledge/embed; local twin if down)
  → pgvector search filtered in SQL by tenant + ACTIVE + role ∈ accessRoles + not injection-flagged + embedding version
  → post-filter (defence in depth) → hybrid gate (cosine ≥ 0.2 and topical-term overlap) → top-k passages
  → none: fixed "not found" answer (no model call)
  → else: ai-service /ai/generate (kb-answer/v1.0) → citation validation → answer + [n] citations → audit
```
**Ingestion:** `knowledge/*.md` → `npm run knowledge:ingest` (upsert by slug, versioned, idempotent) → ai-service `/knowledge/prepare` (normalise, screen, chunk, embed) → `KnowledgeChunk` rows (vector(256) + HNSW). The offline batch equivalent is `ai-service/scripts/batch_ingest.py` (checkpoint/resume, JSONL, manifest).

**MCP:** MCP client ⇄ stdio ⇄ `backend/src/mcp/server.ts` ⇄ REST API with the user's JWT, so it gets the same RBAC, scoping and audit as the web app.

## Concurrency & consistency decisions
| Concern | Decision |
|---|---|
| Double booking | Per-doctor advisory lock, in-transaction check, and a DB exclusion constraint (`appointments_no_overlap`) |
| Duplicate bookings/payments from retries | `Idempotency-Key`, unique columns (`Appointment.idempotencyKey`, `Payment.idempotencyKey`, `AgentWorkflow.idempotencyKey`, `Notification.idempotencyKey`) and replay of the original result |
| Concurrent payments | `SELECT … FOR UPDATE` on the invoice row, overpayment check and a DB CHECK `amountPaid <= total` |
| Agent double-confirmation | Optimistic state transition (`updateMany where state = expected`) |
| Related writes (e.g. invoice + items + audit) | Single Prisma interactive transaction; an audit failure inside a transaction aborts it |
| Notification workers in parallel | `FOR UPDATE SKIP LOCKED` batch claim |

## Cross-cutting
- **Response format:** `{ success, data, meta?, requestId }` and `{ success:false, error:{code,message,details?}, requestId }`. The `x-request-id` header is propagated to the ai-service.
- **Pagination:** `page` and `pageSize` (max 100), with `meta.total`/`totalPages`.
- **Versioning:** `/api/v1`, plus an `/api` alias for the documented assessment paths.
- **Health:** every service exposes `/health` (liveness) and `/ready` (DB check).
- **Logs:** structured logs (pino / JSON) with the authorization header redacted.
- **Shutdown:** graceful on SIGTERM. The server closes and Prisma disconnects.
- **Metrics:** `ai-service /ai/metrics` (latency, tokens, fallbacks). Backend metrics are limited to logs (see limitations).

## Trade-offs
- **Prisma "client" engine + pg adapter** avoids a native query-engine binary at runtime, which suits slim containers and restricted networks. Migrations are standard Prisma SQL migrations.
- **Deterministic state machine instead of LangGraph.** It is easier to test, has no extra runtime and gives explicit states and transitions. The cost is that there is no LLM planning: the agent's tools are fixed per state.
- **In-process interval job plus a separate worker** instead of BullMQ. This is simpler, the DB outbox is durable, and Redis is not required for correctness.
- **Keyword intent classifier instead of LLM function calling.** It is deterministic and cheap, and it keeps the model away from tool selection. The cost is less flexible language understanding.
