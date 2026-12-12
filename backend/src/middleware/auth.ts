import type { RequestHandler, Request } from "express";
import jwt from "jsonwebtoken";
import type { RoleName } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import { ApiError } from "../utils/http";
import { can, type Permission } from "../config/permissions";
import { audit } from "../modules/audit/audit.service";
import { isRevoked, signAccessToken } from "../modules/auth/sessions";

export interface AuthUser {
  id: string;
  email: string;
  role: RoleName;
  patientId?: string;
  doctorId?: string;
  staffId?: string;
  name: string;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser;
  }
}

/** Kept for existing callers; new tokens carry a jti so they can be revoked individually. */
export function signToken(userId: string, role: RoleName) {
  return signAccessToken(userId, role);
}

export const authenticate: RequestHandler = async (req, res, next) => {
  try {
    const header = req.header("authorization");
    if (!header?.startsWith("Bearer ")) throw ApiError.unauthorized();
    let payload: { sub: string; jti?: string; exp?: number };
    try {
      payload = jwt.verify(header.slice(7), env.JWT_SECRET, { algorithms: ["HS256"] }) as { sub: string; jti?: string; exp?: number };
    } catch (e: any) {
      throw new ApiError(401, e?.name === "TokenExpiredError" ? "TOKEN_EXPIRED" : "INVALID_TOKEN", "Session expired or invalid. Please sign in again.");
    }
    if (await isRevoked(payload.jti)) throw new ApiError(401, "TOKEN_REVOKED", "This session has been signed out. Please sign in again.");
    res.locals.token = { jti: payload.jti, exp: payload.exp };
    // Re-load the user on each request so deactivation/role changes take effect immediately.
    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      include: { patient: true, doctor: true, staff: true },
    });
    if (!user || !user.isActive) throw ApiError.unauthorized("Account is inactive");
    const profile = user.patient ?? user.doctor ?? user.staff;
    req.user = {
      id: user.id,
      email: user.email,
      role: user.roleName,
      patientId: user.patient?.id,
      doctorId: user.doctor?.id,
      staffId: user.staff?.id,
      name: profile ? `${profile.firstName} ${profile.lastName}` : user.email,
    };
    next();
  } catch (e) {
    next(e);
  }
};

export function requireUser(req: Request): AuthUser {
  if (!req.user) throw ApiError.unauthorized();
  return req.user;
}

export const authorize =
  (...permissions: Permission[]): RequestHandler =>
  async (req, _res, next) => {
    const user = req.user;
    if (!user) return next(ApiError.unauthorized());
    if (permissions.some((p) => can(user.role, p))) return next();
    await audit(req, {
      action: "ACCESS_DENIED",
      entityType: "route",
      entityId: `${req.method} ${req.baseUrl}${req.route?.path ?? ""}`,
      outcome: "DENIED",
      metadata: { required: permissions },
    });
    next(ApiError.forbidden());
  };
