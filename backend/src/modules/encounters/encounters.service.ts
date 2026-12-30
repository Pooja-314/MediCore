import type { Prisma } from "@prisma/client";
import type { Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError, pageArgs, pageMeta, paginationSchema, parse } from "../../utils/http";
import { assertPatientAccess, requireConsent } from "../access";
import { audit } from "../audit/audit.service";

const include = {
  patient: { select: { id: true, mrn: true, firstName: true, lastName: true, dateOfBirth: true, gender: true } },
  doctor: { select: { id: true, firstName: true, lastName: true, specialization: true } },
  diagnoses: true,
  prescriptions: { include: { medication: true } },
  labOrders: { include: { results: true } },
} satisfies Prisma.EncounterInclude;

function scope(user: AuthUser): Prisma.EncounterWhereInput {
  if (user.role === "PATIENT") return { patientId: user.patientId ?? "none" };
  if (user.role === "DOCTOR") return { doctorId: user.doctorId ?? "none" };
  return {};
}

export async function loadEncounter(req: Request, user: AuthUser, id: string) {
  const enc = await prisma.encounter.findUnique({ where: { id }, include });
  if (!enc) throw ApiError.notFound("Encounter");
  const allowed =
    user.role === "NURSE" ||
    (user.role === "DOCTOR" && enc.doctorId === user.doctorId) ||
    (user.role === "PATIENT" && enc.patientId === user.patientId);
  if (!allowed) {
    await audit(req, { action: "ENCOUNTER_ACCESS_DENIED", entityType: "Encounter", entityId: id, patientId: enc.patientId, outcome: "DENIED" });
    throw ApiError.forbidden("You are not authorized to access this encounter");
  }
  return enc;
}

const vitalsSchema = z
  .object({
    temperatureC: z.number().min(30).max(45).optional(),
    heartRate: z.number().int().min(20).max(250).optional(),
    systolic: z.number().int().min(50).max(260).optional(),
    diastolic: z.number().int().min(30).max(160).optional(),
    respiratoryRate: z.number().int().min(5).max(60).optional(),
    spo2: z.number().min(50).max(100).optional(),
    weightKg: z.number().min(0.5).max(400).optional(),
  })
  .strict();

