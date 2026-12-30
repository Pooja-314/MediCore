import { Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Prisma } from "@prisma/client";
import { env } from "../../config/env";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { ApiError, asyncHandler, idParam, ok, parse } from "../../utils/http";
import { audit } from "../audit/audit.service";
import { PROMPT_VERSION } from "./ai.service";
import { chat, chatSchema, getConversation, recordFeedback, recordFeedbackSchema } from "./interactions.service";
import { describeTools, runTool, toolByName } from "./tools";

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
    await audit(req, { action: "AI_TOOL_INVOKED", entityType: "AiTool", entityId: name, metadata: { origin, args: parsed.data as Prisma.InputJsonObject } });
    ok(res, r);
  }),
);

aiRouter.post(
  "/chat",
  authorize("ai:use"),
  aiLimiter,
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(chatSchema, req.body);
    ok(res, await chat(req, user, body, res.locals.requestId));
  }),
);

aiRouter.get(
  "/conversations/:id",
  authorize("ai:use"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    ok(res, await getConversation(req, user));
  }),
);

aiRouter.post(
  "/interactions/:id/feedback",
  authorize("ai:use"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const id = idParam(req);
    const body = parse(recordFeedbackSchema, req.body);
    ok(res, await recordFeedback(req, user, id, body));
  }),
);
