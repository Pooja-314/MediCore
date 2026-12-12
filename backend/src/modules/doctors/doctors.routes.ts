import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { authenticate, authorize } from "../../middleware/auth";
import { ApiError, asyncHandler, idParam, ok, pageArgs, pageMeta, paginationSchema, parse } from "../../utils/http";
import { audit } from "../audit/audit.service";
import { availableSlots } from "../appointments/appointments.service";

export const doctorsRouter = Router();
doctorsRouter.use(authenticate);

const select = {
  id: true,
  firstName: true,
  lastName: true,
  specialization: true,
  licenseNumber: true,
  phone: true,
  consultationFee: true,
  timezone: true,
  workdayStartMin: true,
  workdayEndMin: true,
  slotMinutes: true,
  department: { select: { id: true, name: true, code: true } },
  user: { select: { email: true } },
} as const;

doctorsRouter.get(
  "/",
  authorize("doctor:read"),
  asyncHandler(async (req, res) => {
    const q = parse(paginationSchema.extend({ departmentId: z.string().uuid().optional(), search: z.string().max(100).optional() }), req.query);
    const where = {
      ...(q.departmentId ? { departmentId: q.departmentId } : {}),
      ...(q.search
        ? {
            OR: [
              { firstName: { contains: q.search, mode: "insensitive" as const } },
              { lastName: { contains: q.search, mode: "insensitive" as const } },
              { specialization: { contains: q.search, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      prisma.doctor.findMany({ where, select, orderBy: { lastName: "asc" }, ...pageArgs(q) }),
      prisma.doctor.count({ where }),
    ]);
    ok(res, items, 200, pageMeta(q, total));
  }),
);

const createSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(8).max(100),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  departmentId: z.string().uuid(),
  specialization: z.string().trim().min(2).max(100),
  licenseNumber: z.string().trim().min(4).max(40),
  phone: z.string().max(30).optional(),
  consultationFee: z.number().nonnegative().max(100000).default(500),
  timezone: z.string().refine((tz) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "Invalid IANA time zone").default("Asia/Kolkata"),
  workdayStartMin: z.number().int().min(0).max(1439).default(540),
  workdayEndMin: z.number().int().min(1).max(1440).default(1020),
  slotMinutes: z.number().int().min(10).max(120).default(30),
});

doctorsRouter.post(
  "/",
  authorize("doctor:manage"),
  asyncHandler(async (req, res) => {
    const body = parse(createSchema, req.body);
    if (body.workdayEndMin <= body.workdayStartMin) throw ApiError.badRequest("Workday end must be after start");
    const dept = await prisma.department.findUnique({ where: { id: body.departmentId } });
    if (!dept) throw ApiError.badRequest("Department does not exist");
    const { email, password, ...profile } = body;
    const doctor = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email, passwordHash: await bcrypt.hash(password, 10), roleName: "DOCTOR" } });
      const d = await tx.doctor.create({ data: { ...profile, userId: user.id }, select });
      await audit(req, { action: "DOCTOR_CREATED", entityType: "Doctor", entityId: d.id }, tx);
      return d;
    });
    ok(res, doctor, 201);
  }),
);

doctorsRouter.get(
  "/:id",
  authorize("doctor:read"),
  asyncHandler(async (req, res) => {
    const doctor = await prisma.doctor.findUnique({ where: { id: idParam(req) }, select });
    if (!doctor) throw ApiError.notFound("Doctor");
    ok(res, doctor);
  }),
);

doctorsRouter.get(
  "/:id/availability",
  authorize("doctor:read"),
  asyncHandler(async (req, res) => {
    const { date } = parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD") }), req.query);
    const r = await availableSlots(idParam(req), date);
    ok(res, { doctorId: r.doctor.id, date, timezone: r.timezone, slots: r.slots });
  }),
);
