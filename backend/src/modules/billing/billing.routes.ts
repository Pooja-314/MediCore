import { Router } from "express";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, idParam, ok, parse } from "../../utils/http";
import { createInvoice, createInvoiceSchema, getInvoice, listInvoices, listInvoicesSchema, recordPayment, recordPaymentSchema, voidInvoice } from "./billing.service";

export const invoicesRouter = Router();
export const paymentsRouter = Router();
invoicesRouter.use(authenticate);
paymentsRouter.use(authenticate);

invoicesRouter.get(
  "/",
  authorize("invoice:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const q = parse(listInvoicesSchema, req.query);
    const { data, meta } = await listInvoices(user, q);
    ok(res, data, 200, meta);
  }),
);

invoicesRouter.get(
  "/:id",
  authorize("invoice:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    ok(res, await getInvoice(req, user));
  }),
);

invoicesRouter.post(
  "/",
  authorize("invoice:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(createInvoiceSchema, req.body);
    ok(res, await createInvoice(req, user, body), 201);
  }),
);

invoicesRouter.patch(
  "/:id/void",
  authorize("invoice:manage"),
  asyncHandler(async (req, res) => {
    const id = idParam(req);
    ok(res, await voidInvoice(req, id));
  }),
);

/**
 * Records a payment. Requires an idempotency key (header `Idempotency-Key` or body) so client retries
 * never double-charge. The invoice row is locked (SELECT ... FOR UPDATE) to serialize concurrent payments.
 */
paymentsRouter.post(
  "/",
  authorize("payment:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(recordPaymentSchema, req.body);
    const { payment, replayed } = await recordPayment(req, user, body);
    if (replayed) res.setHeader("Idempotent-Replayed", "true");
    ok(res, payment, replayed ? 200 : 201);
  }),
);
