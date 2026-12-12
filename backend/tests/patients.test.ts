import { api, auth, prisma } from "./helpers";

describe("patients", () => {
  let id: string;
  it("receptionist registers a patient (audited)", async () => {
    const r = await api().post("/api/v1/patients").set(await auth("reception")).send({ firstName: "Test", lastName: "Patient", dateOfBirth: "1988-05-05", gender: "MALE", phone: "+91 99999 11111", bloodGroup: "O+" });
    expect(r.status).toBe(201);
    expect(r.body.data.mrn).toMatch(/^MRN-/);
    id = r.body.data.id;
    expect(await prisma.auditLog.count({ where: { action: "PATIENT_CREATED", entityId: id } })).toBe(1);
  });

  it("rejects invalid patient data", async () => {
    const r = await api().post("/api/v1/patients").set(await auth("reception")).send({ firstName: "", lastName: "X", dateOfBirth: "2999-01-01", gender: "ROBOT", phone: "abc" });
    expect(r.status).toBe(400);
    expect(Object.keys(r.body.error.details.fieldErrors)).toEqual(expect.arrayContaining(["firstName", "dateOfBirth", "gender", "phone"]));
  });

  it("searches and filters", async () => {
    const r = await api().get("/api/v1/patients?search=Test&gender=MALE").set(await auth("reception"));
    expect(r.body.data.some((p: any) => p.id === id)).toBe(true);
  });

  it("updates patient info", async () => {
    const r = await api().put(`/api/v1/patients/${id}`).set(await auth("reception")).send({ address: "1 New Road" });
    expect(r.status).toBe(200);
    expect(r.body.data.address).toBe("1 New Road");
  });

  it("only admin can archive; archived patients disappear from lists", async () => {
    expect((await api().delete(`/api/v1/patients/${id}`).set(await auth("reception"))).status).toBe(403);
    expect((await api().delete(`/api/v1/patients/${id}`).set(await auth("admin"))).status).toBe(200);
    expect((await api().get(`/api/v1/patients/${id}`).set(await auth("admin"))).status).toBe(404);
  });
});
