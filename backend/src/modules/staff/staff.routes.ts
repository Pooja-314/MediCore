import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { ApiError, asyncHandler, idParam, ok, parse } from "../../utils/http";
import { audit } from "../audit/audit.service";

export const staffRouter = Router();
staffRouter.use(authenticate);

staffRouter.get(
  "/",
  authorize("staff:read"),
  asyncHandler(async (_req, res) => {
    const users = await prisma.user.findMany({
      where: { roleName: { not: "PATIENT" } },
      select: {
        id: true,
        email: true,
        roleName: true,
        isActive: true,
        lastLoginAt: true,
        staff: { select: { id: true, firstName: true, lastName: true, position: true, department: { select: { name: true } } } },
        doctor: { select: { id: true, firstName: true, lastName: true, specialization: true, department: { select: { name: true } } } },
      },
      orderBy: { roleName: "asc" },
    });
    ok(res, users);
  }),
);

staffRouter.post(
  "/",
  authorize("staff:manage"),
  asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        email: z.string().email().toLowerCase(),
        password: z.string().min(8).max(100),
        role: z.enum(["RECEPTIONIST", "NURSE", "LAB_TECHNICIAN", "BILLING_OFFICER", "ADMIN"]),
        firstName: z.string().trim().min(1).max(80),
        lastName: z.string().trim().min(1).max(80),
        position: z.string().trim().min(2).max(80),
        departmentId: z.string().uuid().optional(),
        phone: z.string().max(30).optional(),
      }),
      req.body,
    );
    const staff = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email: body.email, passwordHash: await bcrypt.hash(body.password, 10), roleName: body.role } });
      const s = await tx.staff.create({
        data: { userId: user.id, firstName: body.firstName, lastName: body.lastName, position: body.position, departmentId: body.departmentId, phone: body.phone },
      });
      await audit(req, { action: "STAFF_CREATED", entityType: "Staff", entityId: s.id, metadata: { role: body.role } }, tx);
      return { ...s, email: user.email, role: user.roleName };
    });
    ok(res, staff, 201);
  }),
);

/** Activate/deactivate an account. Admins cannot deactivate themselves (prevents lockout). */
staffRouter.patch(
  "/:id/status",
  authorize("staff:manage"),
  asyncHandler(async (req, res) => {
    const me = requireUser(req);
    const id = idParam(req);
    const { isActive } = parse(z.object({ isActive: z.boolean() }), req.body);
    if (id === me.id) throw ApiError.badRequest("You cannot change your own account status");
    const u = await prisma.user.update({ where: { id }, data: { isActive }, select: { id: true, email: true, isActive: true } });
    await audit(req, { action: isActive ? "USER_ACTIVATED" : "USER_DEACTIVATED", entityType: "User", entityId: id });
    ok(res, u);
  }),
);
