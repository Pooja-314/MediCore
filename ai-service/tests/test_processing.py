import time

from tests.conftest import TOKEN


def test_process_valid_and_malformed(client):
    body = {
        "appointments": [
            {"id": "1", "department": "ENT", "status": "completed", "scheduled_start": "2026-01-05T09:00:00Z", "checked_in_at": "2026-01-05T08:50:00Z", "seen_at": "2026-01-05T09:05:00Z"},
            {"id": "1", "department": "ENT", "status": "COMPLETED", "scheduled_start": "2026-01-05T09:00:00Z"},  # duplicate
            {"id": "2", "status": "BOGUS", "scheduled_start": "2026-01-05T10:00:00Z"},
            {"id": "3", "status": "SCHEDULED", "scheduled_start": "not-a-date"},
            {"id": "4", "status": "COMPLETED", "scheduled_start": "2026-01-05T11:00:00Z", "checked_in_at": "2026-01-05T11:30:00Z", "seen_at": "2026-01-05T11:00:00Z"},
        ],
        "lab_results": [
            {"id": "r1", "analyte": "Glucose", "value": "5.5", "unit": "mmol/L", "ordered_at": "2026-01-05T08:00:00Z", "completed_at": "2026-01-05T10:00:00Z"},
            {"id": "r2", "analyte": "Glucose", "value": "abc", "unit": "mg/dL"},
            {"id": "r3", "analyte": "Hemoglobin", "value": 13.2, "unit": "mg/dL"},
            {"id": "r4", "analyte": "", "value": 1},
            {"id": "r5", "analyte": "Sodium", "value": 140, "unit": "mmol/L"},
        ],
    }
    r = client.post("/analytics/process-data", json=body, headers=TOKEN)
    assert r.status_code == 200
    b = r.json()
    assert b["accepted"] == {"appointments": 1, "lab_results": 2}
    assert b["duplicates_removed"]["appointments"] == 1
    assert b["unit_conversions"] == 1
    reasons = " ".join(x["reason"] for x in b["rejected"])
    assert "invalid status" in reasons and "malformed" in reasons and "non-numeric" in reasons and "not valid for hemoglobin" in reasons
    glucose = next(a for a in b["report"]["laboratory"]["by_analyte"] if a["analyte"] == "glucose")
    assert glucose["unit"] == "mg/dL" and abs(glucose["mean"] - 99.09) < 0.1


def test_process_empty(client):
    b = client.post("/analytics/process-data", json={}, headers=TOKEN).json()
    assert b["accepted"] == {"appointments": 0, "lab_results": 0} and b["report"] == {}


def test_process_invalid_payload(client):
    assert client.post("/analytics/process-data", json={"appointments": "nope"}, headers=TOKEN).status_code == 422


def test_process_benchmark_10k_rows(client):
    rows = [
        {"id": str(i), "department": "Dept" + str(i % 5), "status": "COMPLETED", "scheduled_start": "2026-01-05T09:00:00Z", "checked_in_at": "2026-01-05T08:50:00Z", "seen_at": "2026-01-05T09:05:00Z"}
        for i in range(10_000)
    ]
    t0 = time.perf_counter()
    b = client.post("/analytics/process-data", json={"appointments": rows}, headers=TOKEN).json()
    elapsed = time.perf_counter() - t0
    assert b["accepted"]["appointments"] == 10_000
    assert elapsed < 15, f"processing 10k rows took {elapsed:.1f}s"
