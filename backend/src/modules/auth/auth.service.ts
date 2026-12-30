import bcrypt from "bcryptjs";
import type { Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { ApiError } from "../../utils/http";
import { audit } from "../audit/audit.service";
import { generateMrn } from "../patients/patients.service";
import { issueSession, revokeAllForUser } from "./sessions";

export const meta = (req: import("express").Request) => ({ ip: req.ip, userAgent: req.header("user-agent") ?? undefined });

export const loginSchema = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(1).max(200) });

export const registerSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(100)
    .regex(/[A-Za-z]/, "Password must contain a letter")
    .regex(/[0-9]/, "Password must contain a number"),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  dateOfBirth: z.coerce.date().max(new Date(), "Date of birth cannot be in the future"),
  gender: z.enum(["MALE", "FEMALE", "OTHER", "UNKNOWN"]),
  phone: z.string().max(30).optional(),
});

export async function login(req: Request, body: z.infer<typeof loginSchema>) {
  const user = await prisma.user.findUnique({ where: { email: body.email } });
  // Constant-ish time: always run bcrypt to reduce user enumeration via timing.
  const valid = await bcrypt.compare(body.password, user?.passwordHash ?? "$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva");
  if (!user || !valid || !user.isActive) {
    await audit(req, { action: "LOGIN_FAILED", entityType: "User", entityId: user?.id, outcome: "DENIED", metadata: { email: body.email } });
    throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  req.user = { id: user.id, email: user.email, role: user.roleName, name: user.email };
  await audit(req, { action: "LOGIN", entityType: "User", entityId: user.id });
  const session = await issueSession(user.id, user.roleName, meta(req));
  return { ...session, user: { id: user.id, email: user.email, role: user.roleName } };
}

/** Public self-registration creates a PATIENT account only. Staff accounts are created by administrators. */
export async function registerPatient(req: Request, body: z.infer<typeof registerSchema>) {
  if (await prisma.user.findUnique({ where: { email: body.email } })) throw ApiError.conflict("An account with this email already exists");
  const passwordHash = await bcrypt.hash(body.password, 10);
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({ data: { email: body.email, passwordHash, roleName: "PATIENT" } });
    const p = await tx.patient.create({
      data: {
        userId: u.id,
        mrn: generateMrn(),
        firstName: body.firstName,
        lastName: body.lastName,
        dateOfBirth: body.dateOfBirth,
        gender: body.gender,
        phone: body.phone,
        email: body.email,
      },
    });
    await audit(req, { action: "PATIENT_SELF_REGISTERED", entityType: "Patient", entityId: p.id, patientId: p.id }, tx);
    return u;
  });
  const session = await issueSession(user.id, user.roleName, meta(req));
  return { ...session, user: { id: user.id, email: user.email, role: user.roleName } };
}

/** Incident containment (ADMIN): revoke every refresh token of a user. Combine with deactivation to cut access at once. */
export async function revokeUserSessions(req: Request, id: string) {
  if (!(await prisma.user.findUnique({ where: { id } }))) throw ApiError.notFound("User");
  const revoked = await revokeAllForUser(id);
  await audit(req, { action: "SESSIONS_REVOKED", entityType: "User", entityId: id, metadata: { revokedRefreshTokens: revoked } });
  return { userId: id, revokedRefreshTokens: revoked };
}
