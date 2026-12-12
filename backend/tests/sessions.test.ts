import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";
import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";
import { api, EMAIL, PASSWORD } from "./helpers";

const login = async (who: keyof typeof EMAIL = "nurse") => (await api().post("/api/v1/auth/login").send({ email: EMAIL[who], password: PASSWORD })).body.data;

describe("session lifecycle (refresh rotation, logout, revocation)", () => {
  it("login issues a jti-bearing access token and an opaque refresh token stored only as a hash", async () => {
    const s = await login();
    expect((jwt.decode(s.token) as any).jti).toMatch(/[0-9a-f-]{36}/);
    expect(s.refreshToken).toHaveLength(64);
    const rows = await prisma.refreshToken.findMany({ where: { user: { email: EMAIL.nurse } } });
    expect(rows.some((r) => r.tokenHash === s.refreshToken)).toBe(false);
  });

  it("legacy tokens without a jti keep working (no silent session invalidation)", async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL.nurse } });
    const legacy = jwt.sign({ sub: user.id, role: user.roleName }, env.JWT_SECRET, { expiresIn: "1h" });
    expect((await api().get("/api/v1/auth/me").set("Authorization", `Bearer ${legacy}`)).status).toBe(200);
  });

  it("rejects tokens signed with another algorithm or secret", async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL.nurse } });
    const forged = jwt.sign({ sub: user.id, role: "ADMIN" }, "not-the-secret-not-the-secret");
    expect((await api().get("/api/v1/auth/me").set("Authorization", `Bearer ${forged}`)).status).toBe(401);
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url")}.${Buffer.from(JSON.stringify({ sub: user.id, role: "ADMIN" })).toString("base64url")}.`;
    expect((await api().get("/api/v1/auth/me").set("Authorization", `Bearer ${none}`)).status).toBe(401);
  });

  it("refresh rotates tokens; reusing an old refresh token revokes the whole family", async () => {
    const s = await login();
    const r1 = await api().post("/api/v1/auth/refresh").send({ refreshToken: s.refreshToken });
    expect(r1.status).toBe(200);
    expect(r1.body.data.refreshToken).not.toBe(s.refreshToken);
    expect((await api().get("/api/v1/auth/me").set("Authorization", `Bearer ${r1.body.data.token}`)).status).toBe(200);

    const replay = await api().post("/api/v1/auth/refresh").send({ refreshToken: s.refreshToken });
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe("REFRESH_REUSED");
    // The legitimate newer token is now dead too (theft containment).
    expect((await api().post("/api/v1/auth/refresh").send({ refreshToken: r1.body.data.refreshToken })).status).toBe(401);
    expect(await prisma.auditLog.findFirst({ where: { action: "REFRESH_TOKEN_REUSE_DETECTED" } })).toBeTruthy();
  });

  it("logout revokes the access token immediately and its refresh family", async () => {
    const s = await login();
    const h = { Authorization: `Bearer ${s.token}` };
    expect((await api().post("/api/v1/auth/logout").set(h).send({ refreshToken: s.refreshToken })).status).toBe(200);
    const after = await api().get("/api/v1/auth/me").set(h);
    expect(after.status).toBe(401);
    expect(after.body.error.code).toBe("TOKEN_REVOKED");
    expect((await api().post("/api/v1/auth/refresh").send({ refreshToken: s.refreshToken })).status).toBe(401);
  });

  it("deactivated users cannot refresh; admins can revoke all sessions of a user", async () => {
    const s = await login("lab");
    const admin = await login("admin");
    const lab = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL.lab } });
    expect((await api().post(`/api/v1/auth/users/${lab.id}/revoke-sessions`).set("Authorization", `Bearer ${s.token}`)).status).toBe(403);
    const r = await api().post(`/api/v1/auth/users/${lab.id}/revoke-sessions`).set("Authorization", `Bearer ${admin.token}`);
    expect(r.status).toBe(200);
    expect(r.body.data.revokedRefreshTokens).toBeGreaterThan(0);
    expect((await api().post("/api/v1/auth/refresh").send({ refreshToken: s.refreshToken })).status).toBe(401);

    const s2 = await login("lab");
    await prisma.user.update({ where: { id: lab.id }, data: { isActive: false } });
    try {
      expect((await api().post("/api/v1/auth/refresh").send({ refreshToken: s2.refreshToken })).status).toBe(401);
      expect((await api().get("/api/v1/auth/me").set("Authorization", `Bearer ${s2.token}`)).status).toBe(401);
    } finally {
      await prisma.user.update({ where: { id: lab.id }, data: { isActive: true } });
    }
  });

  it("rejects malformed refresh requests", async () => {
    expect((await api().post("/api/v1/auth/refresh").send({ refreshToken: "x" })).status).toBe(400);
    expect((await api().post("/api/v1/auth/refresh").send({ refreshToken: "a".repeat(64) })).status).toBe(401);
  });
});
