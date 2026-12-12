import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, idParam, ok, parse } from "../../utils/http";
import { cancelWorkflow, confirmWorkflow, getWorkflow, startSchema, startWorkflow } from "./agent.service";

export const agentRouter = Router();
agentRouter.use(authenticate, authorize("agent:booking"));

agentRouter.get(
  "/appointment-workflows",
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const items = await prisma.agentWorkflow.findMany({
      where: ["ADMIN", "RECEPTIONIST"].includes(user.role) ? {} : { ownerId: user.id },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    ok(res, items);
  }),
);

agentRouter.post(
  "/appointment-workflows",
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(startSchema, { ...req.body, idempotencyKey: req.header("idempotency-key") ?? req.body?.idempotencyKey });
    const { workflow, replayed } = await startWorkflow(req, user, body);
    ok(res, workflow, replayed ? 200 : 201);
  }),
);

agentRouter.get("/appointment-workflows/:id", asyncHandler(async (req, res) => ok(res, await getWorkflow(requireUser(req), idParam(req)))));

agentRouter.post(
  "/appointment-workflows/:id/confirm",
  asyncHandler(async (req, res) => {
    const body = parse(z.object({ approve: z.literal(true), slotStart: z.string().datetime(), doctorId: z.string().uuid() }), req.body);
    ok(res, await confirmWorkflow(req, requireUser(req), idParam(req), body.slotStart, body.doctorId));
  }),
);

agentRouter.post(
  "/appointment-workflows/:id/cancel",
  asyncHandler(async (req, res) => ok(res, await cancelWorkflow(req, requireUser(req), idParam(req)))),
);
