import hmac

from fastapi import Depends, Header, HTTPException, Request

from app.analytics.repository import DataRepository
from app.config import Settings, get_settings


def get_repo(request: Request) -> DataRepository:
    repo = getattr(request.app.state, "repo", None)
    if repo is None:
        raise HTTPException(status_code=503, detail="Data source not configured")
    return repo


def require_service_token(x_service_token: str | None = Header(default=None), settings: Settings = Depends(get_settings)) -> None:
    """Internal service-to-service authentication. The backend enforces end-user RBAC before calling this service."""
    if not x_service_token or not hmac.compare_digest(x_service_token, settings.service_token):
        raise HTTPException(status_code=401, detail="Invalid service token")
