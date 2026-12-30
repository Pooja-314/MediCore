import type { Prisma } from "@prisma/client";
import type { Request } from "express";
import { z } from "zod";
import { env } from "../../config/env";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError, parse } from "../../utils/http";
import { assertPatientAccess, patientScope, requireConsent } from "../access";
import { audit } from "../audit/audit.service";
import { bundle, toFhirAppointment, toFhirEncounter, toFhirObservation, toFhirPatient } from "./fhir.mappers";

export const q = z.object({ patient: z.string().uuid().optional(), _count: z.coerce.number().int().min(1).max(100).default(50) });

/** Only patients the user may see AND who hold an active, unexpired DATA_SHARING consent are exposed through FHIR. */
function consentingPatients(user: AuthUser): Prisma.PatientWhereInput {
  return { AND: [patientScope(user), { isDeleted: false }, { consents: { some: { type: "DATA_SHARING", status: "GRANTED", OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } } }] };
}

export async function searchPatients(req: Request, user: AuthUser, p: z.infer<typeof q>, baseUrl: string) {
  const where = consentingPatients(user);
  const [rows, total] = await Promise.all([prisma.patient.findMany({ where, take: p._count, orderBy: { createdAt: "desc" } }), prisma.patient.count({ where })]);
  await audit(req, { action: "FHIR_PATIENT_SEARCH", entityType: "FHIR", metadata: { count: rows.length } });
  return bundle(rows.map(toFhirPatient), total, baseUrl);
}

export async function readPatient(req: Request, user: AuthUser, id: string) {
  const patient = await prisma.patient.findFirst({ where: { id, isDeleted: false } });
  if (!patient) throw ApiError.notFound("Patient");
  await assertPatientAccess(req, user, id, user.role === "ADMIN" ? "demographics" : "clinical");
  await requireConsent(req, id, "DATA_SHARING");
  await audit(req, { action: "FHIR_PATIENT_READ", entityType: "FHIR", entityId: id, patientId: id });
  return toFhirPatient(patient);
}

export async function searchAppointments(req: Request, user: AuthUser, p: z.infer<typeof q>, baseUrl: string) {
  const where: Prisma.AppointmentWhereInput = { patient: consentingPatients(user), ...(p.patient ? { patientId: p.patient } : {}) };
  const [rows, total] = await Promise.all([
    prisma.appointment.findMany({ where, include: { doctor: true }, take: p._count, orderBy: { startTime: "desc" } }),
    prisma.appointment.count({ where }),
  ]);
  await audit(req, { action: "FHIR_APPOINTMENT_SEARCH", entityType: "FHIR", patientId: p.patient, metadata: { count: rows.length } });
  return bundle(rows.map(toFhirAppointment), total, baseUrl);
}

export async function searchEncounters(req: Request, user: AuthUser, baseUrl: string) {
  if (user.role === "ADMIN") throw ApiError.forbidden("Clinical FHIR resources are restricted to clinicians");
  const p = parse(q, req.query);
  const where: Prisma.EncounterWhereInput = { patient: consentingPatients(user), ...(p.patient ? { patientId: p.patient } : {}) };
  const [rows, total] = await Promise.all([
    prisma.encounter.findMany({ where, include: { diagnoses: true }, take: p._count, orderBy: { createdAt: "desc" } }),
    prisma.encounter.count({ where }),
  ]);
  await audit(req, { action: "FHIR_ENCOUNTER_SEARCH", entityType: "FHIR", patientId: p.patient, metadata: { count: rows.length } });
  return bundle(rows.map(toFhirEncounter), total, baseUrl);
}

export async function searchObservations(req: Request, user: AuthUser, baseUrl: string) {
  if (user.role === "ADMIN") throw ApiError.forbidden("Clinical FHIR resources are restricted to clinicians");
  const p = parse(q, req.query);
  const where: Prisma.LabResultWhereInput = { labOrder: { patient: consentingPatients(user), ...(p.patient ? { patientId: p.patient } : {}) } };
  const [rows, total] = await Promise.all([
    prisma.labResult.findMany({ where, include: { labOrder: true }, take: p._count, orderBy: { resultedAt: "desc" } }),
    prisma.labResult.count({ where }),
  ]);
  await audit(req, { action: "FHIR_OBSERVATION_SEARCH", entityType: "FHIR", patientId: p.patient, metadata: { count: rows.length } });
  return bundle(rows.map(toFhirObservation), total, baseUrl);
}

/**
 * Export a patient's resources as a FHIR transaction bundle to an external server.
 * If FHIR_SERVER_URL is not configured the local mock adapter returns the bundle without sending it.
 */
export async function exportPatient(req: Request, user: AuthUser, id: string) {
  const patient = await prisma.patient.findFirst({ where: { id, isDeleted: false } });
  if (!patient) throw ApiError.notFound("Patient");
  await assertPatientAccess(req, user, id, user.role === "ADMIN" ? "demographics" : "clinical");
  await requireConsent(req, id, "DATA_SHARING");
  const appts = await prisma.appointment.findMany({ where: { patientId: id }, include: { doctor: true }, take: 50 });
  const resources = [toFhirPatient(patient), ...appts.map(toFhirAppointment)];
  const tx = { resourceType: "Bundle", type: "transaction", entry: resources.map((r) => ({ resource: r, request: { method: "PUT", url: `${r.resourceType}/${r.id}` } })) };
  let mode = "mock";
  let remoteStatus: number | undefined;
  if (env.FHIR_SERVER_URL) {
    mode = "external";
    try {
      const r = await fetch(env.FHIR_SERVER_URL, { method: "POST", headers: { "content-type": "application/fhir+json" }, body: JSON.stringify(tx), signal: AbortSignal.timeout(10000) });
      remoteStatus = r.status;
      if (!r.ok) throw new Error(`status ${r.status}`);
    } catch {
      await audit(req, { action: "FHIR_EXPORT_FAILED", entityType: "FHIR", entityId: id, patientId: id, outcome: "FAILURE" });
      throw new ApiError(502, "FHIR_EXPORT_FAILED", "External FHIR server did not accept the bundle");
    }
  }
  await audit(req, { action: "FHIR_EXPORTED", entityType: "FHIR", entityId: id, patientId: id, metadata: { mode, resources: resources.length } });
  return { mode, remoteStatus, resourceCount: resources.length, bundle: tx };
}
