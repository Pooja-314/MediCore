import asyncio
import json
import shutil
from pathlib import Path

import pytest

from scripts.batch_ingest import run

SAMPLE = Path(__file__).resolve().parents[1] / "data" / "knowledge_sample"


def test_batch_pipeline_validates_dedupes_and_writes_provenance(tmp_path):
    m = asyncio.run(run(SAMPLE, tmp_path / "out", batch_size=4))
    assert m["seen"] == 11 and m["processed"] == 9
    assert m["invalid"] == ["zz-empty-draft.md"]
    assert m["duplicates"] == ["zz-duplicate-refund-policy == billing-refund-policy"]
    rows = [json.loads(line) for line in (tmp_path / "out" / "chunks.jsonl").read_text().splitlines()]
    assert len(rows) == m["chunks_written"] and all(len(r["embedding"]) == 256 for r in rows)
    assert m["embedding_version"] == "mock-hash-v3:256" and len(m["inputs"]) == 9


def test_rerun_skips_unchanged_and_reprocesses_changed(tmp_path):
    src = tmp_path / "in"
    shutil.copytree(SAMPLE, src)
    out = tmp_path / "out"
    asyncio.run(run(src, out))
    again = asyncio.run(run(src, out))
    assert again["processed"] == 0 and again["skipped_unchanged"] == 9
    p = src / "billing-refund-policy.md"
    p.write_text(p.read_text().replace("7 business days", "5 business days"))
    changed = asyncio.run(run(src, out))
    # The edited document is re-embedded; its former duplicate is now distinct content, so it is processed too.
    assert changed["processed"] == 2 and changed["duplicates"] == []
    rows = [json.loads(line) for line in (out / "chunks.jsonl").read_text().splitlines()]
    refund = [r for r in rows if r["document_id"] == "billing-refund-policy"]
    assert refund and all("5 business days" in r["text"] or "5 business" not in r["text"] for r in refund)
    assert sum("5 business days" in r["text"] for r in refund) >= 1 and not any("7 business days" in r["text"] for r in refund)


def test_resume_after_crash_produces_the_same_result(tmp_path):
    clean = asyncio.run(run(SAMPLE, tmp_path / "clean", batch_size=2))
    with pytest.raises(RuntimeError, match="simulated crash"):
        asyncio.run(run(SAMPLE, tmp_path / "crash", batch_size=2, fail_after=3))
    resumed = asyncio.run(run(SAMPLE, tmp_path / "crash", batch_size=2))
    assert resumed["skipped_unchanged"] == 3 and resumed["processed"] == 6
    a = sorted((tmp_path / "clean" / "chunks.jsonl").read_text().splitlines())
    b = sorted((tmp_path / "crash" / "chunks.jsonl").read_text().splitlines())
    assert a == b and resumed["chunks_written"] == clean["chunks_written"]
