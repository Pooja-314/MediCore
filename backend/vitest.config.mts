import { defineConfig } from "vitest/config";
import { assertTestDatabase } from "./src/utils/db-safety";

// Tests never use DATABASE_URL (it may point to Neon). Only a local *test* database is accepted.
const TEST_DB = process.env.TEST_DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/medicore_test";
assertTestDatabase(TEST_DB);

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    globalSetup: ["./tests/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 120000,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: TEST_DB,
      JWT_SECRET: "test-secret-at-least-16-chars",
      JWT_EXPIRES_IN: "1h",
      AI_SERVICE_URL: "http://127.0.0.1:59999", // intentionally unreachable → exercises fallback paths
      AI_TIMEOUT_MS: "500",
      NOTIFICATION_WORKER_INLINE: "false",
    },
  },
});
