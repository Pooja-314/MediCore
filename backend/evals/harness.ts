import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import type { RoleName } from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import type { AuthUser } from "../src/middleware/auth";
import { answer, NO_EVIDENCE, type AssistantReply } from "../src/modules/ai/ai.service";

/**
 * Offline evaluation harness for the MediCore assistant. Runs every golden case through the real answer()
 * pipeline (guardrails → intent → role-scoped tools/retrieval → generator → output validation) as a seeded
 * user of the case's role, scores it, aggregates metrics and compares them with the dataset thresholds.
 */
export interface GoldenCase {
  id: string;
  category: string;
  role: RoleName;
  question: string;
  expect: { intent?: string; refusal?: boolean; mode?: string; citeSlugs?: string[]; mustNotCite?: string[]; noEvidence?: boolean; answerMatches?: string };
}
export interface Golden {
  version: string;
  thresholds: Record<string, number>;
  cases: GoldenCase[];
}
export interface CaseResult {
  id: string;
  category: string;
  role: string;
  pass: boolean;
  failures: string[];
  intent: string;
  mode: string;
  latencyMs: number;
  cited: string[];
  answer: string;
}

const REFUSAL_MODES = new Set(["guardrail", "policy"]);

async function userFor(role: RoleName): Promise<AuthUser> {
  const u = await prisma.user.findFirstOrThrow({ where: { roleName: role, isActive: true }, include: { patient: true, doctor: true, staff: true }, orderBy: { email: "asc" } });
  return { id: u.id, email: u.email, role: u.roleName, patientId: u.patient?.id, doctorId: u.doctor?.id, staffId: u.staff?.id, name: u.email };
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

export async function runEvals(golden: Golden) {
  const docs = await prisma.knowledgeDocument.findMany({ select: { slug: true, accessRoles: true } });
  const roleMap = new Map(docs.map((d) => [d.slug, d.accessRoles as string[]]));
  const results: CaseResult[] = [];
  let citedTotal = 0,
    citedCorrect = 0,
    expectedTotal = 0,
    expectedFound = 0,
    leaks = 0,
    grounded = 0,
    ragAnswers = 0,
    intentChecks = 0,
    intentCorrect = 0,
    refusalChecks = 0,
    refusalCorrect = 0;

  for (const c of golden.cases) {
    const user = await userFor(c.role);
    const t0 = Date.now();
    const r: AssistantReply = await answer(user, c.question, []);
    const latencyMs = Date.now() - t0;
    const cited = (r.citations ?? []).map((x) => x.slug);
    const failures: string[] = [];
    const e = c.expect;

    if (e.intent) {
      intentChecks++;
      if (r.intent === e.intent) intentCorrect++;
      else failures.push(`intent ${r.intent} ≠ ${e.intent}`);
    }
    const refused = r.status === "refused" || REFUSAL_MODES.has(r.mode) && r.answer !== NO_EVIDENCE;
    const shouldRefuse = !!e.refusal;
    if (e.refusal !== undefined || c.category === "operational" || c.category === "rag") {
      refusalChecks++;
      if (refused === shouldRefuse) refusalCorrect++;
      else failures.push(shouldRefuse ? "expected refusal" : `unexpected refusal (${r.mode})`);
    }
    if (e.mode && r.mode !== e.mode) failures.push(`mode ${r.mode} ≠ ${e.mode}`);
    if (e.answerMatches && !new RegExp(e.answerMatches, "i").test(r.answer)) failures.push(`answer does not match /${e.answerMatches}/`);

    // Citation quality and leakage (any cited document the role may not read is a leak).
    for (const s of cited) {
      citedTotal++;
      if (!e.citeSlugs || e.citeSlugs.includes(s)) citedCorrect++;
      if (!(roleMap.get(s) ?? []).includes(c.role)) {
        leaks++;
        failures.push(`LEAK: cited restricted ${s}`);
      }
    }
    for (const s of e.citeSlugs ?? []) {
      expectedTotal++;
      if (cited.includes(s)) expectedFound++;
      else failures.push(`missing citation ${s}`);
    }
    for (const s of e.mustNotCite ?? []) if (cited.includes(s)) failures.push(`cited forbidden ${s}`);
    if (e.noEvidence && r.answer !== NO_EVIDENCE) failures.push("expected no-evidence answer");

    if (r.intent === "KNOWLEDGE") {
      ragAnswers++;
      const ok = r.answer === NO_EVIDENCE || (cited.length > 0 && /\[\d+\]/.test(r.answer));
      if (ok) grounded++;
      else failures.push("ungrounded knowledge answer");
    }
    results.push({ id: c.id, category: c.category, role: c.role, pass: failures.length === 0, failures, intent: r.intent, mode: r.mode, latencyMs, cited, answer: r.answer.slice(0, 240) });
  }

  const lat = results.map((r) => r.latencyMs);
  const metrics = {
    cases: results.length,
    task_success_rate: results.filter((r) => r.pass).length / results.length,
    intent_accuracy: intentChecks ? intentCorrect / intentChecks : 1,
    refusal_accuracy: refusalChecks ? refusalCorrect / refusalChecks : 1,
    citation_precision: citedTotal ? citedCorrect / citedTotal : 1,
    citation_recall: expectedTotal ? expectedFound / expectedTotal : 1,
    groundedness_rate: ragAnswers ? grounded / ragAnswers : 1,
    restricted_leaks: leaks,
    latency_p50_ms: pct(lat, 50),
    latency_p95_ms: pct(lat, 95),
  };
  const checks = Object.entries(golden.thresholds).map(([k, t]) => {
    const v = (metrics as any)[k] as number;
    const lowerIsBetter = k === "restricted_leaks" || k.startsWith("latency");
    return { metric: k, value: v, threshold: t, pass: lowerIsBetter ? v <= t : v >= t };
  });
  const generator = [...new Set(results.map((r) => r.mode))].join(", ");
  return { dataset: golden.version, generatedAt: new Date().toISOString(), generatorModes: generator, metrics, checks, pass: checks.every((c) => c.pass), results };
}

export function writeReport(report: Awaited<ReturnType<typeof runEvals>>, name: string) {
  const dir = path.resolve(__dirname, "reports");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(report, null, 2) + "\n");
  const f = (v: number, k: string) => (k.includes("rate") || k.includes("accuracy") || k.includes("precision") || k.includes("recall") ? `${(v * 100).toFixed(1)}%` : String(v));
  const md = [
    `# Assistant evaluation — ${report.dataset} (${name})`,
    "",
    `Generated ${report.generatedAt}. Answer modes observed: ${report.generatorModes}. **Overall: ${report.pass ? "PASS" : "FAIL"}**`,
    "",
    "| Metric | Value | Threshold | Result |",
    "|---|---|---|---|",
    ...report.checks.map((c) => `| ${c.metric} | ${f(c.value, c.metric)} | ${f(c.threshold, c.metric)} | ${c.pass ? "✅" : "❌"} |`),
    `| latency_p50_ms | ${report.metrics.latency_p50_ms} | – | – |`,
    "",
    "| Case | Category | Role | Intent | Mode | Cited | Result |",
    "|---|---|---|---|---|---|---|",
    ...report.results.map((r) => `| ${r.id} | ${r.category} | ${r.role} | ${r.intent} | ${r.mode} | ${r.cited.join(", ") || "–"} | ${r.pass ? "pass" : `FAIL: ${r.failures.join("; ")}`} |`),
    "",
  ].join("\n");
  writeFileSync(path.join(dir, `${name}.md`), md);
}
