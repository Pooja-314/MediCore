import { Prisma, type RoleName } from "@prisma/client";
import { type Request } from "express";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { type AuthUser } from "../../middleware/auth";
import { ApiError, idParam } from "../../utils/http";
import { audit } from "../audit/audit.service";
import { type KnowledgeInput } from "./documents";
import { chunkText, MOCK_EMBEDDING_VERSION, mockEmbed, normalizeText, riskFlags, sha256, tokenize } from "./embedding";

export const TENANT = "medicore";
export const MIN_SCORE = 0.2; // cosine similarity floor below which a passage is not treated as evidence
const MAX_K = 8;
/** Words too generic to count as topical evidence (prefix-stemmed like tokenize()). */
const GENERIC = new Set(["policy", "polici", "polic", "proced", "sop", "guidel", "rule", "rules", "runboo", "protoc", "docume", "medico", "hospit", "patien", "staff", "need", "happen", "long", "late"]);

/** Share of the query's topical terms that appear in the passage (lexical half of the hybrid relevance gate). */
export function lexicalOverlap(query: string, text: string): number {
  const q = new Set(tokenize(query).filter((t) => !GENERIC.has(t)));
  if (!q.size) return 0;
  const t = new Set(tokenize(text));
  let hit = 0;
  for (const w of q) if (t.has(w)) hit++;
  return hit / q.size;
}

export interface Passage {
  ref: number;
  documentId: string;
  slug: string;
  title: string;
  chunkIndex: number;
  text: string;
  score: number;
  retrieval: "vector" | "keyword";
}

/** True for "relation does not exist" — lets new code run safely before the migration is applied. */
export function isMissingTable(e: any) {
  return e?.code === "P2021" || e?.code === "42P01" || e?.meta?.code === "42P01" || /does not exist/i.test(String(e?.message ?? ""));
}

const vectorLiteral = (v: number[]) => `[${v.join(",")}]`;

