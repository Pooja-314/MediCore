import { createHash, randomBytes, randomUUID } from "crypto";
import jwt from "jsonwebtoken";
import type { RoleName } from "@prisma/client";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { isMissingTable } from "../knowledge/knowledge.service";

/**
 * Session hardening, additive and backwards compatible:
 * - access tokens now carry a `jti` so an individual token can be revoked (logout, incident containment);
 *   tokens issued before this change (no jti) stay valid until they expire — no session is silently invalidated;
 * - opaque refresh tokens (stored only as SHA-256 hashes) rotate on every use; presenting an already-used token
 *   is treated as theft and revokes the whole token family;
 * - if the session tables are not migrated yet, login still works and simply omits the refresh token.
 */
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export function signAccessToken(userId: string, role: RoleName) {
  return jwt.sign({ sub: userId, role, jti: randomUUID() }, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN as any });
}

export async function isRevoked(jti: string | undefined): Promise<boolean> {
  if (!jti) return false;
  try {
    return !!(await prisma.revokedToken.findUnique({ where: { jti } }));
  } catch (e) {
    if (isMissingTable(e)) return false;
    throw e;
  }
}

export async function revokeAccessToken(jti: string | undefined, userId: string, exp: number | undefined, reason: string) {
  if (!jti) return;
  try {
    await prisma.revokedToken.upsert({
      where: { jti },
      create: { jti, userId, reason, expiresAt: new Date((exp ?? Date.now() / 1000 + 86400) * 1000) },
      update: {},
    });
  } catch (e) {
    if (!isMissingTable(e)) throw e;
  }
}

interface Meta {
  ip?: string;
  userAgent?: string;
}

export async function issueRefreshToken(userId: string, meta: Meta, familyId: string = randomUUID()): Promise<{ token: string; id: string } | null> {
  const token = randomBytes(48).toString("base64url");
  try {
    const row = await prisma.refreshToken.create({
      data: { userId, tokenHash: hashToken(token), familyId, expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86400000), ipAddress: meta.ip, userAgent: meta.userAgent?.slice(0, 300) },
    });
    return { token, id: row.id };
  } catch (e) {
    if (isMissingTable(e)) {
      logger.warn("RefreshToken table missing — run migrations; issuing access token only");
      return null;
    }
    throw e;
  }
}

export async function issueSession(userId: string, role: RoleName, meta: Meta) {
  const refresh = await issueRefreshToken(userId, meta);
  return { token: signAccessToken(userId, role), expiresIn: env.JWT_EXPIRES_IN, ...(refresh ? { refreshToken: refresh.token, refreshExpiresInDays: env.REFRESH_TOKEN_TTL_DAYS } : {}) };
}

export type RotateResult =
  | { ok: true; userId: string; role: RoleName; token: string; refreshToken: string }
  | { ok: false; reason: "unknown" | "expired" | "reused" | "inactive"; userId?: string };

export async function rotateRefreshToken(presented: string, meta: Meta): Promise<RotateResult> {
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(presented) }, include: { user: true } });
  if (!row) return { ok: false, reason: "unknown" };
  if (row.revokedAt) {
    // Reuse of a rotated/revoked token: assume theft and kill every token in the family.
    await prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    return { ok: false, reason: "reused", userId: row.userId };
  }
  if (row.expiresAt < new Date()) return { ok: false, reason: "expired", userId: row.userId };
  if (!row.user.isActive) return { ok: false, reason: "inactive", userId: row.userId };
  // Atomic claim: only one concurrent caller can rotate a given token.
  const claimed = await prisma.refreshToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
  if (claimed.count !== 1) return { ok: false, reason: "reused", userId: row.userId };
  const next = await issueRefreshToken(row.userId, meta, row.familyId);
  if (!next) return { ok: false, reason: "unknown" };
  await prisma.refreshToken.update({ where: { id: row.id }, data: { replacedById: next.id } });
  return { ok: true, userId: row.userId, role: row.user.roleName, token: signAccessToken(row.userId, row.user.roleName), refreshToken: next.token };
}

export async function revokeRefreshFamily(presented: string, userId: string) {
  try {
    const row = await prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(presented) } });
    if (!row || row.userId !== userId) return 0;
    return (await prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } })).count;
  } catch (e) {
    if (isMissingTable(e)) return 0;
    throw e;
  }
}

export async function revokeAllForUser(userId: string) {
  try {
    return (await prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } })).count;
  } catch (e) {
    if (isMissingTable(e)) return 0;
    throw e;
  }
}
