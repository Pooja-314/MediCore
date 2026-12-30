import { Router } from "express";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, idParam, ok, parse } from "../../utils/http";
import { LAB_CATALOG, rangeText } from "./catalog";
import { changeLabOrderStatus, changeLabOrderStatusSchema, createLabOrder, createLabOrderSchema, enterLabResults, enterLabResultsSchema, listLabOrders, listLabOrdersSchema } from "./laboratory.service";

export const labOrdersRouter = Router();
export const labResultsRouter = Router();
labOrdersRouter.use(authenticate);
labResultsRouter.use(authenticate);

labOrdersRouter.get(
  "/catalog",
  authorize("lab:read"),
  asyncHandler(async (_req, res) => ok(res, Object.entries(LAB_CATALOG).map(([code, t]) => ({ code, name: t.name, analytes: t.analytes.map((a) => ({ ...a, referenceRange: rangeText(a) })) })))),
);

labOrdersRouter.get(
  "/",
  authorize("lab:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const q = parse(listLabOrdersSchema, req.query);
    const { data, meta } = await listLabOrders(user, q);
    ok(res, data, 200, meta);
  }),
);

labOrdersRouter.post(
  "/",
  authorize("lab:order"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(createLabOrderSchema, req.body);
    ok(res, await createLabOrder(req, user, body), 201);
  }),
);

labOrdersRouter.patch(
  "/:id/status",
  authorize("lab:process", "lab:order"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const input = parse(changeLabOrderStatusSchema, req.body);
    ok(res, await changeLabOrderStatus(req, user, id, input));
  }),
);

labResultsRouter.post(
  "/",
  authorize("lab:process"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(enterLabResultsSchema, req.body);
    ok(res, await enterLabResults(req, user, body), 201);
  }),
);
