/** OpenAPI 3.0 description of the MediCore REST API (synthetic data only). */
type Op = { method: string; path: string; tag: string; summary: string; roles?: string; body?: Record<string, unknown>; params?: string[]; query?: string[]; public?: boolean; errors?: number[] };

const ops: Op[] = [
  { method: "post", path: "/auth/login", tag: "Auth", summary: "Log in and receive a JWT", public: true, body: { email: "admin@medicore.test", password: "Password123!" }, errors: [400, 401, 429] },
  { method: "post", path: "/auth/register", tag: "Auth", summary: "Self-register a PATIENT account", public: true, body: { email: "new.patient@example.test", password: "Password123!", firstName: "Asha", lastName: "Verma", dateOfBirth: "1990-04-12", gender: "FEMALE" }, errors: [400, 409] },
  { method: "get", path: "/auth/me", tag: "Auth", summary: "Current user, role and permissions" },
  { method: "get", path: "/dashboard", tag: "Dashboard", summary: "Role-aware operational statistics" },
  { method: "get", path: "/patients", tag: "Patients", summary: "List patients (scoped by role; doctors see assigned patients only)", query: ["page", "pageSize", "search", "gender", "bloodGroup"] },
  { method: "post", path: "/patients", tag: "Patients", summary: "Register a patient", roles: "RECEPTIONIST, ADMIN", body: { firstName: "Ravi", lastName: "Kumar", dateOfBirth: "1985-02-01", gender: "MALE", phone: "+91 98000 00000" }, errors: [400, 403] },
  { method: "get", path: "/patients/{id}", tag: "Patients", summary: "Patient profile with role-filtered history (audited)", params: ["id"], errors: [403, 404] },
  { method: "put", path: "/patients/{id}", tag: "Patients", summary: "Update patient demographics", params: ["id"], roles: "RECEPTIONIST, ADMIN, PATIENT(own)" },
  { method: "delete", path: "/patients/{id}", tag: "Patients", summary: "Archive (soft-delete) a patient", params: ["id"], roles: "ADMIN" },
  { method: "get", path: "/doctors", tag: "Doctors", summary: "List doctors", query: ["departmentId", "search"] },
  { method: "post", path: "/doctors", tag: "Doctors", summary: "Create a doctor account", roles: "ADMIN" },
  { method: "get", path: "/doctors/{id}", tag: "Doctors", summary: "Doctor details", params: ["id"] },
  { method: "get", path: "/doctors/{id}/availability", tag: "Doctors", summary: "Free slots on a local date (doctor time zone)", params: ["id"], query: ["date"] },
  { method: "get", path: "/departments", tag: "Departments", summary: "List departments" },
  { method: "post", path: "/departments", tag: "Departments", summary: "Create department", roles: "ADMIN" },
  { method: "get", path: "/staff", tag: "Staff", summary: "List staff accounts", roles: "ADMIN" },
  { method: "post", path: "/staff", tag: "Staff", summary: "Create staff account", roles: "ADMIN" },
  { method: "get", path: "/appointments", tag: "Appointments", summary: "List appointments (scoped)", query: ["status", "doctorId", "patientId", "from", "to", "upcoming"] },
  { method: "post", path: "/appointments", tag: "Appointments", summary: "Book appointment (conflict-checked, supports Idempotency-Key header)", body: { patientId: "uuid", doctorId: "uuid", startTime: "2030-01-07T04:00:00Z", reason: "Follow-up" }, errors: [400, 403, 409, 422] },
  { method: "get", path: "/appointments/{id}", tag: "Appointments", summary: "Appointment details", params: ["id"] },
  { method: "put", path: "/appointments/{id}", tag: "Appointments", summary: "Reschedule / edit", params: ["id"], errors: [409, 422] },
  { method: "patch", path: "/appointments/{id}/cancel", tag: "Appointments", summary: "Cancel (offers slot to waiting list)", params: ["id"], body: { reason: "Patient request" } },
  { method: "patch", path: "/appointments/{id}/status", tag: "Appointments", summary: "Check-in / complete / no-show", params: ["id"], body: { status: "CHECKED_IN" } },
  { method: "get", path: "/waitlist", tag: "Appointments", summary: "Waiting list" },
  { method: "post", path: "/waitlist", tag: "Appointments", summary: "Add to waiting list" },
  { method: "get", path: "/encounters", tag: "Encounters", summary: "List encounters (clinical roles)" },
  { method: "post", path: "/encounters", tag: "Encounters", summary: "Start encounter (requires TREATMENT consent)", roles: "DOCTOR", errors: [403] },
  { method: "get", path: "/encounters/{id}", tag: "Encounters", summary: "Encounter details (audited)", params: ["id"] },
  { method: "patch", path: "/encounters/{id}/status", tag: "Encounters", summary: "Lifecycle transition", params: ["id"] },
  { method: "patch", path: "/encounters/{id}/vitals", tag: "Encounters", summary: "Record vitals", params: ["id"], roles: "DOCTOR, NURSE" },
  { method: "post", path: "/encounters/{id}/diagnoses", tag: "Encounters", summary: "Record diagnosis (entered by clinician)", params: ["id"], body: { code: "J06.9", description: "Acute upper respiratory infection", type: "PRIMARY" } },
  { method: "get", path: "/prescriptions", tag: "Prescriptions", summary: "List prescriptions" },
  { method: "post", path: "/prescriptions", tag: "Prescriptions", summary: "Create prescription (validated, duplicate-checked)", roles: "DOCTOR" },
  { method: "get", path: "/medications", tag: "Prescriptions", summary: "Formulary" },
  { method: "get", path: "/lab-orders", tag: "Laboratory", summary: "List lab orders" },
  { method: "get", path: "/lab-orders/catalog", tag: "Laboratory", summary: "Test catalog with units & reference ranges" },
  { method: "post", path: "/lab-orders", tag: "Laboratory", summary: "Create lab order", roles: "DOCTOR", body: { patientId: "uuid", testCode: "CBC", priority: "ROUTINE" } },
  { method: "patch", path: "/lab-orders/{id}/status", tag: "Laboratory", summary: "Transition lab order status", params: ["id"], roles: "LAB_TECHNICIAN" },
  { method: "post", path: "/lab-results", tag: "Laboratory", summary: "Enter synthetic results (patient association verified, units validated)", roles: "LAB_TECHNICIAN" },
  { method: "get", path: "/invoices", tag: "Billing", summary: "List invoices with totals" },
  { method: "get", path: "/invoices/{id}", tag: "Billing", summary: "Invoice details", params: ["id"] },
  { method: "post", path: "/invoices", tag: "Billing", summary: "Generate invoice", roles: "BILLING_OFFICER" },
  { method: "patch", path: "/invoices/{id}/void", tag: "Billing", summary: "Void unpaid invoice", params: ["id"] },
  { method: "post", path: "/payments", tag: "Billing", summary: "Record payment (Idempotency-Key required; row-locked)", roles: "BILLING_OFFICER", errors: [400, 409, 422] },
  { method: "get", path: "/consents", tag: "Consent", summary: "List consents" },
  { method: "post", path: "/consents", tag: "Consent", summary: "Grant consent" },
  { method: "patch", path: "/consents/{id}", tag: "Consent", summary: "Grant / revoke consent", params: ["id"] },
  { method: "get", path: "/audit-logs", tag: "Audit", summary: "Audit trail", roles: "ADMIN" },
  { method: "get", path: "/notifications", tag: "Notifications", summary: "Notification outbox (sandbox)" },
  { method: "post", path: "/notifications/retry-failed", tag: "Notifications", summary: "Re-queue failed notifications", roles: "ADMIN" },
  { method: "get", path: "/fhir/metadata", tag: "FHIR", summary: "CapabilityStatement", public: true },
  { method: "get", path: "/fhir/Patient", tag: "FHIR", summary: "Patient searchset (DATA_SHARING consent required)" },
  { method: "get", path: "/fhir/Patient/{id}", tag: "FHIR", summary: "Patient read", params: ["id"] },
  { method: "get", path: "/fhir/Appointment", tag: "FHIR", summary: "Appointment searchset", query: ["patient"] },
  { method: "get", path: "/fhir/Encounter", tag: "FHIR", summary: "Encounter searchset", query: ["patient"] },
  { method: "get", path: "/fhir/Observation", tag: "FHIR", summary: "Observation (lab result) searchset", query: ["patient"] },
  { method: "post", path: "/fhir/export/Patient/{id}", tag: "FHIR", summary: "Export transaction bundle (mock adapter unless FHIR_SERVER_URL set)", params: ["id"] },
  { method: "get", path: "/analytics/{report}", tag: "Analytics", summary: "Proxy to FastAPI analytics: overview | appointments | wait-times | lab-turnaround | population", params: ["report"] },
  { method: "get", path: "/ai/status", tag: "AI", summary: "AI availability & provider" },
  { method: "get", path: "/ai/tools", tag: "AI", summary: "Allow-listed tools with schemas" },
  { method: "post", path: "/ai/chat", tag: "AI", summary: "Operational assistant (role-aware, grounded, guarded)", body: { message: "How many appointments are scheduled today?" } },
  { method: "post", path: "/ai/interactions/{id}/feedback", tag: "AI", summary: "Rate an answer", params: ["id"], body: { rating: 1 } },
  { method: "post", path: "/agent/appointment-workflows", tag: "Agent", summary: "Start booking workflow (proposes slots, never books)", body: { patientId: "uuid", departmentId: "uuid", preferredDate: "2030-01-07", reason: "Consultation", idempotencyKey: "wf-unique-key-123" } },
  { method: "get", path: "/agent/appointment-workflows/{id}", tag: "Agent", summary: "Workflow state & history", params: ["id"] },
  { method: "post", path: "/agent/appointment-workflows/{id}/confirm", tag: "Agent", summary: "Human approval → book selected proposed slot", params: ["id"], body: { approve: true, slotStart: "2030-01-07T04:00:00.000Z", doctorId: "uuid" } },
  { method: "post", path: "/agent/appointment-workflows/{id}/cancel", tag: "Agent", summary: "Cancel workflow", params: ["id"] },
];

