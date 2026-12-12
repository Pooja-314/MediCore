# API documentation

- **Base URL:** `http://localhost:4000/api/v1` (alias `/api`). Interactive docs at `/api/docs`; spec at `/api/openapi.json` (copy in `docs/openapi.json`). Postman collection: `docs/postman/MediCore.postman_collection.json`.
- **Auth:** `Authorization: Bearer <JWT>` from `POST /auth/login`.
- **Envelope:** `{ "success": true, "data": …, "meta"?: { page, pageSize, total, totalPages }, "requestId": "…" }`.
- **Errors:** `{ "success": false, "error": { "code", "message", "details"? }, "requestId" }`. Stack traces and internal details are never returned.

## Error codes
| HTTP | code | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR`, `BAD_REQUEST` | Invalid body/query/UUID; `details.fieldErrors` lists fields |
| 401 | `UNAUTHORIZED`, `INVALID_TOKEN`, `TOKEN_EXPIRED`, `INVALID_CREDENTIALS` | Authentication problems |
| 403 | `FORBIDDEN` | Role lacks permission or no relationship to the record (audited as DENIED) |
| 403 | `CONSENT_REQUIRED` | Patient lacks the required active consent |
| 404 | `NOT_FOUND` | Resource or route not found |
| 409 | `CONFLICT`, `APPOINTMENT_CONFLICT`, `PATIENT_DOUBLE_BOOKED`, `DUPLICATE_PRESCRIPTION`, `DUPLICATE_LAB_ORDER`, `WORKFLOW_STATE_CHANGED` | Uniqueness/overlap/concurrency |
| 422 | `INVALID_TRANSITION`, `OUTSIDE_WORKING_HOURS`, `DIAGNOSIS_REQUIRED`, `ENCOUNTER_CLOSED`, `RESULTS_REQUIRED`, `PATIENT_MISMATCH`, `UNIT_MISMATCH`, `OVERPAYMENT`, `INVOICE_NOT_PAYABLE`, `INVOICE_HAS_PAYMENTS`, `SLOT_NOT_PROPOSED`, `INVALID_STATE` | Business rule violations |
| 429 | `RATE_LIMITED` | Global (300/min), login (20/15 min), AI chat (30/min/user) |
| 502/503 | `FHIR_EXPORT_FAILED`, `ANALYTICS_UNAVAILABLE` | Downstream dependency failures |

## Endpoints by module
| Module | Endpoints | Roles (server-enforced) |
|---|---|---|
| Auth | `POST /auth/login`, `POST /auth/register` (patient self-signup), `GET /auth/me` | public / any |
| Dashboard | `GET /dashboard` | all (role-scoped) |
| Patients | `GET /patients?search=&gender=&bloodGroup=&page=`, `POST /patients`, `GET/PUT/DELETE /patients/:id` | read: all (scoped); create: RECEPTIONIST, ADMIN; update: + PATIENT(own); delete (archive): ADMIN |
| Doctors | `GET /doctors`, `POST /doctors`, `GET /doctors/:id`, `GET /doctors/:id/availability?date=YYYY-MM-DD` | read: all; create: ADMIN |
| Departments / Staff | `GET/POST /departments`, `PUT /departments/:id`; `GET/POST /staff`, `PATCH /staff/:id/status` | manage: ADMIN |
| Appointments | `GET /appointments?status=&from=&to=&upcoming=`, `POST /appointments` (Idempotency-Key), `GET/PUT /appointments/:id`, `PATCH /appointments/:id/cancel`, `PATCH /appointments/:id/status` | PATIENT(own), RECEPTIONIST, DOCTOR(own), NURSE, ADMIN |
| Waiting list | `GET/POST /waitlist`, `PATCH /waitlist/:id` | RECEPTIONIST, ADMIN |
| Encounters | `GET /encounters`, `POST /encounters`, `GET /encounters/:id`, `PATCH /encounters/:id/status`, `PATCH /encounters/:id/vitals`, `POST /encounters/:id/diagnoses` | read: DOCTOR(own), NURSE, PATIENT(own); write: DOCTOR; vitals: + NURSE |
| Prescriptions | `GET /prescriptions`, `POST /prescriptions`, `PATCH /prescriptions/:id/status`, `GET /medications` | write: DOCTOR |
| Laboratory | `GET /lab-orders`, `GET /lab-orders/catalog`, `POST /lab-orders`, `PATCH /lab-orders/:id/status`, `POST /lab-results` | order: DOCTOR; process/results: LAB_TECHNICIAN |
| Billing | `GET /invoices?status=&outstanding=`, `GET /invoices/:id`, `POST /invoices`, `PATCH /invoices/:id/void`, `POST /payments` (Idempotency-Key **required**) | BILLING_OFFICER; read: + ADMIN, PATIENT(own) |
| Consent | `GET /consents`, `POST /consents`, `PATCH /consents/:id` | PATIENT(own), RECEPTIONIST, ADMIN (read: + DOCTOR, NURSE) |
| Audit | `GET /audit-logs?action=&entityType=&outcome=&userId=&patientId=` | ADMIN |
| Notifications | `GET /notifications`, `POST /notifications/retry-failed` | ADMIN, RECEPTIONIST (read) |
| FHIR | `GET /fhir/metadata`, `GET /fhir/Patient[/:id]`, `GET /fhir/Appointment?patient=`, `GET /fhir/Encounter`, `GET /fhir/Observation`, `POST /fhir/export/Patient/:id` | DOCTOR, NURSE, ADMIN (clinical resources: clinicians); DATA_SHARING consent required |
| Analytics | `GET /analytics/{overview,appointments,wait-times,lab-turnaround,population}?days=` | staff roles (proxied to FastAPI) |
| AI | `GET /ai/status`, `GET /ai/tools`, `POST /ai/chat`, `GET /ai/conversations/:id`, `POST /ai/interactions/:id/feedback` | all (role-aware retrieval) |
| Agent | `GET/POST /agent/appointment-workflows`, `GET /agent/appointment-workflows/:id`, `POST …/:id/confirm`, `POST …/:id/cancel` | PATIENT(own), RECEPTIONIST, ADMIN |

## Examples
### Book an appointment
```http
POST /api/v1/appointments
Authorization: Bearer …
Idempotency-Key: 6f0f8a3e-…
{ "patientId": "…", "doctorId": "…", "startTime": "2027-01-05T03:30:00.000Z", "reason": "Follow-up" }
```
`201` returns the appointment with patient, doctor and department. Repeating the same key returns `200` with the same appointment and `Idempotent-Replayed: true`. An overlapping slot returns:
```json
{ "success": false, "error": { "code": "APPOINTMENT_CONFLICT", "message": "The doctor already has an appointment in this time slot" }, "requestId": "…" }
```

### Enter lab results
```http
POST /api/v1/lab-results
{ "labOrderId": "…", "patientId": "…", "complete": true,
  "results": [{ "analyte": "Hemoglobin", "value": "13.2", "unit": "g/dL" }] }
