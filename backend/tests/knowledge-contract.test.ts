import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { readFileSync } from "fs";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";
import { ingestDocument } from "../src/modules/knowledge/knowledge.service";

/** Consumer side of the ai-service /knowledge/prepare contract (fixture produced and verified by ai-service tests). */
const fixture = JSON.parse(readFileSync(path.resolve(__dirname, "../../ai-service/tests/fixtures/prepare_response.json"), "utf8"));
let server: Server;
const saved = { url: env.AI_SERVICE_URL, enabled: env.AI_ENABLED };

beforeAll(async () => {
  server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/knowledge/prepare") return res.end(JSON.stringify(fixture));
    if (req.url === "/knowledge/embed") return res.end(JSON.stringify({ embedding_version: fixture.embedding_version, live: false, vectors: [fixture.documents[0].chunks[0].embedding] }));
    res.statusCode = 404;
    res.end("{}");
  }).listen(0);
  env.AI_SERVICE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  env.AI_ENABLED = true;
});
afterAll(() => {
  Object.assign(env, { AI_SERVICE_URL: saved.url, AI_ENABLED: saved.enabled });
  server.close();
});

describe("knowledge ingestion via the AI service", () => {
  it("stores the chunks, embeddings and versions returned by /knowledge/prepare", async () => {
    const r = await ingestDocument({ slug: "contract-doc", title: "Contract Policy", source: "contract", accessRoles: ["ADMIN"], content: "Visiting hours are 4 pm to 7 pm.\n\nTwo visitors per patient are allowed." });
    expect(r).toMatchObject({ outcome: "created", chunks: fixture.documents[0].chunks.length });
    const rows = await prisma.$queryRaw<{ content: string; embeddingVersion: string; embeddingModel: string; dims: number }[]>`
      SELECT c."content", c."embeddingVersion", c."embeddingModel", vector_dims(c."embedding") AS dims
      FROM "KnowledgeChunk" c JOIN "KnowledgeDocument" d ON d.id = c."documentId" WHERE d.slug = 'contract-doc' ORDER BY c."chunkIndex"`;
    expect(rows.map((x) => x.content)).toEqual(fixture.documents[0].chunks.map((c: any) => c.content));
    expect(rows[0]).toMatchObject({ embeddingVersion: fixture.embedding_version, embeddingModel: fixture.embedding_model, dims: 256 });
  });
});
