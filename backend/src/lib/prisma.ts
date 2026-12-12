import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

/**
 * Prisma Client using the Rust-free query compiler with the node-postgres driver adapter.
 * (engineType = "client" in schema.prisma — no native query engine binary is required at runtime.)
 */
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL!, max: Number(process.env.DB_POOL_MAX ?? 10), connectionTimeoutMillis: 10_000 });
export const prisma = new PrismaClient({ adapter });
