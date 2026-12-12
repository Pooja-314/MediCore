import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { authenticate, authorize } from "../../middleware/auth";
import { ApiError, asyncHandler, idParam, ok, parse } from "../../utils/http";
import { audit } from "../audit/audit.service";

export const departmentsRouter = Router();
departmentsRouter.use(authenticate);

departmentsRouter.get(
  "/",
  authorize("department:read"),
  asyncHandler(async (_req, res) => {
    const items = await prisma.department.findMany({
      orderBy: { name: "asc" },
      include: { _count: { select: { doctors: true, staff: true, appointments: true } } },
    });
    ok(res, items);
  }),
);

const body = z.object({
  name: z.string().trim().min(2).max(100),
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{2,8}$/, "Code must be 2-8 letters"),
  description: z.string().max(500).optional(),
  location: z.string().max(100).optional(),
});

departmentsRouter.post(
  "/",
  authorize("department:manage"),
  asyncHandler(async (req, res) => {
    const d = await prisma.department.create({ data: parse(body, req.body) });
    await audit(req, { action: "DEPARTMENT_CREATED", entityType: "Department", entityId: d.id });
    ok(res, d, 201);
  }),
);

departmentsRouter.put(
  "/:id",
  authorize("department:manage"),
  asyncHandler(async (req, res) => {
    const id = idParam(req);
    if (!(await prisma.department.findUnique({ where: { id } }))) throw ApiError.notFound("Department");
    const d = await prisma.department.update({ where: { id }, data: parse(body.partial(), req.body) });
    await audit(req, { action: "DEPARTMENT_UPDATED", entityType: "Department", entityId: id });
    ok(res, d);
  }),
);
