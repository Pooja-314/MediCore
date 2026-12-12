import { Router, type Request } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { authenticate, authorize, requireUser, type AuthUser } from "../../middleware/auth";
import { ApiError, asyncHandler, idParam, ok, pageArgs, pageMeta, paginationSchema, parse } from "../../utils/http";
import { audit } from "../audit/audit.service";
import { ACTIVE_STATUSES, assertTransition, bookAppointment, offerToWaitlist, validateWorkingHours } from "./appointments.service";
import { enqueueNotification } from "../notifications/notifications.service";

export const appointmentsRouter = Router();
appointmentsRouter.use(authenticate);

const include = {
  patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
  doctor: { select: { id: true, firstName: true, lastName: true, specialization: true, timezone: true } },
  department: { select: { id: true, name: true } },
  encounter: { select: { id: true, status: true } },
} satisfies Prisma.AppointmentInclude;

function scope(user: AuthUser): Prisma.AppointmentWhereInput {
  if (user.role === "PATIENT") return { patientId: user.patientId ?? "none" };
  if (user.role === "DOCTOR") return { doctorId: user.doctorId ?? "none" };
  return {};
}

async function loadScoped(req: Request, user: AuthUser, id: string) {
  const appt = await prisma.appointment.findUnique({ where: { id }, include });
  if (!appt) throw ApiError.notFound("Appointment");
  const allowed =
    (user.role === "PATIENT" && appt.patientId === user.patientId) ||
    (user.role === "DOCTOR" && appt.doctorId === user.doctorId) ||
    ["RECEPTIONIST", "NURSE", "ADMIN"].includes(user.role);
  if (!allowed) {
    await audit(req, { action: "APPOINTMENT_ACCESS_DENIED", entityType: "Appointment", entityId: id, patientId: appt.patientId, outcome: "DENIED" });
    throw ApiError.forbidden("You are not authorized to access this appointment");
  }
  return appt;
}

appointmentsRouter.get(
  "/",
  authorize("appointment:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const q = parse(
      paginationSchema.extend({
        status: z.enum(["SCHEDULED", "CONFIRMED", "CHECKED_IN", "COMPLETED", "CANCELLED", "NO_SHOW"]).optional(),
        doctorId: z.string().uuid().optional(),
        patientId: z.string().uuid().optional(),
        departmentId: z.string().uuid().optional(),
        from: z.coerce.date().optional(),
        to: z.coerce.date().optional(),
        upcoming: z.enum(["true", "false"]).optional(),
      }),
      req.query,
    );
    const where: Prisma.AppointmentWhereInput = {
      AND: [
        scope(user),
        q.status ? { status: q.status } : {},
        q.doctorId ? { doctorId: q.doctorId } : {},
        q.patientId ? { patientId: q.patientId } : {},
        q.departmentId ? { departmentId: q.departmentId } : {},
        q.from || q.to ? { startTime: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {},
        q.upcoming === "true" ? { startTime: { gte: new Date() }, status: { in: [...ACTIVE_STATUSES] } } : {},
      ],
    };
    const [items, total] = await Promise.all([
      prisma.appointment.findMany({ where, include, orderBy: { startTime: q.upcoming === "true" ? "asc" : "desc" }, ...pageArgs(q) }),
      prisma.appointment.count({ where }),
    ]);
    ok(res, items, 200, pageMeta(q, total));
  }),
);

const createSchema = z.object({
  patientId: z.string().uuid(),
  doctorId: z.string().uuid(),
  departmentId: z.string().uuid().optional(),
  startTime: z.coerce.date(),
  endTime: z.coerce.date().optional(),
  reason: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(1000).optional(),
});

appointmentsRouter.post(
  "/",
  authorize("appointment:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(createSchema, req.body);
    if (user.role === "PATIENT" && body.patientId !== user.patientId) {
      await audit(req, { action: "APPOINTMENT_CREATE_DENIED", entityType: "Appointment", patientId: body.patientId, outcome: "DENIED" });
      throw ApiError.forbidden("Patients can only book appointments for themselves");
    }
    const key = req.header("idempotency-key")?.slice(0, 100);
    const { appointment, replayed } = await bookAppointment(req, { ...body, idempotencyKey: key }, user.id);
    const full = await prisma.appointment.findUnique({ where: { id: appointment.id }, include });
    res.setHeader("Idempotent-Replayed", String(replayed));
    ok(res, full, replayed ? 200 : 201);
  }),
);

appointmentsRouter.get(
  "/:id",
  authorize("appointment:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const appt = await loadScoped(req, user, idParam(req));
    ok(res, appt);
  }),
);

const updateSchema = z.object({
  startTime: z.coerce.date().optional(),
  endTime: z.coerce.date().optional(),
  reason: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(1000).optional(),
});

