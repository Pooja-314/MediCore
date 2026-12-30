import { Router } from "express";
import { authenticate, authorize } from "../../middleware/auth";
import { asyncHandler, ok, parse } from "../../utils/http";
import { listAuditLog, listAuditLogSchema } from "./audit.service";

export const auditRouter = Router();
auditRouter.use(authenticate);

auditRouter.get(
  "/",
  authorize("audit:read"),
  asyncHandler(async (req, res) => {
    const q = parse(listAuditLogSchema, req.query);
    const { data, meta } = await listAuditLog(q);
    ok(res, data, 200, meta);
  }),
);
