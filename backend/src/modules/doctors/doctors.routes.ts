import { Router } from "express";
import { z } from "zod";
import { authenticate, authorize } from "../../middleware/auth";
import { asyncHandler, idParam, ok, parse } from "../../utils/http";
import { availableSlots } from "../appointments/appointments.service";
import { createDoctor, createSchema, getDoctor, listDoctors, listDoctorsSchema } from "./doctors.service";

export const doctorsRouter = Router();
doctorsRouter.use(authenticate);

doctorsRouter.get(
  "/",
  authorize("doctor:read"),
  asyncHandler(async (req, res) => {
    const q = parse(listDoctorsSchema, req.query);
    const { data, meta } = await listDoctors(q);
    ok(res, data, 200, meta);
  }),
);

doctorsRouter.post(
  "/",
  authorize("doctor:manage"),
  asyncHandler(async (req, res) => {
    const body = parse(createSchema, req.body);
    ok(res, await createDoctor(req, body), 201);
  }),
);

doctorsRouter.get(
  "/:id",
  authorize("doctor:read"),
  asyncHandler(async (req, res) => {
    ok(res, await getDoctor(req));
  }),
);

doctorsRouter.get(
  "/:id/availability",
  authorize("doctor:read"),
  asyncHandler(async (req, res) => {
    const { date } = parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD") }), req.query);
    const r = await availableSlots(idParam(req), date);
    ok(res, { doctorId: r.doctor.id, date, timezone: r.timezone, slots: r.slots });
  }),
);
