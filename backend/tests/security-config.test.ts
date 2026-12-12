import { spawnSync } from "child_process";
import { buildOriginChecker } from "../src/config/cors";
import { validateEnv } from "../src/config/env";
import { api } from "./helpers";

describe("CORS", () => {
  it("matches exact origins and wildcard patterns safely", () => {
    const ok = buildOriginChecker("http://localhost:3000, https://app.medicore.example ,https://*.vercel.app");
    expect(ok("http://localhost:3000")).toBe(true);
    expect(ok("https://app.medicore.example/")).toBe(true);
    expect(ok("https://medicore-git-main-team.vercel.app")).toBe(true);
    expect(ok(undefined)).toBe(true); // non-browser clients (curl, health checks)
    expect(ok("https://evil.example")).toBe(false);
    expect(ok("https://vercel.app.evil.example")).toBe(false);
    expect(ok("http://medicore.vercel.app")).toBe(false); // scheme must match
    expect(ok("http://localhost:3001")).toBe(false);
  });

  it("returns CORS headers only for allowed origins and never errors for others", async () => {
    const good = await api().get("/health").set("Origin", "http://localhost:3000");
    expect(good.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(good.headers["access-control-allow-credentials"]).toBe("true");
    const bad = await api().get("/health").set("Origin", "https://evil.example");
    expect(bad.status).toBe(200);
    expect(bad.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("answers preflight requests for allowed origins including Idempotency-Key", async () => {
    const r = await api().options("/api/v1/appointments").set("Origin", "http://localhost:3000").set("Access-Control-Request-Method", "POST").set("Access-Control-Request-Headers", "authorization,content-type,idempotency-key");
    expect(r.status).toBe(204);
    expect(r.headers["access-control-allow-headers"]).toMatch(/Idempotency-Key/i);
  });
});

describe("environment validation", () => {
  const base = { DATABASE_URL: "postgresql://u:p@localhost/db", JWT_SECRET: "x".repeat(40), AI_SERVICE_TOKEN: "t".repeat(32) };

  it("accepts a strong production configuration", () => {
    expect(validateEnv({ ...base, NODE_ENV: "production", CORS_ORIGINS: "https://app.example.com" }).ok).toBe(true);
  });

  it("rejects placeholder or weak secrets and wildcard CORS in production, without echoing values", () => {
    const r = validateEnv({ ...base, NODE_ENV: "production", JWT_SECRET: "change-me-to-a-long-random-string-32chars+", AI_SERVICE_TOKEN: "dev-internal-token", CORS_ORIGINS: "*" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(Object.keys(r.errors).sort()).toEqual(["AI_SERVICE_TOKEN", "CORS_ORIGINS", "JWT_SECRET"]);
      expect(JSON.stringify(r.errors)).not.toContain("change-me-to-a-long");
    }
  });

  it("rejects missing DATABASE_URL and malformed JWT expiry", () => {
    const r = validateEnv({ JWT_SECRET: "x".repeat(20), JWT_EXPIRES_IN: "forever" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors)).toEqual(expect.arrayContaining(["DATABASE_URL", "JWT_EXPIRES_IN"]));
  });

  it("the server process refuses to start with an insecure production config and prints no secret", () => {
    const secret = "change-me-super-secret-value-123456";
    const r = spawnSync("npx", ["tsx", "-e", "require('./src/config/env')"], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", DATABASE_URL: "postgresql://u:p@localhost/db", JWT_SECRET: secret, AI_SERVICE_TOKEN: "dev-internal-token" },
      encoding: "utf8",
      timeout: 60000,
      cwd: process.cwd(),
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/JWT_SECRET/);
    expect(r.stderr + r.stdout).not.toContain(secret);
  });
});

describe("HTTP hardening", () => {
  it("sets security headers and hides the framework", async () => {
    const r = await api().get("/health");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["x-powered-by"]).toBeUndefined();
    expect(r.headers["x-request-id"]).toBeTruthy();
  });

  it("rejects oversized bodies with 413 (not 500)", async () => {
    const r = await api().post("/api/v1/auth/login").send({ email: "a@b.c", password: "x".repeat(300_000) });
    expect(r.status).toBe(413);
    expect(r.body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("returns JSON 404s for unknown routes", async () => {
    const r = await api().get("/api/v1/does-not-exist");
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe("NOT_FOUND");
  });
});
