// Alternative Prisma config that uses the JavaScript/WASM schema engine through the pg driver adapter.
// Useful in restricted networks where Prisma's native engine binaries cannot be downloaded.
// Used here to generate migration SQL (`prisma migrate diff`). For applying migrations use the default config:
//   npx prisma migrate deploy
import "dotenv/config";
import { defineConfig } from "prisma/config";
import { PrismaPg } from "@prisma/adapter-pg";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
  experimental: { adapter: true },
  engine: "js",
  adapter: async () => new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});