const ENC_TRANSITIONS: Record<string, string[]> = {
  PLANNED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export const listEncountersSchema = paginationSchema.extend({ status: z.enum(["PLANNED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]).optional(), patientId: z.string().uuid().optional() });

export async function listEncounters(user: AuthUser, q: z.infer<typeof listEncountersSchema>) {
  const where: Prisma.EncounterWhereInput = { AND: [scope(user), q.status ? { status: q.status } : {}, q.patientId ? { patientId: q.patientId } : {}] };
  const [items, total] = await Promise.all([
    prisma.encounter.findMany({
      where,
      include: { patient: include.patient, doctor: include.doctor, diagnoses: true },
      orderBy: { createdAt: "desc" },
      ...pageArgs(q),
    }),
    prisma.encounter.count({ where }),
  ]);
  return { data: items, meta: pageMeta(q, total) };
}

export const createEncounterSchema = z.object({
  patientId: z.string().uuid(),
  appointmentId: z.string().uuid().optional(),
  type: z.enum(["OUTPATIENT", "INPATIENT", "EMERGENCY", "FOLLOW_UP", "TELEHEALTH"]).default("OUTPATIENT"),
  chiefComplaint: z.string().trim().min(3).max(500),
  notes: z.string().max(5000).optional(),
  vitals: vitalsSchema.optional(),
});

export async function createEncounter(req: Request, user: AuthUser, body: z.infer<typeof createEncounterSchema>) {
  if (!user.doctorId) throw ApiError.forbidden();
  const patient = await prisma.patient.findFirst({ where: { id: body.patientId, isDeleted: false } });
  if (!patient) throw ApiError.notFound("Patient");
  if (body.appointmentId) {
    const appt = await prisma.appointment.findUnique({ where: { id: body.appointmentId }, include: { encounter: true } });
    if (!appt || appt.patientId !== body.patientId || appt.doctorId !== user.doctorId)
      throw ApiError.badRequest("Appointment does not belong to this patient and doctor");
    if (appt.encounter) throw ApiError.conflict("An encounter already exists for this appointment");
    if (["CANCELLED", "NO_SHOW"].includes(appt.status)) throw new ApiError(422, "INVALID_TRANSITION", "Cannot start an encounter for a cancelled appointment");
  } else {
    await assertPatientAccess(req, user, body.patientId, "clinical");
  }
  await requireConsent(req, body.patientId, "TREATMENT");
  const enc = await prisma.$transaction(async (tx) => {
    const e = await tx.encounter.create({
      data: { ...body, vitals: body.vitals, doctorId: user.doctorId!, status: "IN_PROGRESS", startedAt: new Date() },
      include,
    });
    if (body.appointmentId) {
      await tx.appointment.update({ where: { id: body.appointmentId }, data: { seenAt: new Date(), status: "CHECKED_IN", checkedInAt: undefined } });
    }
    await audit(req, { action: "ENCOUNTER_CREATED", entityType: "Encounter", entityId: e.id, patientId: body.patientId }, tx);
    return e;
  });
  return enc;
}

export const changeEncounterStatusSchema = z.object({ status: z.enum(["IN_PROGRESS", "COMPLETED", "CANCELLED"]), notes: z.string().max(5000).optional() });

export async function changeEncounterStatus(req: Request, enc: Awaited<ReturnType<typeof loadEncounter>>, { status, notes }: z.infer<typeof changeEncounterStatusSchema>) {
  if (!ENC_TRANSITIONS[enc.status].includes(status)) throw new ApiError(422, "INVALID_TRANSITION", `Cannot move encounter from ${enc.status} to ${status}`);
  if (status === "COMPLETED" && enc.diagnoses.length === 0) throw new ApiError(422, "DIAGNOSIS_REQUIRED", "Record at least one diagnosis before completing the encounter");
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.encounter.update({
      where: { id: enc.id },
      data: { status, notes: notes ?? undefined, endedAt: ["COMPLETED", "CANCELLED"].includes(status) ? new Date() : undefined, startedAt: enc.startedAt ?? new Date() },
      include,
    });
    if (status === "COMPLETED" && enc.appointmentId) await tx.appointment.update({ where: { id: enc.appointmentId }, data: { status: "COMPLETED" } });
    await audit(req, { action: `ENCOUNTER_${status}`, entityType: "Encounter", entityId: enc.id, patientId: enc.patientId }, tx);
    return u;
  });
  return updated;
}

export async function recordVitals(req: Request, enc: Awaited<ReturnType<typeof loadEncounter>>) {
  if (enc.status === "COMPLETED" || enc.status === "CANCELLED") throw new ApiError(422, "ENCOUNTER_CLOSED", "Encounter is closed");
  const vitals = parse(vitalsSchema, req.body);
  const u = await prisma.encounter.update({ where: { id: enc.id }, data: { vitals: { ...((enc.vitals as object) ?? {}), ...vitals } }, include });
  await audit(req, { action: "VITALS_RECORDED", entityType: "Encounter", entityId: enc.id, patientId: enc.patientId });
  return u;
}

export async function addDiagnosis(req: Request, user: AuthUser, enc: Awaited<ReturnType<typeof loadEncounter>>) {
  if (enc.status !== "IN_PROGRESS" && enc.status !== "PLANNED") throw new ApiError(422, "ENCOUNTER_CLOSED", "Diagnoses can only be added to open encounters");
  const body = parse(
    z.object({
      code: z.string().trim().toUpperCase().regex(/^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/, "Code must look like an ICD-10 code, e.g. J06.9"),
      description: z.string().trim().min(3).max(300),
      type: z.enum(["PRIMARY", "SECONDARY"]).default("PRIMARY"),
    }),
    req.body,
  );
  const d = await prisma.$transaction(async (tx) => {
    const dx = await tx.diagnosis.create({ data: { ...body, encounterId: enc.id, recordedById: user.id } });
    await audit(req, { action: "DIAGNOSIS_RECORDED", entityType: "Diagnosis", entityId: dx.id, patientId: enc.patientId }, tx);
    return dx;
  });
  return d;
}
