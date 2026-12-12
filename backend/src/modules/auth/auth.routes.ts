import { Router } from "express";
import bcrypt from "bcryptjs";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { env } from "../../config/env";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { issueSession, revokeAccessToken, revokeAllForUser, revokeRefreshFamily, rotateRefreshToken } from "./sessions";
import { permissionsFor } from "../../config/permissions";
import { ApiError, asyncHandler, idParam, ok, parse } from "../../utils/http";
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

const meta = (req: import("express").Request) => ({ ip: req.ip, userAgent: req.header("user-agent") ?? undefined });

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
    const session = await issueSession(user.id, user.roleName, meta(req));
    ok(res, { ...session, user: { id: user.id, email: user.email, role: user.roleName } });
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
    const session = await issueSession(user.id, user.roleName, meta(req));
    ok(res, { ...session, user: { id: user.id, email: user.email, role: user.roleName } }, 201);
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

const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });

/** Rotating refresh: returns a new access token and a new refresh token; the presented one becomes unusable. */
authRouter.post(
  "/refresh",
  loginLimiter,
  asyncHandler(async (req, res) => {
    const body = parse(refreshSchema, req.body);
    let r;
    try {
      r = await rotateRefreshToken(body.refreshToken, meta(req));
    } catch (e: any) {
      if (/does not exist/i.test(String(e?.message))) throw new ApiError(401, "REFRESH_UNAVAILABLE", "Please sign in again.");
      throw e;
    }
    if (!r.ok) {
      await audit(req, {
        action: r.reason === "reused" ? "REFRESH_TOKEN_REUSE_DETECTED" : "REFRESH_FAILED",
        entityType: "User",
        entityId: r.userId,
        outcome: "DENIED",
        metadata: { reason: r.reason },
      });
      throw new ApiError(401, r.reason === "reused" ? "REFRESH_REUSED" : "INVALID_REFRESH_TOKEN", "Session expired. Please sign in again.");
    }
    req.user = { id: r.userId, email: "", role: r.role, name: "" };
    await audit(req, { action: "TOKEN_REFRESHED", entityType: "User", entityId: r.userId });
    ok(res, { token: r.token, refreshToken: r.refreshToken, expiresIn: env.JWT_EXPIRES_IN });
  }),
);

/** Signs out this device: revokes the current access token (by jti) and its refresh-token family. */
authRouter.post(
  "/logout",
  authenticate,
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(z.object({ refreshToken: z.string().min(20).max(200).optional() }), req.body ?? {});
    const t = res.locals.token as { jti?: string; exp?: number } | undefined;
    await revokeAccessToken(t?.jti, user.id, t?.exp, "logout");
    const revokedRefresh = body.refreshToken ? await revokeRefreshFamily(body.refreshToken, user.id) : 0;
    await audit(req, { action: "LOGOUT", entityType: "User", entityId: user.id, metadata: { accessTokenRevoked: !!t?.jti, revokedRefresh } });
    ok(res, { signedOut: true });
  }),
);

/** Incident containment (ADMIN): revoke every refresh token of a user. Combine with deactivation to cut access at once. */
authRouter.post(
  "/users/:id/revoke-sessions",
  authenticate,
  authorize("staff:manage"),
  asyncHandler(async (req, res) => {
    const id = idParam(req);
    if (!(await prisma.user.findUnique({ where: { id } }))) throw ApiError.notFound("User");
    const revoked = await revokeAllForUser(id);
    await audit(req, { action: "SESSIONS_REVOKED", entityType: "User", entityId: id, metadata: { revokedRefreshTokens: revoked } });
    ok(res, { userId: id, revokedRefreshTokens: revoked });
  }),
);
