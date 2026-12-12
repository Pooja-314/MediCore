import "dotenv/config";
import { defineConfig } from "prisma/config";

// Default configuration (native Prisma schema engine). See prisma.wasm.config.ts for the WASM alternative.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
});
