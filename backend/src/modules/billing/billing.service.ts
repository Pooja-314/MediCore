import { Prisma } from "@prisma/client";
import { randomInt } from "crypto";
import type { Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError, idParam, money, pageArgs, pageMeta, paginationSchema } from "../../utils/http";
import { audit } from "../audit/audit.service";

const include = {
  patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
  items: true,
  payments: { orderBy: { paidAt: "desc" as const } },
} satisfies Prisma.InvoiceInclude;

const withBalance = <T extends { total: Prisma.Decimal; amountPaid: Prisma.Decimal; }>(i: T) => ({ ...i, balance: money(Number(i.total) - Number(i.amountPaid)) });

export const listInvoicesSchema = paginationSchema.extend({ status: z.enum(["DRAFT", "ISSUED", "PARTIALLY_PAID", "PAID", "VOID"]).optional(), patientId: z.string().uuid().optional(), outstanding: z.enum(["true", "false"]).optional() });

export async function listInvoices(user: AuthUser, q: z.infer<typeof listInvoicesSchema>) {
  const where: Prisma.InvoiceWhereInput = {
    AND: [
      user.role === "PATIENT" ? { patientId: user.patientId ?? "none" } : {},
      q.status ? { status: q.status } : {},
      q.patientId ? { patientId: q.patientId } : {},
      q.outstanding === "true" ? { status: { in: ["ISSUED", "PARTIALLY_PAID"] } } : {},
    ],
  };
  const [items, total, agg] = await Promise.all([
    prisma.invoice.findMany({ where, include, orderBy: { issuedAt: "desc" }, ...pageArgs(q) }),
    prisma.invoice.count({ where }),
    prisma.invoice.aggregate({ where: { AND: [where, { status: { not: "VOID" } }] }, _sum: { total: true, amountPaid: true } }),
  ]);
  return {
    data: items.map(withBalance), meta: {
      ...pageMeta(q, total),
      totals: { billed: money(agg._sum.total ?? 0), collected: money(agg._sum.amountPaid ?? 0), outstanding: money(Number(agg._sum.total ?? 0) - Number(agg._sum.amountPaid ?? 0)) },
    }
  };
}

export async function getInvoice(req: Request, user: AuthUser) {
  const inv = await prisma.invoice.findUnique({ where: { id: idParam(req) }, include });
  if (!inv) throw ApiError.notFound("Invoice");
  if (user.role === "PATIENT" && inv.patientId !== user.patientId) {
    await audit(req, { action: "INVOICE_ACCESS_DENIED", entityType: "Invoice", entityId: inv.id, patientId: inv.patientId, outcome: "DENIED" });
    throw ApiError.forbidden();
  }
  return withBalance(inv);
}

export const createInvoiceSchema = z.object({
  patientId: z.string().uuid(),
  appointmentId: z.string().uuid().optional(),
  encounterId: z.string().uuid().optional(),
  taxRate: z.number().min(0).max(0.3).default(0),
  dueDate: z.coerce.date().optional(),
  items: z
    .array(z.object({ description: z.string().trim().min(2).max(200), quantity: z.number().int().min(1).max(1000), unitPrice: z.number().min(0).max(1_000_000) }))
    .min(1)
    .max(50),
});

export async function createInvoice(req: Request, user: AuthUser, body: z.infer<typeof createInvoiceSchema>) {
  const patient = await prisma.patient.findFirst({ where: { id: body.patientId, isDeleted: false } });
  if (!patient) throw ApiError.notFound("Patient");
  if (body.appointmentId) {
    const a = await prisma.appointment.findUnique({ where: { id: body.appointmentId } });
    if (!a || a.patientId !== body.patientId) throw ApiError.badRequest("Appointment does not belong to this patient");
  }
  if (body.encounterId) {
    const e = await prisma.encounter.findUnique({ where: { id: body.encounterId } });
    if (!e || e.patientId !== body.patientId) throw ApiError.badRequest("Encounter does not belong to this patient");
  }
  const items = body.items.map((i) => ({ ...i, amount: money(i.quantity * i.unitPrice) }));
  const subtotal = money(items.reduce((s, i) => s + i.amount, 0));
  const tax = money(subtotal * body.taxRate);
  const invoiceNumber = `INV-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${String(randomInt(0, 1e6)).padStart(6, "0")}`;
  const inv = await prisma.$transaction(async (tx) => {
    const i = await tx.invoice.create({
      data: {
        invoiceNumber,
        patientId: body.patientId,
        appointmentId: body.appointmentId,
        encounterId: body.encounterId,
        subtotal,
        tax,
        total: money(subtotal + tax),
        dueDate: body.dueDate,
        createdById: user.id,
        items: { create: items },
      },
      include,
    });
    await audit(req, { action: "INVOICE_CREATED", entityType: "Invoice", entityId: i.id, patientId: body.patientId, metadata: { total: Number(i.total) } }, tx);
    return i;
  });
  return withBalance(inv);
}

