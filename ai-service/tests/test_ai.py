from tests.conftest import TOKEN

BASE = {"prompt_version": "ops-assistant/v1.2", "role": "RECEPTIONIST", "question": "How many appointments today?"}


def test_generate_mock_grounded(client):
    ctx = {"get_operational_stats": {"todaysAppointments": 7, "pendingAppointments": 3}}
    r = client.post("/ai/generate", json={**BASE, "intent": "APPOINTMENTS_TODAY", "context": ctx}, headers=TOKEN)
    assert r.status_code == 200
    b = r.json()
    assert "7 appointments" in b["answer"] and b["provider"] == "mock"
    assert b["mode"] == "mock" and b["fallback_used"] is False
    assert b["evidence"] == ["get_operational_stats"]
    assert "Not medical advice" in b["disclaimer"]


def test_generate_filters_unapproved_context(client):
    ctx = {"get_operational_stats": {"totalPatients": 3}, "raw_patient_records": [{"name": "X"}]}
    b = client.post("/ai/generate", json={**BASE, "intent": "PATIENT_COUNT", "context": ctx}, headers=TOKEN).json()
    assert b["evidence"] == ["get_operational_stats"]


def test_generate_requires_token(client):
    assert client.post("/ai/generate", json={**BASE, "intent": "HELP"}).status_code == 401


def test_generate_validates_input(client):
    assert client.post("/ai/generate", json={**BASE, "intent": "DIAGNOSE_PATIENT"}, headers=TOKEN).status_code == 422
    assert client.post("/ai/generate", json={**BASE, "intent": "HELP", "prompt_version": "evil"}, headers=TOKEN).status_code == 422
    assert client.post("/ai/generate", json={**BASE, "intent": "HELP", "question": ""}, headers=TOKEN).status_code == 422


def test_provider_failure_falls_back_to_mock(client):
    class Failing:
        name = "failing"
        model = "x"
        is_live = True

        async def complete(self, *a, **k):
            raise TimeoutError("provider timeout")

    client.app.state.llm = Failing()
    ctx = {"get_lab_backlog": {"total": 4, "byStatus": {"ORDERED": 4}, "byPriority": {"STAT": 1}, "oldestOpenHours": 3}}
    b = client.post("/ai/generate", json={**BASE, "intent": "LAB_BACKLOG", "context": ctx}, headers=TOKEN).json()
    assert b["fallback_used"] is True and "4 open orders" in b["answer"]
    assert b["mode"] == "fallback" and b["provider"] == "mock" and b["fallback_reason"] == "timeout"


def test_metrics_endpoint(client):
    client.post("/ai/generate", json={**BASE, "intent": "HELP"}, headers=TOKEN)
    m = client.get("/ai/metrics", headers=TOKEN).json()
    assert m["requests"] >= 1 and "avg_latency_ms" in m
