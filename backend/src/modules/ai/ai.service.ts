import { randomUUID } from "crypto";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import type { AuthUser } from "../../middleware/auth";
import { classify, type Intent } from "./intents";
import { checkMessage, redact, sanitizeOutput } from "./guard";
import { runTool, toolByName, type Source } from "./tools";
import { lexicalOverlap, searchKnowledge, type Passage } from "../knowledge/knowledge.service";

export const PROMPT_VERSION = "ops-assistant/v1.2";
export const KB_PROMPT_VERSION = "kb-answer/v1.0";
export const NO_EVIDENCE = "I could not find this in the approved MediCore documents.";

/** Bounded plan: which read-only tools to call for each intent (max 3 per request). */
const PLAN: Record<Intent, { tool: string; args?: Record<string, unknown> }[]> = {
  APPOINTMENTS_TODAY: [{ tool: "get_operational_stats" }],
  PENDING_APPOINTMENTS: [{ tool: "get_operational_stats" }, { tool: "list_pending_appointments", args: { limit: 5 } }],
  PATIENT_COUNT: [{ tool: "get_operational_stats" }],
  LAB_BACKLOG: [{ tool: "get_lab_backlog" }],
  DAILY_SUMMARY: [{ tool: "get_operational_stats" }, { tool: "list_pending_appointments", args: { limit: 3 } }, { tool: "get_lab_backlog" }],
  UTILIZATION: [{ tool: "get_utilization", args: { days: 30 } }],
  REVENUE: [{ tool: "get_revenue_summary" }],
  BOOK_APPOINTMENT: [],
  KNOWLEDGE: [],
  HELP: [],
};

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}
export interface AssistantReply {
  answer: string;
  intent: Intent;
  sources: Source[];
  data: Record<string, unknown>;
  provider: string;
  model?: string;
  /**
   * How the answer text was produced — never conflated:
   * live = external LLM; mock = no LLM configured (deterministic template in the AI service);
   * fallback = LLM configured but failed; template = AI service unreachable/disabled (backend template);
   * guardrail/policy/workflow = deterministic responses that never involve a model.
   */
  mode: AnswerMode;
  live: boolean;
  fallbackReason?: string;
  promptVersion: string;
  degraded: boolean;
  status: "ok" | "refused" | "fallback";
  correlationId: string;
  suggestedAction?: { type: "OPEN_BOOKING_WORKFLOW"; label: string };
  /** RAG only: the passages the answer may cite, numbered as in the answer text. */
  citations?: { ref: number; title: string; slug: string; chunkIndex: number; score: number }[];
  grounded?: boolean;
}

export type AnswerMode = "live" | "mock" | "fallback" | "template" | "guardrail" | "policy" | "workflow";

