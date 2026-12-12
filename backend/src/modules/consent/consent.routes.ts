import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { ApiError, asyncHandler, idParam, ok, pageArgs, pageMeta, paginationSchema, parse } from "../../utils/http";
import { assertPatientAccess, patientScope } from "../access";
import { audit } from "../audit/audit.service";

export const consentRouter = Router();
consentRouter.use(authenticate);

const include = { patient: { select: { id: true, mrn: true, firstName: true, lastName: true } } } as const;
const TYPES = ["TREATMENT", "DATA_SHARING", "AI_PROCESSING", "RESEARCH"] as const;

consentRouter.get(
  "/",
  authorize("consent:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const q = parse(paginationSchema.extend({ patientId: z.string().uuid().optional(), type: z.enum(TYPES).optional(), status: z.enum(["GRANTED", "REVOKED"]).optional() }), req.query);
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
    ok(res, items, 200, pageMeta(q, total));
  }),
);

consentRouter.post(
  "/",
  authorize("consent:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(
      z.object({ patientId: z.string().uuid(), type: z.enum(TYPES), expiresAt: z.coerce.date().min(new Date(), "Expiry must be in the future").optional(), notes: z.string().max(300).optional() }),
      req.body,
    );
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
    ok(res, c, 201);
  }),
);

consentRouter.patch(
  "/:id",
  authorize("consent:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const body = parse(z.object({ status: z.enum(["GRANTED", "REVOKED"]), notes: z.string().max(300).optional() }), req.body);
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
    ok(res, c);
  }),
);
