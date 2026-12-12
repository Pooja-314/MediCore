"""Typed knowledge pipeline: validate -> normalise -> de-duplicate -> chunk -> screen -> embed (batched)."""

from __future__ import annotations

from pydantic import BaseModel, Field, field_validator

from app.knowledge.chunking import chunk_text, content_hash, normalize, risk_flags
from app.knowledge.embeddings import Embedder


class SourceDocument(BaseModel):
    id: str = Field(min_length=1, max_length=120)
    title: str = Field(min_length=1, max_length=200)
    content: str = Field(max_length=200_000)

    @field_validator("content")
    @classmethod
    def not_empty(cls, v: str) -> str:
        if not normalize(v):
            raise ValueError("content is empty after normalisation")
        return v


class PreparedChunk(BaseModel):
    index: int
    content: str
    content_hash: str
    token_count: int
    risk_flags: list[str]
    embedding: list[float]


class PreparedDocument(BaseModel):
    id: str
    content_hash: str
    duplicate_of: str | None = None
    chunks: list[PreparedChunk]


async def prepare_documents(docs: list[SourceDocument], embedder: Embedder) -> list[PreparedDocument]:
    seen: dict[str, str] = {}
    plan: list[tuple[SourceDocument, str, list[str]]] = []
    for d in docs:
        text = normalize(d.content)
        h = content_hash(text)
        if h in seen:  # duplicate content: no re-embedding, reference the first document
            plan.append((d, h, []))
            continue
        seen[h] = d.id
        plan.append((d, h, chunk_text(f"{d.title}\n\n{text}")))
    texts = [c for _, _, chunks in plan for c in chunks]
    vectors = await embedder.embed(texts) if texts else []
    out: list[PreparedDocument] = []
    i = 0
    for d, h, chunks in plan:
        prepared = []
        for idx, c in enumerate(chunks):
            prepared.append(PreparedChunk(index=idx, content=c, content_hash=content_hash(c), token_count=len(c.split()), risk_flags=risk_flags(c), embedding=vectors[i]))
            i += 1
        out.append(PreparedDocument(id=d.id, content_hash=h, duplicate_of=None if chunks else seen.get(h), chunks=prepared))
    return out
