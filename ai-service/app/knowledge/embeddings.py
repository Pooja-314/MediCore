"""Embedding providers. All vectors are 256-dimensional and L2-normalised (pgvector column vector(256)).

- mock: deterministic feature-hashing embedder (lexical, offline, free). The backend has an identical
  TypeScript implementation; `tests/fixtures/embedding_fixture.json` guards cross-language equality.
- openai / openai-compatible: POST {base}/embeddings with `dimensions=256` (e.g. text-embedding-3-small).
"""

from __future__ import annotations

import asyncio
import hashlib
import math
import re
from dataclasses import dataclass
from typing import Protocol

import httpx

DIMS = 256
_TOKEN = re.compile(r"[a-z0-9]+")
MOCK_VERSION = f"mock-hash-v3:{DIMS}"
# Function words carry no topical signal; dropping them keeps lexical hashing vectors focused. Keep in sync with
# backend/src/modules/knowledge/embedding.ts (STOPWORDS).
STOPWORDS = frozenset(
    "a an the is are was were be been being of to in for and or on at by with from as it this that these those what which who whom how when where why do does did can could should would will shall may might must i me my we our you your he she they them their his her its there here about into than then so if not no please tell give any all some each up out also just only very more most have has had am get got".split()
)


def _stem(t: str) -> str:
    if len(t) > 3 and t.endswith("s") and not t.endswith("ss"):
        t = t[:-1]  # crude plural folding: shows → show, refunds → refund
    return t[:6]  # prefix "stemming": cancel / cancelled / cancellation share a feature


def tokenize(text: str) -> list[str]:
    return [_stem(t) for t in _TOKEN.findall(text.lower()) if t not in STOPWORDS]


def mock_embed(text: str) -> list[float]:
    vec = [0.0] * DIMS
    tokens = tokenize(text)
    features = [(t, 1.0) for t in tokens] + [(f"{a}_{b}", 0.5) for a, b in zip(tokens, tokens[1:])]
    for feat, weight in features:
        h = hashlib.sha256(feat.encode()).digest()
        idx = int.from_bytes(h[0:4], "big") % DIMS
        vec[idx] += weight if (h[4] & 1) else -weight
    norm = math.sqrt(sum(x * x for x in vec))
    return [round(x / norm, 6) for x in vec] if norm else vec


class EmbeddingError(Exception):
    def __init__(self, kind: str):
        super().__init__(kind)
        self.kind = kind


class Embedder(Protocol):
    version: str
    model: str
    is_live: bool

    async def embed(self, texts: list[str]) -> list[list[float]]: ...


@dataclass
class MockEmbedder:
    model: str = "mock-hash-v3"
    version: str = MOCK_VERSION
    is_live: bool = False

    async def embed(self, texts):
        return [mock_embed(t) for t in texts]


class OpenAICompatibleEmbedder:
    is_live = True

    def __init__(self, base_url: str, api_key: str | None, model: str, timeout: float = 15.0, batch_size: int = 32, max_retries: int = 2):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.version = f"{model}:{DIMS}"
        self.timeout = timeout
        self.batch_size = batch_size
        self.max_retries = max_retries

    async def _batch(self, client: httpx.AsyncClient, texts: list[str]) -> list[list[float]]:
        headers = {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}
        last = "unknown"
        for attempt in range(self.max_retries + 1):
            try:
                r = await client.post(f"{self.base_url}/embeddings", json={"model": self.model, "input": texts, "dimensions": DIMS}, headers=headers)
                if r.status_code == 429 or r.status_code >= 500:
                    last = "rate_limited" if r.status_code == 429 else "provider_unavailable"
                elif r.status_code >= 400:
                    raise EmbeddingError("auth_error" if r.status_code in (401, 403) else "bad_request")
                else:
                    data = sorted(r.json()["data"], key=lambda d: d["index"])
                    vectors = [d["embedding"] for d in data]
                    if len(vectors) != len(texts) or any(len(v) != DIMS for v in vectors):
                        raise EmbeddingError("dimension_mismatch")
                    return vectors
            except httpx.TimeoutException:
                last = "timeout"
            except httpx.HTTPError:
                last = "network_error"
            except (KeyError, ValueError, TypeError):
                raise EmbeddingError("malformed_response") from None
            if attempt < self.max_retries:
                await asyncio.sleep(min(0.5 * 2**attempt, 4.0))  # bounded backoff (throttling)
        raise EmbeddingError(last)

    async def embed(self, texts):
        out: list[list[float]] = []
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            for i in range(0, len(texts), self.batch_size):
                out.extend(await self._batch(client, texts[i : i + self.batch_size]))
        return out


def build_embedder(provider: str, base_url: str | None, api_key: str | None, model: str | None) -> tuple[Embedder, str | None]:
    """Returns (embedder, problem). Misconfigured live providers fall back to the mock and say why."""
    provider = (provider or "mock").lower()
    if provider == "mock":
        return MockEmbedder(), None
    if provider in ("openai", "openai-compatible"):
        url = base_url or ("https://api.openai.com/v1" if provider == "openai" else "")
        mdl = model or ("text-embedding-3-small" if provider == "openai" else "")
        if not api_key and provider == "openai":
            return MockEmbedder(), "EMBEDDING_API_KEY is not set"
        if not url or not mdl:
            return MockEmbedder(), "EMBEDDING_BASE_URL / EMBEDDING_MODEL not set"
        return OpenAICompatibleEmbedder(url, api_key, mdl), None
    return MockEmbedder(), f"unknown EMBEDDING_PROVIDER '{provider}'"