async function aiFetch<T>(pathName: string, body: unknown, timeoutMs = 8000): Promise<T> {
  const r = await fetch(`${env.AI_SERVICE_URL}${pathName}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-service-token": env.AI_SERVICE_TOKEN },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`AI service ${r.status}`);
  return (await r.json()) as T;
}

/** Embeds a query with the AI service's configured embedder; falls back to the local deterministic twin. */
export async function embedQuery(text: string): Promise<{ vector: number[]; version: string; via: "ai-service" | "local"; }> {
  if (env.AI_ENABLED) {
    try {
      const r = await aiFetch<{ vectors: number[][]; embedding_version: string; }>("/knowledge/embed", { texts: [text] }, 5000);
      if (r.vectors?.[0]?.length) return { vector: r.vectors[0], version: r.embedding_version, via: "ai-service" };
    } catch (e: any) {
      logger.debug({ err: e?.message }, "query embedding via AI service failed — local mock embedder used");
    }
  }
  return { vector: mockEmbed(text), version: MOCK_EMBEDDING_VERSION, via: "local" };
}

/** Mirrors ai-service PreparedChunk (contract fixture: ai-service/tests/fixtures/prepare_response.json). */
interface PreparedChunk {
  index: number;
  content: string;
  content_hash: string;
  token_count: number;
  risk_flags: string[];
  embedding: number[];
}

async function prepareChunks(doc: KnowledgeInput): Promise<{ chunks: PreparedChunk[]; version: string; model: string; }> {
  if (env.AI_ENABLED) {
    try {
      const r = await aiFetch<{ embedding_version: string; embedding_model: string; documents: { chunks: PreparedChunk[]; }[]; }>(
        "/knowledge/prepare",
        { documents: [{ id: doc.slug, title: doc.title, content: doc.content }] },
        30000,
      );
      const chunks = r.documents[0]?.chunks ?? [];
      if (!chunks.length || chunks.some((c) => typeof c.content !== "string" || c.embedding?.length !== 256)) throw new Error("AI service returned an invalid prepare payload");
      return { chunks, version: r.embedding_version, model: r.embedding_model };
    } catch (e: any) {
      logger.warn({ err: e?.message, slug: doc.slug }, "AI service ingestion unavailable — local chunking + mock embeddings used");
    }
  }
  const chunks = chunkText(`${doc.title}\n\n${doc.content}`).map((text, index) => ({
    index,
    content: text,
    content_hash: sha256(text),
    token_count: Math.ceil(text.length / 4),
    risk_flags: riskFlags(text),
    embedding: mockEmbed(text),
  }));
  return { chunks, version: MOCK_EMBEDDING_VERSION, model: "mock-hash" };
}

export type IngestOutcome = "created" | "updated" | "unchanged" | "reindexed";

/**
 * Idempotent upsert by (tenant, slug). Unchanged content with the current embedding version is skipped;
 * changed content bumps the version and replaces the chunks atomically. Never deletes other documents.
 */
export async function ingestDocument(doc: KnowledgeInput, actorId?: string, opts: { reindex?: boolean; } = {}): Promise<{ slug: string; outcome: IngestOutcome; chunks: number; version: number; }> {
  const content = normalizeText(doc.content);
  if (!content) throw new Error(`${doc.slug}: empty content`);
  const contentHash = sha256(`${doc.title}\n${content}`);
  const existing = await prisma.knowledgeDocument.findUnique({ where: { tenantId_slug: { tenantId: TENANT, slug: doc.slug } }, include: { chunks: { select: { embeddingVersion: true }, take: 1 } } });
  const probe = await embedQuery("probe");
  const rolesSame = existing && [...existing.accessRoles].sort().join() === [...doc.accessRoles].sort().join();
  if (!opts.reindex && existing && existing.contentHash === contentHash && existing.chunks[0]?.embeddingVersion === probe.version && existing.status === "ACTIVE" && !existing.deletedAt) {
    if (!rolesSame || existing.title !== doc.title) {
      await prisma.$transaction([
        prisma.knowledgeDocument.update({ where: { id: existing.id }, data: { accessRoles: doc.accessRoles, title: doc.title, source: doc.source } }),
        prisma.knowledgeChunk.updateMany({ where: { documentId: existing.id }, data: { accessRoles: doc.accessRoles } }),
      ]);
      return { slug: doc.slug, outcome: "updated", chunks: await prisma.knowledgeChunk.count({ where: { documentId: existing.id } }), version: existing.version };
    }
    return { slug: doc.slug, outcome: "unchanged", chunks: await prisma.knowledgeChunk.count({ where: { documentId: existing.id } }), version: existing.version };
  }
  const prepared = await prepareChunks({ ...doc, content });
  const version = existing ? (existing.contentHash === contentHash ? existing.version : existing.version + 1) : 1;
  const docFlags = [...new Set(prepared.chunks.flatMap((c) => c.risk_flags))];
  const saved = await prisma.$transaction(async (tx) => {
    const d = existing
      ? await tx.knowledgeDocument.update({ where: { id: existing.id }, data: { title: doc.title, source: doc.source, content, contentHash, version, accessRoles: doc.accessRoles, status: "ACTIVE", deletedAt: null, riskFlags: docFlags } })
      : await tx.knowledgeDocument.create({ data: { tenantId: TENANT, slug: doc.slug, title: doc.title, source: doc.source, content, contentHash, version, accessRoles: doc.accessRoles, riskFlags: docFlags, createdById: actorId } });
    await tx.knowledgeChunk.deleteMany({ where: { documentId: d.id } }); // replaces this document's own chunks only
    for (const c of prepared.chunks) {
      await tx.$executeRaw`INSERT INTO "KnowledgeChunk" ("id","documentId","tenantId","chunkIndex","content","contentHash","tokenCount","accessRoles","riskFlags","embedding","embeddingModel","embeddingVersion")
        VALUES (gen_random_uuid(), ${d.id}::uuid, ${TENANT}, ${c.index}, ${c.content}, ${c.content_hash}, ${c.token_count}, ${doc.accessRoles}::"RoleName"[], ${c.risk_flags}::text[], ${vectorLiteral(c.embedding)}::vector, ${prepared.model}, ${prepared.version})`;
    }
    return d;
  });
  return { slug: doc.slug, outcome: !existing ? "created" : existing.contentHash === contentHash ? "reindexed" : "updated", chunks: prepared.chunks.length, version: saved.version };
}

export async function archiveDocument(id: string) {
  return prisma.knowledgeDocument.update({ where: { id }, data: { status: "ARCHIVED", deletedAt: new Date() } });
}

/**
 * Role-scoped retrieval. Authorization is enforced inside the SQL (tenant, ACTIVE, not deleted, role ∈ accessRoles,
 * injection-flagged chunks excluded) and again in a post-filter (defence in depth). Falls back to Postgres
 * full-text search when no vectors of the current embedding version exist.
 */
export async function searchKnowledge(user: Pick<AuthUser, "role">, query: string, k = 4): Promise<{ passages: Passage[]; embeddingVersion: string; via: string; }> {
  const limit = Math.min(Math.max(k, 1), MAX_K);
  const role = user.role as RoleName;
  const q = await embedQuery(query);
  type Row = { documentId: string; slug: string; title: string; chunkIndex: number; content: string; score: number; accessRoles: RoleName[]; riskFlags: string[]; };
  let rows: Row[] = [];
  let retrieval: Passage["retrieval"] = "vector";
  try {
    rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT d."id" AS "documentId", d."slug", d."title", c."chunkIndex", c."content", c."accessRoles", c."riskFlags",
             (1 - (c."embedding" <=> ${vectorLiteral(q.vector)}::vector))::float8 AS "score"
      FROM "KnowledgeChunk" c JOIN "KnowledgeDocument" d ON d."id" = c."documentId"
      WHERE c."tenantId" = ${TENANT} AND d."tenantId" = ${TENANT} AND d."status" = 'ACTIVE' AND d."deletedAt" IS NULL
        AND ${role}::"RoleName" = ANY(c."accessRoles") AND ${role}::"RoleName" = ANY(d."accessRoles")
        AND NOT ('prompt_injection' = ANY(c."riskFlags"))
        AND c."embedding" IS NOT NULL AND c."embeddingVersion" = ${q.version}
      ORDER BY c."embedding" <=> ${vectorLiteral(q.vector)}::vector
      LIMIT ${limit * 3}`);
    if (!rows.length) {
      retrieval = "keyword";
      rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
        SELECT d."id" AS "documentId", d."slug", d."title", c."chunkIndex", c."content", c."accessRoles", c."riskFlags",
               ts_rank(to_tsvector('english', c."content"), plainto_tsquery('english', ${query}))::float8 AS "score"
        FROM "KnowledgeChunk" c JOIN "KnowledgeDocument" d ON d."id" = c."documentId"
        WHERE c."tenantId" = ${TENANT} AND d."status" = 'ACTIVE' AND d."deletedAt" IS NULL
          AND ${role}::"RoleName" = ANY(c."accessRoles") AND ${role}::"RoleName" = ANY(d."accessRoles")
          AND NOT ('prompt_injection' = ANY(c."riskFlags"))
          AND to_tsvector('english', c."content") @@ plainto_tsquery('english', ${query})
        ORDER BY 8 DESC LIMIT ${limit * 3}`);
    }
  } catch (e) {
    if (isMissingTable(e)) {
      logger.warn("knowledge tables missing — run migrations; retrieval returns no passages");
      return { passages: [], embeddingVersion: q.version, via: q.via };
    }
    throw e;
  }
  // Hybrid relevance gate: semantic similarity AND at least one shared topical term, ranked by a blend of both.
  const passages = rows
    .filter((r) => r.accessRoles.includes(role) && !r.riskFlags.includes("prompt_injection")) // defence in depth
    .map((r) => ({ r, lex: lexicalOverlap(query, `${r.title} ${r.content}`) }))
    .filter(({ r, lex }) => lex > 0 && (retrieval === "vector" ? r.score >= MIN_SCORE || (lex >= 0.5 && r.score >= MIN_SCORE / 2) : r.score > 0))
    .map(({ r, lex }) => ({ r, blended: retrieval === "vector" ? 0.6 * r.score + 0.4 * lex : lex }))
    .sort((a, b) => b.blended - a.blended)
    .slice(0, limit)
    .map(({ r, blended }, i) => ({ ref: i + 1, documentId: r.documentId, slug: r.slug, title: r.title, chunkIndex: r.chunkIndex, text: r.content, score: Math.round(blended * 1000) / 1000, retrieval }));
  return { passages, embeddingVersion: q.version, via: q.via };
}

export async function listDocuments(user: Pick<AuthUser, "role">) {
  try {
    const where = user.role === "ADMIN" ? { tenantId: TENANT } : { tenantId: TENANT, status: "ACTIVE" as const, deletedAt: null, accessRoles: { has: user.role } };
    return await prisma.knowledgeDocument.findMany({
      where,
      orderBy: { title: "asc" },
      select: { id: true, slug: true, title: true, source: true, version: true, status: true, accessRoles: true, riskFlags: true, updatedAt: true, _count: { select: { chunks: true } } },
    });
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}

export async function getDocumentFor(req: Request, user: AuthUser) {
  const doc = await prisma.knowledgeDocument.findFirst({ where: { id: idParam(req), tenantId: TENANT } });
  // Same 404 for "missing" and "not permitted" so restricted document existence is not disclosed.
  if (!doc || (user.role !== "ADMIN" && (!doc.accessRoles.includes(user.role) || doc.status !== "ACTIVE" || doc.deletedAt))) throw ApiError.notFound("Document");
  return doc;
}

export async function removeDocument(req: Request, id: string) {
  const doc = await prisma.knowledgeDocument.findFirst({ where: { id, tenantId: TENANT } });
  if (!doc) throw ApiError.notFound("Document");
  await archiveDocument(id); // soft delete: excluded from retrieval immediately, retained for audit
  await audit(req, { action: "KNOWLEDGE_ARCHIVE", entityType: "KnowledgeDocument", entityId: id, metadata: { slug: doc.slug } });
  return { id, status: "ARCHIVED" };
}
