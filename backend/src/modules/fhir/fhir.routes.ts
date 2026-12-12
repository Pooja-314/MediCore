import { Router, type Response } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { env } from "../../config/env";
import { authenticate, authorize, requireUser, type AuthUser } from "../../middleware/auth";
import { ApiError, asyncHandler, idParam, parse } from "../../utils/http";
import { assertPatientAccess, patientScope, requireConsent } from "../access";
import { audit } from "../audit/audit.service";
import { bundle, toFhirAppointment, toFhirEncounter, toFhirObservation, toFhirPatient } from "./fhir.mappers";

export const fhirRouter = Router();
fhirRouter.use(authenticate);

const q = z.object({ patient: z.string().uuid().optional(), _count: z.coerce.number().int().min(1).max(100).default(50) });
const send = (res: Response, body: unknown, status = 200) => res.status(status).type("application/fhir+json").send(JSON.stringify(body));
const base = (req: any) => `${req.protocol}://${req.get("host")}/api/fhir`;

/** Only patients the user may see AND who granted DATA_SHARING consent are exposed through FHIR. */
function consentingPatients(user: AuthUser): Prisma.PatientWhereInput {
  return { AND: [patientScope(user), { isDeleted: false }, { consents: { some: { type: "DATA_SHARING", status: "GRANTED" } } }] };
}

fhirRouter.get(
  "/metadata",
  asyncHandler(async (_req, res) => {
    send(res, {
      resourceType: "CapabilityStatement",
      status: "active",
      kind: "instance",
      fhirVersion: "4.0.1",
      format: ["application/fhir+json"],
      software: { name: "MediCore local FHIR facade (synthetic data)" },
      rest: [{ mode: "server", resource: ["Patient", "Appointment", "Encounter", "Observation"].map((type) => ({ type, interaction: [{ code: "read" }, { code: "search-type" }] })) }],
    });
  }),
);

fhirRouter.get(
  "/Patient",
  authorize("fhir:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const p = parse(q, req.query);
    const where = consentingPatients(user);
    const [rows, total] = await Promise.all([prisma.patient.findMany({ where, take: p._count, orderBy: { createdAt: "desc" } }), prisma.patient.count({ where })]);
    await audit(req, { action: "FHIR_PATIENT_SEARCH", entityType: "FHIR", metadata: { count: rows.length } });
    send(res, bundle(rows.map(toFhirPatient), total, base(req)));
  }),
);

fhirRouter.get(
  "/Patient/:id",
  authorize("fhir:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const patient = await prisma.patient.findFirst({ where: { id, isDeleted: false } });
    if (!patient) throw ApiError.notFound("Patient");
    await assertPatientAccess(req, user, id, user.role === "ADMIN" ? "demographics" : "clinical");
    await requireConsent(req, id, "DATA_SHARING");
    await audit(req, { action: "FHIR_PATIENT_READ", entityType: "FHIR", entityId: id, patientId: id });
    send(res, toFhirPatient(patient));
  }),
);

fhirRouter.get(
  "/Appointment",
  authorize("fhir:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const p = parse(q, req.query);
    const where: Prisma.AppointmentWhereInput = { patient: consentingPatients(user), ...(p.patient ? { patientId: p.patient } : {}) };
    const [rows, total] = await Promise.all([
      prisma.appointment.findMany({ where, include: { doctor: true }, take: p._count, orderBy: { startTime: "desc" } }),
      prisma.appointment.count({ where }),
    ]);
    await audit(req, { action: "FHIR_APPOINTMENT_SEARCH", entityType: "FHIR", patientId: p.patient, metadata: { count: rows.length } });
    send(res, bundle(rows.map(toFhirAppointment), total, base(req)));
  }),
);

fhirRouter.get(
  "/Encounter",
  authorize("fhir:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    if (user.role === "ADMIN") throw ApiError.forbidden("Clinical FHIR resources are restricted to clinicians");
    const p = parse(q, req.query);
    const where: Prisma.EncounterWhereInput = { patient: consentingPatients(user), ...(p.patient ? { patientId: p.patient } : {}) };
    const [rows, total] = await Promise.all([
      prisma.encounter.findMany({ where, include: { diagnoses: true }, take: p._count, orderBy: { createdAt: "desc" } }),
      prisma.encounter.count({ where }),
    ]);
    await audit(req, { action: "FHIR_ENCOUNTER_SEARCH", entityType: "FHIR", patientId: p.patient, metadata: { count: rows.length } });
    send(res, bundle(rows.map(toFhirEncounter), total, base(req)));
  }),
);

fhirRouter.get(
  "/Observation",
  authorize("fhir:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    if (user.role === "ADMIN") throw ApiError.forbidden("Clinical FHIR resources are restricted to clinicians");
    const p = parse(q, req.query);
    const where: Prisma.LabResultWhereInput = { labOrder: { patient: consentingPatients(user), ...(p.patient ? { patientId: p.patient } : {}) } };
    const [rows, total] = await Promise.all([
      prisma.labResult.findMany({ where, include: { labOrder: true }, take: p._count, orderBy: { resultedAt: "desc" } }),
      prisma.labResult.count({ where }),
    ]);
    await audit(req, { action: "FHIR_OBSERVATION_SEARCH", entityType: "FHIR", patientId: p.patient, metadata: { count: rows.length } });
    send(res, bundle(rows.map(toFhirObservation), total, base(req)));
  }),
);

/**
 * Export a patient's resources as a FHIR transaction bundle to an external server.
 * If FHIR_SERVER_URL is not configured the local mock adapter returns the bundle without sending it.
 */
fhirRouter.post(
  "/export/Patient/:id",
  authorize("fhir:export"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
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
    send(res, { mode, remoteStatus, resourceCount: resources.length, bundle: tx });
  }),
);
