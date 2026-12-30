import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { cached } from "../../lib/redis";
import { type AuthUser } from "../../middleware/auth";
import { money } from "../../utils/http";
import { addDays, startOfDayUtc } from "../../utils/time";

export function apptScope(user: AuthUser): Prisma.AppointmentWhereInput {
  if (user.role === "PATIENT") return { patientId: user.patientId ?? "none" };
  if (user.role === "DOCTOR") return { doctorId: user.doctorId ?? "none" };
  return {};
}

/** Role-aware operational statistics. Shared by the dashboard and the AI assistant's retrieval tools. */
export async function operationalStats(user: AuthUser) {
  const today = startOfDayUtc();
  const tomorrow = addDays(today, 1);
  const scope = apptScope(user);
  const labScope: Prisma.LabOrderWhereInput =
    user.role === "PATIENT" ? { patientId: user.patientId ?? "none" } : user.role === "DOCTOR" ? { doctorId: user.doctorId ?? "none" } : {};
  const seeFinance = ["ADMIN", "BILLING_OFFICER"].includes(user.role);
  const seeLabs = ["ADMIN", "DOCTOR", "NURSE", "LAB_TECHNICIAN", "PATIENT"].includes(user.role);
  const seeAppts = user.role !== "LAB_TECHNICIAN" && user.role !== "BILLING_OFFICER";

  const [totalPatients, totalDoctors, todays, pending, completed, cancelled, labPending, labStat, byStatus] = await Promise.all([
    user.role === "PATIENT" ? 1 : user.role === "DOCTOR" ? prisma.patient.count({ where: { isDeleted: false, appointments: { some: { doctorId: user.doctorId } } } }) : prisma.patient.count({ where: { isDeleted: false } }),
    prisma.doctor.count(),
    seeAppts ? prisma.appointment.count({ where: { AND: [scope, { startTime: { gte: today, lt: tomorrow } }, { status: { not: "CANCELLED" } }] } }) : 0,
    seeAppts ? prisma.appointment.count({ where: { AND: [scope, { status: { in: ["SCHEDULED", "CONFIRMED"] } }, { startTime: { gte: today } }] } }) : 0,
    seeAppts ? prisma.appointment.count({ where: { AND: [scope, { status: "COMPLETED" }] } }) : 0,
    seeAppts ? prisma.appointment.count({ where: { AND: [scope, { status: "CANCELLED" }] } }) : 0,
    seeLabs ? prisma.labOrder.count({ where: { AND: [labScope, { status: { in: ["ORDERED", "SAMPLE_COLLECTED", "IN_PROGRESS"] } }] } }) : 0,
    seeLabs ? prisma.labOrder.count({ where: { AND: [labScope, { status: { in: ["ORDERED", "SAMPLE_COLLECTED", "IN_PROGRESS"] } }, { priority: { in: ["STAT", "URGENT"] } }] } }) : 0,
    seeAppts ? prisma.appointment.groupBy({ by: ["status"], where: scope, _count: true }) : [],
  ]);

  let revenue: { month: string; billed: number; collected: number; }[] = [];
  let outstanding = 0;
  if (seeFinance) {
    const since = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 5, 1));
    const invoices = await prisma.invoice.findMany({ where: { issuedAt: { gte: since }, status: { not: "VOID" } }, select: { issuedAt: true, total: true, amountPaid: true } });
    const months = new Map<string, { billed: number; collected: number; }>();
    for (let i = 0; i < 6; i++) {
      const d = new Date(Date.UTC(since.getUTCFullYear(), since.getUTCMonth() + i, 1));
      months.set(d.toISOString().slice(0, 7), { billed: 0, collected: 0 });
    }
    for (const inv of invoices) {
      const m = months.get(inv.issuedAt.toISOString().slice(0, 7));
      if (m) {
        m.billed += Number(inv.total);
        m.collected += Number(inv.amountPaid);
      }
    }
    revenue = [...months].map(([month, v]) => ({ month, billed: money(v.billed), collected: money(v.collected) }));
    const agg = await prisma.invoice.aggregate({ where: { status: { in: ["ISSUED", "PARTIALLY_PAID"] } }, _sum: { total: true, amountPaid: true } });
    outstanding = money(Number(agg._sum.total ?? 0) - Number(agg._sum.amountPaid ?? 0));
  }

  return {
    scope: user.role === "PATIENT" ? "own" : user.role === "DOCTOR" ? "assigned" : "hospital",
    totalPatients,
    totalDoctors,
    todaysAppointments: todays,
    pendingAppointments: pending,
    completedAppointments: completed,
    cancelledAppointments: cancelled,
    pendingLabOrders: labPending,
    urgentLabOrders: labStat,
    appointmentsByStatus: (byStatus as any[]).map((b) => ({ status: b.status, count: b._count })),
    revenue,
    outstandingBalance: outstanding,
    generatedAt: new Date().toISOString(),
  };
}

export async function dashboardFor(user: AuthUser) {
  const key = `dash:${user.role}:${user.patientId ?? user.doctorId ?? "all"}`;
  const stats = await cached(key, 30, () => operationalStats(user));
  const showAppts = !["LAB_TECHNICIAN", "BILLING_OFFICER"].includes(user.role);
  const [upcoming, recent] = await Promise.all([
    showAppts
      ? prisma.appointment.findMany({
        where: { AND: [apptScope(user), { startTime: { gte: new Date() } }, { status: { in: ["SCHEDULED", "CONFIRMED", "CHECKED_IN"] } }] },
        orderBy: { startTime: "asc" },
        take: 6,
        include: { patient: { select: { id: true, firstName: true, lastName: true, mrn: true } }, doctor: { select: { firstName: true, lastName: true } }, department: { select: { name: true } } },
      })
      : [],
    prisma.auditLog.findMany({
      where: user.role === "ADMIN" ? { outcome: "SUCCESS", action: { notIn: ["LOGIN", "PATIENT_VIEWED", "ENCOUNTER_VIEWED"] } } : { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: { id: true, action: true, entityType: true, createdAt: true, role: true },
    }),
  ]);
  return { ...stats, upcomingAppointments: upcoming, recentActivity: recent };
}
