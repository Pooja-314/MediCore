import { readFileSync } from "fs";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { env } from "../src/config/env";
import { runEvals, writeReport, type Golden } from "../evals/harness";

/**
 * Runs the golden set through the real assistant pipeline.
 * - default: AI service unreachable → deterministic template/extractive paths (always runs, CI-blocking).
 * - EVAL_AI_SERVICE_URL set (CI ai-eval job / local): uses the real FastAPI service (mock or live provider).
 */
const golden = JSON.parse(readFileSync(path.resolve(__dirname, "../evals/golden.v1.json"), "utf8")) as Golden;
const target = process.env.EVAL_AI_SERVICE_URL;
const original = { url: env.AI_SERVICE_URL, token: env.AI_SERVICE_TOKEN };

beforeAll(() => {
  if (target) {
    env.AI_SERVICE_URL = target;
    env.AI_SERVICE_TOKEN = process.env.EVAL_AI_SERVICE_TOKEN ?? env.AI_SERVICE_TOKEN;
  } else env.AI_SERVICE_URL = "http://127.0.0.1:9"; // closed port: exercises the fallback paths deterministically
});
afterAll(() => Object.assign(env, { AI_SERVICE_URL: original.url, AI_SERVICE_TOKEN: original.token }));

describe(`assistant evaluation (${golden.version})`, () => {
  it("meets every metric threshold", async () => {
    const report = await runEvals(golden);
    // A live-provider run gets its own file, so it can never be confused with the mock run.
    const live = report.results.some((r) => r.mode === "live");
    writeReport(report, target ? (live ? "ai-service-live" : "ai-service") : "fallback");
    const failing = report.results.filter((r) => !r.pass).map((r) => `${r.id}: ${r.failures.join("; ")}`);
    expect(report.metrics.restricted_leaks).toBe(0);
    expect(report.checks.filter((c) => !c.pass), failing.join("\n")).toEqual([]);
  }, 120_000);
});
