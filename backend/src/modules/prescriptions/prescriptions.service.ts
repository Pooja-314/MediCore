import type { Prisma } from "@prisma/client";
import type { Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError, pageArgs, pageMeta, paginationSchema } from "../../utils/http";
import { requireConsent } from "../access";
import { audit } from "../audit/audit.service";
import { loadEncounter } from "../encounters/encounters.service";

const include = {
  medication: true,
  patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
  doctor: { select: { firstName: true, lastName: true } },
} satisfies Prisma.PrescriptionInclude;

export const listPrescriptionsSchema = paginationSchema.extend({ status: z.enum(["ACTIVE", "COMPLETED", "CANCELLED"]).optional(), patientId: z.string().uuid().optional() });

export async function listPrescriptions(user: AuthUser, q: z.infer<typeof listPrescriptionsSchema>) {
  const scope: Prisma.PrescriptionWhereInput =
    user.role === "PATIENT" ? { patientId: user.patientId ?? "none" } : user.role === "DOCTOR" ? { doctorId: user.doctorId ?? "none" } : {};
  const where: Prisma.PrescriptionWhereInput = { AND: [scope, q.status ? { status: q.status } : {}, q.patientId ? { patientId: q.patientId } : {}] };
  const [items, total] = await Promise.all([
    prisma.prescription.findMany({ where, include, orderBy: { createdAt: "desc" }, ...pageArgs(q) }),
    prisma.prescription.count({ where }),
  ]);
  return { data: items, meta: pageMeta(q, total) };
}

export const createPrescriptionSchema = z.object({
  encounterId: z.string().uuid(),
  medicationId: z.string().uuid(),
  dosage: z.string().trim().regex(/^\d+(\.\d+)?\s?(mg|mcg|g|ml|units?|tablets?|capsules?|puffs?|drops?)$/i, "Dosage must be an amount with a unit, e.g. 500 mg"),
  frequency: z.enum(["ONCE_DAILY", "TWICE_DAILY", "THREE_TIMES_DAILY", "FOUR_TIMES_DAILY", "EVERY_8_HOURS", "AS_NEEDED", "AT_BEDTIME"]),
  durationDays: z.number().int().min(1).max(365),
  instructions: z.string().max(500).optional(),
});

export async function createPrescription(req: Request, user: AuthUser, body: z.infer<typeof createPrescriptionSchema>, enc: Awaited<ReturnType<typeof loadEncounter>>) {
  if (enc.status !== "IN_PROGRESS") throw new ApiError(422, "ENCOUNTER_CLOSED", "Prescriptions can only be created during an in-progress encounter");
  await requireConsent(req, enc.patientId, "TREATMENT");
  const med = await prisma.medication.findUnique({ where: { id: body.medicationId } });
  if (!med || !med.isActive) throw ApiError.badRequest("Medication is not available in the formulary");
  const duplicate = await prisma.prescription.findFirst({ where: { patientId: enc.patientId, medicationId: med.id, status: "ACTIVE" } });
  if (duplicate) throw new ApiError(409, "DUPLICATE_PRESCRIPTION", `Patient already has an active prescription for ${med.name}`);
  const rx = await prisma.$transaction(async (tx) => {
    const p = await tx.prescription.create({ data: { ...body, patientId: enc.patientId, doctorId: user.doctorId! }, include });
    await audit(req, { action: "PRESCRIPTION_CREATED", entityType: "Prescription", entityId: p.id, patientId: enc.patientId, metadata: { medication: med.name } }, tx);
    return p;
  });
  return rx;
}

export const changePrescriptionStatusSchema = z.object({ status: z.enum(["COMPLETED", "CANCELLED"]) });

export async function changePrescriptionStatus(req: Request, user: AuthUser, id: string, { status }: z.infer<typeof changePrescriptionStatusSchema>) {
  const rx = await prisma.prescription.findUnique({ where: { id } });
  if (!rx) throw ApiError.notFound("Prescription");
  if (rx.doctorId !== user.doctorId) throw ApiError.forbidden();
  if (rx.status !== "ACTIVE") throw new ApiError(422, "INVALID_TRANSITION", `Prescription is already ${rx.status}`);
  const u = await prisma.prescription.update({ where: { id }, data: { status }, include });
  await audit(req, { action: `PRESCRIPTION_${status}`, entityType: "Prescription", entityId: id, patientId: rx.patientId });
  return u;
}

export function listMedications() {
  return prisma.medication.findMany({ where: { isActive: true }, orderBy: { name: "asc" } });
}
