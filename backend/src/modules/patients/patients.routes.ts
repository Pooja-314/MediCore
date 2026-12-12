import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { ApiError, asyncHandler, idParam, ok, pageArgs, pageMeta, paginationSchema, parse } from "../../utils/http";
import { assertPatientAccess, patientScope } from "../access";
import { audit } from "../audit/audit.service";
import { generateMrn, patientSelect } from "./patients.service";

export const patientsRouter = Router();
patientsRouter.use(authenticate);

const phone = z.string().trim().regex(/^[+\d][\d\s-]{6,19}$/, "Invalid phone number");
const patientBody = z.object({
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
const clean = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === "" ? null : v])) as T;

patientsRouter.get(
  "/",
  authorize("patient:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const q = parse(
      paginationSchema.extend({ search: z.string().max(100).optional(), gender: z.enum(["MALE", "FEMALE", "OTHER", "UNKNOWN"]).optional(), bloodGroup: z.string().max(3).optional() }),
      req.query,
    );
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
    ok(res, items, 200, pageMeta(q, total));
  }),
);

patientsRouter.post(
  "/",
  authorize("patient:create"),
  asyncHandler(async (req, res) => {
    const body = clean(parse(patientBody, req.body));
    const patient = await prisma.$transaction(async (tx) => {
      const p = await tx.patient.create({ data: { ...body, mrn: generateMrn() } as any, select: patientSelect });
      await audit(req, { action: "PATIENT_CREATED", entityType: "Patient", entityId: p.id, patientId: p.id }, tx);
      return p;
    });
    ok(res, patient, 201);
  }),
);

patientsRouter.get(
  "/:id",
  authorize("patient:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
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
    ok(res, { ...patient, appointments, encounters, labOrders, consents, access: { clinical } });
  }),
);

patientsRouter.put(
  "/:id",
  authorize("patient:update"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    if (user.role === "PATIENT" && user.patientId !== id) await assertPatientAccess(req, user, id, "demographics");
    const exists = await prisma.patient.findFirst({ where: { id, isDeleted: false } });
    if (!exists) throw ApiError.notFound("Patient");
    const body = clean(parse(patientBody.partial(), req.body));
    const updated = await prisma.$transaction(async (tx) => {
      const p = await tx.patient.update({ where: { id }, data: body as any, select: patientSelect });
      await audit(req, { action: "PATIENT_UPDATED", entityType: "Patient", entityId: id, patientId: id, metadata: { fields: Object.keys(body) } }, tx);
      return p;
    });
    ok(res, updated);
  }),
);

/** Soft delete: clinical records are retained; patient is hidden from lists. */
patientsRouter.delete(
  "/:id",
  authorize("patient:delete"),
  asyncHandler(async (req, res) => {
    const id = idParam(req);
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
    ok(res, { id, archived: true });
  }),
);