export async function answer(user: AuthUser, message: string, history: ChatTurn[] = [], correlationId: string = randomUUID()): Promise<AssistantReply> {
  const base = { promptVersion: PROMPT_VERSION, correlationId, data: {}, sources: [] as Source[] };
  const guard = checkMessage(message);
  if (!guard.allowed) return { ...base, answer: guard.message, intent: "HELP", provider: "guardrail", mode: "guardrail", live: false, degraded: false, status: "refused" };

  const intent = classify(message);
  if (intent === "BOOK_APPOINTMENT") {
    const canBook = ["RECEPTIONIST", "ADMIN", "PATIENT"].includes(user.role);
    return {
      ...base,
      intent,
      provider: "workflow",
      mode: "workflow",
      live: false,
      degraded: false,
      status: "ok",
      answer: canBook
        ? "I can help you book an appointment. I'll check the doctor's availability and propose slots, and nothing is booked until you confirm. Open the booking assistant to continue."
        : "Your role cannot book appointments. Please contact reception.",
      ...(canBook ? { suggestedAction: { type: "OPEN_BOOKING_WORKFLOW" as const, label: "Open booking assistant" } } : {}),
    };
  }

  if (intent === "KNOWLEDGE") return answerFromKnowledge(user, message, history, correlationId);

  // Role-aware retrieval: only tools permitted for this role are executed.
  const data: Record<string, unknown> = {};
  const sources: Source[] = [];
  const skipped: string[] = [];
  for (const step of PLAN[intent]) {
    const tool = toolByName(step.tool)!;
    if (!tool.roles.includes(user.role)) {
      skipped.push(step.tool);
      continue;
    }
    const r = await runTool(user, step.tool, step.args ?? {});
    data[step.tool] = r.data;
    sources.push(...r.sources);
  }
  if (PLAN[intent].length && !Object.keys(data).length) {
    return { ...base, intent, provider: "policy", mode: "policy", live: false, degraded: false, status: "refused", answer: "That information isn't available for your role." };
  }

  if (!env.AI_ENABLED) {
    return { ...base, intent, data, sources, provider: "local-template", mode: "template", live: false, fallbackReason: "ai_disabled", degraded: true, status: "fallback", answer: renderFallback(intent, data, user.role) };
  }
  try {
    const r = await callAiService({
      prompt_version: PROMPT_VERSION,
      intent,
      question: redact(message),
      role: user.role,
      context: data,
      history: history.slice(-6).map((h) => ({ role: h.role, content: redact(h.content).slice(0, 500) })),
    }, correlationId);
    const mode = r.mode ?? (r.fallback_used ? "fallback" : r.provider === "mock" ? "mock" : "live");
    return {
      ...base,
      intent,
      data,
      sources,
      provider: r.provider,
      model: r.model ?? undefined,
      mode,
      live: mode === "live",
      fallbackReason: r.fallback_reason ?? undefined,
      degraded: mode === "fallback",
      status: mode === "fallback" ? "fallback" : "ok",
      answer: sanitizeOutput(r.answer),
    };
  } catch (e: any) {
    logger.warn({ correlationId, err: e?.message }, "AI service unavailable — using local fallback");
    return { ...base, intent, data, sources, provider: "local-template", mode: "template", live: false, fallbackReason: e?.name === "TimeoutError" ? "ai_service_timeout" : "ai_service_unavailable", degraded: true, status: "fallback", answer: renderFallback(intent, data, user.role) };
  }
}

/**
 * RAG: role-scoped retrieval → grounded generation with numbered citations. If no permitted passage clears the
 * relevance floor, a fixed "not found" answer is returned without calling a model (no ungrounded answers, and
 * no hint that restricted documents exist).
 */
async function answerFromKnowledge(user: AuthUser, message: string, history: ChatTurn[], correlationId: string): Promise<AssistantReply> {
  const base = { promptVersion: KB_PROMPT_VERSION, correlationId, intent: "KNOWLEDGE" as Intent };
  const { passages, embeddingVersion } = await searchKnowledge(user, redact(message), 4);
  const citations = passages.map((p) => ({ ref: p.ref, title: p.title, slug: p.slug, chunkIndex: p.chunkIndex, score: p.score }));
  const sources: Source[] = passages.map((p) => ({ type: "knowledge", description: `[${p.ref}] ${p.title} — section ${p.chunkIndex + 1} (${p.retrieval}, score ${p.score})`, link: `/knowledge?doc=${p.slug}` }));
  const data = { knowledge: { passages: passages.length, embeddingVersion } };
  if (!passages.length) {
    return { ...base, data, sources: [], citations: [], grounded: true, provider: "policy", mode: "policy", live: false, degraded: false, status: "ok", answer: NO_EVIDENCE };
  }
  if (!env.AI_ENABLED) {
    const text = extractiveFallback(passages, message);
    return { ...base, data, sources: referencedOnly(text, sources.map((s, i) => ({ ...s, ref: passages[i].ref }))).map(({ ref: _r, ...s }) => s), citations: referencedOnly(text, citations), grounded: true, provider: "local-template", mode: "template", live: false, fallbackReason: "ai_disabled", degraded: true, status: "fallback", answer: text };
  }
  try {
    const r = await callAiService(
      {
        prompt_version: KB_PROMPT_VERSION,
        intent: "KNOWLEDGE",
        question: redact(message),
        role: user.role,
        context: { knowledge_passages: passages.map((p) => ({ ref: p.ref, title: p.title, score: p.score, text: p.text.slice(0, 1500) })) },
        history: history.slice(-4).map((h) => ({ role: h.role, content: redact(h.content).slice(0, 500) })),
      },
      correlationId,
    );
    const mode = r.mode ?? (r.fallback_used ? "fallback" : r.provider === "mock" ? "mock" : "live");
    const cited = new Set(r.citations?.length ? r.citations : referencedOnly(r.answer, citations).map((c) => c.ref));
    return {
      ...base,
      data,
      sources: cited.size ? sources.filter((_, i) => cited.has(passages[i].ref)) : sources,
      citations: cited.size ? citations.filter((c) => cited.has(c.ref)) : citations,
      grounded: r.grounded ?? undefined,
      provider: r.provider,
      model: r.model ?? undefined,
      mode,
      live: mode === "live",
      fallbackReason: r.fallback_reason ?? undefined,
      degraded: mode === "fallback",
      status: mode === "fallback" ? "fallback" : "ok",
      answer: sanitizeOutput(r.answer),
    };
  } catch (e: any) {
    logger.warn({ correlationId, err: e?.message }, "AI service unavailable — extractive knowledge fallback");
    const text = extractiveFallback(passages, message);
    return { ...base, data, sources: referencedOnly(text, sources.map((s, i) => ({ ...s, ref: passages[i].ref }))).map(({ ref: _r, ...s }) => s), citations: referencedOnly(text, citations), grounded: true, provider: "local-template", mode: "template", live: false, fallbackReason: e?.name === "TimeoutError" ? "ai_service_timeout" : "ai_service_unavailable", degraded: true, status: "fallback", answer: text };
  }
}

