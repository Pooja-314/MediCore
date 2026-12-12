import { Router } from "express";
import { prisma } from "../../lib/prisma";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, ok } from "../../utils/http";
import { cached } from "../../lib/redis";
import { apptScope, operationalStats } from "./dashboard.service";

export const dashboardRouter = Router();
dashboardRouter.use(authenticate);

dashboardRouter.get(
  "/",
  authorize("dashboard:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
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
    ok(res, { ...stats, upcomingAppointments: upcoming, recentActivity: recent });
  }),
);
