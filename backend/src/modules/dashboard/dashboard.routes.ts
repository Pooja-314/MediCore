import { Router } from "express";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, ok } from "../../utils/http";
import { dashboardFor } from "./dashboard.service";

export const dashboardRouter = Router();
dashboardRouter.use(authenticate);

dashboardRouter.get(
  "/",
  authorize("dashboard:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    ok(res, await dashboardFor(user));
  }),
);
