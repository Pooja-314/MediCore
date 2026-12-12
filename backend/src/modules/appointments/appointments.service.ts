import type { Request } from "express";
import { Prisma, type Appointment, type Doctor } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { ApiError } from "../../utils/http";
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
  if (!WORKING_DAYS.has(weekday)) return { doctor, timezone: doctor.timezone, slots: [] as { start: string; end: string }[] };
  const booked = await prisma.appointment.findMany({
    where: { doctorId, status: { in: [...ACTIVE_STATUSES] }, startTime: { lt: dayEnd }, endTime: { gt: dayStart } },
    select: { startTime: true, endTime: true },
  });
  const slots: { start: string; end: string }[] = [];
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
export async function bookAppointment(req: Request | null, input: BookingInput, actorId: string): Promise<{ appointment: Appointment; replayed: boolean }> {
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
