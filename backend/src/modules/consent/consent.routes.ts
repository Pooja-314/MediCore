import { Router } from "express";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, idParam, ok, parse } from "../../utils/http";
import { grantConsent, grantConsentSchema, listConsents, listConsentsSchema, updateConsent, updateConsentSchema } from "./consent.service";

export const consentRouter = Router();
consentRouter.use(authenticate);

consentRouter.get(
  "/",
  authorize("consent:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const q = parse(listConsentsSchema, req.query);
    const { data, meta } = await listConsents(req, user, q);
    ok(res, data, 200, meta);
  }),
);

consentRouter.post(
  "/",
  authorize("consent:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(grantConsentSchema, req.body);
    ok(res, await grantConsent(req, user, body), 201);
  }),
);

consentRouter.patch(
  "/:id",
  authorize("consent:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const body = parse(updateConsentSchema, req.body);
    ok(res, await updateConsent(req, user, id, body));
  }),
);
