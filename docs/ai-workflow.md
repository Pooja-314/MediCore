# AI assistant & agentic workflow

## 1. Operations assistant (`POST /api/v1/ai/chat`)
```
User ─► Frontend (ChatPanel: progressive render, cancel via AbortController, feedback 👍/👎 + correction note)
     ─► Backend /ai/chat  [JWT, RBAC ai:use, rate limit 30/min/user]
          1. guard.checkMessage()   → refuse clinical actions / injection / exfiltration (status "refused", audited DENIED)
          2. intents.classify()     → APPOINTMENTS_TODAY | PENDING_APPOINTMENTS | PATIENT_COUNT | LAB_BACKLOG |
                                       DAILY_SUMMARY | UTILIZATION | REVENUE | BOOK_APPOINTMENT | HELP
          3. PLAN[intent]           → ≤3 allow-listed READ-ONLY tools; tools not permitted for the role are skipped
          4. tools.runTool()        → role-scoped Prisma queries → { data, sources[] }
          5. guard.redact()         → strip email / phone / MRN / UUID from text sent onward
          6. callAiService()        → FastAPI /ai/generate (timeout AI_TIMEOUT_MS, 2 attempts, exponential backoff)
                                       on failure / AI_ENABLED=false → renderFallback() (deterministic, degraded=true)
          7. sanitizeOutput()       → strip HTML, cap length
          8. persist AiInteraction (intent, prompt version, provider, latency, sources, correlationId; NOT the question text)
             + AuditLog AI_QUERY
     ◄─ { answer, sources[], intent, provider, promptVersion, degraded, status, latencyMs, correlationId }
```
FastAPI `/ai/generate`:
- Validates the request with Pydantic. Allowed `intent` values are an enum, and `prompt_version` must match a known version.
- Filters the context to an allow-list.
- Renders the versioned prompt (`ops-assistant/v1.2`).
- Calls the provider under an overall deadline (`LLM_TOTAL_TIMEOUT_SECONDS`). `OpenAICompatibleProvider` and `AnthropicProvider` apply a per-attempt timeout and retry once on 429, 5xx, timeout or network errors; they stop on other 4xx responses. A semaphore limits concurrency. If no live provider is configured, `MockProvider` answers.
- Falls back to the mock on any provider error (`fallback_used`).
- Returns the answer with `evidence` (the context keys used) and a disclaimer.
- Records metrics (latency, tokens, fallbacks) at `/ai/metrics`.

### Live provider modes
See `llm-setup.md`. Each answer carries `mode`:
- `live`: an external LLM answered.
- `mock`: no LLM is configured.
- `fallback`: the LLM failed and a template answered.
- `template`: the AI service was unreachable or disabled.

The UI badge, `AiInteraction.status` and the audit metadata all record this value, so a mock answer is never presented as live.

### Configuration
| Variable | Effect |
|---|---|
| `LLM_PROVIDER=mock` (default) | deterministic offline answers, used for tests and CI |
| `LLM_PROVIDER=openai\|groq\|openrouter\|gemini\|anthropic\|ollama\|openai-compatible` + `LLM_API_KEY` (+ optional `LLM_MODEL`, `LLM_BASE_URL`) | live provider; misconfiguration falls back to `mock` and is reported in `/ready` and Settings |
| `AI_ENABLED=false` (backend) | no model calls; template answers only; the rest of the app is unaffected |

### Safety rules
The assistant cannot diagnose, prescribe, recommend treatment, modify records, run SQL or fetch URLs. It only sees data that the user's role may see. The UI states this and shows sources for every grounded answer.

### Evaluation
`backend/tests/ai-agent-fhir.test.ts` contains deterministic evaluation sets:
- 7 refusal prompts (clinical, injection, secret, SQL, URL, record deletion) and 3 allowed prompts.
- Intent classification for all 7 example questions.
- Redaction of identifiers.
- Role-aware retrieval: a receptionist is refused revenue data and a billing officer gets it; a patient sees only their own pending appointments.
- Rejection of tools that are not on the allow-list and of out-of-range tool arguments.
- The fallback path when the AI service is unreachable.

`ai-service/tests/test_ai.py` and `test_llm_provider.py` cover grounding, context filtering, input validation, retries and fallback. No test calls a live model.

