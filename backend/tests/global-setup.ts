import { execSync } from "child_process";
import { rmSync } from "fs";
import os from "os";
import path from "path";
import { applyMigrations } from "../scripts/apply-migrations";
import { assertTestDatabase } from "../src/utils/db-safety";

export const DEFAULT_TEST_DB = "postgresql://postgres:postgres@localhost:5432/medicore_test";

export default async function setup() {
  // Only TEST_DATABASE_URL is honoured; DATABASE_URL (which may point at Neon) is deliberately ignored.
  const url = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DB;
  assertTestDatabase(url);
  process.env.TEST_RUN_ID = String(Date.now());
  rmSync(path.join(os.tmpdir(), `medicore-test-cursor-${process.env.TEST_RUN_ID}`), { force: true });
  await applyMigrations(url, true);
  execSync("npx tsx prisma/seed.ts", { env: { ...process.env, DATABASE_URL: url, NODE_ENV: "test" }, stdio: "ignore" });
}
