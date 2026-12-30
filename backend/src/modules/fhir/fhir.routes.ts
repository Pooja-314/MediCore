import { Router, type Response } from "express";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, idParam, parse } from "../../utils/http";
import { exportPatient, q, readPatient, searchAppointments, searchEncounters, searchObservations, searchPatients } from "./fhir.service";

export const fhirRouter = Router();
fhirRouter.use(authenticate);
const send = (res: Response, body: unknown, status = 200) => res.status(status).type("application/fhir+json").send(JSON.stringify(body));
const base = (req: any) => `${req.protocol}://${req.get("host")}/api/fhir`;

fhirRouter.get(
  "/metadata",
  asyncHandler(async (_req, res) => {
    send(res, {
      resourceType: "CapabilityStatement",
      status: "active",
      kind: "instance",
      fhirVersion: "4.0.1",
      format: ["application/fhir+json"],
      software: { name: "MediCore local FHIR facade (synthetic data)" },
      rest: [{ mode: "server", resource: ["Patient", "Appointment", "Encounter", "Observation"].map((type) => ({ type, interaction: [{ code: "read" }, { code: "search-type" }] })) }],
    });
  }),
);

fhirRouter.get(
  "/Patient",
  authorize("fhir:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const p = parse(q, req.query);
    send(res, await searchPatients(req, user, p, base(req)));
  }),
);

fhirRouter.get(
  "/Patient/:id",
  authorize("fhir:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    send(res, await readPatient(req, user, id));
  }),
);

fhirRouter.get(
  "/Appointment",
  authorize("fhir:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const p = parse(q, req.query);
    send(res, await searchAppointments(req, user, p, base(req)));
  }),
);

fhirRouter.get(
  "/Encounter",
  authorize("fhir:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    send(res, await searchEncounters(req, user, base(req)));
  }),
);

fhirRouter.get(
  "/Observation",
  authorize("fhir:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    send(res, await searchObservations(req, user, base(req)));
  }),
);

/**
 * Export a patient's resources as a FHIR transaction bundle to an external server.
 * If FHIR_SERVER_URL is not configured the local mock adapter returns the bundle without sending it.
 */
fhirRouter.post(
  "/export/Patient/:id",
  authorize("fhir:export"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    send(res, await exportPatient(req, user, id));
  }),
);
