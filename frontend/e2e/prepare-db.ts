import { execSync } from "child_process";

/**
 * Resets and seeds the disposable E2E database (run from backend/ before the API starts).
 * Refuses anything but a local database whose name contains "test"; the backend guard also refuses Neon.
 */
function prepare() {
  const url = process.env.E2E_DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/medicore_e2e_test";
  if (!/@(localhost|127\.0\.0\.1|postgres)(:\d+)?\//.test(url) || !/test/.test(url)) throw new Error("E2E database must be local and its name must contain 'test'");
  const env = { ...process.env, DATABASE_URL: url, NODE_ENV: "test" as const, AI_ENABLED: "false" };
  const db = url.split("/").pop()!.split("?")[0];
  const admin = url.replace(/\/[^/]+$/, "/postgres");
  execSync(`psql "${admin}" -tc "SELECT 1 FROM pg_database WHERE datname='${db}'" | grep -q 1 || psql "${admin}" -c "CREATE DATABASE \\"${db}\\""`, { stdio: "inherit", shell: "/bin/bash" });
  execSync("npx tsx scripts/apply-migrations.ts --reset", { env, stdio: "inherit" });
  execSync("npx tsx prisma/seed.ts", { env, stdio: "ignore" });
}

prepare();
