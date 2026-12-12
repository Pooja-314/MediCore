from fastapi import APIRouter, Depends, HTTPException, Request

from app.api.deps import require_service_token
from app.config import get_settings
from app.schemas.ai import GenerateRequest, GenerateResponse
from app.services.llm import METRICS, generate, self_test, validate_citations
from app.services.prompts import PROMPTS

router = APIRouter(prefix="/ai", tags=["ai"], dependencies=[Depends(require_service_token)])

# Explicit allow-list of context keys the model may see (produced by the backend's role-aware tools).
ALLOWED_CONTEXT = {"get_operational_stats", "list_pending_appointments", "get_lab_backlog", "get_utilization", "get_revenue_summary", "knowledge_passages"}


@router.post("/generate", response_model=GenerateResponse)
async def generate_answer(body: GenerateRequest, request: Request):
    context = {k: v for k, v in body.context.items() if k in ALLOWED_CONTEXT}
    status = request.app.state.llm_status
    settings = get_settings()
    prompt_version = body.prompt_version
    if settings.prompt_version_override and settings.prompt_version_override.split("/")[0] == prompt_version.split("/")[0]:
        prompt_version = settings.prompt_version_override  # rollback / pinning by configuration
    if prompt_version not in PROMPTS:
        raise HTTPException(status_code=422, detail="Unknown prompt version")
    result, mode, reason, latency = await generate(
        request.app.state.llm,
        prompt_version=prompt_version,
        role=body.role,
        intent=body.intent,
        question=body.question,
        context=context,
        history=[t.model_dump() for t in body.history],
        total_timeout=settings.llm_total_timeout_seconds,
        daily_token_budget=settings.llm_daily_token_budget,
    )
    answer = result.text.strip()[:2000]
    citations: list[int] = []
    grounded = None
    if body.intent == "KNOWLEDGE":
        answer, citations, grounded = validate_citations(answer, context.get("knowledge_passages", []))
    return GenerateResponse(
        answer=answer,
        mode=mode,
        provider=result.provider,
        model=result.model,
        configured_provider=status.requested,
        fallback_used=mode == "fallback",
        fallback_reason=reason,
        prompt_version=prompt_version,
        latency_ms=round(latency, 1),
        citations=citations,
        grounded=grounded,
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
