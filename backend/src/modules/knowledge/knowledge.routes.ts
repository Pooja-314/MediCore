import { Router } from "express";
import { z } from "zod";
import { authenticate, authorize, requireUser } from "../../middleware/auth";
import { asyncHandler, idParam, ok, parse } from "../../utils/http";
import { audit } from "../audit/audit.service";
import { ALL_ROLES } from "./documents";
import { getDocumentFor, ingestDocument, listDocuments, removeDocument, searchKnowledge } from "./knowledge.service";

export const knowledgeRouter = Router();
knowledgeRouter.use(authenticate);

knowledgeRouter.get("/documents", authorize("knowledge:read"), asyncHandler(async (req, res) => ok(res, await listDocuments(requireUser(req)))));

knowledgeRouter.get(
  "/documents/:id",
  authorize("knowledge:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    ok(res, await getDocumentFor(req, user));
  }),
);

knowledgeRouter.get(
  "/search",
  authorize("knowledge:read"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const q = parse(z.object({ q: z.string().trim().min(2).max(300), k: z.coerce.number().int().min(1).max(8).default(4) }), req.query);
    const r = await searchKnowledge(user, q.q, q.k);
    await audit(req, { action: "KNOWLEDGE_SEARCH", entityType: "KnowledgeDocument", metadata: { results: r.passages.length, docs: [...new Set(r.passages.map((p) => p.slug))], queryChars: q.q.length } });
    ok(res, r);
  }),
);

const docSchema = z.object({
  slug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,80}$/),
  title: z.string().trim().min(3).max(200),
  source: z.string().trim().min(1).max(300),
  content: z.string().min(20).max(100_000),
  accessRoles: z.array(z.enum(ALL_ROLES as [string, ...string[]])).min(1),
});

knowledgeRouter.post(
  "/documents",
  authorize("knowledge:manage"),
  asyncHandler(async (req, res) => {
    const user = requireUser(req);
    const body = parse(docSchema, req.body);
    const r = await ingestDocument(body as any, user.id);
    await audit(req, { action: "KNOWLEDGE_INGEST", entityType: "KnowledgeDocument", entityId: body.slug, metadata: { outcome: r.outcome, chunks: r.chunks, version: r.version, roles: body.accessRoles } });
    ok(res, r, r.outcome === "created" ? 201 : 200);
  }),
);

knowledgeRouter.delete(
  "/documents/:id",
  authorize("knowledge:manage"),
  asyncHandler(async (req, res) => {
    const id = idParam(req);
    ok(res, await removeDocument(req, id));
  }),
);
