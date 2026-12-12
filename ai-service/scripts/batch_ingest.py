"""Resumable batch pipeline: Markdown documents → normalised, screened chunks + embeddings (JSONL).

    python -m scripts.batch_ingest <input_dir> <output_dir> [--batch-size 8] [--fail-after N]

- Idempotent and resumable: a checkpoint (`checkpoint.json`) records each processed document's content hash, so a
  re-run skips unchanged documents and continues after a crash. Output files are written atomically.
- Provenance: `manifest.json` records the pipeline version, embedding version, input hashes, counts and timings.
- Validation: empty documents and duplicates (same normalised content) are reported, not embedded.
- `--fail-after` simulates a crash after N documents (used by the tests to prove resume works).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from app.knowledge.chunking import content_hash, normalize
from app.knowledge.embeddings import MockEmbedder, build_embedder
from app.knowledge.pipeline import SourceDocument, prepare_documents

PIPELINE_VERSION = "batch-ingest/1.0"


def _atomic_write(path: Path, text: str) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def _read_doc(path: Path) -> SourceDocument | None:
    raw = path.read_text(encoding="utf-8")
    title = path.stem.replace("-", " ").title()
    body = raw
    if raw.startswith("---"):
        _, front, body = raw.split("---", 2)
        for line in front.splitlines():
            if line.strip().startswith("title:"):
                title = line.split(":", 1)[1].strip()
    try:
        return SourceDocument(id=path.stem, title=title, content=body)
    except ValueError:
        return None


async def run(input_dir: Path, output_dir: Path, batch_size: int = 8, fail_after: int | None = None) -> dict:
    output_dir.mkdir(parents=True, exist_ok=True)
    ckpt_path, out_path = output_dir / "checkpoint.json", output_dir / "chunks.jsonl"
    ckpt: dict[str, str] = json.loads(ckpt_path.read_text()) if ckpt_path.exists() else {}
    embedder, problem = build_embedder(os.getenv("EMBEDDING_PROVIDER", "mock"), os.getenv("EMBEDDING_BASE_URL"), os.getenv("EMBEDDING_API_KEY"), os.getenv("EMBEDDING_MODEL"))
    if problem:
        print(f"embedding provider problem ({problem}); using mock embeddings", file=sys.stderr)
        embedder = MockEmbedder()
    started = time.perf_counter()
    stats = {"seen": 0, "skipped_unchanged": 0, "processed": 0, "invalid": [], "duplicates": [], "chunks_written": 0, "flagged_chunks": 0}
    existing = [json.loads(line) for line in out_path.read_text().splitlines()] if out_path.exists() else []
    seen_hashes: dict[str, str] = {}
    pending: list[SourceDocument] = []
    for path in sorted(p for p in input_dir.glob("*.md") if p.name.upper() not in {"README.MD", "PROVENANCE.MD"}):
        stats["seen"] += 1
        doc = _read_doc(path)
        if doc is None:
            stats["invalid"].append(path.name)
            continue
        h = content_hash(normalize(doc.content))
        if h in seen_hashes:
            stats["duplicates"].append(f"{doc.id} == {seen_hashes[h]}")
            continue
        seen_hashes[h] = doc.id
        if ckpt.get(doc.id) == f"{h}:{embedder.version}":
            stats["skipped_unchanged"] += 1
            continue
        pending.append(doc)

    for i in range(0, len(pending), batch_size):
        batch = pending[i : i + batch_size]
        prepared = await prepare_documents(batch, embedder)
        ids = {d.id for d in batch}
        existing = [row for row in existing if row["document_id"] not in ids]  # replace changed documents
        for doc, prep in zip(batch, prepared, strict=True):
            for c in prep.chunks:
                existing.append(
                    {
                        "document_id": doc.id,
                        "title": doc.title,
                        "chunk_index": c.index,
                        "text": c.content,
                        "content_hash": c.content_hash,
                        "risk_flags": c.risk_flags,
                        "embedding_version": embedder.version,
                        "embedding": c.embedding,
                    }
                )
                stats["flagged_chunks"] += bool(c.risk_flags)
            ckpt[doc.id] = f"{content_hash(normalize(doc.content))}:{embedder.version}"
            stats["processed"] += 1
            if fail_after is not None and stats["processed"] >= fail_after:
                _atomic_write(out_path, "".join(json.dumps(r) + "\n" for r in existing))
                _atomic_write(ckpt_path, json.dumps(ckpt, indent=1))
                raise RuntimeError(f"simulated crash after {fail_after} documents")
        _atomic_write(out_path, "".join(json.dumps(r) + "\n" for r in existing))
        _atomic_write(ckpt_path, json.dumps(ckpt, indent=1))  # checkpoint only after the batch is durable

    stats["chunks_written"] = len(existing)
    manifest = {
        "pipeline_version": PIPELINE_VERSION,
        "embedding_version": embedder.version,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "input_dir": str(input_dir),
        "inputs": {k: v.split(":")[0] for k, v in sorted(ckpt.items())},
        "duration_ms": round((time.perf_counter() - started) * 1000, 1),
        **stats,
    }
    _atomic_write(output_dir / "manifest.json", json.dumps(manifest, indent=2))
    return manifest


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("input_dir", type=Path)
    p.add_argument("output_dir", type=Path)
    p.add_argument("--batch-size", type=int, default=8)
    p.add_argument("--fail-after", type=int, default=None)
    a = p.parse_args()
    m = asyncio.run(run(a.input_dir, a.output_dir, a.batch_size, a.fail_after))
    print(json.dumps({k: m[k] for k in ("seen", "processed", "skipped_unchanged", "chunks_written", "flagged_chunks", "invalid", "duplicates", "duration_ms")}))


if __name__ == "__main__":
    main()
