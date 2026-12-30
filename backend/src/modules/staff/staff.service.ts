import bcrypt from "bcryptjs";
import type { Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError } from "../../utils/http";
import { audit } from "../audit/audit.service";

export async function listStaff() {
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
  return users;
}

export const createStaffSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(8).max(100),
  role: z.enum(["RECEPTIONIST", "NURSE", "LAB_TECHNICIAN", "BILLING_OFFICER", "ADMIN"]),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  position: z.string().trim().min(2).max(80),
  departmentId: z.string().uuid().optional(),
  phone: z.string().max(30).optional(),
});

export async function createStaff(req: Request, body: z.infer<typeof createStaffSchema>) {
  const staff = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({ data: { email: body.email, passwordHash: await bcrypt.hash(body.password, 10), roleName: body.role } });
    const s = await tx.staff.create({
      data: { userId: user.id, firstName: body.firstName, lastName: body.lastName, position: body.position, departmentId: body.departmentId, phone: body.phone },
    });
    await audit(req, { action: "STAFF_CREATED", entityType: "Staff", entityId: s.id, metadata: { role: body.role } }, tx);
    return { ...s, email: user.email, role: user.roleName };
  });
  return staff;
}

export const setUserActiveSchema = z.object({ isActive: z.boolean() });

/** Activate/deactivate an account. Admins cannot deactivate themselves (prevents lockout). */
export async function setUserActive(req: Request, me: AuthUser, id: string, { isActive }: z.infer<typeof setUserActiveSchema>) {
  if (id === me.id) throw ApiError.badRequest("You cannot change your own account status");
  const u = await prisma.user.update({ where: { id }, data: { isActive }, select: { id: true, email: true, isActive: true } });
  await audit(req, { action: isActive ? "USER_ACTIVATED" : "USER_DEACTIVATED", entityType: "User", entityId: id });
  return u;
}
