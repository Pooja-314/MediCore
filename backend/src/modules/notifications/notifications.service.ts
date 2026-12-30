import type { NotificationChannel, Prisma } from "@prisma/client";
import { type Request } from "express";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { audit } from "../audit/audit.service";

export async function enqueueNotification(
  tx: Prisma.TransactionClient,
  n: { key: string; channel: NotificationChannel; recipient: string; subject: string; body: string; userId?: string | null; },
) {
  // Idempotent: the unique key prevents duplicate notifications for the same event.
  await tx.notification.upsert({
    where: { idempotencyKey: n.key },
    update: {},
    create: { idempotencyKey: n.key, channel: n.channel, recipient: n.recipient, subject: n.subject, body: n.body, userId: n.userId ?? undefined },
  });
}

export interface NotificationProvider {
  name: string;
  send(n: { channel: NotificationChannel; recipient: string; subject: string; body: string; }): Promise<void>;
}

/** Sandbox provider: records delivery in logs only. No real email/SMS is sent (documented as mocked). */
export const sandboxProvider: NotificationProvider = {
  name: "sandbox",
  async send(n) {
    if (n.recipient.includes("fail@")) throw new Error("Sandbox simulated delivery failure");
    logger.info({ channel: n.channel, to: n.recipient.replace(/(.{2}).+(@.*)/, "$1***$2"), subject: n.subject }, "sandbox notification delivered");
  },
};

const MAX_ATTEMPTS = 3;

/** Processes pending notifications with bounded retries. Safe to run concurrently (SKIP LOCKED). */
export async function processNotifications(provider: NotificationProvider = sandboxProvider, batch = 20) {
  const rows = await prisma.$queryRaw<{ id: string; }[]>`
    SELECT id FROM "Notification" WHERE status = 'PENDING' AND attempts < ${MAX_ATTEMPTS}
    ORDER BY "createdAt" LIMIT ${batch} FOR UPDATE SKIP LOCKED`;
  let sent = 0;
  let failed = 0;
  for (const { id } of rows) {
    const n = await prisma.notification.findUnique({ where: { id } });
    if (!n || n.status !== "PENDING") continue;
    try {
      await provider.send(n);
      await prisma.notification.update({ where: { id }, data: { status: "SENT", sentAt: new Date(), attempts: { increment: 1 } } });
      sent++;
    } catch (e: any) {
      const attempts = n.attempts + 1;
      await prisma.notification.update({
        where: { id },
        data: { attempts, lastError: String(e?.message ?? e).slice(0, 300), status: attempts >= MAX_ATTEMPTS ? "FAILED" : "PENDING" },
      });
      failed++;
    }
  }
  return { processed: rows.length, sent, failed };
}

export async function listNotifications() {
  const items = await prisma.notification.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  const counts = await prisma.notification.groupBy({ by: ["status"], _count: true });
  return { data: items, meta: { counts: Object.fromEntries(counts.map((c) => [c.status, c._count])) } };
}

/** Controlled recovery path: re-queue FAILED notifications and process the queue now. */
export async function retryFailedNotifications(req: Request) {
  const r = await prisma.notification.updateMany({ where: { status: "FAILED" }, data: { status: "PENDING", attempts: 0 } });
  const result = await processNotifications();
  await audit(req, { action: "NOTIFICATIONS_RETRIED", entityType: "Notification", metadata: { requeued: r.count, ...result } });
  return { requeued: r.count, ...result };
}
