import jwt from "jsonwebtoken";
import { api, auth, EMAIL, PASSWORD, prisma } from "./helpers";

describe("authentication", () => {
  it("logs in with valid credentials and returns a JWT", async () => {
    const r = await api().post("/api/v1/auth/login").send({ email: EMAIL.admin, password: PASSWORD });
    expect(r.status).toBe(200);
    expect(r.body.data.token).toBeTruthy();
    expect(r.body.data.user.role).toBe("ADMIN");
    expect(r.body.requestId).toBeTruthy();
  });

  it("rejects bad credentials with a generic message and audits the failure", async () => {
    const r = await api().post("/api/v1/auth/login").send({ email: EMAIL.admin, password: "wrong-password" });
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe("INVALID_CREDENTIALS");
    const log = await prisma.auditLog.findFirst({ where: { action: "LOGIN_FAILED" }, orderBy: { createdAt: "desc" } });
    expect(log?.outcome).toBe("DENIED");
  });

  it("validates login payload", async () => {
    const r = await api().post("/api/v1/auth/login").send({ email: "not-an-email" });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects malformed JSON safely", async () => {
    const r = await api().post("/api/v1/auth/login").set("content-type", "application/json").send("{bad json");
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).not.toMatch(/stack|at Object/);
  });

  it("requires a token for protected routes", async () => {
    expect((await api().get("/api/v1/auth/me")).status).toBe(401);
    expect((await api().get("/api/v1/patients").set("Authorization", "Bearer garbage")).body.error.code).toBe("INVALID_TOKEN");
  });

  it("rejects expired tokens", async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL.admin } });
    const expired = jwt.sign({ sub: user.id, role: "ADMIN", exp: Math.floor(Date.now() / 1000) - 10 }, process.env.JWT_SECRET!);
    const r = await api().get("/api/v1/auth/me").set("Authorization", `Bearer ${expired}`);
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe("TOKEN_EXPIRED");
  });

  it("returns the current user with role permissions", async () => {
    const r = await api().get("/api/v1/auth/me").set(await auth("nurse"));
    expect(r.body.data.role).toBe("NURSE");
    expect(r.body.data.permissions).toContain("encounter:read");
    expect(r.body.data.permissions).not.toContain("invoice:read");
  });

  it("self-registration creates only PATIENT accounts and validates passwords", async () => {
    const weak = await api().post("/api/v1/auth/register").send({ email: "x@example.test", password: "short", firstName: "A", lastName: "B", dateOfBirth: "1990-01-01", gender: "FEMALE" });
    expect(weak.status).toBe(400);
    const ok = await api().post("/api/v1/auth/register").send({ email: "new.pt@example.test", password: "Password123!", firstName: "New", lastName: "Patient", dateOfBirth: "1990-01-01", gender: "FEMALE", role: "ADMIN" });
    expect(ok.status).toBe(201);
    expect(ok.body.data.user.role).toBe("PATIENT");
    const dup = await api().post("/api/v1/auth/register").send({ email: "new.pt@example.test", password: "Password123!", firstName: "New", lastName: "Patient", dateOfBirth: "1990-01-01", gender: "FEMALE" });
    expect(dup.status).toBe(409);
  });

  it("blocks deactivated users immediately", async () => {
    const tok = (await api().post("/api/v1/auth/register").send({ email: "deact@example.test", password: "Password123!", firstName: "D", lastName: "U", dateOfBirth: "1990-01-01", gender: "MALE" })).body.data.token;
    await prisma.user.update({ where: { email: "deact@example.test" }, data: { isActive: false } });
    expect((await api().get("/api/v1/auth/me").set("Authorization", `Bearer ${tok}`)).status).toBe(401);
  });
});
