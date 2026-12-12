/**
 * Applies prisma/migrations/*\/migration.sql in order using node-postgres and records them in
 * Prisma's _prisma_migrations table (compatible with `prisma migrate deploy`).
 * Used by the test suite and as a fallback where Prisma's native schema engine is unavailable.
 * Usage: tsx scripts/apply-migrations.ts [--reset]
 */
import "dotenv/config";
import { readdirSync, readFileSync } from "fs";
import { createHash, randomUUID } from "crypto";
import path from "path";
import { Client } from "pg";
import { assertDestructiveAllowed } from "../src/utils/db-safety";

export async function applyMigrations(url: string, reset = false) {
  if (reset) assertDestructiveAllowed(url, "reset (DROP SCHEMA) the database");
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    if (reset) await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
    await client.query(`CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
      id VARCHAR(36) PRIMARY KEY, checksum VARCHAR(64) NOT NULL, finished_at TIMESTAMPTZ, migration_name VARCHAR(255) NOT NULL,
      logs TEXT, rolled_back_at TIMESTAMPTZ, started_at TIMESTAMPTZ NOT NULL DEFAULT now(), applied_steps_count INTEGER NOT NULL DEFAULT 0)`);
    const dir = path.join(__dirname, "..", "prisma", "migrations");
    const applied = new Set((await client.query("SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL")).rows.map((r) => r.migration_name));
    for (const name of readdirSync(dir).filter((d) => /^\d+_/.test(d)).sort()) {
      if (applied.has(name)) continue;
      const sql = readFileSync(path.join(dir, name, "migration.sql"), "utf8");
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count) VALUES ($1,$2,now(),$3,1)", [
        randomUUID(),
        createHash("sha256").update(sql).digest("hex"),
        name,
      ]);
      await client.query("COMMIT");
      console.log(`applied ${name}`);
    }
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  applyMigrations(process.env.DATABASE_URL!, process.argv.includes("--reset")).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