/** Reschedule (and/or edit reason/notes). Re-runs working-hours and conflict checks under the doctor lock. */
appointmentsRouter.put(
  "/:id",
  authorize("appointment:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const body = parse(updateSchema, req.body);
    const appt = await loadScoped(req, user, id);
    if (!ACTIVE_STATUSES.includes(appt.status as any) || appt.status === "CHECKED_IN")
      throw new ApiError(422, "INVALID_TRANSITION", `A ${appt.status} appointment cannot be modified`);
    const doctor = await prisma.doctor.findUniqueOrThrow({ where: { id: appt.doctorId } });
    const start = body.startTime ?? appt.startTime;
    const end = body.endTime ?? (body.startTime ? new Date(start.getTime() + (appt.endTime.getTime() - appt.startTime.getTime())) : appt.endTime);
    const rescheduled = !!body.startTime || !!body.endTime;
    if (rescheduled) validateWorkingHours(doctor, start, end);

    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${doctor.id}))`;
      if (rescheduled) {
        const conflict = await tx.appointment.findFirst({
          where: { id: { not: id }, doctorId: doctor.id, status: { in: [...ACTIVE_STATUSES] }, startTime: { lt: end }, endTime: { gt: start } },
        });
        if (conflict) throw new ApiError(409, "APPOINTMENT_CONFLICT", "The doctor already has an appointment in this time slot");
      }
      const u = await tx.appointment.update({ where: { id }, data: { startTime: start, endTime: end, reason: body.reason, notes: body.notes }, include });
      await audit(req, { action: rescheduled ? "APPOINTMENT_RESCHEDULED" : "APPOINTMENT_UPDATED", entityType: "Appointment", entityId: id, patientId: appt.patientId, metadata: { from: appt.startTime.toISOString(), to: start.toISOString() } }, tx);
      if (rescheduled)
        await enqueueNotification(tx, {
          key: `appointment:${id}:rescheduled:${start.toISOString()}`,
          channel: "EMAIL",
          recipient: "patient@synthetic.local",
          subject: "Appointment rescheduled",
          body: `Your appointment was moved to ${start.toISOString()}.`,
        });
      return u;
    });
    ok(res, updated);
  }),
);

appointmentsRouter.patch(
  "/:id/cancel",
  authorize("appointment:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body ?? {});
    const appt = await loadScoped(req, user, id);
    if (appt.status === "CANCELLED") return ok(res, appt); // idempotent
    assertTransition(appt.status, "CANCELLED");
    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.appointment.update({ where: { id }, data: { status: "CANCELLED", cancellationReason: reason }, include });
      await audit(req, { action: "APPOINTMENT_CANCELLED", entityType: "Appointment", entityId: id, patientId: appt.patientId, metadata: { reason } }, tx);
      await enqueueNotification(tx, {
        key: `appointment:${id}:cancelled`,
        channel: "EMAIL",
        recipient: "patient@synthetic.local",
        subject: "Appointment cancelled",
        body: `Your appointment on ${appt.startTime.toISOString()} was cancelled.`,
      });
      if (appt.startTime > new Date()) await offerToWaitlist(tx, u);
      return u;
    });
    ok(res, updated);
  }),
);

appointmentsRouter.patch(
  "/:id/status",
  authorize("appointment:checkin", "encounter:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const { status } = parse(z.object({ status: z.enum(["CONFIRMED", "CHECKED_IN", "COMPLETED", "NO_SHOW"]) }), req.body);
    const appt = await loadScoped(req, user, id);
    assertTransition(appt.status, status);
    const data: Prisma.AppointmentUpdateInput = { status };
    if (status === "CHECKED_IN") data.checkedInAt = new Date();
    if (status === "COMPLETED") data.seenAt = appt.seenAt ?? new Date();
    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.appointment.update({ where: { id }, data, include });
      await audit(req, { action: `APPOINTMENT_${status}`, entityType: "Appointment", entityId: id, patientId: appt.patientId }, tx);
      return u;
    });
    ok(res, updated);
  }),
);

/* ------------------------------ Waiting list ------------------------------ */
export const waitlistRouter = Router();
waitlistRouter.use(authenticate);

waitlistRouter.get(
  "/",
  authorize("waitlist:manage"),
  asyncHandler(async (_req, res) => {
    const items = await prisma.waitlistEntry.findMany({
      where: { status: { in: ["WAITING", "OFFERED"] } },
      orderBy: { createdAt: "asc" },
      include: { patient: { select: { firstName: true, lastName: true, mrn: true } }, department: { select: { name: true } }, doctor: { select: { firstName: true, lastName: true } } },
    });
    ok(res, items);
  }),
);

waitlistRouter.post(
  "/",
  authorize("waitlist:manage"),
  asyncHandler(async (req, res) => {
    const body = parse(
      z.object({ patientId: z.string().uuid(), departmentId: z.string().uuid(), doctorId: z.string().uuid().optional(), preferredDate: z.coerce.date(), notes: z.string().max(300).optional() }),
      req.body,
    );
    const dup = await prisma.waitlistEntry.findFirst({ where: { patientId: body.patientId, departmentId: body.departmentId, status: { in: ["WAITING", "OFFERED"] } } });
    if (dup) throw ApiError.conflict("Patient is already on the waiting list for this department");
    const entry = await prisma.waitlistEntry.create({ data: body });
    await audit(req, { action: "WAITLIST_ADDED", entityType: "WaitlistEntry", entityId: entry.id, patientId: body.patientId });
    ok(res, entry, 201);
  }),
);

waitlistRouter.patch(
  "/:id",
  authorize("waitlist:manage"),
  asyncHandler(async (req, res) => {
    const id = idParam(req);
    const { status } = parse(z.object({ status: z.enum(["WAITING", "OFFERED", "BOOKED", "REMOVED"]) }), req.body);
    const entry = await prisma.waitlistEntry.update({ where: { id }, data: { status } });
    await audit(req, { action: "WAITLIST_UPDATED", entityType: "WaitlistEntry", entityId: id, patientId: entry.patientId, metadata: { status } });
    ok(res, entry);
  }),
);
