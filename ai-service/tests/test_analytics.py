from tests.conftest import TOKEN


def test_requires_service_token(client):
    assert client.get("/analytics/overview").status_code == 401
    assert client.get("/analytics/overview", headers={"x-service-token": "wrong"}).status_code == 401


def test_overview(client):
    r = client.get("/analytics/overview?days=30", headers=TOKEN)
    assert r.status_code == 200
    b = r.json()
    assert b["appointments"]["total_appointments"] == 6
    assert b["appointments"]["completion_rate"] == 50.0
    assert b["open_lab_backlog"] == 1
    assert b["total_patients"] == 3


def test_appointment_rates_and_utilization(client):
    b = client.get("/analytics/appointments?days=30", headers=TOKEN).json()
    assert b["completed"] == 3 and b["cancelled"] == 1 and b["no_show"] == 1
    assert round(b["cancellation_rate"], 1) == 16.7
    assert 0 < b["utilization_rate"] <= 100
    assert {d["department"] for d in b["by_department"]} == {"Cardiology", "General Medicine"}


def test_wait_times(client):
    b = client.get("/analytics/wait-times", headers=TOKEN).json()
    assert b["sample_size"] == 3
    assert b["average_wait_minutes"] == 15.0


def test_lab_turnaround(client):
    b = client.get("/analytics/lab-turnaround", headers=TOKEN).json()
    assert b["completed_orders"] == 2
    assert b["average_turnaround_hours"] == 2.5
    assert b["open_backlog"] == 1


def test_population(client):
    b = client.get("/analytics/population", headers=TOKEN).json()
    assert b["total_patients"] == 3
    labels = {x["label"]: x["count"] for x in b["age_bands"]}
    assert labels["0-17"] == 1 and labels["65+"] == 1


def test_invalid_days_rejected(client):
    assert client.get("/analytics/overview?days=0", headers=TOKEN).status_code == 422
    assert client.get("/analytics/overview?days=abc", headers=TOKEN).status_code == 422


def test_empty_dataset_returns_zeroes(empty_client):
    for path in ["overview", "appointments", "wait-times", "lab-turnaround", "population"]:
        r = empty_client.get(f"/analytics/{path}", headers=TOKEN)
        assert r.status_code == 200, path
    b = empty_client.get("/analytics/overview", headers=TOKEN).json()
    assert b["appointments"]["total_appointments"] == 0
    assert b["average_wait_minutes"] is None


def test_datasource_failure_is_safe_503(client):
    class Broken:
        name = "broken"

        def appointments(self, since):
            raise RuntimeError("connection refused: password=secret")

    client.app.state.repo = Broken()
    r = client.get("/analytics/appointments", headers=TOKEN)
    assert r.status_code == 503
    assert "secret" not in r.text
