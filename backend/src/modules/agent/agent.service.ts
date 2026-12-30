import type { AgentWorkflow, Prisma, WorkflowState } from "@prisma/client";
import { type Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError } from "../../utils/http";
import { addDays } from "../../utils/time";
import { availableSlots, bookAppointment } from "../appointments/appointments.service";
import { audit } from "../audit/audit.service";

/**
 * Deterministic state machine for the appointment-booking agent (LangGraph-equivalent, documented trade-off).
 *
 *   RECEIVED → VALIDATED → SLOTS_PROPOSED → AWAITING_CONFIRMATION ──(human approves)──► BOOKING → COMPLETED
 *        │           │               │                 │                                   │
 *        └──► FAILED ◄┘               └──► ESCALATED    └──► CANCELLED                       └─(conflict, ≤2 retries)→ AWAITING_CONFIRMATION / ESCALATED
 */
export const startSchema = z.object({
  patientId: z.string().uuid(),
  doctorId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  preferredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "preferredDate must be YYYY-MM-DD"),
  reason: z.string().trim().min(3).max(300),
  idempotencyKey: z.string().min(8).max(100),
});
export type StartInput = z.infer<typeof startSchema>;

const MAX_SEARCH_DAYS = 7;
const MAX_SLOTS = 5;
const MAX_BOOKING_ATTEMPTS = 3;

type Slot = { doctorId: string; doctorName: string; department: string; start: string; end: string; };

async function transition(wf: AgentWorkflow, to: WorkflowState, data: Prisma.AgentWorkflowUpdateInput = {}, note?: string) {
  const history = [...((wf.history as any[]) ?? []), { from: wf.state, to, at: new Date().toISOString(), ...(note ? { note } : {}) }];
  // Optimistic concurrency: only transition from the state we read (prevents double confirmation).
  const r = await prisma.agentWorkflow.updateMany({ where: { id: wf.id, state: wf.state }, data: { ...(data as any), state: to, history } });
  if (r.count !== 1) throw new ApiError(409, "WORKFLOW_STATE_CHANGED", "The workflow was modified concurrently. Refresh and try again.");
  return prisma.agentWorkflow.findUniqueOrThrow({ where: { id: wf.id } });
}

async function findSlots(input: StartInput): Promise<Slot[]> {
  const doctors = input.doctorId
    ? await prisma.doctor.findMany({ where: { id: input.doctorId }, include: { department: true } })
    : await prisma.doctor.findMany({ where: { departmentId: input.departmentId }, include: { department: true }, take: 5 });
  const slots: Slot[] = [];
  const start = new Date(`${input.preferredDate}T00:00:00Z`);
  // Bounded iteration: at most MAX_SEARCH_DAYS days × doctors.
  for (let d = 0; d < MAX_SEARCH_DAYS && slots.length < MAX_SLOTS; d++) {
    const dateStr = addDays(start, d).toISOString().slice(0, 10);
    for (const doc of doctors) {
      const r = await availableSlots(doc.id, dateStr);
      for (const s of r.slots.slice(0, 2)) {
        slots.push({ doctorId: doc.id, doctorName: `Dr. ${doc.firstName} ${doc.lastName}`, department: doc.department.name, ...s });
        if (slots.length >= MAX_SLOTS) break;
      }
      if (slots.length >= MAX_SLOTS) break;
    }
  }
  return slots;
}

function canActOn(user: AuthUser, wf: AgentWorkflow) {
  return wf.ownerId === user.id || ["ADMIN", "RECEPTIONIST"].includes(user.role);
}

export async function startWorkflow(req: Request, user: AuthUser, input: StartInput) {
  const existing = await prisma.agentWorkflow.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (existing) {
    if (existing.ownerId !== user.id) throw ApiError.conflict("Idempotency key already used");
    return { workflow: existing, replayed: true };
  }
  let wf = await prisma.agentWorkflow.create({
    data: { ownerId: user.id, input: input as any, idempotencyKey: input.idempotencyKey, history: [{ to: "RECEIVED", at: new Date().toISOString() }] },
  });
  await audit(req, { action: "AGENT_WORKFLOW_STARTED", entityType: "AgentWorkflow", entityId: wf.id, patientId: input.patientId });

  // Step: validate identity, permissions and inputs.
  const fail = async (msg: string) => {
    wf = await transition(wf, "FAILED", { error: msg }, msg);
    await audit(req, { action: "AGENT_WORKFLOW_FAILED", entityType: "AgentWorkflow", entityId: wf.id, outcome: "FAILURE", metadata: { reason: msg } });
    return { workflow: wf, replayed: false };
  };
  if (user.role === "PATIENT" && user.patientId !== input.patientId) {
    await audit(req, { action: "AGENT_PATIENT_MISMATCH", entityType: "AgentWorkflow", entityId: wf.id, patientId: input.patientId, outcome: "DENIED" });
    return fail("Patients can only book for themselves");
  }
  const patient = await prisma.patient.findFirst({ where: { id: input.patientId, isDeleted: false } });
  if (!patient) return fail("Patient not found");
  if (!input.doctorId && !input.departmentId) return fail("A doctor or department is required");
  if (input.doctorId && !(await prisma.doctor.findUnique({ where: { id: input.doctorId } }))) return fail("Doctor not found");
  if (input.departmentId && !(await prisma.department.findUnique({ where: { id: input.departmentId } }))) return fail("Department not found");
  const pref = new Date(`${input.preferredDate}T23:59:59Z`);
  if (pref < new Date()) return fail("Preferred date is in the past");
  if (pref > addDays(new Date(), 90)) return fail("Preferred date must be within 90 days");
  wf = await transition(wf, "VALIDATED");

  // Step: check availability and conflicts, then propose slots.
  const slots = await findSlots(input);
  if (!slots.length) {
    wf = await transition(wf, "ESCALATED", { error: "No availability in the search window" }, `No free slots within ${MAX_SEARCH_DAYS} days — escalate to reception / waiting list`);
    return { workflow: wf, replayed: false };
  }
  wf = await transition(wf, "SLOTS_PROPOSED", { proposedSlots: slots as any });
  wf = await transition(wf, "AWAITING_CONFIRMATION", {}, "Waiting for explicit human approval");
  return { workflow: wf, replayed: false };
}

