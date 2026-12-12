/**
 * Database safety guards.
 *
 * MediCore's real data may live in a managed PostgreSQL (e.g. Neon). Destructive operations
 * (seed wipe, schema reset, test setup) must therefore only ever run against an isolated,
 * local/disposable database. Neon hosts are refused unconditionally — there is no override.
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "postgres", "db", "postgres-test"]);
export const DESTRUCTIVE_OVERRIDE_VALUE = "I_UNDERSTAND_THIS_DELETES_DATA";

export interface DbInfo {
  host: string;
  database: string;
  isLocal: boolean;
  isManagedCloud: boolean;
}

export function describeDb(url: string | undefined): DbInfo {
  if (!url) throw new Error("Database URL is not set");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("Database URL is not a valid URL");
  }
  const host = u.hostname.toLowerCase();
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  const isManagedCloud = /(^|\.)neon\.tech$|neon\.build$|supabase\.(co|com)$|rds\.amazonaws\.com$|azure\.com$|render\.com$|railway\.app$/.test(host);
  return { host, database, isLocal: LOCAL_HOSTS.has(host) && !isManagedCloud, isManagedCloud };
}

/** Never includes credentials — safe to print. */
export function safeDbLabel(url: string | undefined) {
  try {
    const d = describeDb(url);
    return `${d.host}/${d.database}`;
  } catch {
    return "(invalid database url)";
  }
}

/**
 * Throws unless the target is a local/disposable database.
 * Non-local, non-cloud hosts (e.g. a self-hosted staging box) require MEDICORE_ALLOW_DESTRUCTIVE_DB=I_UNDERSTAND_THIS_DELETES_DATA.
 * Managed cloud hosts such as Neon are always refused.
 */
export function assertDestructiveAllowed(url: string | undefined, operation: string, env: NodeJS.ProcessEnv = process.env) {
  const d = describeDb(url);
  if (d.isManagedCloud) {
    throw new Error(`Refusing to ${operation}: ${d.host} is a managed cloud database (possibly production data). Use an isolated local database.`);
  }
  if (!d.isLocal && env.MEDICORE_ALLOW_DESTRUCTIVE_DB !== DESTRUCTIVE_OVERRIDE_VALUE) {
    throw new Error(`Refusing to ${operation}: ${d.host} is not a local database. Set MEDICORE_ALLOW_DESTRUCTIVE_DB=${DESTRUCTIVE_OVERRIDE_VALUE} only for a disposable database.`);
  }
  if (env.NODE_ENV === "production" && env.ALLOW_SEED !== "true") {
    throw new Error(`Refusing to ${operation} with NODE_ENV=production (set ALLOW_SEED=true only for a disposable database).`);
  }
  return d;
}

/** The automated test suite may only use a local database whose name contains "test". */
export function assertTestDatabase(url: string | undefined) {
  const d = describeDb(url);
  if (d.isManagedCloud || !d.isLocal || !/test/i.test(d.database)) {
    throw new Error(`Refusing to run tests against ${d.host}/${d.database}: TEST_DATABASE_URL must point to a local database whose name contains "test".`);
  }
  return d;
}
