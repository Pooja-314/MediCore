import { Router } from "express";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, idParam, ok, parse } from "../../utils/http";
import { addToWaitlist, addToWaitlistSchema, cancelAppointment, cancelAppointmentSchema, changeAppointmentStatus, changeAppointmentStatusSchema, createAppointment, createSchema, listAppointments, listAppointmentsSchema, listWaitlist, loadScoped, updateAppointment, updateSchema, updateWaitlistEntry, updateWaitlistEntrySchema } from "./appointments.service";

export const appointmentsRouter = Router();
appointmentsRouter.use(authenticate);

appointmentsRouter.get(
  "/",
  authorize("appointment:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const q = parse(listAppointmentsSchema, req.query);
    const { data, meta } = await listAppointments(user, q);
    ok(res, data, 200, meta);
  }),
);

appointmentsRouter.post(
  "/",
  authorize("appointment:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(createSchema, req.body);
    const { appointment, replayed } = await createAppointment(req, user, body);
    res.setHeader("Idempotent-Replayed", String(replayed));
    ok(res, appointment, replayed ? 200 : 201);
  }),
);

appointmentsRouter.get(
  "/:id",
  authorize("appointment:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const appt = await loadScoped(req, user, idParam(req));
    ok(res, appt);
  }),
);

/** Reschedule (and/or edit reason/notes). Re-runs working-hours and conflict checks under the doctor lock. */
appointmentsRouter.put(
  "/:id",
  authorize("appointment:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const body = parse(updateSchema, req.body);
    const appt = await loadScoped(req, user, id);
    ok(res, await updateAppointment(req, id, body, appt));
  }),
);

appointmentsRouter.patch(
  "/:id/cancel",
  authorize("appointment:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const input = parse(cancelAppointmentSchema, req.body ?? {});
    const appt = await loadScoped(req, user, id);
    ok(res, await cancelAppointment(req, id, input, appt));
  }),
);

appointmentsRouter.patch(
  "/:id/status",
  authorize("appointment:checkin", "encounter:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const input = parse(changeAppointmentStatusSchema, req.body);
    const appt = await loadScoped(req, user, id);
    ok(res, await changeAppointmentStatus(req, id, input, appt));
  }),
);

/* ------------------------------ Waiting list ------------------------------ */
export const waitlistRouter = Router();
waitlistRouter.use(authenticate);

waitlistRouter.get(
  "/",
  authorize("waitlist:manage"),
  asyncHandler(async (_req, res) => {
    ok(res, await listWaitlist());
  }),
);

waitlistRouter.post(
  "/",
  authorize("waitlist:manage"),
  asyncHandler(async (req, res) => {
    const body = parse(addToWaitlistSchema, req.body);
    ok(res, await addToWaitlist(req, body), 201);
  }),
);

waitlistRouter.patch(
  "/:id",
  authorize("waitlist:manage"),
  asyncHandler(async (req, res) => {
    const id = idParam(req);
    const input = parse(updateWaitlistEntrySchema, req.body);
    ok(res, await updateWaitlistEntry(req, id, input));
  }),
);
