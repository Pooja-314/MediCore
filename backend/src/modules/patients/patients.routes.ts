import { Router } from "express";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, idParam, ok, parse } from "../../utils/http";
import { archivePatient, clean, createPatient, getPatientRecord, listPatients, listPatientsSchema, patientBody, updatePatient } from "./patients.service";

export const patientsRouter = Router();
patientsRouter.use(authenticate);

patientsRouter.get(
  "/",
  authorize("patient:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const q = parse(listPatientsSchema, req.query);
    const { data, meta } = await listPatients(user, q);
    ok(res, data, 200, meta);
  }),
);

patientsRouter.post(
  "/",
  authorize("patient:create"),
  asyncHandler(async (req, res) => {
    const body = clean(parse(patientBody, req.body));
    ok(res, await createPatient(req, body), 201);
  }),
);

patientsRouter.get(
  "/:id",
  authorize("patient:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    ok(res, await getPatientRecord(req, user, id));
  }),
);

patientsRouter.put(
  "/:id",
  authorize("patient:update"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    ok(res, await updatePatient(req, user, id));
  }),
);

/** Soft delete: clinical records are retained; patient is hidden from lists. */
patientsRouter.delete(
  "/:id",
  authorize("patient:delete"),
  asyncHandler(async (req, res) => {
    const id = idParam(req);
    ok(res, await archivePatient(req, id));
  }),
);
