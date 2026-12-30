import { Prisma, type Appointment, type Doctor } from "@prisma/client";
import { type Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError, pageArgs, pageMeta, paginationSchema } from "../../utils/http";
import { utcToZoned, zonedToUtc } from "../../utils/time";
import { audit } from "../audit/audit.service";
import { enqueueNotification } from "../notifications/notifications.service";

export const ACTIVE_STATUSES = ["SCHEDULED", "CONFIRMED", "CHECKED_IN"] as const;
const WORKING_DAYS = new Set([1, 2, 3, 4, 5, 6]); // Mon–Sat

/** Validates a requested slot against doctor working hours in the doctor's own time zone. */
export function validateWorkingHours(doctor: Doctor, start: Date, end: Date) {
  if (end <= start) throw ApiError.badRequest("End time must be after start time");
  const mins = (end.getTime() - start.getTime()) / 60000;
  if (mins < 10 || mins > 240) throw ApiError.badRequest("Appointment duration must be between 10 and 240 minutes");
  if (start.getTime() < Date.now() - 60_000) throw ApiError.badRequest("Appointments cannot be scheduled in the past");
  const s = utcToZoned(start, doctor.timezone);
  const e = utcToZoned(end, doctor.timezone);
  if (!WORKING_DAYS.has(s.weekday)) throw new ApiError(422, "OUTSIDE_WORKING_HOURS", "The doctor does not work on this day");
  if (s.dateStr !== e.dateStr || s.minutes < doctor.workdayStartMin || e.minutes > doctor.workdayEndMin) {
    throw new ApiError(422, "OUTSIDE_WORKING_HOURS", "The requested time is outside the doctor's working hours", {
      timezone: doctor.timezone,
      workday: `${fmt(doctor.workdayStartMin)}-${fmt(doctor.workdayEndMin)}`,
    });
  }
}
const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Free slots for a doctor on a local date (YYYY-MM-DD in the doctor's time zone). */
export async function availableSlots(doctorId: string, dateStr: string) {
  const doctor = await prisma.doctor.findUnique({ where: { id: doctorId } });
  if (!doctor) throw ApiError.notFound("Doctor");
  const dayStart = zonedToUtc(dateStr, 0, doctor.timezone);
  const dayEnd = zonedToUtc(dateStr, 24 * 60, doctor.timezone);
  const weekday = utcToZoned(zonedToUtc(dateStr, 12 * 60, doctor.timezone), doctor.timezone).weekday;
  if (!WORKING_DAYS.has(weekday)) return { doctor, timezone: doctor.timezone, slots: [] as { start: string; end: string; }[] };
  const booked = await prisma.appointment.findMany({
    where: { doctorId, status: { in: [...ACTIVE_STATUSES] }, startTime: { lt: dayEnd }, endTime: { gt: dayStart } },
    select: { startTime: true, endTime: true },
  });
  const slots: { start: string; end: string; }[] = [];
  for (let m = doctor.workdayStartMin; m + doctor.slotMinutes <= doctor.workdayEndMin; m += doctor.slotMinutes) {
    const s = zonedToUtc(dateStr, m, doctor.timezone);
    const e = new Date(s.getTime() + doctor.slotMinutes * 60000);
    if (s.getTime() < Date.now()) continue;
    if (booked.some((b) => b.startTime < e && b.endTime > s)) continue;
    slots.push({ start: s.toISOString(), end: e.toISOString() });
  }
  return { doctor, timezone: doctor.timezone, slots };
}

export interface BookingInput {
  patientId: string;
  doctorId: string;
  departmentId?: string;
  startTime: Date;
  endTime?: Date;
  reason?: string;
  notes?: string;
  idempotencyKey?: string;
}

/**
 * Books an appointment atomically.
 * Concurrency: a transaction-scoped advisory lock serializes bookings per doctor, the overlap check runs
 * inside the lock, and a PostgreSQL EXCLUSION constraint is the final guard against overlapping ranges.
 * Idempotency: a repeated Idempotency-Key returns the original appointment instead of creating a duplicate.
 */
export async function bookAppointment(req: Request | null, input: BookingInput, actorId: string): Promise<{ appointment: Appointment; replayed: boolean; }> {
  if (input.idempotencyKey) {
    const existing = await prisma.appointment.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) {
      if (existing.patientId !== input.patientId || existing.doctorId !== input.doctorId)
        throw ApiError.conflict("Idempotency key was already used for a different request");
      return { appointment: existing, replayed: true };
    }
  }
  const [doctor, patient] = await Promise.all([
    prisma.doctor.findUnique({ where: { id: input.doctorId } }),
    prisma.patient.findFirst({ where: { id: input.patientId, isDeleted: false } }),
  ]);
  if (!doctor) throw ApiError.notFound("Doctor");
  if (!patient) throw ApiError.notFound("Patient");
  if (input.departmentId && input.departmentId !== doctor.departmentId) throw ApiError.badRequest("Doctor does not belong to the selected department");
  const start = input.startTime;
  const end = input.endTime ?? new Date(start.getTime() + doctor.slotMinutes * 60000);
  validateWorkingHours(doctor, start, end);

  try {
    const appointment = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${doctor.id}))`;
      const conflict = await tx.appointment.findFirst({
        where: { doctorId: doctor.id, status: { in: [...ACTIVE_STATUSES] }, startTime: { lt: end }, endTime: { gt: start } },
        select: { id: true, startTime: true, endTime: true },
      });
      if (conflict) throw new ApiError(409, "APPOINTMENT_CONFLICT", "The doctor already has an appointment in this time slot", { conflictingAppointmentId: conflict.id });
      const patientClash = await tx.appointment.findFirst({
        where: { patientId: patient.id, status: { in: [...ACTIVE_STATUSES] }, startTime: { lt: end }, endTime: { gt: start } },
        select: { id: true },
      });
      if (patientClash) throw new ApiError(409, "PATIENT_DOUBLE_BOOKED", "The patient already has an appointment at this time");
      const appt = await tx.appointment.create({
        data: {
          patientId: patient.id,
          doctorId: doctor.id,
          departmentId: doctor.departmentId,
          startTime: start,
          endTime: end,
          reason: input.reason,
          notes: input.notes,
          idempotencyKey: input.idempotencyKey,
          createdById: actorId,
        },
      });
      await audit(req, { action: "APPOINTMENT_CREATED", entityType: "Appointment", entityId: appt.id, patientId: patient.id, metadata: { doctorId: doctor.id, start: start.toISOString() } }, tx);
      await enqueueNotification(tx, {
        key: `appointment:${appt.id}:created`,
        channel: "EMAIL",
        recipient: patient.email ?? patient.phone ?? "unknown@synthetic.local",
        subject: "Appointment scheduled",
        body: `Your appointment with Dr. ${doctor.lastName} is scheduled for ${start.toISOString()}.`,
        userId: patient.userId,
      });
      return appt;
    });
    return { appointment, replayed: false };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && input.idempotencyKey) {
      const existing = await prisma.appointment.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) return { appointment: existing, replayed: true };
    }
    if (e instanceof Error && /23P01|appointments_no_overlap/.test(e.message)) {
      throw new ApiError(409, "APPOINTMENT_CONFLICT", "The doctor already has an appointment in this time slot");
    }
    throw e;
  }
}

const TRANSITIONS: Record<string, string[]> = {
  SCHEDULED: ["CONFIRMED", "CHECKED_IN", "CANCELLED", "NO_SHOW"],
  CONFIRMED: ["CHECKED_IN", "CANCELLED", "NO_SHOW"],
  CHECKED_IN: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
  NO_SHOW: [],
};
export function assertTransition(from: string, to: string) {
  if (!TRANSITIONS[from]?.includes(to)) throw new ApiError(422, "INVALID_TRANSITION", `Cannot change appointment status from ${from} to ${to}`);
}

/** After a cancellation, offer the freed capacity to the oldest waiting patient in that department. */
export async function offerToWaitlist(tx: Prisma.TransactionClient, appt: Appointment) {
  const entry = await tx.waitlistEntry.findFirst({
    where: { departmentId: appt.departmentId, status: "WAITING", OR: [{ doctorId: null }, { doctorId: appt.doctorId }] },
    orderBy: { createdAt: "asc" },
    include: { patient: true },
  });
  if (!entry) return null;
  await tx.waitlistEntry.update({ where: { id: entry.id }, data: { status: "OFFERED" } });
  await enqueueNotification(tx, {
    key: `waitlist:${entry.id}:offer:${appt.id}`,
    channel: "SMS",
    recipient: entry.patient.phone ?? entry.patient.email ?? "unknown",
    subject: "Appointment slot available",
    body: `A slot opened on ${appt.startTime.toISOString()}. Contact reception to book.`,
    userId: entry.patient.userId,
  });
  return entry.id;
}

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

export async function loadScoped(req: Request, user: AuthUser, id: string) {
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

export const createSchema = z.object({
  patientId: z.string().uuid(),
  doctorId: z.string().uuid(),
  departmentId: z.string().uuid().optional(),
  startTime: z.coerce.date(),
  endTime: z.coerce.date().optional(),
  reason: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const updateSchema = z.object({
  startTime: z.coerce.date().optional(),
  endTime: z.coerce.date().optional(),
  reason: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const listAppointmentsSchema = paginationSchema.extend({
  status: z.enum(["SCHEDULED", "CONFIRMED", "CHECKED_IN", "COMPLETED", "CANCELLED", "NO_SHOW"]).optional(),
  doctorId: z.string().uuid().optional(),
  patientId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  upcoming: z.enum(["true", "false"]).optional(),
});

export async function listAppointments(user: AuthUser, q: z.infer<typeof listAppointmentsSchema>) {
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
  return { data: items, meta: pageMeta(q, total) };
}

export async function createAppointment(req: Request, user: AuthUser, body: z.infer<typeof createSchema>) {
  if (user.role === "PATIENT" && body.patientId !== user.patientId) {
    await audit(req, { action: "APPOINTMENT_CREATE_DENIED", entityType: "Appointment", patientId: body.patientId, outcome: "DENIED" });
    throw ApiError.forbidden("Patients can only book appointments for themselves");
  }
  const key = req.header("idempotency-key")?.slice(0, 100);
  const { appointment, replayed } = await bookAppointment(req, { ...body, idempotencyKey: key }, user.id);
  const full = await prisma.appointment.findUnique({ where: { id: appointment.id }, include });
  return { appointment: full, replayed };
}

/** Reschedule (and/or edit reason/notes). Re-runs working-hours and conflict checks under the doctor lock. */
export async function updateAppointment(req: Request, id: string, body: z.infer<typeof updateSchema>, appt: Awaited<ReturnType<typeof loadScoped>>) {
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
  return updated;
}

export const cancelAppointmentSchema = z.object({ reason: z.string().trim().min(3).max(300) });

export async function cancelAppointment(req: Request, id: string, { reason }: z.infer<typeof cancelAppointmentSchema>, appt: Awaited<ReturnType<typeof loadScoped>>) {
  if (appt.status === "CANCELLED") return appt; // idempotent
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
  return updated;
}

export const changeAppointmentStatusSchema = z.object({ status: z.enum(["CONFIRMED", "CHECKED_IN", "COMPLETED", "NO_SHOW"]) });

export async function changeAppointmentStatus(req: Request, id: string, { status }: z.infer<typeof changeAppointmentStatusSchema>, appt: Awaited<ReturnType<typeof loadScoped>>) {
  assertTransition(appt.status, status);
  const data: Prisma.AppointmentUpdateInput = { status };
  if (status === "CHECKED_IN") data.checkedInAt = new Date();
  if (status === "COMPLETED") data.seenAt = appt.seenAt ?? new Date();
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.appointment.update({ where: { id }, data, include });
    await audit(req, { action: `APPOINTMENT_${status}`, entityType: "Appointment", entityId: id, patientId: appt.patientId }, tx);
    return u;
  });
  return updated;
}

export async function listWaitlist() {
  const items = await prisma.waitlistEntry.findMany({
    where: { status: { in: ["WAITING", "OFFERED"] } },
    orderBy: { createdAt: "asc" },
    include: { patient: { select: { firstName: true, lastName: true, mrn: true } }, department: { select: { name: true } }, doctor: { select: { firstName: true, lastName: true } } },
  });
  return items;
}

export const addToWaitlistSchema = z.object({ patientId: z.string().uuid(), departmentId: z.string().uuid(), doctorId: z.string().uuid().optional(), preferredDate: z.coerce.date(), notes: z.string().max(300).optional() });

export async function addToWaitlist(req: Request, body: z.infer<typeof addToWaitlistSchema>) {
  const dup = await prisma.waitlistEntry.findFirst({ where: { patientId: body.patientId, departmentId: body.departmentId, status: { in: ["WAITING", "OFFERED"] } } });
  if (dup) throw ApiError.conflict("Patient is already on the waiting list for this department");
  const entry = await prisma.waitlistEntry.create({ data: body });
  await audit(req, { action: "WAITLIST_ADDED", entityType: "WaitlistEntry", entityId: entry.id, patientId: body.patientId });
  return entry;
}

export const updateWaitlistEntrySchema = z.object({ status: z.enum(["WAITING", "OFFERED", "BOOKED", "REMOVED"]) });

export async function updateWaitlistEntry(req: Request, id: string, { status }: z.infer<typeof updateWaitlistEntrySchema>) {
  const entry = await prisma.waitlistEntry.update({ where: { id }, data: { status } });
  await audit(req, { action: "WAITLIST_UPDATED", entityType: "WaitlistEntry", entityId: id, patientId: entry.patientId, metadata: { status } });
  return entry;
}
