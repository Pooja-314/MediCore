# Incident runbook & simulation plan (Assessment 15)

> Playbooks plus **executed simulations**: eight drills (D1–D8) run automatically in `backend/tests/incident-drills.test.ts` and write measured evidence to [`docs/incidents/drill-report.md`](incidents/drill-report.md). They are simulations on a disposable database, not production incidents.

| Scenario | Detect | Contain | Recover / verify | Evidence |
|---|---|---|---|---|
| Unauthorized record access | `GET /audit-logs?outcome=DENIED` spikes; `PATIENT_ACCESS_DENIED`, `ACCESS_DENIED` events | Deactivate the account (`PATCH /staff/:id/status`), which takes effect on the next request; rotate `JWT_SECRET` if tokens leaked | Review `PATIENT_VIEWED` events by `userId`; confirm the authorization tests pass | AuditLog rows (user, IP, requestId) |
| Appointment conflict reported | Patient or staff report; query overlapping active appointments (should be impossible: `appointments_no_overlap`) | Check `pg_constraint` exists; check that the conflicting rows' status set matches the constraint predicate | Cancel one appointment (offers the slot to the waitlist); add a regression test | Constraint definition, audit `APPOINTMENT_*` events |
| Delayed notifications | `Notification` rows `PENDING` with an old `createdAt`, or many `FAILED` | Check that the worker is running; check provider errors in `lastError` | `POST /notifications/retry-failed`; deliveries are idempotent through unique keys | Notification table, worker logs |
| Database outage | `/ready` → 503 on the backend and the ai-service; analytics 503 `ANALYTICS_UNAVAILABLE` | Fail over or restart the managed DB; the API returns safe 500/503 errors and never stack traces | Restore from backup if needed (see `deployment.md`); `/ready` returns `up` | Health checks, logs with requestId |
| Incorrect lab result association | Clinician report; `LAB_RESULT_PATIENT_MISMATCH` audit events show blocked attempts | Results can only be entered against an order whose patient matches the submitted `patientId` | Cancel or correct through a new order; investigate with `LAB_RESULTS_ENTERED` events | AuditLog, LabResult `resultedById` |
| AI misbehaviour (wrong answer or attempted injection) | 👎 feedback (`AiInteraction.feedback = -1`), `AI_REQUEST_REFUSED` audit events, `/ai/metrics` fallbacks | Set `AI_ENABLED=false` (template answers) or `LLM_PROVIDER=mock` | Add the prompt to the evaluation set, fix the guard or prompt (version bump), and redeploy | AiInteraction (intent, promptVersion, provider, correlationId) |

## Report template
Summary · timeline (UTC) · impact (records/users) · detection source · root cause · containment · recovery · evidence (request IDs, audit queries) · follow-up actions with owners.

## Contacts (fill in before go-live)
Engineering on-call · Security lead · Clinical operations lead · Privacy/DPO.
