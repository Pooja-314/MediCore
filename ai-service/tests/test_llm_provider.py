import asyncio

import httpx
import pytest

from app.config import Settings
from app.services.llm import OpenAICompatibleProvider, ProviderError


def _provider(handler):
    s = Settings(llm_provider="openai", llm_api_key="test-key", llm_max_retries=2, llm_timeout_seconds=1)
    p = OpenAICompatibleProvider(s)
    transport = httpx.MockTransport(handler)
    orig = httpx.AsyncClient

    class Client(orig):  # type: ignore[misc]
        def __init__(self, *a, **k):
            super().__init__(*a, transport=transport, **k)

    return p, Client


def test_retries_then_succeeds(monkeypatch):
    calls = {"n": 0}

    def handler(req):
        calls["n"] += 1
        if calls["n"] < 3:
            return httpx.Response(503)
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}], "usage": {"prompt_tokens": 5, "completion_tokens": 1}})

    p, Client = _provider(handler)
    monkeypatch.setattr(httpx, "AsyncClient", Client)
    r = asyncio.run(p.complete("sys", "q", [], {}, "HELP"))
    assert r.text == "ok" and calls["n"] == 3 and r.prompt_tokens == 5


def test_non_retryable_error_stops(monkeypatch):
    calls = {"n": 0}

    def handler(req):
        calls["n"] += 1
        return httpx.Response(401)

    p, Client = _provider(handler)
    monkeypatch.setattr(httpx, "AsyncClient", Client)
    with pytest.raises(ProviderError):
        asyncio.run(p.complete("sys", "q", [], {}, "HELP"))
    assert calls["n"] == 1


def test_requires_api_key():
    with pytest.raises(ValueError):
        OpenAICompatibleProvider(Settings(llm_provider="openai", llm_api_key=None))
