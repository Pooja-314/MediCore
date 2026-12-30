import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { env } from "../../config/env";
import { permissionsFor } from "../../config/permissions";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { ApiError, asyncHandler, idParam, ok, parse } from "../../utils/http";
import { audit } from "../audit/audit.service";
import { login, loginSchema, meta, registerPatient, registerSchema, revokeUserSessions } from "./auth.service";
import { revokeAccessToken, revokeRefreshFamily, rotateRefreshToken } from "./sessions";

export const authRouter = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.LOGIN_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) =>
    res.status(429).json({ success: false, error: { code: "RATE_LIMITED", message: "Too many login attempts. Try again later." }, requestId: res.locals.requestId }),
});

authRouter.post(
  "/login",
  loginLimiter,
  asyncHandler(async (req, res) => {
    const body = parse(loginSchema, req.body);
    ok(res, await login(req, body));
  }),
);

/** Public self-registration creates a PATIENT account only. Staff accounts are created by administrators. */
authRouter.post(
  "/register",
  loginLimiter,
  asyncHandler(async (req, res) => {
    const body = parse(registerSchema, req.body);
    ok(res, await registerPatient(req, body), 201);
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
    ok(res, await revokeUserSessions(req, id));
  }),
);
