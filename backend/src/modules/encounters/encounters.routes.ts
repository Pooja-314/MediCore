import { Router } from "express";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, idParam, ok, parse } from "../../utils/http";
import { audit } from "../audit/audit.service";
import { addDiagnosis, changeEncounterStatus, changeEncounterStatusSchema, createEncounter, createEncounterSchema, listEncounters, listEncountersSchema, loadEncounter, recordVitals } from "./encounters.service";

export const encountersRouter = Router();
encountersRouter.use(authenticate);

encountersRouter.get(
  "/",
  authorize("encounter:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const q = parse(listEncountersSchema, req.query);
    const { data, meta } = await listEncounters(user, q);
    ok(res, data, 200, meta);
  }),
);

encountersRouter.post(
  "/",
  authorize("encounter:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(createEncounterSchema, req.body);
    ok(res, await createEncounter(req, user, body), 201);
  }),
);

encountersRouter.get(
  "/:id",
  authorize("encounter:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const enc = await loadEncounter(req, user, idParam(req));
    await audit(req, { action: "ENCOUNTER_VIEWED", entityType: "Encounter", entityId: enc.id, patientId: enc.patientId });
    ok(res, enc);
  }),
);

encountersRouter.patch(
  "/:id/status",
  authorize("encounter:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const enc = await loadEncounter(req, user, idParam(req));
    const input = parse(changeEncounterStatusSchema, req.body);
    ok(res, await changeEncounterStatus(req, enc, input));
  }),
);

encountersRouter.patch(
  "/:id/vitals",
  authorize("encounter:vitals"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const enc = await loadEncounter(req, user, idParam(req));
    ok(res, await recordVitals(req, enc));
  }),
);

encountersRouter.post(
  "/:id/diagnoses",
  authorize("diagnosis:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const enc = await loadEncounter(req, user, idParam(req));
    ok(res, await addDiagnosis(req, user, enc), 201);
  }),
);
