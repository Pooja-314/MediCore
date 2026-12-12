from fastapi import APIRouter, Depends, Request

from app.api.deps import require_service_token
from app.config import get_settings
from app.schemas.ai import GenerateRequest, GenerateResponse
from app.services.llm import METRICS, generate, self_test

router = APIRouter(prefix="/ai", tags=["ai"], dependencies=[Depends(require_service_token)])

# Explicit allow-list of context keys the model may see (produced by the backend's role-aware tools).
ALLOWED_CONTEXT = {"get_operational_stats", "list_pending_appointments", "get_lab_backlog", "get_utilization", "get_revenue_summary"}


@router.post("/generate", response_model=GenerateResponse)
async def generate_answer(body: GenerateRequest, request: Request):
    context = {k: v for k, v in body.context.items() if k in ALLOWED_CONTEXT}
    status = request.app.state.llm_status
    result, mode, reason, latency = await generate(
        request.app.state.llm,
        prompt_version=body.prompt_version,
        role=body.role,
        intent=body.intent,
        question=body.question,
        context=context,
        history=[t.model_dump() for t in body.history],
        total_timeout=get_settings().llm_total_timeout_seconds,
    )
    return GenerateResponse(
        answer=result.text.strip()[:2000],
        mode=mode,
        provider=result.provider,
        model=result.model,
        configured_provider=status.requested,
        fallback_used=mode == "fallback",
        fallback_reason=reason,
        prompt_version=body.prompt_version,
        latency_ms=round(latency, 1),
        evidence=sorted(context.keys()),
    )


@router.get("/provider")
def provider_status(request: Request):
    """Active provider configuration (no secrets)."""
    return request.app.state.llm_status.public()


@router.post("/selftest")
async def provider_selftest(request: Request):
    """Minimal live round-trip to the configured provider without fallback. Sends no patient data."""
    return {**request.app.state.llm_status.public(), **(await self_test(request.app.state.llm, get_settings().llm_total_timeout_seconds))}


@router.get("/metrics")
def ai_metrics():
    return METRICS.snapshot()
