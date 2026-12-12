import { api, auth, ids, prisma } from "./helpers";

describe("role-based and record-level authorization", () => {
  it("receptionist cannot read clinical encounters", async () => {
    const r = await api().get("/api/v1/encounters").set(await auth("reception"));
    expect(r.status).toBe(403);
    const denied = await prisma.auditLog.findFirst({ where: { action: "ACCESS_DENIED" }, orderBy: { createdAt: "desc" } });
    expect(denied?.outcome).toBe("DENIED");
  });

  it("lab technician cannot create invoices; billing cannot order labs", async () => {
    expect((await api().post("/api/v1/invoices").set(await auth("lab")).send({})).status).toBe(403);
    expect((await api().post("/api/v1/lab-orders").set(await auth("billing")).send({})).status).toBe(403);
  });

  it("only admins can read audit logs", async () => {
    expect((await api().get("/api/v1/audit-logs").set(await auth("doctor"))).status).toBe(403);
    const r = await api().get("/api/v1/audit-logs").set(await auth("admin"));
    expect(r.status).toBe(200);
    expect(r.body.meta.total).toBeGreaterThan(0);
  });

  it("patient can read own record but not another patient's (IDOR)", async () => {
    const { patient, patient2 } = await ids();
    const own = await api().get(`/api/v1/patients/${patient.id}`).set(await auth("patient"));
    expect(own.status).toBe(200);
    const other = await api().get(`/api/v1/patients/${patient2.id}`).set(await auth("patient"));
    expect(other.status).toBe(403);
    const log = await prisma.auditLog.findFirst({ where: { action: "PATIENT_ACCESS_DENIED", entityId: patient2.id } });
    expect(log).toBeTruthy();
  });

  it("patient list is scoped to the patient's own record", async () => {
    const { patient } = await ids();
    const r = await api().get("/api/v1/patients").set(await auth("patient"));
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0].id).toBe(patient.id);
  });

  it("patient cannot read another patient's appointment or invoice", async () => {
    const { patient2 } = await ids();
    const appt = await prisma.appointment.findFirstOrThrow({ where: { patientId: patient2.id } });
    expect((await api().get(`/api/v1/appointments/${appt.id}`).set(await auth("patient"))).status).toBe(403);
    const inv = await prisma.invoice.findFirst({ where: { patientId: patient2.id } });
    if (inv) expect((await api().get(`/api/v1/invoices/${inv.id}`).set(await auth("patient"))).status).toBe(403);
  });

  it("doctor sees only assigned patients and is denied unassigned ones", async () => {
    const { sharma } = await ids();
    const list = await api().get("/api/v1/patients?pageSize=100").set(await auth("doctor"));
    expect(list.status).toBe(200);
    const assigned = await prisma.patient.count({ where: { isDeleted: false, OR: [{ appointments: { some: { doctorId: sharma.id } } }, { encounters: { some: { doctorId: sharma.id } } }] } });
    expect(list.body.meta.total).toBe(assigned);
    const unassigned = await prisma.patient.findFirst({ where: { appointments: { none: { doctorId: sharma.id } }, encounters: { none: { doctorId: sharma.id } } } });
    if (unassigned) expect((await api().get(`/api/v1/patients/${unassigned.id}`).set(await auth("doctor"))).status).toBe(403);
  });

  it("billing officer sees demographics but no clinical history", async () => {
    const { patient } = await ids();
    const r = await api().get(`/api/v1/patients/${patient.id}`).set(await auth("billing"));
    expect(r.status).toBe(200);
    expect(r.body.data.encounters).toEqual([]);
    expect(r.body.data.access.clinical).toBe(false);
  });

  it("rejects invalid UUID parameters", async () => {
    expect((await api().get("/api/v1/patients/not-a-uuid").set(await auth("admin"))).status).toBe(400);
  });
});
