"""Live-provider wiring tests against fake HTTP transports (no network, no real keys, no cost)."""

import asyncio
import json
import logging

import httpx
import pytest
from fastapi.testclient import TestClient

from app.analytics.repository import InMemoryRepository
from app.config import PROVIDER_PRESETS, Settings
from app.main import create_app
from app.services.llm import AnthropicProvider, MockProvider, OpenAICompatibleProvider, build_provider, generate, self_test
from tests.conftest import TOKEN

FAKE_KEY = "sk-test-SECRET-should-never-appear"
CTX = {"get_operational_stats": {"todaysAppointments": 7, "pendingAppointments": 3}}


def patch_transport(monkeypatch, handler):
    transport = httpx.MockTransport(handler)
    orig = httpx.AsyncClient

    class Client(orig):  # type: ignore[misc]
        def __init__(self, *a, **k):
            super().__init__(*a, transport=transport, **k)

    monkeypatch.setattr(httpx, "AsyncClient", Client)


def openai_ok(req: httpx.Request):
    body = json.loads(req.content)
    assert req.headers["authorization"] == f"Bearer {FAKE_KEY}"
    assert body["messages"][0]["role"] == "system" and "OPERATIONS assistant" in body["messages"][0]["content"]
    return httpx.Response(200, json={"model": body["model"], "choices": [{"message": {"content": "Seven appointments today (live)."}}], "usage": {"prompt_tokens": 120, "completion_tokens": 8}})


@pytest.mark.parametrize("name", ["openai", "groq", "openrouter", "gemini", "anthropic"])
def test_presets_resolve_base_url_and_model(name):
    s = Settings(llm_provider=name, llm_api_key=FAKE_KEY)
    assert s.resolved_base_url.startswith("https://")
    assert s.resolved_model == PROVIDER_PRESETS[name][1]
    assert s.live_config_problem() is None


def test_overrides_and_validation():
    s = Settings(llm_provider="openai-compatible", llm_api_key=FAKE_KEY, llm_base_url="http://gateway.local/v1/", llm_model="my-model")
    assert s.resolved_base_url == "http://gateway.local/v1" and s.resolved_model == "my-model"
    assert Settings(llm_provider="ollama").live_config_problem() is None  # no key needed
    with pytest.raises(ValueError):
        Settings(llm_provider="not-a-provider")
    with pytest.raises(ValueError):
        Settings(environment="production", service_token="dev-internal-token")


def test_missing_key_falls_back_to_mock_and_says_why():
    provider, status = build_provider(Settings(llm_provider="groq", llm_api_key=""))
    assert isinstance(provider, MockProvider)
    assert status.public() == {"requested_provider": "groq", "active_provider": "mock", "model": "deterministic-template-v1", "live": False, "configured": False, "problem": "LLM_API_KEY is not set"}


def test_live_openai_compatible_answer_is_labelled_live(monkeypatch):
    patch_transport(monkeypatch, openai_ok)
    provider, status = build_provider(Settings(llm_provider="groq", llm_api_key=FAKE_KEY))
    assert status.live and provider.name == "groq"
    result, mode, reason, _ = asyncio.run(generate(provider, prompt_version="ops-assistant/v1.2", role="ADMIN", intent="APPOINTMENTS_TODAY", question="How many today?", context=CTX, history=[]))
    assert mode == "live" and reason is None
    assert result.text == "Seven appointments today (live)." and result.provider == "groq" and result.prompt_tokens == 120


def test_anthropic_native_protocol(monkeypatch):
    def handler(req: httpx.Request):
        body = json.loads(req.content)
        assert req.url.path.endswith("/messages")
        assert req.headers["x-api-key"] == FAKE_KEY and req.headers["anthropic-version"]
        assert "OPERATIONS assistant" in body["system"] and body["messages"][-1]["role"] == "user"
        assert body["messages"][0]["role"] == "user"  # leading assistant turns are dropped
        return httpx.Response(200, json={"model": body["model"], "content": [{"type": "text", "text": "Lab backlog: 4."}], "usage": {"input_tokens": 50, "output_tokens": 5}})

    patch_transport(monkeypatch, handler)
    p = AnthropicProvider(Settings(llm_provider="anthropic", llm_api_key=FAKE_KEY))
    r = asyncio.run(p.complete("OPERATIONS assistant", "q", [{"role": "assistant", "content": "hi"}, {"role": "user", "content": "x"}], {}, "LAB_BACKLOG"))
    assert r.text == "Lab backlog: 4." and r.completion_tokens == 5


