import type { Request } from "express";
import type { AuditOutcome, Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { logger } from "../../lib/logger";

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