/** Keeps only the citations the answer text actually references ([n]); precision over recall. */
export function referencedOnly<T extends { ref: number }>(answerText: string, items: T[]): T[] {
  const refs = new Set([...answerText.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1])));
  return items.filter((i) => refs.has(i.ref));
}

const DURATION = /\b\d+[\s-]*(?:business |working |calendar )?(?:minute|hour|day|week|month|year)s?\b/i;

/** The kind of value the question asks for: "how long/soon/often" wants a duration, "how many/much" a number. */
function expectedValue(question: string): RegExp | null {
  if (/\bhow (?:long|soon|quickly|often|far in advance)\b/i.test(question)) return DURATION;
  return /\bhow (?:many|much)\b/i.test(question) ? /\d/ : null;
}

/**
 * Deterministic grounded answer used when no generator is available: the passage sentences that best match the
 * question (lexical overlap, doubled when the sentence holds the kind of value asked for), each followed by its citation. Mirrors the AI service's mock extractive answer.
 */
export function extractiveFallback(passages: Passage[], question = ""): string {
  const scored: { s: string; ref: number; score: number; order: number }[] = [];
  let order = 0;
  const wanted = expectedValue(question);
  // Only passages close to the best one: an answer stitched from a weakly related document misleads.
  const strong = passages.filter((p) => p.score >= passages[0].score * 0.8);
  for (const p of strong) {
    const body = p.text.replace(/^#.*$/gm, " ");
    for (const raw of body.split(/(?<=[.!?])\s+|\n+/)) {
      const s = raw.replace(/\s+/g, " ").trim();
      if (s.length < 25 || s === p.title) continue; // chunks start with the document title line
      const overlap = lexicalOverlap(question, s);
      // On its own a matching number proves nothing, so it only strengthens a sentence that is already on topic.
      scored.push({ s, ref: p.ref, score: overlap > 0 && wanted?.test(s) ? overlap * 2 : overlap, order: order++ });
    }
  }
  const top = Math.max(0, ...scored.map((x) => x.score));
  const best = scored.filter((x) => x.score > 0 && x.score >= top / 2).sort((a, b) => b.score - a.score || a.ref - b.ref || a.order - b.order).slice(0, 3);
  if (!best.length) {
    const p = passages[0];
    const text = p.text.replace(/^#.*$/gm, "").replace(/\s+/g, " ").trim();
    return `From "${p.title}": ${text.length > 400 ? `${text.slice(0, 400).replace(/\s\S*$/, "")} …` : text} [${p.ref}]`;
  }
  return best
    .sort((a, b) => a.order - b.order)
    .map((x) => `${x.s.replace(/[.!?]$/, "")} [${x.ref}].`)
    .join(" ");
}

interface AiServiceResponse {
  answer: string;
  citations?: number[];
  grounded?: boolean | null;
  provider: string;
  model?: string | null;
  mode?: "live" | "mock" | "fallback";
  fallback_used?: boolean;
  fallback_reason?: string | null;
}

/**
 * Calls the FastAPI AI service with one overall timeout (AI_TIMEOUT_MS, longer than the AI service's own LLM deadline).
 * Retries once only for connection failures / 502–504 — never after a timeout, so latency stays bounded.
 */
export async function callAiService(payload: unknown, correlationId: string, attempts = 2): Promise<AiServiceResponse> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await fetch(`${env.AI_SERVICE_URL}/ai/generate`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-service-token": env.AI_SERVICE_TOKEN, "x-correlation-id": correlationId },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(env.AI_TIMEOUT_MS),
      });
      if ([502, 503, 504].includes(r.status)) throw new Error(`AI service ${r.status}`);
      if (r.status >= 500) throw Object.assign(new Error(`AI service ${r.status}`), { fatal: true });
      if (!r.ok) throw Object.assign(new Error(`AI service ${r.status}`), { fatal: true });
      const body = (await r.json()) as AiServiceResponse;
      if (typeof body?.answer !== "string" || typeof body?.provider !== "string") throw Object.assign(new Error("Invalid AI response"), { fatal: true });
      return body;
    } catch (e: any) {
      lastErr = e;
      if (e?.fatal || e?.name === "TimeoutError" || e?.name === "AbortError") break;
      if (i < attempts - 1) await new Promise((res) => setTimeout(res, 300 * 2 ** i));
    }
  }
  throw lastErr;
}

