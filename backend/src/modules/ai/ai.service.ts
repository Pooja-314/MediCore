import { randomUUID } from "crypto";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import type { AuthUser } from "../../middleware/auth";
import { classify, type Intent } from "./intents";
import { checkMessage, redact, sanitizeOutput } from "./guard";
import { runTool, toolByName, type Source } from "./tools";

export const PROMPT_VERSION = "ops-assistant/v1.2";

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
}

export type AnswerMode = "live" | "mock" | "fallback" | "template" | "guardrail" | "policy" | "workflow";

export async function answer(user: AuthUser, message: string, history: ChatTurn[] = [], correlationId = randomUUID()): Promise<AssistantReply> {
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

interface AiServiceResponse {
  answer: string;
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
      return "I can answer operational questions: today's appointments, pending appointments, patient counts, laboratory backlog, utilization statistics, revenue (billing roles) and a daily summary. I can also start the appointment booking assistant.";
  }
}
