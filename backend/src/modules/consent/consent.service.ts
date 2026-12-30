import type { Prisma } from "@prisma/client";
import type { Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError, pageArgs, pageMeta, paginationSchema } from "../../utils/http";
import { assertPatientAccess, patientScope } from "../access";
import { audit } from "../audit/audit.service";

const include = { patient: { select: { id: true, mrn: true, firstName: true, lastName: true } } } as const;

const TYPES = ["TREATMENT", "DATA_SHARING", "AI_PROCESSING", "RESEARCH"] as const;

export const listConsentsSchema = paginationSchema.extend({ patientId: z.string().uuid().optional(), type: z.enum(TYPES).optional(), status: z.enum(["GRANTED", "REVOKED"]).optional() });

export async function listConsents(req: Request, user: AuthUser, q: z.infer<typeof listConsentsSchema>) {
  if (q.patientId) await assertPatientAccess(req, user, q.patientId, "demographics");
  const where: Prisma.ConsentWhereInput = {
    AND: [
      { patient: patientScope(user) },
      q.patientId ? { patientId: q.patientId } : {},
      q.type ? { type: q.type } : {},
      q.status ? { status: q.status } : {},
    ],
  };
  const [items, total] = await Promise.all([
    prisma.consent.findMany({ where, include, orderBy: { updatedAt: "desc" }, ...pageArgs(q) }),
    prisma.consent.count({ where }),
  ]);
  return { data: items, meta: pageMeta(q, total) };
}

export const grantConsentSchema = z.object({ patientId: z.string().uuid(), type: z.enum(TYPES), expiresAt: z.coerce.date().min(new Date(), "Expiry must be in the future").optional(), notes: z.string().max(300).optional() });

export async function grantConsent(req: Request, user: AuthUser, body: z.infer<typeof grantConsentSchema>) {
  await assertPatientAccess(req, user, body.patientId, "demographics");
  const c = await prisma.$transaction(async (tx) => {
    const consent = await tx.consent.upsert({
      where: { patientId_type: { patientId: body.patientId, type: body.type } },
      update: { status: "GRANTED", grantedAt: new Date(), revokedAt: null, expiresAt: body.expiresAt ?? null, notes: body.notes, recordedById: user.id },
      create: { ...body, recordedById: user.id },
      include,
    });
    await audit(req, { action: "CONSENT_GRANTED", entityType: "Consent", entityId: consent.id, patientId: body.patientId, metadata: { type: body.type } }, tx);
    return consent;
  });
  return c;
}

export const updateConsentSchema = z.object({ status: z.enum(["GRANTED", "REVOKED"]), notes: z.string().max(300).optional() });

export async function updateConsent(req: Request, user: AuthUser, id: string, body: z.infer<typeof updateConsentSchema>) {
  const existing = await prisma.consent.findUnique({ where: { id } });
  if (!existing) throw ApiError.notFound("Consent");
  await assertPatientAccess(req, user, existing.patientId, "demographics");
  const c = await prisma.$transaction(async (tx) => {
    const u = await tx.consent.update({
      where: { id },
      data: body.status === "REVOKED" ? { status: "REVOKED", revokedAt: new Date(), notes: body.notes } : { status: "GRANTED", grantedAt: new Date(), revokedAt: null, notes: body.notes },
      include,
    });
    await audit(req, { action: `CONSENT_${body.status}`, entityType: "Consent", entityId: id, patientId: existing.patientId, metadata: { type: existing.type } }, tx);
    return u;
  });
  return c;
}
