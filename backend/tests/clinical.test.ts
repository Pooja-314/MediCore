import { api, auth, futureSlot, ids, prisma } from "./helpers";

async function bookFor(patientId: string, doctorId: string, minutes: number) {
  const { start } = futureSlot(minutes);
  return (await api().post("/api/v1/appointments").set(await auth("reception")).send({ patientId, doctorId, startTime: start.toISOString() })).body.data;
}

describe("clinical workflow, consent and prescriptions", () => {
  it("blocks encounters when TREATMENT consent is missing", async () => {
    const { sharma, noConsent } = await ids();
    const appt = await bookFor(noConsent.id, sharma.id, 600);
    const r = await api().post("/api/v1/encounters").set(await auth("doctor")).send({ patientId: noConsent.id, appointmentId: appt.id, chiefComplaint: "Cough" });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe("CONSENT_REQUIRED");
  });

  it("revoking consent takes effect immediately", async () => {
    const { sharma, patient2 } = await ids();
    const appt = await bookFor(patient2.id, sharma.id, 630);
    const consent = await prisma.consent.findUniqueOrThrow({ where: { patientId_type: { patientId: patient2.id, type: "TREATMENT" } } });
    await api().patch(`/api/v1/consents/${consent.id}`).set(await auth("reception")).send({ status: "REVOKED" });
    const denied = await api().post("/api/v1/encounters").set(await auth("doctor")).send({ patientId: patient2.id, appointmentId: appt.id, chiefComplaint: "Pain" });
    expect(denied.body.error.code).toBe("CONSENT_REQUIRED");
    await api().patch(`/api/v1/consents/${consent.id}`).set(await auth("reception")).send({ status: "GRANTED" });
    expect((await api().post("/api/v1/encounters").set(await auth("doctor")).send({ patientId: patient2.id, appointmentId: appt.id, chiefComplaint: "Pain" })).status).toBe(201);
  });

  it("runs the encounter lifecycle with validated prescriptions", async () => {
    const { sharma, patient } = await ids();
    const appt = await bookFor(patient.id, sharma.id, 660);
    const doc = await auth("doctor");
    const enc = (await api().post("/api/v1/encounters").set(doc).send({ patientId: patient.id, appointmentId: appt.id, chiefComplaint: "Headache", vitals: { heartRate: 80 } })).body.data;
    expect(enc.status).toBe("IN_PROGRESS");
    // cannot complete without diagnosis
    expect((await api().patch(`/api/v1/encounters/${enc.id}/status`).set(doc).send({ status: "COMPLETED" })).body.error.code).toBe("DIAGNOSIS_REQUIRED");
    expect((await api().post(`/api/v1/encounters/${enc.id}/diagnoses`).set(doc).send({ code: "not-icd", description: "x" })).status).toBe(400);
    expect((await api().post(`/api/v1/encounters/${enc.id}/diagnoses`).set(doc).send({ code: "R51", description: "Headache" })).status).toBe(201);
    // nurse records vitals; nurse cannot prescribe
    expect((await api().patch(`/api/v1/encounters/${enc.id}/vitals`).set(await auth("nurse")).send({ temperatureC: 37.2 })).status).toBe(200);
    expect((await api().patch(`/api/v1/encounters/${enc.id}/vitals`).set(await auth("nurse")).send({ temperatureC: 99 })).status).toBe(400);
    const med = await prisma.medication.findFirstOrThrow({ where: { name: "Cetirizine" } });
    await prisma.prescription.updateMany({ where: { patientId: patient.id, medicationId: med.id }, data: { status: "COMPLETED" } });
    expect((await api().post("/api/v1/prescriptions").set(await auth("nurse")).send({})).status).toBe(403);
    const bad = await api().post("/api/v1/prescriptions").set(doc).send({ encounterId: enc.id, medicationId: med.id, dosage: "lots", frequency: "ONCE_DAILY", durationDays: 900 });
    expect(bad.status).toBe(400);
    const rx = await api().post("/api/v1/prescriptions").set(doc).send({ encounterId: enc.id, medicationId: med.id, dosage: "10 mg", frequency: "ONCE_DAILY", durationDays: 5 });
    expect(rx.status).toBe(201);
    const dup = await api().post("/api/v1/prescriptions").set(doc).send({ encounterId: enc.id, medicationId: med.id, dosage: "10 mg", frequency: "ONCE_DAILY", durationDays: 5 });
    expect(dup.body.error.code).toBe("DUPLICATE_PRESCRIPTION");
    const done = await api().patch(`/api/v1/encounters/${enc.id}/status`).set(doc).send({ status: "COMPLETED" });
    expect(done.body.data.status).toBe("COMPLETED");
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } })).status).toBe("COMPLETED");
    // closed encounter: no new prescriptions
    const late = await api().post("/api/v1/prescriptions").set(doc).send({ encounterId: enc.id, medicationId: (await prisma.medication.findFirstOrThrow({ where: { name: "Omeprazole" } })).id, dosage: "20 mg", frequency: "ONCE_DAILY", durationDays: 5 });
    expect(late.body.error.code).toBe("ENCOUNTER_CLOSED");
  });

  it("another doctor cannot open this doctor's encounter", async () => {
    const enc = await prisma.encounter.findFirstOrThrow({ where: { doctor: { user: { email: "dr.sharma@medicore.test" } } } });
    expect((await api().get(`/api/v1/encounters/${enc.id}`).set(await auth("doctor2"))).status).toBe(403);
  });
});
