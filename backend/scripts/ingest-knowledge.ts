/**
 * Non-destructive knowledge ingestion: upserts every Markdown file in ../knowledge (or the given folder)
 * by slug. Unchanged documents are skipped; changed ones get a new version and fresh chunks. Nothing else
 * in the database is touched, so this is safe to run against any environment the operator chooses.
 *
 *   npm run knowledge:ingest              # ../knowledge
 *   npm run knowledge:ingest -- ./my-docs
 *   npm run knowledge:ingest -- --reindex   # after changing the embedding model
 */
import "dotenv/config";
import { existsSync } from "fs";
import path from "path";
import { loadKnowledgeDir } from "../src/modules/knowledge/documents";
import { ingestDocument } from "../src/modules/knowledge/knowledge.service";
import { safeDbLabel } from "../src/utils/db-safety";
import { prisma } from "../src/lib/prisma";

export async function ingestKnowledgeDir(dir = path.resolve(__dirname, "../knowledge"), reindex = false) {
  if (!existsSync(dir)) {
    console.warn(`Knowledge folder ${dir} not found — skipping ingestion`);
    return [];
  }
  const docs = loadKnowledgeDir(dir);
  const results = [];
  for (const d of docs) results.push(await ingestDocument(d, undefined, { reindex }));
  return results;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const reindex = args.includes("--reindex"); // re-chunk and re-embed even if content is unchanged
  const folder = args.find((a) => !a.startsWith("--"));
  const dir = folder ? path.resolve(folder) : undefined;
  console.log(`Ingesting knowledge into ${safeDbLabel(process.env.DATABASE_URL)} …`);
  ingestKnowledgeDir(dir, reindex)
    .then(async (r) => {
      console.table(r);
      await prisma.$disconnect();
    })
    .catch((e) => {
      console.error(e?.message ?? e);
      process.exit(1);
    });
}