@pytest.mark.parametrize("status,kind,calls", [(401, "auth_error", 1), (404, "model_or_endpoint_not_found", 1), (429, "rate_limited", 2), (503, "provider_unavailable", 2)])
def test_failures_fall_back_with_reason_and_bounded_retries(monkeypatch, status, kind, calls):
    n = {"c": 0}

    def handler(req):
        n["c"] += 1
        return httpx.Response(status, json={"error": {"message": f"echo {FAKE_KEY}"}})

    patch_transport(monkeypatch, handler)
    provider, _ = build_provider(Settings(llm_provider="openai", llm_api_key=FAKE_KEY, llm_max_retries=1))
    result, mode, reason, _ = asyncio.run(generate(provider, prompt_version="ops-assistant/v1.2", role="ADMIN", intent="APPOINTMENTS_TODAY", question="q", context=CTX, history=[]))
    assert mode == "fallback" and reason == kind and n["c"] == calls
    assert result.provider == "mock" and "7 appointments" in result.text
    assert FAKE_KEY not in result.text


def test_overall_deadline(monkeypatch):
    async def slow(*a, **k):
        await asyncio.sleep(5)

    provider = OpenAICompatibleProvider(Settings(llm_provider="openai", llm_api_key=FAKE_KEY))
    monkeypatch.setattr(provider, "complete", slow)
    _, mode, reason, latency = asyncio.run(generate(provider, prompt_version="ops-assistant/v1.2", role="ADMIN", intent="HELP", question="q", context={}, history=[], total_timeout=0.3))
    assert mode == "fallback" and reason == "timeout" and latency < 2000


def test_malformed_and_empty_responses(monkeypatch):
    patch_transport(monkeypatch, lambda req: httpx.Response(200, json={"choices": []}))
    provider, _ = build_provider(Settings(llm_provider="openai", llm_api_key=FAKE_KEY))
    _, mode, reason, _ = asyncio.run(generate(provider, prompt_version="ops-assistant/v1.2", role="ADMIN", intent="HELP", question="q", context={}, history=[]))
    assert mode == "fallback" and reason == "malformed_response"


def test_self_test(monkeypatch):
    patch_transport(monkeypatch, lambda req: httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]}))
    provider, _ = build_provider(Settings(llm_provider="openai", llm_api_key=FAKE_KEY))
    r = asyncio.run(self_test(provider, 5))
    assert r["ok"] and r["live"] and r["reply_preview"] == "OK"
    assert asyncio.run(self_test(MockProvider(), 5))["error_kind"] == "not_configured"


def test_api_reports_live_mode_and_never_leaks_key(monkeypatch, caplog):
    patch_transport(monkeypatch, openai_ok)
    app = create_app(repo=InMemoryRepository())
    app.state.llm, app.state.llm_status = build_provider(Settings(llm_provider="groq", llm_api_key=FAKE_KEY))
    c = TestClient(app)
    with caplog.at_level(logging.DEBUG):
        r = c.post("/ai/generate", json={"prompt_version": "ops-assistant/v1.2", "intent": "APPOINTMENTS_TODAY", "role": "ADMIN", "question": "How many?", "context": CTX}, headers=TOKEN)
        prov = c.get("/ai/provider", headers=TOKEN)
        ready = c.get("/ready")
    b = r.json()
    assert b["mode"] == "live" and b["provider"] == "groq" and b["configured_provider"] == "groq" and b["fallback_used"] is False
    assert prov.json()["live"] is True and ready.json()["llm_live"] is True
    for text in (r.text, prov.text, ready.text, caplog.text):
        assert FAKE_KEY not in text


def test_selftest_endpoint_requires_token():
    c = TestClient(create_app(repo=InMemoryRepository()))
    assert c.post("/ai/selftest").status_code == 401
    assert c.post("/ai/selftest", headers=TOKEN).json()["error_kind"] == "not_configured"


def test_config_errors_never_echo_secrets():
    with pytest.raises(ValueError) as e:
        Settings(environment="production", service_token="dev-internal-token", llm_api_key=FAKE_KEY)
    assert FAKE_KEY not in str(e.value)
