import { Router } from "express";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, idParam, ok, parse } from "../../utils/http";
import { createStaff, createStaffSchema, listStaff, setUserActive, setUserActiveSchema } from "./staff.service";

export const staffRouter = Router();
staffRouter.use(authenticate);

staffRouter.get(
  "/",
  authorize("staff:read"),
  asyncHandler(async (_req, res) => {
    ok(res, await listStaff());
  }),
);

staffRouter.post(
  "/",
  authorize("staff:manage"),
  asyncHandler(async (req, res) => {
    const body = parse(createStaffSchema, req.body);
    ok(res, await createStaff(req, body), 201);
  }),
);

/** Activate/deactivate an account. Admins cannot deactivate themselves (prevents lockout). */
staffRouter.patch(
  "/:id/status",
  authorize("staff:manage"),
  asyncHandler(async (req, res) => {
    const me = requireUser(req);
    const id = idParam(req);
    const input = parse(setUserActiveSchema, req.body);
    ok(res, await setUserActive(req, me, id, input));
  }),
);
