import { Router } from "express";
import { randomUUID } from "crypto";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { ApiError, asyncHandler, idParam, ok, parse } from "../../utils/http";
import { audit } from "../audit/audit.service";
import { answer, PROMPT_VERSION } from "./ai.service";
import { describeTools, runTool, toolByName } from "./tools";
import { env } from "../../config/env";

export const aiRouter = Router();
aiRouter.use(authenticate);

const aiLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? "0.0.0.0"),
  handler: (_req, res) => res.status(429).json({ success: false, error: { code: "RATE_LIMITED", message: "Too many assistant requests. Please wait a minute." }, requestId: res.locals.requestId }),
});

/**
 * AI availability. `?check=true` (ADMIN only) performs a minimal live round-trip to the configured LLM
 * via the AI service (no patient data). Never returns API keys.
 */
aiRouter.get(
  "/status",
  authorize("ai:use"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const headers = { "x-service-token": env.AI_SERVICE_TOKEN, "x-request-id": res.locals.requestId };
    let service: "up" | "down" = "down";
    let llm: Record<string, unknown> | undefined;
    let check: Record<string, unknown> | undefined;
    try {
      const r = await fetch(`${env.AI_SERVICE_URL}/ai/provider`, { headers, signal: AbortSignal.timeout(3000) });
      if (r.ok) {
        service = "up";
        llm = (await r.json()) as Record<string, unknown>;
      }
    } catch {
      /* down */
    }
    if (req.query.check === "true") {
      if (user.role !== "ADMIN") throw ApiError.forbidden("Only administrators can run the live LLM check");
      try {
        const r = await fetch(`${env.AI_SERVICE_URL}/ai/selftest`, { method: "POST", headers, signal: AbortSignal.timeout(env.AI_TIMEOUT_MS) });
        check = r.ok ? ((await r.json()) as Record<string, unknown>) : { ok: false, error_kind: `ai_service_${r.status}` };
      } catch {
        check = { ok: false, error_kind: "ai_service_unavailable" };
      }
      await audit(req, { action: "AI_PROVIDER_CHECK", entityType: "AiProvider", outcome: check.ok ? "SUCCESS" : "FAILURE", metadata: { provider: check.provider as string, model: check.model as string, error_kind: check.error_kind as string } });
    }
    const mode = !env.AI_ENABLED ? "disabled" : service === "down" ? "template" : llm?.live ? "live" : "mock";
    ok(res, { enabled: env.AI_ENABLED, service, mode, llm, provider: llm?.active_provider, check, promptVersion: PROMPT_VERSION });
  }),
);

aiRouter.get("/tools", authorize("ai:use"), asyncHandler(async (req, res) => ok(res, describeTools(req.query.all === "true" ? undefined : requireUser(req).role))));

/**
 * Direct, schema-validated invocation of an allow-listed read-only tool (used by the MCP adapter).
 * Same role scoping as the assistant; every call is audited with its origin.
 */
aiRouter.post(
  "/tools/:name/invoke",
  authorize("ai:use"),
  aiLimiter,
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const name = String(req.params.name);
    const tool = toolByName(name);
    if (!tool) throw ApiError.notFound("Tool");
    const origin = req.header("x-client") === "mcp" ? "mcp" : "api";
    if (!tool.roles.includes(user.role)) {
      await audit(req, { action: "AI_TOOL_DENIED", entityType: "AiTool", entityId: name, outcome: "DENIED", metadata: { origin } });
      throw ApiError.forbidden("This tool is not available for your role");
    }
    const parsed = tool.input.safeParse(req.body?.arguments ?? {});
    if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", "Invalid tool arguments", parsed.error.flatten());
    const r = await runTool(user, name, parsed.data);
    await audit(req, { action: "AI_TOOL_INVOKED", entityType: "AiTool", entityId: name, metadata: { origin, args: parsed.data } });
    ok(res, r);
  }),
);

aiRouter.post(
  "/chat",
  authorize("ai:use"),
  aiLimiter,
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(
      z.object({
        message: z.string().trim().min(1).max(1000),
        conversationId: z.string().uuid().optional(),
      }),
      req.body,
    );
    const conversationId = body.conversationId ?? randomUUID();
    const prior = await prisma.aiInteraction.findMany({ where: { conversationId, userId: user.id }, orderBy: { createdAt: "asc" }, take: 10 });
    const history = prior.flatMap((p) => [{ role: "assistant" as const, content: p.answer }]);
    const started = Date.now();
    const reply = await answer(user, body.message, history, res.locals.requestId);
    const latencyMs = Date.now() - started;
    const rec = await prisma.aiInteraction.create({
      data: {
        userId: user.id,
        role: user.role,
        conversationId,
        intent: reply.intent,
        promptVersion: reply.promptVersion,
        provider: reply.provider,
        model: reply.model,
        status: reply.status === "refused" ? "refused" : reply.mode, // live | mock | fallback | template | workflow
        degraded: reply.degraded,
        latencyMs,
        questionChars: body.message.length, // raw question text is not persisted (data minimisation)
        answer: reply.answer,
        sources: reply.sources as any,
        correlationId: reply.correlationId,
      },
    });
    await audit(req, { action: reply.status === "refused" ? "AI_REQUEST_REFUSED" : "AI_QUERY", entityType: "AiInteraction", entityId: rec.id, outcome: reply.status === "refused" ? "DENIED" : "SUCCESS", metadata: { intent: reply.intent, mode: reply.mode, provider: reply.provider, model: reply.model ?? null, fallbackReason: reply.fallbackReason ?? null } });
    ok(res, { id: rec.id, conversationId, latencyMs, ...reply });
  }),
);

aiRouter.get(
  "/conversations/:id",
  authorize("ai:use"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const items = await prisma.aiInteraction.findMany({ where: { conversationId: idParam(req), userId: user.id }, orderBy: { createdAt: "asc" } });
    ok(res, items);
  }),
);

aiRouter.post(
  "/interactions/:id/feedback",
  authorize("ai:use"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const body = parse(z.object({ rating: z.union([z.literal(1), z.literal(-1)]), note: z.string().max(500).optional() }), req.body);
    const it = await prisma.aiInteraction.findUnique({ where: { id } });
    if (!it || it.userId !== user.id) throw ApiError.notFound("Interaction");
    const u = await prisma.aiInteraction.update({ where: { id }, data: { feedback: body.rating, feedbackNote: body.note } });
    await audit(req, { action: "AI_FEEDBACK", entityType: "AiInteraction", entityId: id, metadata: { rating: body.rating } });
    ok(res, { id: u.id, feedback: u.feedback });
  }),
);
