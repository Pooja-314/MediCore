import type { AuditOutcome, Prisma } from "@prisma/client";
import { type Request } from "express";
import { z } from "zod";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { pageArgs, pageMeta, paginationSchema } from "../../utils/http";

export interface AuditEvent {
  action: string;
  entityType: string;
  entityId?: string | null;
  patientId?: string | null;
  outcome?: AuditOutcome;
  metadata?: Prisma.InputJsonValue;
}

/** Append-only audit trail. Never stores secrets or full clinical payloads — only identifiers and context. */
export async function audit(req: Request | null, ev: AuditEvent, tx: Prisma.TransactionClient = prisma) {
  try {
    await tx.auditLog.create({
      data: {
        userId: req?.user?.id,
        role: req?.user?.role,
        action: ev.action,
        entityType: ev.entityType,
        entityId: ev.entityId ?? undefined,
        patientId: ev.patientId ?? undefined,
        outcome: ev.outcome ?? "SUCCESS",
        requestId: req?.res?.locals.requestId,
        ipAddress: req?.ip,
        userAgent: req?.header("user-agent")?.slice(0, 200),
        metadata: ev.metadata,
      },
    });
  } catch (err) {
    // Audit failures must be visible to operators but must not leak to the client.
    logger.error({ err, action: ev.action }, "audit write failed");
    if (tx !== prisma) throw err; // inside a transaction: fail the whole operation
  }
}

export const listAuditLogSchema = paginationSchema.extend({
  action: z.string().optional(),
  entityType: z.string().optional(),
  outcome: z.enum(["SUCCESS", "DENIED", "FAILURE"]).optional(),
  userId: z.string().uuid().optional(),
  patientId: z.string().uuid().optional(),
});

export async function listAuditLog(q: z.infer<typeof listAuditLogSchema>) {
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
  return { data: items, meta: pageMeta(q, total) };
}
