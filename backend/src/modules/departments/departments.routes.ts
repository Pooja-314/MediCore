import { Router } from "express";
import { authenticate, authorize } from "../../middleware/auth";
import { asyncHandler, idParam, ok } from "../../utils/http";
import { createDepartment, listDepartments, updateDepartment } from "./departments.service";

export const departmentsRouter = Router();
departmentsRouter.use(authenticate);

departmentsRouter.get(
  "/",
  authorize("department:read"),
  asyncHandler(async (_req, res) => {
    ok(res, await listDepartments());
  }),
);

departmentsRouter.post(
  "/",
  authorize("department:manage"),
  asyncHandler(async (req, res) => {
    ok(res, await createDepartment(req), 201);
  }),
);

departmentsRouter.put(
  "/:id",
  authorize("department:manage"),
  asyncHandler(async (req, res) => {
    const id = idParam(req);
    ok(res, await updateDepartment(req, id));
  }),
);
