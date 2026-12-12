import { Router } from "express";
import bcrypt from "bcryptjs";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { env } from "../../config/env";
import { authenticate, requireUser, signToken } from "../../middleware/auth";
import { permissionsFor } from "../../config/permissions";
import { ApiError, asyncHandler, ok, parse } from "../../utils/http";
import { audit } from "../audit/audit.service";
import { generateMrn } from "../patients/patients.service";

export const authRouter = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.LOGIN_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) =>
    res.status(429).json({ success: false, error: { code: "RATE_LIMITED", message: "Too many login attempts. Try again later." }, requestId: res.locals.requestId }),
});

const loginSchema = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(1).max(200) });

authRouter.post(
  "/login",
  loginLimiter,
  asyncHandler(async (req, res) => {
    const body = parse(loginSchema, req.body);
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
    ok(res, { token: signToken(user.id, user.roleName), expiresIn: env.JWT_EXPIRES_IN, user: { id: user.id, email: user.email, role: user.roleName } });
  }),
);

const registerSchema = z.object({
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

/** Public self-registration creates a PATIENT account only. Staff accounts are created by administrators. */
authRouter.post(
  "/register",
  loginLimiter,
  asyncHandler(async (req, res) => {
    const body = parse(registerSchema, req.body);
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
    ok(res, { token: signToken(user.id, user.roleName), user: { id: user.id, email: user.email, role: user.roleName } }, 201);
  }),
);

authRouter.get(
  "/me",
  authenticate,
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    ok(res, { ...user, permissions: permissionsFor(user.role) });
  }),
);
