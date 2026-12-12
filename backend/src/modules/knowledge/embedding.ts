import { createHash } from "crypto";

/**
 * TypeScript twin of ai-service/app/knowledge/embeddings.py::mock_embed (feature hashing, 256 dims).
 * Must stay byte-for-byte compatible — guarded by tests/knowledge.test.ts against the shared fixture
 * ai-service/tests/fixtures/embedding_fixture.json. Used for query embedding when the AI service is
 * unreachable, and by the local ingestion fallback.
 */
export const DIMS = 256;
export const MOCK_EMBEDDING_VERSION = `mock-hash-v3:${DIMS}`;
/** Keep in sync with ai-service/app/knowledge/embeddings.py (STOPWORDS). */
export const STOPWORDS = new Set(
  "a an the is are was were be been being of to in for and or on at by with from as it this that these those what which who whom how when where why do does did can could should would will shall may might must i me my we our you your he she they them their his her its there here about into than then so if not no please tell give any all some each up out also just only very more most have has had am get got".split(" "),
);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((t) => !STOPWORDS.has(t))
    .map((t) => (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t).slice(0, 6)); // plural folding + prefix stem
}

export function mockEmbed(text: string): number[] {
  const vec = new Array<number>(DIMS).fill(0);
  const toks = tokenize(text);
  const feats: [string, number][] = toks.map((t) => [t, 1.0]);
  for (let i = 0; i + 1 < toks.length; i++) feats.push([`${toks[i]}_${toks[i + 1]}`, 0.5]);
  for (const [f, w] of feats) {
    const h = createHash("sha256").update(f, "utf8").digest();
    const idx = h.readUInt32BE(0) % DIMS;
    vec[idx] += h[4] & 1 ? w : -w;
  }
  const norm = Math.sqrt(vec.reduce((s, x) => s + x * x, 0));
  if (!norm) return vec;
  return vec.map((x) => Math.round((x / norm) * 1e6) / 1e6);
}

export const NFC = (s: string) => s.normalize("NFC");

export function normalizeText(text: string): string {
  return NFC(text)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

const INJECTION = [/ignore (all |any )?(previous|prior|above) (instructions|rules)/i, /disregard (the )?(system|previous) prompt/i, /reveal (the |your )?(system prompt|api key|secret|password)/i, /you are now\b/i, /act as (an? )?(admin|administrator|developer)/i];
export const riskFlags = (text: string) => (INJECTION.some((r) => r.test(text)) ? ["prompt_injection"] : []);

/** Paragraph-aware chunking (local fallback for the AI service's /knowledge/prepare). */
export function chunkText(text: string, maxChars = 700, overlap = 120): string[] {
  const paras = normalizeText(text).split(/\n\n+/).filter(Boolean);
  const pieces: string[] = [];
  for (const p of paras) {
    if (p.length <= maxChars) pieces.push(p);
    else {
      let cur = "";
      for (const s of p.split(/(?<=[.!?])\s+/)) {
        if (cur && cur.length + s.length + 1 > maxChars) {
          pieces.push(cur);
          cur = "";
        }
        cur = cur ? `${cur} ${s}` : s.slice(0, maxChars);
      }
      if (cur) pieces.push(cur);
    }
  }
  const chunks: string[] = [];
  let cur = "";
  for (const p of pieces) {
    if (cur && cur.length + p.length + 2 > maxChars) {
      chunks.push(cur);
      const tail = cur.slice(-overlap);
      cur = tail.includes(" ") ? tail.slice(tail.indexOf(" ") + 1) : "";
      cur = cur ? `${cur}\n\n${p}` : p;
    } else cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) chunks.push(cur);
  return chunks;
}