export async function confirmWorkflow(req: Request, user: AuthUser, id: string, slotStart: string, slotDoctorId: string) {
  let wf = await prisma.agentWorkflow.findUnique({ where: { id } });
  if (!wf) throw ApiError.notFound("Workflow");
  if (!canActOn(user, wf)) throw ApiError.forbidden();
  if (wf.state === "COMPLETED") return wf; // idempotent confirm
  if (wf.state !== "AWAITING_CONFIRMATION") throw new ApiError(422, "INVALID_STATE", `Workflow is ${wf.state}; it cannot be confirmed`);
  const slots = (wf.proposedSlots as Slot[]) ?? [];
  const slot = slots.find((s) => s.start === slotStart && s.doctorId === slotDoctorId);
  if (!slot) throw new ApiError(422, "SLOT_NOT_PROPOSED", "Only a slot proposed by the workflow can be confirmed");
  const input = wf.input as StartInput;

  wf = await transition(wf, "BOOKING", { selectedSlot: slot as any, approvedById: user.id, approvedAt: new Date(), attempts: { increment: 1 } }, `Approved by ${user.role}`);
  await audit(req, { action: "AGENT_ACTION_APPROVED", entityType: "AgentWorkflow", entityId: wf.id, patientId: input.patientId, metadata: { proposed: slot, approvedBy: user.id } });
  try {
    const { appointment } = await bookAppointment(req, { patientId: input.patientId, doctorId: slot.doctorId, startTime: new Date(slot.start), endTime: new Date(slot.end), reason: input.reason, idempotencyKey: `wf:${wf.id}:${slot.start}` }, user.id);
    wf = await transition(wf, "COMPLETED", { appointmentId: appointment.id, error: null }, "Appointment created");
    await audit(req, { action: "AGENT_WORKFLOW_COMPLETED", entityType: "AgentWorkflow", entityId: wf.id, patientId: input.patientId, metadata: { appointmentId: appointment.id } });
    return wf;
  } catch (e) {
    if (e instanceof ApiError && (e.code === "APPOINTMENT_CONFLICT" || e.code === "PATIENT_DOUBLE_BOOKED")) {
      if (wf.attempts >= MAX_BOOKING_ATTEMPTS) {
        return transition(wf, "ESCALATED", { error: "Repeated booking conflicts" }, "Escalated to reception after repeated conflicts");
      }
      const fresh = await findSlots(input);
      return transition(wf, "AWAITING_CONFIRMATION", { proposedSlots: fresh as any, error: "Selected slot was just taken; new slots proposed" }, "Conflict detected — re-proposed slots");
    }
    wf = await transition(wf, "FAILED", { error: e instanceof ApiError ? e.message : "Booking failed" });
    return wf;
  }
}

export async function cancelWorkflow(req: Request, user: AuthUser, id: string) {
  const wf = await prisma.agentWorkflow.findUnique({ where: { id } });
  if (!wf) throw ApiError.notFound("Workflow");
  if (!canActOn(user, wf)) throw ApiError.forbidden();
  if (wf.state === "CANCELLED") return wf;
  if (!["AWAITING_CONFIRMATION", "SLOTS_PROPOSED", "ESCALATED"].includes(wf.state)) throw new ApiError(422, "INVALID_STATE", `Workflow is ${wf.state}`);
  const u = await transition(wf, "CANCELLED", {}, "Cancelled by user");
  await audit(req, { action: "AGENT_WORKFLOW_CANCELLED", entityType: "AgentWorkflow", entityId: id });
  return u;
}

export async function getWorkflow(user: AuthUser, id: string) {
  const wf = await prisma.agentWorkflow.findUnique({ where: { id } });
  if (!wf) throw ApiError.notFound("Workflow");
  if (!canActOn(user, wf)) throw ApiError.forbidden();
  return wf;
}

export async function listWorkflows(user: AuthUser) {
  const items = await prisma.agentWorkflow.findMany({
    where: ["ADMIN", "RECEPTIONIST"].includes(user.role) ? {} : { ownerId: user.id },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  return items;
}
