import type { Prisma } from "@prisma/client";
import type { Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError, pageArgs, pageMeta, paginationSchema } from "../../utils/http";
import { assertPatientAccess, requireConsent } from "../access";
import { audit } from "../audit/audit.service";
import { LAB_CATALOG, computeFlag, rangeText } from "./catalog";

const include = {
  patient: { select: { id: true, mrn: true, firstName: true, lastName: true, dateOfBirth: true } },
  doctor: { select: { firstName: true, lastName: true } },
  results: true,
} satisfies Prisma.LabOrderInclude;

const LAB_TRANSITIONS: Record<string, string[]> = {
  ORDERED: ["SAMPLE_COLLECTED", "CANCELLED"],
  SAMPLE_COLLECTED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
};

export const listLabOrdersSchema = paginationSchema.extend({
  status: z.enum(["ORDERED", "SAMPLE_COLLECTED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]).optional(),
  priority: z.enum(["ROUTINE", "URGENT", "STAT"]).optional(),
  patientId: z.string().uuid().optional(),
});

export async function listLabOrders(user: AuthUser, q: z.infer<typeof listLabOrdersSchema>) {
  const scope: Prisma.LabOrderWhereInput =
    user.role === "PATIENT" ? { patientId: user.patientId ?? "none" } : user.role === "DOCTOR" ? { doctorId: user.doctorId ?? "none" } : {};
  const where: Prisma.LabOrderWhereInput = {
    AND: [scope, q.status ? { status: q.status } : {}, q.priority ? { priority: q.priority } : {}, q.patientId ? { patientId: q.patientId } : {}],
  };
  const [items, total] = await Promise.all([
    prisma.labOrder.findMany({ where, include, orderBy: [{ orderedAt: "desc" }], ...pageArgs(q) }),
    prisma.labOrder.count({ where }),
  ]);
  return { data: items, meta: pageMeta(q, total) };
}

export const createLabOrderSchema = z.object({
  patientId: z.string().uuid(),
  encounterId: z.string().uuid().optional(),
  testCode: z.string().refine((c) => c in LAB_CATALOG, "Unknown test code"),
  priority: z.enum(["ROUTINE", "URGENT", "STAT"]).default("ROUTINE"),
  notes: z.string().max(500).optional(),
});

export async function createLabOrder(req: Request, user: AuthUser, body: z.infer<typeof createLabOrderSchema>) {
  await assertPatientAccess(req, user, body.patientId, "clinical");
  await requireConsent(req, body.patientId, "TREATMENT");
  if (body.encounterId) {
    const enc = await prisma.encounter.findUnique({ where: { id: body.encounterId } });
    if (!enc || enc.patientId !== body.patientId) throw ApiError.badRequest("Encounter does not belong to this patient");
  }
  const dup = await prisma.labOrder.findFirst({
    where: { patientId: body.patientId, testCode: body.testCode, status: { in: ["ORDERED", "SAMPLE_COLLECTED", "IN_PROGRESS"] } },
  });
  if (dup) throw new ApiError(409, "DUPLICATE_LAB_ORDER", "An open order for this test already exists for the patient");
  const order = await prisma.$transaction(async (tx) => {
    const o = await tx.labOrder.create({ data: { ...body, testName: LAB_CATALOG[body.testCode].name, doctorId: user.doctorId! }, include });
    await audit(req, { action: "LAB_ORDER_CREATED", entityType: "LabOrder", entityId: o.id, patientId: body.patientId, metadata: { testCode: body.testCode } }, tx);
    return o;
  });
  return order;
}

export const changeLabOrderStatusSchema = z.object({ status: z.enum(["SAMPLE_COLLECTED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]) });

export async function changeLabOrderStatus(req: Request, user: AuthUser, id: string, { status }: z.infer<typeof changeLabOrderStatusSchema>) {
  const order = await prisma.labOrder.findUnique({ where: { id }, include });
  if (!order) throw ApiError.notFound("Lab order");
  if (user.role === "DOCTOR" && (status !== "CANCELLED" || order.doctorId !== user.doctorId)) throw ApiError.forbidden("Doctors may only cancel their own orders");
  if (!LAB_TRANSITIONS[order.status].includes(status)) throw new ApiError(422, "INVALID_TRANSITION", `Cannot move lab order from ${order.status} to ${status}`);
  if (status === "COMPLETED" && order.results.length === 0) throw new ApiError(422, "RESULTS_REQUIRED", "Enter results before completing the order");
  const data: Prisma.LabOrderUpdateInput = { status };
  if (status === "SAMPLE_COLLECTED") data.collectedAt = new Date();
  if (status === "COMPLETED") data.completedAt = new Date();
  const u = await prisma.labOrder.update({ where: { id }, data, include });
  await audit(req, { action: `LAB_ORDER_${status}`, entityType: "LabOrder", entityId: id, patientId: order.patientId });
  return u;
}

export const enterLabResultsSchema = z.object({
  labOrderId: z.string().uuid(),
  patientId: z.string().uuid(), // defensive check against wrong-patient result association
  complete: z.boolean().default(true),
  results: z
    .array(
      z.object({
        analyte: z.string().trim().min(1).max(80),
        value: z.string().trim().min(1).max(80),
        unit: z.string().trim().max(20).optional(),
        referenceRange: z.string().max(40).optional(),
      }),
    )
    .min(1)
    .max(30),
});

export async function enterLabResults(req: Request, user: AuthUser, body: z.infer<typeof enterLabResultsSchema>) {
  const order = await prisma.labOrder.findUnique({ where: { id: body.labOrderId } });
  if (!order) throw ApiError.notFound("Lab order");
  if (order.patientId !== body.patientId) {
    await audit(req, { action: "LAB_RESULT_PATIENT_MISMATCH", entityType: "LabOrder", entityId: order.id, patientId: body.patientId, outcome: "DENIED" });
    throw new ApiError(422, "PATIENT_MISMATCH", "Result patient does not match the lab order's patient");
  }
  if (!["SAMPLE_COLLECTED", "IN_PROGRESS"].includes(order.status)) throw new ApiError(422, "INVALID_TRANSITION", `Results cannot be entered for an order in ${order.status} status`);
  const catalog = LAB_CATALOG[order.testCode];
  const rows = body.results.map((r) => {
    const def = catalog?.analytes.find((a) => a.name.toLowerCase() === r.analyte.toLowerCase());
    if (def && r.unit !== undefined && r.unit !== def.unit) throw new ApiError(422, "UNIT_MISMATCH", `Unit for ${def.name} must be ${def.unit || "(none)"}`);
    const num = Number(r.value);
    const numeric = Number.isFinite(num) ? num : null;
    return {
      labOrderId: order.id,
      analyte: def?.name ?? r.analyte,
      value: r.value,
      numericValue: numeric,
      unit: def?.unit ?? r.unit,
      referenceRange: r.referenceRange ?? (def ? rangeText(def) : undefined),
      flag: computeFlag(def, numeric),
      resultedById: user.id,
    };
  });
  const result = await prisma.$transaction(async (tx) => {
    await tx.labResult.createMany({ data: rows });
    const o = await tx.labOrder.update({
      where: { id: order.id },
      data: body.complete ? { status: "COMPLETED", completedAt: new Date() } : { status: "IN_PROGRESS" },
      include,
    });
    await audit(req, { action: "LAB_RESULTS_ENTERED", entityType: "LabOrder", entityId: order.id, patientId: order.patientId, metadata: { count: rows.length, critical: rows.filter((r) => r.flag === "CRITICAL").length } }, tx);
    return o;
  });
  return result;
}