const errorDesc: Record<number, string> = {
  400: "Validation error",
  401: "Missing/expired token",
  403: "Forbidden (role, record relationship or missing consent)",
  404: "Not found",
  409: "Conflict (duplicate, appointment overlap, idempotency mismatch)",
  422: "Business rule violation (invalid transition, outside working hours)",
  429: "Rate limited",
};

const paths: Record<string, any> = {};
for (const o of ops) {
  paths[o.path] ??= {};
  const errs = o.errors ?? (o.public ? [400] : [401, 403]);
  paths[o.path][o.method] = {
    tags: [o.tag],
    summary: o.summary,
    description: o.roles ? `Roles: ${o.roles}` : undefined,
    security: o.public ? [] : [{ bearerAuth: [] }],
    parameters: [
      ...(o.params ?? []).map((p) => ({ name: p, in: "path", required: true, schema: { type: "string" } })),
      ...(o.query ?? []).map((p) => ({ name: p, in: "query", required: false, schema: { type: "string" } })),
      ...(["/appointments", "/payments"].includes(o.path) && o.method === "post" ? [{ name: "Idempotency-Key", in: "header", required: o.path === "/payments", schema: { type: "string" } }] : []),
    ],
    ...(o.body ? { requestBody: { required: true, content: { "application/json": { example: o.body } } } } : {}),
    responses: {
      200: { description: "Success", content: { "application/json": { schema: { $ref: "#/components/schemas/Success" } } } },
      ...Object.fromEntries(errs.map((c) => [c, { description: errorDesc[c], content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } }])),
    },
  };
}

export const openapi = {
  openapi: "3.0.3",
  info: {
    title: "MediCore API",
    version: "1.0.0",
    description: "Hospital operations API for SYNTHETIC data only. Not a certified medical device or compliance-validated system. Base path: /api/v1 (alias /api).",
  },
  servers: [{ url: "/api/v1" }, { url: "/api" }],
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
    schemas: {
      Success: { type: "object", properties: { success: { type: "boolean", example: true }, data: {}, meta: { type: "object" }, requestId: { type: "string" } } },
      Error: {
        type: "object",
        properties: {
          success: { type: "boolean", example: false },
          error: { type: "object", properties: { code: { type: "string", example: "APPOINTMENT_CONFLICT" }, message: { type: "string" }, details: {} } },
          requestId: { type: "string" },
        },
      },
    },
  },
  paths,
};