export async function voidInvoice(req: Request, id: string) {
  const inv = await prisma.invoice.findUnique({ where: { id } });
  if (!inv) throw ApiError.notFound("Invoice");
  if (Number(inv.amountPaid) > 0) throw new ApiError(422, "INVOICE_HAS_PAYMENTS", "Invoices with payments cannot be voided");
  if (inv.status === "VOID") return inv;
  const u = await prisma.invoice.update({ where: { id }, data: { status: "VOID" }, include });
  await audit(req, { action: "INVOICE_VOIDED", entityType: "Invoice", entityId: id, patientId: inv.patientId });
  return withBalance(u);
}

export const recordPaymentSchema = z.object({
  invoiceId: z.string().uuid(),
  amount: z.number().positive().max(10_000_000),
  method: z.enum(["CASH", "CARD", "UPI", "INSURANCE", "BANK_TRANSFER"]),
  reference: z.string().max(100).optional(),
  idempotencyKey: z.string().min(8).max(100).optional(),
});

/**
 * Records a payment. Requires an idempotency key (header `Idempotency-Key` or body) so client retries
 * never double-charge. The invoice row is locked (SELECT ... FOR UPDATE) to serialize concurrent payments.
 */
export async function recordPayment(req: Request, user: AuthUser, body: z.infer<typeof recordPaymentSchema>) {
  const key = req.header("idempotency-key") ?? body.idempotencyKey;
  if (!key) throw ApiError.badRequest("Idempotency-Key header is required for payments");
  const findPrior = async () => {
    const prior = await prisma.payment.findUnique({ where: { idempotencyKey: key } });
    if (prior && (prior.invoiceId !== body.invoiceId || money(prior.amount) !== money(body.amount))) throw ApiError.conflict("Idempotency key reused with different payment details");
    return prior;
  };
  const prior = await findPrior();
  if (prior) return { payment: prior, replayed: true };
  try {
    const payment = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; status: string; total: Prisma.Decimal; amountPaid: Prisma.Decimal; patientId: string; }[]>`
        SELECT id, status, total, "amountPaid", "patientId" FROM "Invoice" WHERE id = ${body.invoiceId}::uuid FOR UPDATE`;
      const inv = rows[0];
      if (!inv) throw ApiError.notFound("Invoice");
      if (inv.status === "VOID" || inv.status === "PAID" || inv.status === "DRAFT") throw new ApiError(422, "INVOICE_NOT_PAYABLE", `Invoice is ${inv.status}`);
      const balance = money(Number(inv.total) - Number(inv.amountPaid));
      if (money(body.amount) > balance) throw new ApiError(422, "OVERPAYMENT", `Payment exceeds outstanding balance of ${balance}`);
      const p = await tx.payment.create({ data: { invoiceId: inv.id, amount: body.amount, method: body.method, reference: body.reference, idempotencyKey: key, receivedById: user.id } });
      const newPaid = money(Number(inv.amountPaid) + body.amount);
      await tx.invoice.update({ where: { id: inv.id }, data: { amountPaid: newPaid, status: newPaid >= Number(inv.total) ? "PAID" : "PARTIALLY_PAID" } });
      await audit(req, { action: "PAYMENT_RECORDED", entityType: "Payment", entityId: p.id, patientId: inv.patientId, metadata: { amount: body.amount, method: body.method } }, tx);
      return p;
    });
    return { payment, replayed: false };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const p = await findPrior(); // a concurrent request with the same key won
      if (p) return { payment: p, replayed: true };
    }
    throw e;
  }
}
