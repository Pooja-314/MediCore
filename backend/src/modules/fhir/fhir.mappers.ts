/** Minimal FHIR R4-shaped mappers for synthetic data. Not validated against the full FHIR spec. */
const SYS = "urn:medicore:synthetic";

export function toFhirPatient(p: any) {
  return {
    resourceType: "Patient",
    id: p.id,
    meta: { lastUpdated: p.updatedAt?.toISOString?.() ?? undefined, tag: [{ system: SYS, code: "synthetic" }] },
    identifier: [{ use: "usual", system: `${SYS}/mrn`, value: p.mrn }],
    active: !p.isDeleted,
    name: [{ use: "official", family: p.lastName, given: [p.firstName] }],
    gender: ({ MALE: "male", FEMALE: "female", OTHER: "other", UNKNOWN: "unknown" } as Record<string, string>)[p.gender],
    birthDate: new Date(p.dateOfBirth).toISOString().slice(0, 10),
    telecom: [
      ...(p.phone ? [{ system: "phone", value: p.phone }] : []),
      ...(p.email ? [{ system: "email", value: p.email }] : []),
    ],
  };
}

const APPT_STATUS: Record<string, string> = {
  SCHEDULED: "booked",
  CONFIRMED: "booked",
  CHECKED_IN: "arrived",
  COMPLETED: "fulfilled",
  CANCELLED: "cancelled",
  NO_SHOW: "noshow",
};

export function toFhirAppointment(a: any) {
  return {
    resourceType: "Appointment",
    id: a.id,
    status: APPT_STATUS[a.status],
    description: a.reason ?? undefined,
    start: a.startTime.toISOString(),
    end: a.endTime.toISOString(),
    participant: [
      { actor: { reference: `Patient/${a.patientId}` }, status: "accepted" },
      { actor: { reference: `Practitioner/${a.doctorId}`, display: a.doctor ? `Dr. ${a.doctor.firstName} ${a.doctor.lastName}` : undefined }, status: "accepted" },
    ],
  };
}

const ENC_STATUS: Record<string, string> = { PLANNED: "planned", IN_PROGRESS: "in-progress", COMPLETED: "finished", CANCELLED: "cancelled" };
const ENC_CLASS: Record<string, string> = { OUTPATIENT: "AMB", INPATIENT: "IMP", EMERGENCY: "EMER", FOLLOW_UP: "AMB", TELEHEALTH: "VR" };

export function toFhirEncounter(e: any) {
  return {
    resourceType: "Encounter",
    id: e.id,
    status: ENC_STATUS[e.status],
    class: { system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: ENC_CLASS[e.type] },
    subject: { reference: `Patient/${e.patientId}` },
    participant: [{ individual: { reference: `Practitioner/${e.doctorId}` } }],
    ...(e.appointmentId ? { appointment: [{ reference: `Appointment/${e.appointmentId}` }] } : {}),
    period: { start: e.startedAt?.toISOString(), end: e.endedAt?.toISOString() },
    reasonCode: [{ text: e.chiefComplaint }],
    diagnosis: (e.diagnoses ?? []).map((d: any) => ({ condition: { display: `${d.code} ${d.description}` }, use: { text: d.type } })),
  };
}

const FLAG: Record<string, string> = { NORMAL: "N", LOW: "L", HIGH: "H", CRITICAL: "AA" };

export function toFhirObservation(r: any) {
  return {
    resourceType: "Observation",
    id: r.id,
    status: "final",
    category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory" }] }],
    code: { text: r.analyte, coding: [{ system: `${SYS}/lab`, code: `${r.labOrder?.testCode ?? "LAB"}:${r.analyte}` }] },
    subject: { reference: `Patient/${r.labOrder?.patientId}` },
    ...(r.labOrder?.encounterId ? { encounter: { reference: `Encounter/${r.labOrder.encounterId}` } } : {}),
    effectiveDateTime: r.resultedAt.toISOString(),
    ...(r.numericValue !== null && r.numericValue !== undefined
      ? { valueQuantity: { value: Number(r.numericValue), unit: r.unit ?? undefined } }
      : { valueString: r.value }),
    interpretation: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation", code: FLAG[r.flag] }] }],
    referenceRange: r.referenceRange ? [{ text: r.referenceRange }] : undefined,
  };
}

export function bundle(resources: any[], total: number, base: string) {
  return {
    resourceType: "Bundle",
    type: "searchset",
    total,
    entry: resources.map((r) => ({ fullUrl: `${base}/${r.resourceType}/${r.id}`, resource: r, search: { mode: "match" } })),
  };
}