## 1b. Knowledge answers (RAG)
- **Trigger:** intent `KNOWLEDGE` (policy, procedure, refund, escalation, consent types…). These questions are never answered from model memory.
- **Retrieval:** role-scoped hybrid search over `KnowledgeChunk` (see `architecture.md`). It returns up to 4 passages with document, section and score.
- **Generation:** prompt `kb-answer/v1.0` gets the numbered passages as data and must cite them as `[n]`. The ai-service drops citations to unknown passages and reports `citations` and `grounded`. The mock provider (and the backend when the AI service is down) answers **extractively**: it picks the sentences that best match the question, from the best-matching document(s), each with its citation.
- **No evidence:** the fixed sentence *"I could not find this in the approved MediCore documents."* is returned, labelled "No approved source", with no model call. Questions about restricted documents get the same answer, so the documents' existence is not leaked.
- **Response fields:** `citations[] {ref,title,slug,chunkIndex,score}`, `grounded`, `sources[]` (link `/knowledge?doc=<slug>`), `promptVersion: kb-answer/v1.0`.
- **Operations:**
  - `npm run knowledge:ingest` upserts the documents.
  - `-- --reindex` re-embeds after an embedding change.
  - `DELETE /knowledge/documents/:id` archives a document.
  - `LLM_DAILY_TOKEN_BUDGET` is the cost guard.
  - `PROMPT_VERSION_OVERRIDE` pins a prompt version for rollback.
- **Evaluation:** `docs/ai-evaluation.md` (golden set, thresholds, CI gate).

## 2. Booking agent (bounded, human-in-the-loop)
The agent is a deterministic state machine persisted in `AgentWorkflow`. It is a **LangGraph-equivalent rather than LangGraph**, chosen for testability and zero extra runtime.

```
RECEIVED ─validate─► VALIDATED ─find slots (≤7 days × ≤5 doctors, ≤5 slots)─► SLOTS_PROPOSED ─► AWAITING_CONFIRMATION
   │ invalid input / patient mismatch                     │ no slots                              │ user cancels
   ▼                                                      ▼                                        ▼
 FAILED                                               ESCALATED                                CANCELLED
AWAITING_CONFIRMATION ─(human: approve:true + a PROPOSED slot)─► BOOKING ─bookAppointment()─► COMPLETED
                                                                   │ conflict (attempt < 3) → re-propose → AWAITING_CONFIRMATION
                                                                   │ conflict (attempt ≥ 3) → ESCALATED;  other error → FAILED
```
- **Typed state and checkpointing:** the state, input, proposed and selected slots, attempts, approver, approval time and full `history[]` are persisted after every transition, so work can resume after a restart.
- **Tools:** the agent uses `availableSlots()` (read) and `bookAppointment()` (write). The write runs only in `BOOKING`, after approval. Arguments are Zod-validated, and the confirm step accepts only a slot that the workflow itself proposed.
- **Per-step permissions:**
  - Patients may only start workflows for themselves; a mismatch moves the workflow to FAILED and writes a DENIED audit event.
  - Only the owner, a receptionist or an admin can confirm.
  - Lab technicians and billing officers cannot use the agent.
- **Idempotency:**
  - Starting with the same `idempotencyKey` replays the existing workflow.
  - Confirming an already completed workflow returns it unchanged.
  - The booking uses `idempotencyKey = wf:<id>:<slot>`, so a retry cannot create a second appointment.
  - Optimistic state transitions prevent a double confirmation.
- **Audit:** `AGENT_WORKFLOW_STARTED`, `AGENT_ACTION_APPROVED` (with the proposed slot and the approver), `AGENT_WORKFLOW_COMPLETED`, `AGENT_WORKFLOW_FAILED` and `AGENT_WORKFLOW_CANCELLED`.
- **Compensating action:** a booked appointment can be cancelled through the normal cancel endpoint, which frees the slot and offers it to the waiting list.

## 3. Tool registry (`GET /api/v1/ai/tools`, `POST /api/v1/ai/tools/:name/invoke`, MCP: `docs/mcp.md`)
| Tool | Mode | Roles |
|---|---|---|
| `get_operational_stats` | read | all |
| `list_pending_appointments` | read | PATIENT, RECEPTIONIST, DOCTOR, NURSE, ADMIN |
| `get_lab_backlog` | read | DOCTOR, NURSE, LAB_TECHNICIAN, ADMIN |
| `get_utilization` | read | RECEPTIONIST, DOCTOR, NURSE, ADMIN |
| `get_revenue_summary` | read | BILLING_OFFICER, ADMIN |
| booking (`bookAppointment`) | **write**: agent only, needs approval | PATIENT(own), RECEPTIONIST, ADMIN |

An MCP server is **not** implemented. The registry exposes names, descriptions, modes, roles and argument schemas, so it could be wrapped by an MCP adapter.

## 4. Changing prompts and tools
Prompts, tool definitions, intents and evaluation sets are code and are reviewed like code (see `change-review.md`):
1. Bump the prompt version (`ops-assistant/vX.Y`) in both `ai-service/app/services/prompts.py` and `backend/src/modules/ai/ai.service.ts`.
2. Update the evaluation tests.
3. CI must pass with the mock provider.
