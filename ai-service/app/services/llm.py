"""Provider-agnostic LLM layer with a deterministic mock fallback.

Modes reported to callers (never conflated):
  live     – the configured external provider produced the answer
  mock     – no live provider is configured; the deterministic template produced the answer
  fallback – a live provider is configured but failed (timeout, auth, rate limit…); the template answered instead
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Literal, Protocol

import httpx

from app.config import Settings
from app.services.prompts import render

log = logging.getLogger("medicore.ai")

Mode = Literal["live", "mock", "fallback"]


@dataclass
class LLMResult:
    text: str
    provider: str
    model: str | None
    prompt_tokens: int = 0
    completion_tokens: int = 0


class LLMProvider(Protocol):
    name: str
    model: str | None
    is_live: bool

    async def complete(self, system: str, question: str, history: list[dict], context: dict, intent: str) -> LLMResult: ...


class ProviderError(Exception):
    """Provider failure with a coarse, non-sensitive category (never contains keys or response bodies)."""

    def __init__(self, kind: str, status: int | None = None):
        super().__init__(kind if status is None else f"{kind} ({status})")
        self.kind = kind
        self.status = status


RETRYABLE = {"rate_limited", "provider_unavailable", "timeout", "network_error"}


def _classify(status: int) -> str:
    if status in (401, 403):
        return "auth_error"
    if status == 404:
        return "model_or_endpoint_not_found"
    if status == 429:
        return "rate_limited"
    if status >= 500:
        return "provider_unavailable"
    return "bad_request"


def _n(v, default="0"):
    return default if v is None else v


class MockProvider:
    """Deterministic, offline provider: renders answers from the grounded context only. Used for tests/demos."""

    name = "mock"
    model = "deterministic-template-v1"
    is_live = False

    async def complete(self, system, question, history, context, intent) -> LLMResult:
        s = context.get("get_operational_stats", {})
        lab = context.get("get_lab_backlog", {})
        pend = context.get("list_pending_appointments", {}).get("appointments", [])
        util = context.get("get_utilization", {})
        rev = context.get("get_revenue_summary", {})
        if intent == "APPOINTMENTS_TODAY":
            text = f"{_n(s.get('todaysAppointments'))} appointments are scheduled today; {_n(s.get('pendingAppointments'))} are still pending."
        elif intent == "PENDING_APPOINTMENTS":
            nxt = "; ".join(f"{a['start'][:16].replace('T', ' ')} UTC – {a['department']} ({a['doctor']})" for a in pend[:3])
            text = f"There are {_n(s.get('pendingAppointments'))} pending appointments." + (f" Next: {nxt}." if nxt else "")
        elif intent == "PATIENT_COUNT":
            total = s.get("totalPatients")
            text = "You have one patient record — your own." if s.get("scope") == "own" else f"{_n(total)} patient{'' if total == 1 else 's'} are registered in your visible scope."
        elif intent == "LAB_BACKLOG":
            bs = ", ".join(f"{k.replace('_', ' ').lower()}: {v}" for k, v in lab.get("byStatus", {}).items()) or "none"
            urgent = lab.get("byPriority", {}).get("STAT", 0) + lab.get("byPriority", {}).get("URGENT", 0)
            text = f"The lab backlog has {_n(lab.get('total'))} open orders ({bs}); {urgent} are urgent/STAT. The oldest has been open {_n(lab.get('oldestOpenHours'))} hours."
        elif intent == "DAILY_SUMMARY":
            parts = []
            if s:
                parts.append(f"Today there are {_n(s.get('todaysAppointments'))} appointments with {_n(s.get('pendingAppointments'))} pending.")
            if lab:
                parts.append(f"The laboratory has {_n(lab.get('total'))} open orders.")
            if pend:
                parts.append(f"Next appointment: {pend[0]['start'][11:16]} UTC in {pend[0]['department']}.")
            text = " ".join(parts) or "No operational data is available for your role."
        elif intent == "UTILIZATION":
            text = (
                f"Over the last {util.get('period_days', util.get('periodDays', 30))} days: "
                f"{util.get('total_appointments', util.get('total', 'n/a'))} appointments, "
                f"completion rate {util.get('completion_rate', util.get('completionRate'))}%, "
                f"cancellation rate {util.get('cancellation_rate', util.get('cancellationRate'))}%, "
                f"no-show rate {util.get('no_show_rate', util.get('noShowRate'))}%."
            )
        elif intent == "KNOWLEDGE":
            text = extractive_answer(question, context.get("knowledge_passages", []))
        elif intent == "REVENUE":
            text = f"Billed ₹{rev.get('billed', 0):,.2f}, collected ₹{rev.get('collected', 0):,.2f}, outstanding ₹{rev.get('outstanding', 0):,.2f}."
        else:
            text = "I can help with today's appointments, pending appointments, patient counts, lab backlog, utilization and a daily operations summary."
        return LLMResult(text=text, provider=self.name, model=self.model)


NO_EVIDENCE = "I could not find this in the approved MediCore documents."
_WORD = re.compile(r"[a-z0-9]+")
_STOP = {
    "the",
    "a",
    "an",
    "is",
    "are",
    "of",
    "to",
    "in",
    "for",
    "and",
    "or",
    "what",
    "how",
    "do",
    "does",
    "i",
    "can",
    "my",
    "our",
    "on",
    "be",
    "with",
    "who",
    "when",
    "which",
    "it",
    "we",
    "should",
    "policy",
    "procedure",
    "patient",
    "long",
    "late",
}


def _terms(text: str) -> set[str]:
    out = set()
    for w in _WORD.findall(text.lower()):
        if w in _STOP or len(w) <= 2:
            continue
        if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
            w = w[:-1]
        out.add(w[:6])
    return out


_DURATION = re.compile(r"\b\d+[\s-]*(?:business |working |calendar )?(?:minute|hour|day|week|month|year)s?\b", re.I)


def _expected_value(question: str) -> re.Pattern | None:
    """The kind of value the question asks for: how long/soon/often wants a duration, how many/much a number."""
    if re.search(r"\bhow (?:long|soon|quickly|often|far in advance)\b", question, re.I):
        return _DURATION
    return re.compile(r"\d") if re.search(r"\bhow (?:many|much)\b", question, re.I) else None


def extractive_answer(question: str, passages: list[dict]) -> str:
    """Deterministic grounded answer (mock generator), mirroring the backend's extractive fallback:
    use only passages close to the best one, pick the sentences that best overlap the question, cite each [n]."""
    q = _terms(question)
    wanted = _expected_value(question)
    if not passages:
        return NO_EVIDENCE
    best_score = max(float(p.get("score", 1.0)) for p in passages)
    strong = [p for p in passages if float(p.get("score", 1.0)) >= best_score * 0.8]
    scored: list[tuple[float, int, int, str]] = []
    order = 0
    for p in strong:
        for raw in re.split(r"(?<=[.!?])\s+|\n+", re.sub(r"(?m)^#.*$", " ", str(p.get("text", "")))):
            sent = " ".join(raw.split()).strip(" -*")
            if len(sent) < 25 or sent == p.get("title") or sent[0].islower():
                continue  # skip title lines and chunk-overlap fragments that start mid-sentence
            terms = _terms(sent)
            overlap = len(q & terms) / (len(q) or 1)
            if overlap > 0:
                if wanted and wanted.search(sent):  # only strengthens a sentence that is already on topic
                    overlap *= 2
                scored.append((overlap, int(p.get("ref", 0)), order, sent))
            order += 1
    if not scored:
        return NO_EVIDENCE
    top = max(x[0] for x in scored)
    picked = sorted([x for x in scored if x[0] >= top / 2], key=lambda x: (-x[0], x[1], x[2]))[:3]
    return " ".join(f"{sent.rstrip('.!?')} [{ref}]." for _, ref, _, sent in sorted(picked, key=lambda x: x[2]))


def validate_citations(text: str, passages: list[dict]) -> tuple[str, list[int], bool]:
    """Removes citations to passages that were not supplied; returns (text, citations, grounded)."""
    valid = {int(p.get("ref", -1)) for p in passages}
    cited: list[int] = []

    def keep(m: re.Match) -> str:
        n = int(m.group(1))
        if n in valid:
            if n not in cited:
                cited.append(n)
            return m.group(0)
        return ""

    cleaned = re.sub(r"\[(\d{1,2})\]", keep, text).strip()
    grounded = bool(cited) or NO_EVIDENCE.lower().rstrip(".") in cleaned.lower()
    return cleaned, cited, grounded


class _HttpProvider:
    """Shared HTTP plumbing: per-attempt timeout, bounded retries with backoff, concurrency limit."""

    is_live = True

    def __init__(self, settings: Settings, name: str):
        self.s = settings
        self.name = name
        self.model = settings.resolved_model
        self.base_url = settings.resolved_base_url
        self._sem = asyncio.Semaphore(settings.llm_max_concurrency)

    def _request(self, system: str, question: str, history: list[dict]) -> tuple[str, dict, dict]:
        raise NotImplementedError

    def _parse(self, body: dict) -> LLMResult:
        raise NotImplementedError

    async def complete(self, system, question, history, context, intent) -> LLMResult:
        url, headers, payload = self._request(system, question, history)
        last: ProviderError | None = None
        async with self._sem:
            for attempt in range(self.s.llm_max_retries + 1):
                try:
                    async with httpx.AsyncClient(timeout=self.s.llm_timeout_seconds) as client:
                        r = await client.post(url, json=payload, headers=headers)
                    if r.status_code >= 400:
                        raise ProviderError(_classify(r.status_code), r.status_code)
                    try:
                        result = self._parse(r.json())
                    except (KeyError, IndexError, TypeError, ValueError):
                        raise ProviderError("malformed_response") from None
                    if not result.text.strip():
                        raise ProviderError("empty_response")
                    return result
                except httpx.TimeoutException:
                    last = ProviderError("timeout")
                except httpx.HTTPError:
                    last = ProviderError("network_error")
                except ProviderError as e:
                    last = e
                if last.kind not in RETRYABLE:
                    break
                if attempt < self.s.llm_max_retries:
                    await asyncio.sleep(min(0.5 * 2**attempt, 2.0))
        raise last or ProviderError("unknown")


class OpenAICompatibleProvider(_HttpProvider):
    """Any OpenAI-compatible /chat/completions endpoint: OpenAI, Groq, OpenRouter, Gemini (OpenAI endpoint), Ollama, vLLM, LM Studio."""

    def __init__(self, settings: Settings, name: str | None = None):
        if settings.preset[2] and not settings.llm_api_key:
            raise ValueError("LLM_API_KEY is required for this provider")
        super().__init__(settings, name or settings.llm_provider)

    def _request(self, system, question, history):
        headers = {"Content-Type": "application/json"}
        if self.s.llm_api_key:
            headers["Authorization"] = f"Bearer {self.s.llm_api_key}"
        messages = [{"role": "system", "content": system}, *history[-6:], {"role": "user", "content": question}]
        payload = {"model": self.model, "messages": messages, "temperature": self.s.llm_temperature, "max_tokens": self.s.llm_max_tokens}
        return f"{self.base_url}/chat/completions", headers, payload

    def _parse(self, body):
        usage = body.get("usage") or {}
        return LLMResult(
            text=body["choices"][0]["message"]["content"] or "",
            provider=self.name,
            model=body.get("model") or self.model,
            prompt_tokens=usage.get("prompt_tokens", 0),
            completion_tokens=usage.get("completion_tokens", 0),
        )


class AnthropicProvider(_HttpProvider):
    """Anthropic Messages API (native protocol)."""

    def __init__(self, settings: Settings):
        if not settings.llm_api_key:
            raise ValueError("LLM_API_KEY is required for the anthropic provider")
        super().__init__(settings, "anthropic")

    def _request(self, system, question, history):
        headers = {"x-api-key": self.s.llm_api_key or "", "anthropic-version": "2023-06-01", "content-type": "application/json"}
        msgs = [m for m in history[-6:] if m.get("role") in ("user", "assistant")]
        while msgs and msgs[0]["role"] != "user":  # Messages API must start with a user turn
            msgs.pop(0)
        payload = {"model": self.model, "system": system, "max_tokens": self.s.llm_max_tokens, "temperature": self.s.llm_temperature, "messages": [*msgs, {"role": "user", "content": question}]}
        return f"{self.base_url}/messages", headers, payload

    def _parse(self, body):
        text = "".join(block.get("text", "") for block in body["content"] if block.get("type") == "text")
        usage = body.get("usage") or {}
        return LLMResult(text=text, provider=self.name, model=body.get("model") or self.model, prompt_tokens=usage.get("input_tokens", 0), completion_tokens=usage.get("output_tokens", 0))


@dataclass
class Metrics:
    requests: int = 0
    live_answers: int = 0
    mock_answers: int = 0
    fallbacks: int = 0
    errors: int = 0
    errors_by_kind: dict = field(default_factory=dict)
    total_latency_ms: float = 0.0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    by_provider: dict = field(default_factory=dict)

    day: str = ""
    day_tokens: int = 0

    def add_tokens(self, n: int) -> None:
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        if self.day != today:
            self.day, self.day_tokens = today, 0
        self.day_tokens += n

    def tokens_today(self) -> int:
        return self.day_tokens if self.day == datetime.now(timezone.utc).strftime("%Y-%m-%d") else 0

    def snapshot(self) -> dict:
        avg = round(self.total_latency_ms / self.requests, 1) if self.requests else 0
        return {**self.__dict__, "avg_latency_ms": avg, "tokens_today": self.tokens_today()}


METRICS = Metrics()


@dataclass
class ProviderStatus:
    requested: str
    active: str
    model: str | None
    live: bool
    configured: bool
    problem: str | None = None

    def public(self) -> dict:
        # Contains no secrets: never the API key, never the full base URL credentials.
        return {"requested_provider": self.requested, "active_provider": self.active, "model": self.model, "live": self.live, "configured": self.configured, "problem": self.problem}


def build_provider(settings: Settings) -> tuple[LLMProvider, ProviderStatus]:
    """Builds the configured provider. If a live provider is requested but misconfigured, uses the mock and says why."""
    requested = settings.llm_provider
    problem = settings.live_config_problem()
    if requested == "mock" or problem:
        if problem:
            log.warning("LLM provider %s not usable (%s) — using deterministic mock", requested, problem)
        mock = MockProvider()
        return mock, ProviderStatus(requested, "mock", mock.model, live=False, configured=requested == "mock", problem=problem)
    provider: LLMProvider = AnthropicProvider(settings) if settings.preset[3] == "anthropic" else OpenAICompatibleProvider(settings)
    return provider, ProviderStatus(requested, provider.name, provider.model, live=True, configured=True)


async def generate(
    provider: LLMProvider,
    *,
    prompt_version: str,
    role: str,
    intent: str,
    question: str,
    context: dict,
    history: list[dict],
    total_timeout: float = 25.0,
    daily_token_budget: int = 0,
) -> tuple[LLMResult, Mode, str | None, float]:
    """Run the provider under an overall deadline; on failure degrade to the deterministic mock.

    Returns (result, mode, fallback_reason, latency_ms).
    """
    system = render(prompt_version, role=role, intent=intent, context_json=json.dumps(context, default=str)[:6000])
    t0 = time.perf_counter()
    reason: str | None = None
    if not getattr(provider, "is_live", not isinstance(provider, MockProvider)):
        result = await provider.complete(system, question, history, context, intent)
        mode: Mode = "mock"
    elif daily_token_budget and METRICS.tokens_today() >= daily_token_budget:
        # Cost guard: stop live calls for the rest of the UTC day; core features keep working.
        reason = "budget_exceeded"
        log.warning("LLM daily token budget exhausted — deterministic fallback used")
        METRICS.fallbacks += 1
        METRICS.errors_by_kind[reason] = METRICS.errors_by_kind.get(reason, 0) + 1
        result = await MockProvider().complete(system, question, history, context, intent)
        mode = "fallback"
    else:
        try:
            result = await asyncio.wait_for(provider.complete(system, question, history, context, intent), timeout=total_timeout)
            mode = "live"
        except Exception as e:  # noqa: BLE001 — any provider failure degrades to mock
            reason = e.kind if isinstance(e, ProviderError) else "timeout" if isinstance(e, (asyncio.TimeoutError, TimeoutError)) else "provider_error"
            log.warning("llm provider %s failed (%s) — deterministic fallback used", getattr(provider, "name", "?"), reason)
            METRICS.errors += 1
            METRICS.errors_by_kind[reason] = METRICS.errors_by_kind.get(reason, 0) + 1
            METRICS.fallbacks += 1
            result = await MockProvider().complete(system, question, history, context, intent)
            mode = "fallback"
    latency = (time.perf_counter() - t0) * 1000
    METRICS.requests += 1
    METRICS.total_latency_ms += latency
    METRICS.prompt_tokens += result.prompt_tokens
    METRICS.completion_tokens += result.completion_tokens
    METRICS.add_tokens(result.prompt_tokens + result.completion_tokens)
    if mode == "live":
        METRICS.live_answers += 1
    elif mode == "mock":
        METRICS.mock_answers += 1
    METRICS.by_provider[result.provider] = METRICS.by_provider.get(result.provider, 0) + 1
    return result, mode, reason, latency


async def self_test(provider: LLMProvider, total_timeout: float) -> dict:
    """Minimal live round-trip (no fallback). Uses no patient data. Never returns secrets."""
    t0 = time.perf_counter()
    if not getattr(provider, "is_live", False):
        return {"ok": False, "live": False, "provider": provider.name, "model": provider.model, "error_kind": "not_configured", "latency_ms": 0}
    try:
        r = await asyncio.wait_for(provider.complete("You are a connectivity check. Reply with exactly: OK", "Reply with exactly: OK", [], {}, "HELP"), timeout=total_timeout)
        return {"ok": True, "live": True, "provider": r.provider, "model": r.model, "reply_preview": r.text.strip()[:20], "latency_ms": round((time.perf_counter() - t0) * 1000, 1)}
    except Exception as e:  # noqa: BLE001
        kind = e.kind if isinstance(e, ProviderError) else "timeout" if isinstance(e, (asyncio.TimeoutError, TimeoutError)) else "provider_error"
        return {"ok": False, "live": True, "provider": provider.name, "model": provider.model, "error_kind": kind, "latency_ms": round((time.perf_counter() - t0) * 1000, 1)}
