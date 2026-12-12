import type { Request } from "express";
import type { ConsentType, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { ApiError } from "../utils/http";
import type { AuthUser } from "../middleware/auth";
import { audit } from "./audit/audit.service";

export type AccessLevel = "demographics" | "clinical";

const CLINICAL_ROLES = new Set(["DOCTOR", "NURSE", "PATIENT"]);

/** Prisma filter restricting which patients a user may see in lists. */
export function patientScope(user: AuthUser): Prisma.PatientWhereInput {
  switch (user.role) {
    case "PATIENT":
      return { id: user.patientId ?? "00000000-0000-0000-0000-000000000000" };
    case "DOCTOR":
      return {
        OR: [{ appointments: { some: { doctorId: user.doctorId } } }, { encounters: { some: { doctorId: user.doctorId } } }],
      };
    default:
      return {};
  }
}

export async function isAssignedDoctor(doctorId: string | undefined, patientId: string) {
  if (!doctorId) return false;
  const [a, e] = await Promise.all([
    prisma.appointment.count({ where: { doctorId, patientId } }),
    prisma.encounter.count({ where: { doctorId, patientId } }),
  ]);
  return a + e > 0;
}

/**
 * Record-level authorization (IDOR protection). Throws 403 and writes a DENIED audit event
 * when the user has no relationship to the patient record at the required level.
 */
export async function assertPatientAccess(req: Request, user: AuthUser, patientId: string, level: AccessLevel) {
  let allowed = false;
  if (user.role === "PATIENT") allowed = user.patientId === patientId;
  else if (user.role === "DOCTOR") allowed = await isAssignedDoctor(user.doctorId, patientId);
  else if (user.role === "NURSE") allowed = true;
  else allowed = level === "demographics"; // receptionist, lab, billing, admin: demographics only
  if (level === "clinical" && !CLINICAL_ROLES.has(user.role)) allowed = false;

  if (!allowed) {
    await audit(req, { action: "PATIENT_ACCESS_DENIED", entityType: "Patient", entityId: patientId, patientId, outcome: "DENIED", metadata: { level } });
    throw ApiError.forbidden("You are not authorized to access this patient's records");
  }
}

export async function hasConsent(patientId: string, type: ConsentType) {
  const c = await prisma.consent.findUnique({ where: { patientId_type: { patientId, type } } });
  return !!c && c.status === "GRANTED" && (!c.expiresAt || c.expiresAt > new Date());
}

export async function requireConsent(req: Request, patientId: string, type: ConsentType) {
  if (!(await hasConsent(patientId, type))) {
    await audit(req, { action: "CONSENT_MISSING", entityType: "Consent", entityId: type, patientId, outcome: "DENIED" });
    throw new ApiError(403, "CONSENT_REQUIRED", `Active ${type} consent is required for this patient`);
  }
}
