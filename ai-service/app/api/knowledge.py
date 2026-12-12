from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.api.deps import require_service_token
from app.knowledge.embeddings import EmbeddingError
from app.knowledge.pipeline import PreparedDocument, SourceDocument, prepare_documents

router = APIRouter(prefix="/knowledge", tags=["knowledge"], dependencies=[Depends(require_service_token)])


class PrepareRequest(BaseModel):
    documents: list[SourceDocument] = Field(min_length=1, max_length=50)


class PrepareResponse(BaseModel):
    embedding_version: str
    embedding_model: str
    live: bool
    documents: list[PreparedDocument]


class EmbedRequest(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=64)


class EmbedResponse(BaseModel):
    embedding_version: str
    live: bool
    vectors: list[list[float]]


def _embedder(request: Request):
    return request.app.state.embedder


@router.post("/prepare", response_model=PrepareResponse)
async def prepare(body: PrepareRequest, request: Request):
    emb = _embedder(request)
    try:
        docs = await prepare_documents(body.documents, emb)
    except EmbeddingError as e:
        raise HTTPException(status_code=502, detail=f"embedding provider failed: {e.kind}") from None
    return PrepareResponse(embedding_version=emb.version, embedding_model=emb.model, live=emb.is_live, documents=docs)


@router.post("/embed", response_model=EmbedResponse)
async def embed(body: EmbedRequest, request: Request):
    emb = _embedder(request)
    if any(len(t) > 4000 for t in body.texts):
        raise HTTPException(status_code=422, detail="text too long")
    try:
        vectors = await emb.embed(body.texts)
    except EmbeddingError as e:
        raise HTTPException(status_code=502, detail=f"embedding provider failed: {e.kind}") from None
    return EmbedResponse(embedding_version=emb.version, live=emb.is_live, vectors=vectors)


@router.get("/config")
def config(request: Request):
    emb = _embedder(request)
    return {"embedding_version": emb.version, "embedding_model": emb.model, "live": emb.is_live, "problem": request.app.state.embedder_problem}
