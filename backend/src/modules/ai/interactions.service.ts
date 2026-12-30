import { randomUUID } from "crypto";
import type { Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError, idParam } from "../../utils/http";
import { audit } from "../audit/audit.service";
import { answer } from "./ai.service";

export const chatSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  conversationId: z.string().uuid().optional(),
});

export async function chat(req: Request, user: AuthUser, body: z.infer<typeof chatSchema>, requestId: string) {
  const conversationId = body.conversationId ?? randomUUID();
  const prior = await prisma.aiInteraction.findMany({ where: { conversationId, userId: user.id }, orderBy: { createdAt: "asc" }, take: 10 });
  const history = prior.flatMap((p) => [{ role: "assistant" as const, content: p.answer }]);
  const started = Date.now();
  const reply = await answer(user, body.message, history, requestId);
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
  return { id: rec.id, conversationId, latencyMs, ...reply };
}

export async function getConversation(req: Request, user: AuthUser) {
  const items = await prisma.aiInteraction.findMany({ where: { conversationId: idParam(req), userId: user.id }, orderBy: { createdAt: "asc" } });
  return items;
}

export const recordFeedbackSchema = z.object({ rating: z.union([z.literal(1), z.literal(-1)]), note: z.string().max(500).optional() });

export async function recordFeedback(req: Request, user: AuthUser, id: string, body: z.infer<typeof recordFeedbackSchema>) {
  const it = await prisma.aiInteraction.findUnique({ where: { id } });
  if (!it || it.userId !== user.id) throw ApiError.notFound("Interaction");
  const u = await prisma.aiInteraction.update({ where: { id }, data: { feedback: body.rating, feedbackNote: body.note } });
  await audit(req, { action: "AI_FEEDBACK", entityType: "AiInteraction", entityId: id, metadata: { rating: body.rating } });
  return { id: u.id, feedback: u.feedback };
}
