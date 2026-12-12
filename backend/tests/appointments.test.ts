import { randomUUID } from "crypto";
import { api, auth, futureSlot, ids, prisma } from "./helpers";

describe("appointments & conflict prevention", () => {
  it("books an appointment and queues a notification", async () => {
    const { sharma, patient } = await ids();
    const { start } = futureSlot(600);
    const r = await api().post("/api/v1/appointments").set(await auth("reception")).send({ patientId: patient.id, doctorId: sharma.id, startTime: start.toISOString(), reason: "Check-up" });
    expect(r.status).toBe(201);
    expect(new Date(r.body.data.endTime).getTime() - start.getTime()).toBe(30 * 60000);
    expect(await prisma.notification.count({ where: { idempotencyKey: `appointment:${r.body.data.id}:created` } })).toBe(1);
  });

  it("rejects an overlapping booking for the same doctor (409)", async () => {
    const { sharma, patient, patient2 } = await ids();
    const { start } = futureSlot(630);
    const h = await auth("reception");
    expect((await api().post("/api/v1/appointments").set(h).send({ patientId: patient.id, doctorId: sharma.id, startTime: start.toISOString() })).status).toBe(201);
    const overlap = new Date(start.getTime() + 15 * 60000);
    const r = await api().post("/api/v1/appointments").set(h).send({ patientId: patient2.id, doctorId: sharma.id, startTime: overlap.toISOString() });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("APPOINTMENT_CONFLICT");
  });

  it("prevents race conditions: 6 concurrent bookings for one slot yield exactly one success", async () => {
    const { iyer } = await ids();
    const patients = await prisma.patient.findMany({ take: 6, skip: 10 });
    const { start } = futureSlot(660);
    const h = await auth("reception");
    const results = await Promise.all(patients.map((p) => api().post("/api/v1/appointments").set(h).send({ patientId: p.id, doctorId: iyer.id, startTime: start.toISOString() })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
  });

  it("database exclusion constraint blocks overlaps even if application checks are bypassed", async () => {
    const { iyer, patient } = await ids();
    const { start } = futureSlot(720);
    const base = { patientId: patient.id, doctorId: iyer.id, departmentId: iyer.departmentId, endTime: new Date(start.getTime() + 30 * 60000) };
    await prisma.appointment.create({ data: { ...base, startTime: start } });
    await expect(prisma.appointment.create({ data: { ...base, startTime: new Date(start.getTime() + 60000), endTime: new Date(start.getTime() + 20 * 60000) } })).rejects.toThrow(/appointments_no_overlap|23P01|exclusion/i);
  });

  it("is idempotent with the Idempotency-Key header (duplicate requests)", async () => {
    const { sharma, patient2 } = await ids();
    const { start } = futureSlot(780);
    const key = randomUUID();
    const h = { ...(await auth("reception")), "Idempotency-Key": key };
    const body = { patientId: patient2.id, doctorId: sharma.id, startTime: start.toISOString() };
    const a = await api().post("/api/v1/appointments").set(h).send(body);
    const b = await api().post("/api/v1/appointments").set(h).send(body);
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.headers["idempotent-replayed"]).toBe("true");
    expect(b.body.data.id).toBe(a.body.data.id);
    expect(await prisma.appointment.count({ where: { idempotencyKey: key } })).toBe(1);
  });

  it("rejects invalid appointment data", async () => {
    const { sharma, patient } = await ids();
    const h = await auth("reception");
    expect((await api().post("/api/v1/appointments").set(h).send({ patientId: "x", doctorId: sharma.id, startTime: "nope" })).status).toBe(400);
    const past = await api().post("/api/v1/appointments").set(h).send({ patientId: patient.id, doctorId: sharma.id, startTime: new Date(Date.now() - 86400000).toISOString() });
    expect(past.status).toBe(400);
    const { start } = futureSlot(22 * 60); // 22:00 local – outside working hours
    const late = await api().post("/api/v1/appointments").set(h).send({ patientId: patient.id, doctorId: sharma.id, startTime: start.toISOString() });
    expect(late.status).toBe(422);
    expect(late.body.error.code).toBe("OUTSIDE_WORKING_HOURS");
  });

  it("patients can only book for themselves", async () => {
    const { sharma, patient2 } = await ids();
    const { start } = futureSlot(840);
    const r = await api().post("/api/v1/appointments").set(await auth("patient")).send({ patientId: patient2.id, doctorId: sharma.id, startTime: start.toISOString() });
    expect(r.status).toBe(403);
  });

  it("availability excludes booked slots; cancel frees it and offers the waitlist", async () => {
    const { sharma, patient } = await ids();
    const { start, dateStr } = futureSlot(900);
    const h = await auth("reception");
    const created = await api().post("/api/v1/appointments").set(h).send({ patientId: patient.id, doctorId: sharma.id, startTime: start.toISOString() });
    let slots = (await api().get(`/api/v1/doctors/${sharma.id}/availability?date=${dateStr}`).set(h)).body.data.slots;
    expect(slots.some((s: any) => s.start === start.toISOString())).toBe(false);
    const wl = await api().post("/api/v1/waitlist").set(h).send({ patientId: (await ids()).patient2.id, departmentId: sharma.departmentId, preferredDate: dateStr });
    expect(wl.status).toBe(201);
    expect((await api().patch(`/api/v1/appointments/${created.body.data.id}/cancel`).set(h).send({ reason: "x" })).status).toBe(400);
    const c = await api().patch(`/api/v1/appointments/${created.body.data.id}/cancel`).set(h).send({ reason: "Patient request" });
    expect(c.body.data.status).toBe("CANCELLED");
    slots = (await api().get(`/api/v1/doctors/${sharma.id}/availability?date=${dateStr}`).set(h)).body.data.slots;
    expect(slots.some((s: any) => s.start === start.toISOString())).toBe(true);
    expect((await prisma.waitlistEntry.findUniqueOrThrow({ where: { id: wl.body.data.id } })).status).toBe("OFFERED");
  });

  it("reschedules with conflict checks and blocks invalid status transitions", async () => {
    const { sharma, patient, patient2 } = await ids();
    const h = await auth("reception");
    const s1 = futureSlot(840).start;
    const a = (await api().post("/api/v1/appointments").set(h).send({ patientId: patient.id, doctorId: sharma.id, startTime: s1.toISOString() })).body.data;
    const b = (await api().post("/api/v1/appointments").set(h).send({ patientId: patient2.id, doctorId: sharma.id, startTime: new Date(s1.getTime() + 3600000).toISOString() })).body.data;
    expect((await api().put(`/api/v1/appointments/${a.id}`).set(h).send({ startTime: b.startTime })).status).toBe(409);
    const moved = await api().put(`/api/v1/appointments/${a.id}`).set(h).send({ startTime: new Date(s1.getTime() + 30 * 60000).toISOString() });
    expect(moved.status).toBe(200);
    expect((await api().patch(`/api/v1/appointments/${a.id}/status`).set(h).send({ status: "COMPLETED" })).status).toBe(422);
    expect((await api().patch(`/api/v1/appointments/${a.id}/status`).set(h).send({ status: "CHECKED_IN" })).body.data.checkedInAt).toBeTruthy();
  });
});
