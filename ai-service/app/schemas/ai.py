from typing import Literal

from pydantic import BaseModel, Field


class Turn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=2000)


class GenerateRequest(BaseModel):
    prompt_version: str = Field(pattern=r"^(ops-assistant|kb-answer)/v\d+\.\d+$")
    intent: Literal["APPOINTMENTS_TODAY", "PENDING_APPOINTMENTS", "PATIENT_COUNT", "LAB_BACKLOG", "DAILY_SUMMARY", "UTILIZATION", "REVENUE", "HELP", "KNOWLEDGE"]
    question: str = Field(min_length=1, max_length=1000)
    role: str = Field(max_length=32)
    context: dict = Field(default_factory=dict)
    history: list[Turn] = Field(default_factory=list, max_length=10)


class GenerateResponse(BaseModel):
    answer: str
    mode: Literal["live", "mock", "fallback"] = Field(description="live = external LLM answered; mock = no LLM configured; fallback = LLM failed, template answered")
    provider: str = Field(description="Provider that produced the answer (e.g. groq, anthropic, mock)")
    model: str | None = None
    configured_provider: str = Field(description="Provider requested via LLM_PROVIDER")
    fallback_used: bool = False
    fallback_reason: str | None = Field(default=None, description="Coarse failure category, e.g. timeout, auth_error, rate_limited")
    prompt_version: str
    latency_ms: float
    citations: list[int] = Field(default_factory=list, description="Passage numbers cited (KNOWLEDGE intent); invalid citations are removed")
    grounded: bool | None = Field(default=None, description="KNOWLEDGE only: answer cites at least one supplied passage or explicitly reports no evidence")
    evidence: list[str] = Field(default_factory=list, description="Context keys the answer was grounded on")
    disclaimer: str = "Generated from aggregate operational data; verify before acting. Not medical advice."
