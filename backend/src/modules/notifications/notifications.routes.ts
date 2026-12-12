import { Router } from "express";
import { prisma } from "../../lib/prisma";
import { authenticate, authorize } from "../../middleware/auth";
import { asyncHandler, ok } from "../../utils/http";
import { processNotifications } from "./notifications.service";
import { audit } from "../audit/audit.service";

export const notificationsRouter = Router();
notificationsRouter.use(authenticate);

notificationsRouter.get(
  "/",
  authorize("notification:read"),
  asyncHandler(async (_req, res) => {
    const items = await prisma.notification.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
    const counts = await prisma.notification.groupBy({ by: ["status"], _count: true });
    ok(res, items, 200, { counts: Object.fromEntries(counts.map((c) => [c.status, c._count])) });
  }),
);

/** Controlled recovery path: re-queue FAILED notifications and process the queue now. */
notificationsRouter.post(
  "/retry-failed",
  authorize("staff:manage"),
  asyncHandler(async (req, res) => {
    const r = await prisma.notification.updateMany({ where: { status: "FAILED" }, data: { status: "PENDING", attempts: 0 } });
    const result = await processNotifications();
    await audit(req, { action: "NOTIFICATIONS_RETRIED", entityType: "Notification", metadata: { requeued: r.count, ...result } });
    ok(res, { requeued: r.count, ...result });
  }),
);
