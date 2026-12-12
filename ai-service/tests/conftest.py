from datetime import UTC, datetime, timedelta

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.analytics.repository import InMemoryRepository
from app.main import create_app

TOKEN = {"x-service-token": "dev-internal-token"}


def sample_repo() -> InMemoryRepository:
    now = datetime.now(UTC)
    rows = []
    statuses = ["COMPLETED", "COMPLETED", "CANCELLED", "NO_SHOW", "COMPLETED", "SCHEDULED"]
    for i, st in enumerate(statuses):
        start = now - timedelta(days=i + 1, hours=1)
        rows.append(
            {
                "id": f"a{i}",
                "department": "Cardiology" if i % 2 else "General Medicine",
                "doctor_id": "d1",
                "status": st,
                "start_time": start,
                "end_time": start + timedelta(minutes=30),
                "checked_in_at": start - timedelta(minutes=10) if st == "COMPLETED" else None,
                "seen_at": start + timedelta(minutes=5) if st == "COMPLETED" else None,
            }
        )
    labs = pd.DataFrame(
        [
            {"id": "l1", "test_code": "CBC", "priority": "ROUTINE", "status": "COMPLETED", "ordered_at": now - timedelta(hours=10), "completed_at": now - timedelta(hours=6)},
            {"id": "l2", "test_code": "BMP", "priority": "STAT", "status": "COMPLETED", "ordered_at": now - timedelta(hours=5), "completed_at": now - timedelta(hours=4)},
            {"id": "l3", "test_code": "CBC", "priority": "ROUTINE", "status": "ORDERED", "ordered_at": now - timedelta(hours=2), "completed_at": None},
        ]
    )
    pats = pd.DataFrame(
        [
            {"id": "p1", "date_of_birth": "1990-01-01", "gender": "FEMALE", "blood_group": "O+"},
            {"id": "p2", "date_of_birth": "1955-06-01", "gender": "MALE", "blood_group": "A+"},
            {"id": "p3", "date_of_birth": "2015-03-01", "gender": "FEMALE", "blood_group": None},
        ]
    )
    docs = pd.DataFrame([{"id": "d1", "workday_start_min": 540, "workday_end_min": 1020}])
    return InMemoryRepository(appts=pd.DataFrame(rows), labs=labs, pats=pats, docs=docs)


@pytest.fixture
def client():
    return TestClient(create_app(repo=sample_repo()))


@pytest.fixture
def empty_client():
    return TestClient(create_app(repo=InMemoryRepository()))
