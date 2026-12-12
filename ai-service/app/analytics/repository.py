"""Data access for analytics. PostgreSQL (read-only queries) in production; in-memory frames for tests."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Protocol

import pandas as pd

APPT_COLS = ["id", "department", "doctor_id", "status", "start_time", "end_time", "checked_in_at", "seen_at"]
LAB_COLS = ["id", "test_code", "priority", "status", "ordered_at", "completed_at"]
PATIENT_COLS = ["id", "date_of_birth", "gender", "blood_group"]
DOCTOR_COLS = ["id", "workday_start_min", "workday_end_min"]


class DataRepository(Protocol):
    def appointments(self, since: datetime) -> pd.DataFrame: ...
    def lab_orders(self, since: datetime) -> pd.DataFrame: ...
    def open_lab_backlog(self) -> int: ...
    def patients(self) -> pd.DataFrame: ...
    def doctors(self) -> pd.DataFrame: ...
    def ping(self) -> bool: ...

    name: str


def _ts(df: pd.DataFrame, cols: list[str]) -> pd.DataFrame:
    for c in cols:
        if c in df:
            df[c] = pd.to_datetime(df[c], utc=True, errors="coerce")
    return df


@dataclass
class InMemoryRepository:
    appts: pd.DataFrame = field(default_factory=lambda: pd.DataFrame(columns=APPT_COLS))
    labs: pd.DataFrame = field(default_factory=lambda: pd.DataFrame(columns=LAB_COLS))
    pats: pd.DataFrame = field(default_factory=lambda: pd.DataFrame(columns=PATIENT_COLS))
    docs: pd.DataFrame = field(default_factory=lambda: pd.DataFrame(columns=DOCTOR_COLS))
    name: str = "in-memory"

    def appointments(self, since):
        df = _ts(self.appts.copy(), ["start_time", "end_time", "checked_in_at", "seen_at"])
        return df[df["start_time"] >= since] if len(df) else df

    def lab_orders(self, since):
        df = _ts(self.labs.copy(), ["ordered_at", "completed_at"])
        return df[df["ordered_at"] >= since] if len(df) else df

    def open_lab_backlog(self):
        if not len(self.labs):
            return 0
        return int(self.labs["status"].isin(["ORDERED", "SAMPLE_COLLECTED", "IN_PROGRESS"]).sum())

    def patients(self):
        return self.pats.copy()

    def doctors(self):
        return self.docs.copy()

    def ping(self):
        return True


class PostgresRepository:
    name = "postgresql"

    def __init__(self, dsn: str):
        self.dsn = dsn

    def _query(self, sql: str, params: tuple = (), cols: list[str] | None = None) -> pd.DataFrame:
        import psycopg

        with psycopg.connect(self.dsn, connect_timeout=5) as conn, conn.cursor() as cur:
            conn.execute("SET default_transaction_read_only = on")
            conn.execute("SET statement_timeout = '10s'")
            cur.execute(sql, params)
            rows = cur.fetchall()
            names = cols or [d.name for d in cur.description]
        return pd.DataFrame(rows, columns=names)

    def appointments(self, since):
        df = self._query(
            'SELECT a.id, d.name, a."doctorId", a.status::text, a."startTime", a."endTime", a."checkedInAt", a."seenAt" '
            'FROM "Appointment" a JOIN "Department" d ON d.id = a."departmentId" WHERE a."startTime" >= %s',
            (since,),
            APPT_COLS,
        )
        return _ts(df, ["start_time", "end_time", "checked_in_at", "seen_at"])

    def lab_orders(self, since):
        df = self._query(
            'SELECT id, "testCode", priority::text, status::text, "orderedAt", "completedAt" FROM "LabOrder" WHERE "orderedAt" >= %s',
            (since,),
            LAB_COLS,
        )
        return _ts(df, ["ordered_at", "completed_at"])

    def open_lab_backlog(self):
        df = self._query("""SELECT count(*) FROM "LabOrder" WHERE status IN ('ORDERED','SAMPLE_COLLECTED','IN_PROGRESS')""")
        return int(df.iloc[0, 0])

    def patients(self):
        return self._query('SELECT id, "dateOfBirth", gender::text, "bloodGroup" FROM "Patient" WHERE "isDeleted" = false', cols=PATIENT_COLS)

    def doctors(self):
        return self._query('SELECT id, "workdayStartMin", "workdayEndMin" FROM "Doctor"', cols=DOCTOR_COLS)

    def ping(self):
        try:
            self._query("SELECT 1")
            return True
        except Exception:
            return False


def since_days(days: int) -> datetime:
    return datetime.now(UTC) - timedelta(days=days)
