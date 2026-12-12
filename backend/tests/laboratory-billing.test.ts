import { randomUUID } from "crypto";
import { api, auth, ids, prisma } from "./helpers";

describe("laboratory", () => {
  it("orders, processes and completes a lab order with validated results", async () => {
    const { patient, patient2 } = await ids();
    await prisma.labOrder.updateMany({ where: { patientId: patient.id, testCode: "CBC", status: { in: ["ORDERED", "SAMPLE_COLLECTED", "IN_PROGRESS"] } }, data: { status: "CANCELLED" } });
    const order = await api().post("/api/v1/lab-orders").set(await auth("doctor")).send({ patientId: patient.id, testCode: "CBC", priority: "STAT" });
    expect(order.status).toBe(201);
    const id = order.body.data.id;
    expect((await api().post("/api/v1/lab-orders").set(await auth("doctor")).send({ patientId: patient.id, testCode: "CBC" })).body.error.code).toBe("DUPLICATE_LAB_ORDER");
    expect((await api().post("/api/v1/lab-orders").set(await auth("doctor")).send({ patientId: patient.id, testCode: "XYZ" })).status).toBe(400);
    const lab = await auth("lab");
    expect((await api().patch(`/api/v1/lab-orders/${id}/status`).set(lab).send({ status: "COMPLETED" })).body.error.code).toBe("INVALID_TRANSITION");
    expect((await api().patch(`/api/v1/lab-orders/${id}/status`).set(lab).send({ status: "SAMPLE_COLLECTED" })).status).toBe(200);
    // wrong patient association is rejected and audited
    const wrong = await api().post("/api/v1/lab-results").set(lab).send({ labOrderId: id, patientId: patient2.id, results: [{ analyte: "Hemoglobin", value: "13", unit: "g/dL" }] });
    expect(wrong.body.error.code).toBe("PATIENT_MISMATCH");
    const unit = await api().post("/api/v1/lab-results").set(lab).send({ labOrderId: id, patientId: patient.id, results: [{ analyte: "Hemoglobin", value: "13", unit: "mg/dL" }] });
    expect(unit.body.error.code).toBe("UNIT_MISMATCH");
    const ok = await api().post("/api/v1/lab-results").set(lab).send({ labOrderId: id, patientId: patient.id, results: [{ analyte: "Hemoglobin", value: "6.1", unit: "g/dL" }, { analyte: "WBC", value: "7" }] });
    expect(ok.status).toBe(201);
    expect(ok.body.data.status).toBe("COMPLETED");
    expect(ok.body.data.results.find((r: any) => r.analyte === "Hemoglobin").flag).toBe("CRITICAL");
    // patient sees own result; doctor cannot enter results
    expect((await api().post("/api/v1/lab-results").set(await auth("doctor")).send({})).status).toBe(403);
    const mine = await api().get("/api/v1/lab-orders").set(await auth("patient"));
    expect(mine.body.data.every((o: any) => o.patient.id === patient.id)).toBe(true);
  });
});

describe("billing", () => {
  it("generates invoices, records idempotent payments and prevents overpayment", async () => {
    const { patient } = await ids();
    const b = await auth("billing");
    const inv = await api().post("/api/v1/invoices").set(b).send({ patientId: patient.id, taxRate: 0.05, items: [{ description: "Consultation", quantity: 1, unitPrice: 1000 }, { description: "Dressing", quantity: 2, unitPrice: 50 }] });
    expect(inv.status).toBe(201);
    expect(Number(inv.body.data.total)).toBe(1155);
    const id = inv.body.data.id;
    expect((await api().post("/api/v1/payments").set(b).send({ invoiceId: id, amount: 100, method: "CASH" })).status).toBe(400); // missing key
    const key = randomUUID();
    const p1 = await api().post("/api/v1/payments").set({ ...b, "Idempotency-Key": key }).send({ invoiceId: id, amount: 500, method: "UPI" });
    const p2 = await api().post("/api/v1/payments").set({ ...b, "Idempotency-Key": key }).send({ invoiceId: id, amount: 500, method: "UPI" });
    expect(p1.status).toBe(201);
    expect(p2.status).toBe(200);
    expect(p2.body.data.id).toBe(p1.body.data.id);
    const after = await api().get(`/api/v1/invoices/${id}`).set(b);
    expect(after.body.data.status).toBe("PARTIALLY_PAID");
    expect(after.body.data.balance).toBe(655);
    const over = await api().post("/api/v1/payments").set({ ...b, "Idempotency-Key": randomUUID() }).send({ invoiceId: id, amount: 10000, method: "CARD" });
    expect(over.body.error.code).toBe("OVERPAYMENT");
    expect((await api().post("/api/v1/payments").set({ ...b, "Idempotency-Key": randomUUID() }).send({ invoiceId: id, amount: 655, method: "CARD" })).status).toBe(201);
    expect((await api().get(`/api/v1/invoices/${id}`).set(b)).body.data.status).toBe("PAID");
    expect((await api().patch(`/api/v1/invoices/${id}/void`).set(b)).body.error.code).toBe("INVOICE_HAS_PAYMENTS");
  });

  it("concurrent payments cannot exceed the invoice total", async () => {
    const { patient } = await ids();
    const b = await auth("billing");
    const id = (await api().post("/api/v1/invoices").set(b).send({ patientId: patient.id, items: [{ description: "X-ray", quantity: 1, unitPrice: 800 }] })).body.data.id;
    const rs = await Promise.all([1, 2, 3].map(() => api().post("/api/v1/payments").set({ ...b, "Idempotency-Key": randomUUID() }).send({ invoiceId: id, amount: 500, method: "CASH" })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(Number((await prisma.invoice.findUniqueOrThrow({ where: { id } })).amountPaid)).toBe(500);
  });

  it("rejects invalid invoices", async () => {
    const { patient } = await ids();
    expect((await api().post("/api/v1/invoices").set(await auth("billing")).send({ patientId: patient.id, items: [] })).status).toBe(400);
  });
});
