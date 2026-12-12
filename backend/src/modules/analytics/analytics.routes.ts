import { Router } from "express";
import { env } from "../../config/env";
import { authenticate, authorize } from "../../middleware/auth";
import { ApiError, asyncHandler, ok } from "../../utils/http";

export const analyticsRouter = Router();
analyticsRouter.use(authenticate);

const ALLOWED = new Set(["overview", "appointments", "wait-times", "lab-turnaround", "population"]);

/** Authenticated proxy to the FastAPI analytics service (which is not exposed publicly). */
analyticsRouter.get(
  "/:report",
  authorize("analytics:read"),
  asyncHandler(async (req, res) => {
    const report = req.params.report;
    if (!ALLOWED.has(report)) throw ApiError.notFound("Report");
    const qs = new URLSearchParams();
    if (typeof req.query.days === "string" && /^\d{1,3}$/.test(req.query.days)) qs.set("days", req.query.days);
    try {
      const r = await fetch(`${env.AI_SERVICE_URL}/analytics/${report}?${qs}`, {
        headers: { "x-service-token": env.AI_SERVICE_TOKEN, "x-request-id": res.locals.requestId },
        signal: AbortSignal.timeout(env.AI_TIMEOUT_MS),
      });
      if (!r.ok) throw new Error(`status ${r.status}`);
      ok(res, await r.json());
    } catch {
      throw new ApiError(503, "ANALYTICS_UNAVAILABLE", "The analytics service is currently unavailable. Core features are unaffected.");
    }
  }),
);
