import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests against a real backend + seeded, disposable local PostgreSQL (never Neon).
 *   E2E_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/medicore_e2e_test npm run e2e
 * The frontend must be built with NEXT_PUBLIC_API_URL=http://localhost:4100/api/v1 (npm run e2e:build).
 * PW_CHROME_PATH lets you use an installed Chrome instead of a downloaded browser.
 */
const DB = process.env.E2E_DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/medicore_e2e_test";
const API_PORT = 4100;
const WEB_PORT = 3100;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }], ["junit", { outputFile: "playwright-report/junit.xml" }]],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
    launchOptions: process.env.PW_CHROME_PATH ? { executablePath: process.env.PW_CHROME_PATH } : {},
  },
  webServer: [
    {
      command: "npx tsx ../frontend/e2e/prepare-db.ts && npx tsx src/server.ts",
      cwd: "../backend",
      url: `http://localhost:${API_PORT}/ready`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        NODE_ENV: "development",
        E2E_DATABASE_URL: DB,
        PORT: String(API_PORT),
        DATABASE_URL: DB,
        JWT_SECRET: "e2e-only-secret-not-used-anywhere-else-0000",
        CORS_ORIGINS: `http://localhost:${WEB_PORT}`,
        AI_SERVICE_URL: process.env.E2E_AI_SERVICE_URL ?? "http://127.0.0.1:9",
        AI_SERVICE_TOKEN: process.env.E2E_AI_SERVICE_TOKEN ?? "dev-internal-token",
        RATE_LIMIT_MAX: "5000",
        LOGIN_RATE_LIMIT_MAX: "500",
        LOG_LEVEL: "warn",
      },
    },
    {
      command: `npx next start -p ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}/login`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});
