# Security & privacy

> MediCore is a learning MVP that uses synthetic data. These controls are engineering safeguards, **not** a compliance certification.

## Controls implemented
| Area | Implementation | Evidence (tests) |
|---|---|---|
| Password storage | bcrypt (cost 10); constant-ish time on unknown users | `auth.test.ts` |
| Sessions | JWT with expiry; user reloaded per request (deactivation is immediate); `TOKEN_EXPIRED` vs `INVALID_TOKEN`; the frontend forces re-login on 401 | `auth.test.ts` |
| Least-privilege RBAC | Permission matrix `config/permissions.ts` checked by `authorize()` middleware | `authorization.test.ts` |
| Record-level authorization / IDOR | `modules/access.ts`: patient → own record only; doctor → patients with an appointment or encounter relationship; non-clinical roles → demographics only. Every detail route loads the record and checks the relationship | `authorization.test.ts`, `clinical.test.ts` |
| Consent-aware access | TREATMENT consent required for encounters, prescriptions and lab orders; DATA_SHARING for FHIR read/export; revocation is immediate | `clinical.test.ts`, `ai-agent-fhir.test.ts` |
| Audit logging | Append-only `AuditLog` (DB trigger blocks UPDATE/DELETE): logins, failed logins, every write, sensitive reads (patient/encounter views, FHIR), all denials, AI queries/refusals, agent approvals. Each entry holds user, role, IP, user-agent and request ID. Only identifiers are stored, never payloads | multiple tests |
| Input validation | Zod on every body/query/param (UUIDs, enums, ranges, ICD-10 shape, dosage format, units, vitals ranges); JSON body limit 200 kB | all suites |
| Safe errors | Central error handler maps errors to codes; no stack traces; Prisma errors translated | `auth.test.ts` (malformed JSON) |
| Rate limiting | Global 300/min, login/register 20/15 min, AI 30/min per user | config |
| CORS / headers | Allow-list `CORS_ORIGINS`; helmet; frontend sends X-Frame-Options DENY, nosniff, Referrer-Policy | config |
| Secrets | Environment only; `.env.example` placeholders; env validated at boot (fails fast, never prints values); logs redact `authorization`/password | — |
| Service-to-service | ai-service requires `x-service-token` (constant-time compare); not published to the host in Compose | `test_analytics.py` |
| Concurrency safety | Advisory lock + exclusion constraint (appointments), row locks (payments), idempotency keys | `appointments.test.ts`, `laboratory-billing.test.ts` |
| Containers | Non-root users, health checks, resource limits, DB not exposed | `docker-compose.yml` |

## AI threat model (summary)
| Threat | Mitigation |
|---|---|
| Prompt injection / jailbreak ("ignore previous instructions", "act as admin") | Deterministic guard rejects before any retrieval or model call; the system prompt treats question/context as data |
| Data exfiltration (secrets, raw SQL, arbitrary URLs) | Guard patterns; the model has **no** tools and no network/SQL access; the backend runs only allow-listed read-only tools |
| Cross-role / cross-patient data leakage | Tools reuse the same scoping as the REST API (`apptScope`, role lists per tool); the ai-service drops non-allow-listed context keys |
| Sensitive data in prompts | Only aggregates and minimised fields (no patient names, initials or identifiers); identifiers in questions (email, phone, MRN, UUID) redacted; the raw question is not persisted |
| Insecure output rendering | HTML stripped and length capped on the server; the React UI renders text (no `dangerouslySetInnerHTML`) |
| Consequential actions | AI cannot write. Booking runs only through the agent workflow after an explicit `approve: true` from a human; the approver is recorded in the audit log |
| Provider outage / abuse | Timeouts, bounded retries, mock/template fallback, per-user rate limit |
| Indirect injection via retrieved documents | No document retrieval exists yet (no RAG); context is structured JSON from the DB |

## Configuration & operational safeguards (added)
| Area | Control | Evidence |
|---|---|---|
| Production config | Backend refuses to start with a weak or placeholder `JWT_SECRET`/`AI_SERVICE_TOKEN` or `CORS_ORIGINS=*`; the ai-service refuses the default `SERVICE_TOKEN`. Validation errors list field names only (the ai-service uses `hide_input_in_errors`) | `security-config.test.ts`, `test_llm_live.py` |
| CORS | Allow-list of exact origins plus `https://*.domain` patterns; scheme must match; disallowed origins get no CORS headers (never a 500); preflight allows `Idempotency-Key` | `security-config.test.ts` |
| Database safety | Seed and schema reset refuse Neon and other managed hosts unconditionally; tests accept only local `*test*` databases; compose has no automatic migrations against external DBs | `db-safety.test.ts` |
| LLM secrets | Key lives only in the ai-service environment, is never logged or returned; provider errors are reduced to coarse categories; httpx request logging is suppressed | `test_llm_live.py` |
| Logging | pino redacts `authorization`, `cookie`, `x-service-token`, `set-cookie`, passwords, tokens and API keys (checked against a running production build) | manual check |
| Errors | 413 for oversized bodies and JSON 404s; no stack traces | `security-config.test.ts` |
| Containers | Numeric non-root users (1000/10001), `cap_drop: ALL`, `no-new-privileges`, Postgres and Redis on an internal network without host ports, no secrets in images (`.dockerignore` excludes `.env*`) | hadolint, CI smoke asserts non-root |

## Session security (added)
| Control | Implementation | Verified by |
|---|---|---|
| Revocable access tokens | Each access token has a `jti`. `authenticate` checks the `RevokedToken` deny-list. Algorithm pinned to HS256 (`alg: none` and foreign secrets rejected). Tokens issued before this change (no `jti`) stay valid until they expire, so no session is silently invalidated | `tests/sessions.test.ts` |
| Rotating refresh tokens | 48 random bytes, stored only as SHA-256. Rotated on every use with an atomic claim. **Reuse revokes the whole family** (`REFRESH_TOKEN_REUSE_DETECTED`) | sessions tests, drill D2 |
| Logout / containment | `POST /auth/logout` revokes the access token and its family. `POST /auth/users/:id/revoke-sessions` (admin) works together with deactivation | drill D1, E2E sign-out journey |
| Unmigrated database tolerance | Missing session or knowledge tables degrade gracefully: login works without a refresh token, and retrieval returns no passages | code paths `isMissingTable` |

## Retrieval (RAG) security
- Every chunk carries the document's `accessRoles`. Retrieval filters by tenant, `ACTIVE`, not deleted and role **in SQL**, then again in a post-filter.
- Restricted documents return 404 rather than 403, so their existence is not disclosed.
- Ingestion screens for prompt-injection phrases. Flagged chunks are excluded from retrieval (drill D7).
- Passages are presented to the model as data. The `kb-answer` prompt requires `[n]` citations, and citations to passages that were not supplied are removed (`validate_citations`).
- Without evidence the answer is a fixed sentence and no model is called.
- The evaluation gate requires **0** restricted-document leaks.

## Supply chain (added)
- CI checks: npm audit (blocks on critical, JSON report kept), pip-audit (blocks on any), Trivy on the three images (blocks on fixable CRITICAL), CodeQL (JS/TS + Python) and Dependabot (npm, pip, Docker, Actions).
- Accepted high-severity advisories and their mitigations are listed in `limitations.md`.

## Known gaps
No MFA. Tokens are kept in `localStorage`, so XSS would expose them; httpOnly cookies plus CSRF protection are recommended for production. No field-level encryption, no automated audit-retention or deny-list purge job, and major-version upgrades (zod 4, Prisma 7, Next 16) are still pending.
