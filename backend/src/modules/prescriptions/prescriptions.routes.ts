import { Router } from "express";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, idParam, ok, parse } from "../../utils/http";
import { loadEncounter } from "../encounters/encounters.service";
import { changePrescriptionStatus, changePrescriptionStatusSchema, createPrescription, createPrescriptionSchema, listMedications, listPrescriptions, listPrescriptionsSchema } from "./prescriptions.service";

export const prescriptionsRouter = Router();
prescriptionsRouter.use(authenticate);

prescriptionsRouter.get(
  "/",
  authorize("prescription:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const q = parse(listPrescriptionsSchema, req.query);
    const { data, meta } = await listPrescriptions(user, q);
    ok(res, data, 200, meta);
  }),
);

prescriptionsRouter.post(
  "/",
  authorize("prescription:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(createPrescriptionSchema, req.body);
    const enc = await loadEncounter(req, user, body.encounterId);
    ok(res, await createPrescription(req, user, body, enc), 201);
  }),
);

prescriptionsRouter.patch(
  "/:id/status",
  authorize("prescription:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const input = parse(changePrescriptionStatusSchema, req.body);
    ok(res, await changePrescriptionStatus(req, user, id, input));
  }),
);

export const medicationsRouter = Router();
medicationsRouter.use(authenticate);
medicationsRouter.get(
  "/",
  authorize("medication:read"),
  asyncHandler(async (_req, res) => ok(res, await listMedications())),
);