/** Deterministic answer rendering used when the model provider is disabled or unavailable. */
export function renderFallback(intent: Intent, data: Record<string, any>, role: string): string {
  const s = data.get_operational_stats;
  const lab = data.get_lab_backlog;
  const pend = data.list_pending_appointments?.appointments as any[] | undefined;
  const scope = s?.scope === "own" ? "your" : s?.scope === "assigned" ? "your assigned" : "hospital-wide";
  switch (intent) {
    case "APPOINTMENTS_TODAY":
      return `There are ${s.todaysAppointments} appointments scheduled today (${scope} view), with ${s.pendingAppointments} still pending.`;
    case "PENDING_APPOINTMENTS":
      return `There are ${s.pendingAppointments} pending appointments (${scope} view).` + (pend?.length ? ` Next: ${pend.map((a) => `${new Date(a.start).toUTCString().slice(5, 22)} UTC – ${a.department}, ${a.doctor}`).join("; ")}.` : "");
    case "PATIENT_COUNT":
      return role === "PATIENT" ? "You have one patient record — your own." : `There are ${s.totalPatients} registered patients (${scope} view).`;
    case "LAB_BACKLOG":
      return `The laboratory backlog has ${lab.total} open orders (${Object.entries(lab.byStatus).map(([k, v]) => `${k}: ${v}`).join(", ") || "none"}). Urgent/STAT: ${(lab.byPriority.URGENT ?? 0) + (lab.byPriority.STAT ?? 0)}. Oldest open order: ${lab.oldestOpenHours}h.`;
    case "DAILY_SUMMARY":
      return [
        s ? `Today: ${s.todaysAppointments} appointments, ${s.pendingAppointments} pending, ${s.completedAppointments} completed overall.` : "",
        lab ? `Lab backlog: ${lab.total} open orders.` : "",
        pend?.length ? `Next up: ${new Date(pend[0].start).toUTCString().slice(5, 22)} UTC in ${pend[0].department}.` : "",
      ].filter(Boolean).join(" ");
    case "UTILIZATION": {
      const u = data.get_utilization;
      return `Over the last ${u.periodDays ?? u.period_days ?? 30} days: ${u.total ?? u.total_appointments} appointments, completion rate ${u.completionRate ?? u.completion_rate}%, cancellation rate ${u.cancellationRate ?? u.cancellation_rate}%, no-show rate ${u.noShowRate ?? u.no_show_rate}%.`;
    }
    case "REVENUE": {
      const r = data.get_revenue_summary;
      return `Billed ₹${r.billed.toLocaleString("en-IN")}, collected ₹${r.collected.toLocaleString("en-IN")}, outstanding ₹${r.outstanding.toLocaleString("en-IN")} across ${r.invoices} invoices.`;
    }
    default:
      return "I can answer operational questions and policy/procedure questions from approved MediCore documents (with citations): today's appointments, pending appointments, patient counts, laboratory backlog, utilization statistics, revenue (billing roles) and a daily summary. I can also start the appointment booking assistant.";
  }
}
