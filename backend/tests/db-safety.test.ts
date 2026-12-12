import { spawnSync } from "child_process";
import { applyMigrations } from "../scripts/apply-migrations";
import { assertDestructiveAllowed, assertTestDatabase, describeDb, DESTRUCTIVE_OVERRIDE_VALUE, safeDbLabel } from "../src/utils/db-safety";

const NEON = "postgresql://user:secret@ep-cool-name-123456-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";

describe("database safety guards", () => {
  it("classifies hosts", () => {
    expect(describeDb(NEON)).toMatchObject({ isManagedCloud: true, isLocal: false, database: "neondb" });
    expect(describeDb("postgresql://p:p@localhost:5432/medicore_test")).toMatchObject({ isLocal: true, isManagedCloud: false });
    expect(describeDb("postgresql://p:p@postgres:5432/medicore")).toMatchObject({ isLocal: true });
  });

  it("never prints credentials in labels", () => {
    expect(safeDbLabel(NEON)).not.toContain("secret");
    expect(safeDbLabel(NEON)).toContain("neon.tech/neondb");
  });

  it("refuses destructive operations on Neon even with the override", () => {
    expect(() => assertDestructiveAllowed(NEON, "seed", { MEDICORE_ALLOW_DESTRUCTIVE_DB: DESTRUCTIVE_OVERRIDE_VALUE } as any)).toThrow(/managed cloud/);
  });

  it("refuses unknown remote hosts unless explicitly overridden", () => {
    const url = "postgresql://u:p@10.0.0.5:5432/scratch";
    expect(() => assertDestructiveAllowed(url, "seed", {} as any)).toThrow(/not a local database/);
    expect(() => assertDestructiveAllowed(url, "seed", { MEDICORE_ALLOW_DESTRUCTIVE_DB: DESTRUCTIVE_OVERRIDE_VALUE } as any)).not.toThrow();
  });

  it("refuses destructive operations in production unless ALLOW_SEED=true", () => {
    expect(() => assertDestructiveAllowed("postgresql://p:p@localhost/x", "seed", { NODE_ENV: "production" } as any)).toThrow(/production/);
  });

  it("only accepts local databases named *test* for the test suite", () => {
    expect(() => assertTestDatabase(NEON)).toThrow();
    expect(() => assertTestDatabase("postgresql://p:p@localhost:5432/medicore")).toThrow(/contains "test"/);
    expect(() => assertTestDatabase("postgresql://p:p@localhost:5432/medicore_test")).not.toThrow();
  });

  it("the seed script refuses to run against a Neon URL before touching it", () => {
    const r = spawnSync("npx", ["tsx", "prisma/seed.ts"], { env: { ...process.env, DATABASE_URL: NEON, NODE_ENV: "development" }, encoding: "utf8", timeout: 60000 });
    expect(r.status).not.toBe(0);
    expect(r.stderr + r.stdout).toMatch(/Refusing to seed/);
    expect(r.stderr + r.stdout).not.toContain("secret");
  });

  it("the migration reset refuses a Neon URL", async () => {
    await expect(applyMigrations(NEON, true)).rejects.toThrow(/managed cloud/);
  });
});
