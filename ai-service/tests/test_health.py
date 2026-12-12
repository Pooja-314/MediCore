from fastapi.testclient import TestClient

from app.main import create_app


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_ready_with_repo(client):
    r = client.get("/ready")
    assert r.status_code == 200
    assert r.json()["database"] == "up"
    assert r.json()["llm_provider"] == "mock"


def test_ready_without_datasource_is_503():
    app = create_app(repo=None)
    app.state.repo = None
    r = TestClient(app).get("/ready")
    assert r.status_code == 503 and r.json()["status"] == "degraded"
