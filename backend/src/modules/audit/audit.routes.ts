import { Router } from "express";
import { z } from "zod";
import { authenticate, authorize } from "../../middleware/auth";
import { prisma } from "../../lib/prisma";
import { asyncHandler, ok, pageArgs, pageMeta, paginationSchema, parse } from "../../utils/http";

export const auditRouter = Router();
auditRouter.use(authenticate);

auditRouter.get(
  "/",
  authorize("audit:read"),
  asyncHandler(async (req, res) => {
    const q = parse(
      paginationSchema.extend({
        action: z.string().optional(),
        entityType: z.string().optional(),
        outcome: z.enum(["SUCCESS", "DENIED", "FAILURE"]).optional(),
        userId: z.string().uuid().optional(),
        patientId: z.string().uuid().optional(),
      }),
      req.query,
    );
    const where = {
      ...(q.action ? { action: { contains: q.action, mode: "insensitive" as const } } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.outcome ? { outcome: q.outcome } : {}),
      ...(q.userId ? { userId: q.userId } : {}),
      ...(q.patientId ? { patientId: q.patientId } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        include: { user: { select: { email: true } } },
        ...pageArgs(q),
      }),
      prisma.auditLog.count({ where }),
    ]);
    ok(res, items, 200, pageMeta(q, total));
  }),
);