```
Possible errors: `422 PATIENT_MISMATCH` (wrong patient), `422 UNIT_MISMATCH`, `422 INVALID_TRANSITION` (order not collected).

### Record a payment
```http
POST /api/v1/payments
Idempotency-Key: pay-7c1…
{ "invoiceId": "…", "amount": 500, "method": "UPI" }
```

### AI chat
```http
POST /api/v1/ai/chat
{ "message": "What is the laboratory backlog?" }
```
```json
{ "data": { "id": "…", "conversationId": "…", "answer": "The lab backlog has 6 open orders …", "intent": "LAB_BACKLOG",
  "sources": [{ "type": "lab_orders", "description": "Open lab orders (ORDERED, SAMPLE_COLLECTED, IN_PROGRESS)", "count": 6, "link": "/laboratory" }],
  "provider": "mock", "promptVersion": "ops-assistant/v1.2", "degraded": false, "status": "ok", "latencyMs": 28, "correlationId": "…" } }
```

### AI status and live check
`GET /api/v1/ai/status` (any role) → `{ enabled, service, mode: "live"|"mock"|"template"|"disabled", llm: { requested_provider, active_provider, model, live, configured, problem } }`.
`GET /api/v1/ai/status?check=true` (**ADMIN only**, audited as `AI_PROVIDER_CHECK`) adds `check: { ok, provider, model, latency_ms, error_kind? }` from a minimal live round-trip. It sends no patient data. Keys are never returned.

Every `/ai/chat` answer also includes `mode` (`live`, `mock`, `fallback`, `template`, `guardrail`, `policy` or `workflow`), `live` (boolean) and, for degraded answers, `fallbackReason`.

### Booking agent
1. `POST /agent/appointment-workflows` with `{ patientId, departmentId | doctorId, preferredDate, reason, idempotencyKey }` returns `state: AWAITING_CONFIRMATION` and `proposedSlots[]`. Nothing has been booked at this point.
2. `POST /agent/appointment-workflows/:id/confirm` with `{ "approve": true, "slotStart": "<proposed start>", "doctorId": "<proposed doctor>" }` returns `state: COMPLETED` and the `appointmentId`.

### FHIR
`GET /api/v1/fhir/Patient` returns `application/fhir+json` containing a `Bundle` of type `searchset` with `Patient` resources (identifier system `urn:medicore:synthetic/mrn`).

## Intentionally mocked / partial endpoints
- `POST /fhir/export/Patient/:id` uses `mode: "mock"` unless `FHIR_SERVER_URL` is set. It has not been tested against a live FHIR server.
- Notification delivery uses the `sandbox` provider, which logs instead of sending email or SMS.
- When no `LLM_API_KEY` is configured, `/ai/chat` answers come from the deterministic mock provider (`provider: "mock"`). When the ai-service is unreachable they come from the backend template (`provider: "local-template"`, `degraded: true`).
