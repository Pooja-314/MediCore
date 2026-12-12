"""MediCore analytics & AI service (FastAPI). Synthetic data only; produces no diagnoses or treatment advice."""

import json
import logging
import time
import uuid

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.analytics.repository import DataRepository, PostgresRepository
from app.api import ai, analytics, knowledge
from app.config import get_settings
from app.knowledge.embeddings import build_embedder
from app.services.llm import build_provider


class JsonFormatter(logging.Formatter):
    def format(self, record):
        return json.dumps({"level": record.levelname, "logger": record.name, "msg": record.getMessage(), **getattr(record, "extra_fields", {})})


handler = logging.StreamHandler()
handler.setFormatter(JsonFormatter())
logging.basicConfig(level=logging.INFO, handlers=[handler])
log = logging.getLogger("medicore.http")
logging.getLogger("httpx").setLevel(logging.WARNING)  # avoid logging provider request lines


def create_app(repo: DataRepository | None = None) -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="MediCore Analytics & AI Service", version="1.0.0", description="Operational analytics over synthetic data. No medical diagnoses or treatment recommendations.")
    app.state.repo = repo if repo is not None else (PostgresRepository(settings.database_url) if settings.database_url else None)
    app.state.llm, app.state.llm_status = build_provider(settings)
    app.state.embedder, app.state.embedder_problem = build_embedder(settings.embedding_provider, settings.embedding_base_url, settings.embedding_api_key, settings.embedding_model)

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        rid = request.headers.get("x-request-id") or request.headers.get("x-correlation-id") or str(uuid.uuid4())
        t0 = time.perf_counter()
        response = await call_next(request)
        response.headers["x-request-id"] = rid
        log.info("request", extra={"extra_fields": {"request_id": rid, "path": request.url.path, "status": response.status_code, "ms": round((time.perf_counter() - t0) * 1000, 1)}})
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_handler(_req: Request, exc: RequestValidationError):
        return JSONResponse(status_code=422, content={"error": {"code": "VALIDATION_ERROR", "message": "Invalid request", "details": [{"loc": e["loc"], "msg": e["msg"]} for e in exc.errors()]}})

    @app.exception_handler(Exception)
    async def unhandled(_req: Request, exc: Exception):
        logging.getLogger("medicore").exception("unhandled error")
        return JSONResponse(status_code=500, content={"error": {"code": "INTERNAL_ERROR", "message": "Unexpected error"}})

    @app.get("/health", tags=["ops"])
    def health():
        return {"status": "ok", "service": "medicore-ai-service"}

    @app.get("/ready", tags=["ops"])
    def ready():
        db = bool(app.state.repo and app.state.repo.ping())
        llm = app.state.llm_status.public()
        body = {
            "status": "ready" if db else "degraded",
            "database": "up" if db else "down",
            "llm_provider": llm["active_provider"],
            "llm_live": llm["live"],
            "llm_model": llm["model"],
            "llm_problem": llm["problem"],
        }
        return JSONResponse(status_code=200 if db else 503, content=body)

    app.include_router(analytics.router)
    app.include_router(ai.router)
    app.include_router(knowledge.router)
    return app


app = create_app()
