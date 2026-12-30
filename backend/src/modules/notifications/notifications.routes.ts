import { Router } from "express";
import { authenticate, authorize } from "../../middleware/auth";
import { asyncHandler, ok } from "../../utils/http";
import { listNotifications, retryFailedNotifications } from "./notifications.service";

export const notificationsRouter = Router();
notificationsRouter.use(authenticate);

notificationsRouter.get(
  "/",
  authorize("notification:read"),
  asyncHandler(async (_req, res) => {
    const { data, meta } = await listNotifications();
    ok(res, data, 200, meta);
  }),
);

/** Controlled recovery path: re-queue FAILED notifications and process the queue now. */
notificationsRouter.post(
  "/retry-failed",
  authorize("staff:manage"),
  asyncHandler(async (req, res) => {
    ok(res, await retryFailedNotifications(req));
  }),
);
