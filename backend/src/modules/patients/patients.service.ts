import { randomInt } from "crypto";
import { type Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError, pageArgs, pageMeta, paginationSchema, parse } from "../../utils/http";
import { assertPatientAccess, patientScope } from "../access";
import { audit } from "../audit/audit.service";

export function generateMrn() {
  const d = new Date();
  return `MRN-${d.getUTCFullYear()}${String(randomInt(0, 1e6)).padStart(6, "0")}`;
}

const DEMOGRAPHIC_FIELDS = {
  id: true,
  mrn: true,
  firstName: true,
  lastName: true,
  dateOfBirth: true,
  gender: true,
  phone: true,
  email: true,
  address: true,
  bloodGroup: true,
  emergencyContactName: true,
  emergencyContactPhone: true,
  createdAt: true,
  updatedAt: true,
} as const;
export const patientSelect = DEMOGRAPHIC_FIELDS;

const phone = z.string().trim().regex(/^[+\d][\d\s-]{6,19}$/, "Invalid phone number");

export const patientBody = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  dateOfBirth: z.coerce.date().max(new Date(), "Date of birth cannot be in the future").min(new Date("1900-01-01")),
  gender: z.enum(["MALE", "FEMALE", "OTHER", "UNKNOWN"]),
  phone: phone.optional().or(z.literal("")),
  email: z.string().email().optional().or(z.literal("")),
  address: z.string().max(300).optional(),
  bloodGroup: z.enum(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]).optional().or(z.literal("")),
  emergencyContactName: z.string().max(120).optional(),
  emergencyContactPhone: phone.optional().or(z.literal("")),
});

export const clean = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === "" ? null : v])) as T;

export const listPatientsSchema = paginationSchema.extend({ search: z.string().max(100).optional(), gender: z.enum(["MALE", "FEMALE", "OTHER", "UNKNOWN"]).optional(), bloodGroup: z.string().max(3).optional() });

export async function listPatients(user: AuthUser, q: z.infer<typeof listPatientsSchema>) {
  const where = {
    AND: [
      { isDeleted: false },
      patientScope(user),
      q.gender ? { gender: q.gender } : {},
      q.bloodGroup ? { bloodGroup: q.bloodGroup } : {},
      q.search
        ? {
          OR: [
            { firstName: { contains: q.search, mode: "insensitive" as const } },
            { lastName: { contains: q.search, mode: "insensitive" as const } },
            { mrn: { contains: q.search, mode: "insensitive" as const } },
            { phone: { contains: q.search } },
          ],
        }
        : {},
    ],
  };
  const [items, total] = await Promise.all([
    prisma.patient.findMany({ where, select: patientSelect, orderBy: { createdAt: "desc" }, ...pageArgs(q) }),
    prisma.patient.count({ where }),
  ]);
  return { data: items, meta: pageMeta(q, total) };
}

export async function createPatient(req: Request, body: z.infer<typeof patientBody>) {
  const patient = await prisma.$transaction(async (tx) => {
    const p = await tx.patient.create({ data: { ...body, mrn: generateMrn() } as any, select: patientSelect });
    await audit(req, { action: "PATIENT_CREATED", entityType: "Patient", entityId: p.id, patientId: p.id }, tx);
    return p;
  });
  return patient;
}

export async function getPatientRecord(req: Request, user: AuthUser, id: string) {
  const patient = await prisma.patient.findFirst({ where: { id, isDeleted: false }, select: patientSelect });
  if (!patient) throw ApiError.notFound("Patient");
  await assertPatientAccess(req, user, id, "demographics");

  const clinical = ["DOCTOR", "NURSE", "PATIENT"].includes(user.role);
  const showAppointments = user.role !== "LAB_TECHNICIAN" && user.role !== "BILLING_OFFICER";
  const [appointments, encounters, labOrders, consents] = await Promise.all([
    showAppointments
      ? prisma.appointment.findMany({
        where: { patientId: id },
        orderBy: { startTime: "desc" },
        take: 50,
        include: { doctor: { select: { firstName: true, lastName: true } }, department: { select: { name: true } } },
      })
      : [],
    clinical
      ? prisma.encounter.findMany({
        where: { patientId: id },
        orderBy: { createdAt: "desc" },
        take: 50,
        include: { diagnoses: true, doctor: { select: { firstName: true, lastName: true } } },
      })
      : [],
    clinical || user.role === "LAB_TECHNICIAN"
      ? prisma.labOrder.findMany({ where: { patientId: id }, orderBy: { orderedAt: "desc" }, take: 50, include: { results: clinical } })
      : [],
    ["PATIENT", "RECEPTIONIST", "DOCTOR", "NURSE", "ADMIN"].includes(user.role) ? prisma.consent.findMany({ where: { patientId: id } }) : [],
  ]);
  await audit(req, { action: "PATIENT_VIEWED", entityType: "Patient", entityId: id, patientId: id, metadata: { clinical } });
  return { ...patient, appointments, encounters, labOrders, consents, access: { clinical } };
}

export async function updatePatient(req: Request, user: AuthUser, id: string) {
  if (user.role === "PATIENT" && user.patientId !== id) await assertPatientAccess(req, user, id, "demographics");
  const exists = await prisma.patient.findFirst({ where: { id, isDeleted: false } });
  if (!exists) throw ApiError.notFound("Patient");
  const body = clean(parse(patientBody.partial(), req.body));
  const updated = await prisma.$transaction(async (tx) => {
    const p = await tx.patient.update({ where: { id }, data: body as any, select: patientSelect });
    await audit(req, { action: "PATIENT_UPDATED", entityType: "Patient", entityId: id, patientId: id, metadata: { fields: Object.keys(body) } }, tx);
    return p;
  });
  return updated;
}

/** Soft delete: clinical records are retained; patient is hidden from lists. */
export async function archivePatient(req: Request, id: string) {
  const exists = await prisma.patient.findFirst({ where: { id, isDeleted: false } });
  if (!exists) throw ApiError.notFound("Patient");
  await prisma.$transaction(async (tx) => {
    await tx.patient.update({ where: { id }, data: { isDeleted: true, deletedAt: new Date() } });
    await tx.appointment.updateMany({
      where: { patientId: id, status: { in: ["SCHEDULED", "CONFIRMED"] }, startTime: { gt: new Date() } },
      data: { status: "CANCELLED", cancellationReason: "Patient record archived" },
    });
    await audit(req, { action: "PATIENT_ARCHIVED", entityType: "Patient", entityId: id, patientId: id }, tx);
  });
  return { id, archived: true };
}
