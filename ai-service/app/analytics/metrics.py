"""Pure, testable operational metrics. No diagnoses or treatment recommendations are produced."""

from __future__ import annotations

from datetime import UTC, datetime

import numpy as np
import pandas as pd

WORKING_DAYS = {0, 1, 2, 3, 4, 5}  # Mon–Sat (Python weekday numbering)


def _pct(n: float, d: float) -> float:
    return round(float(n) / float(d) * 100, 1) if d else 0.0


def _r(x) -> float | None:
    return None if x is None or (isinstance(x, float) and np.isnan(x)) else round(float(x), 1)


def rates(appts: pd.DataFrame) -> dict:
    now = pd.Timestamp(datetime.now(UTC))
    past = appts[appts["start_time"] <= now] if len(appts) else appts
    total = len(past)
    c = past["status"].value_counts() if total else pd.Series(dtype=int)
    completed, cancelled, no_show = int(c.get("COMPLETED", 0)), int(c.get("CANCELLED", 0)), int(c.get("NO_SHOW", 0))
    return {
        "total_appointments": total,
        "completed": completed,
        "cancelled": cancelled,
        "no_show": no_show,
        "completion_rate": _pct(completed, total),
        "cancellation_rate": _pct(cancelled, total),
        "no_show_rate": _pct(no_show, total),
    }


def utilization(appts: pd.DataFrame, doctors: pd.DataFrame, days: int) -> tuple[float, int, int]:
    """Booked (non-cancelled) minutes over available doctor minutes for working days in the period."""
    if not len(doctors):
        return 0.0, 0, 0
    today = pd.Timestamp(datetime.now(UTC)).normalize()
    period = pd.date_range(end=today, periods=days, freq="D")
    working_days = sum(1 for d in period if d.weekday() in WORKING_DAYS)
    per_day = (doctors["workday_end_min"].astype(int) - doctors["workday_start_min"].astype(int)).clip(lower=0).sum()
    available = int(per_day * working_days)
    if not len(appts):
        return 0.0, 0, available
    active = appts[~appts["status"].isin(["CANCELLED"]) & (appts["start_time"] <= pd.Timestamp(datetime.now(UTC)))]
    booked = int(((active["end_time"] - active["start_time"]).dt.total_seconds() / 60).clip(lower=0).sum())
    return min(_pct(booked, available), 100.0), booked, available


def by_department(appts: pd.DataFrame) -> list[dict]:
    if not len(appts):
        return []
    g = appts.groupby("department")["status"]
    out = []
    for dept, s in g:
        total = len(s)
        out.append(
            {"department": dept, "total": total, "completed": int((s == "COMPLETED").sum()), "cancelled": int((s == "CANCELLED").sum()), "completion_rate": _pct((s == "COMPLETED").sum(), total)}
        )
    return sorted(out, key=lambda x: -x["total"])


def by_day(appts: pd.DataFrame) -> list[dict]:
    if not len(appts):
        return []
    d = appts.assign(day=appts["start_time"].dt.strftime("%Y-%m-%d")).groupby("day")["status"]
    return [{"day": day, "total": len(s), "completed": int((s == "COMPLETED").sum()), "cancelled": int((s == "CANCELLED").sum())} for day, s in d]


def wait_times(appts: pd.DataFrame) -> dict:
    if not len(appts):
        return {"sample_size": 0, "average_wait_minutes": None, "median_wait_minutes": None, "p90_wait_minutes": None, "by_department": []}
    df = appts.dropna(subset=["checked_in_at", "seen_at"]).copy()
    df["wait"] = (df["seen_at"] - df["checked_in_at"]).dt.total_seconds() / 60
    df = df[(df["wait"] >= 0) & (df["wait"] < 24 * 60)]  # discard malformed/negative or implausible values
    if not len(df):
        return {"sample_size": 0, "average_wait_minutes": None, "median_wait_minutes": None, "p90_wait_minutes": None, "by_department": []}
    dept = [{"department": k, "average_wait_minutes": _r(v.mean()), "sample_size": int(v.count())} for k, v in df.groupby("department")["wait"]]
    return {
        "sample_size": len(df),
        "average_wait_minutes": _r(df["wait"].mean()),
        "median_wait_minutes": _r(df["wait"].median()),
        "p90_wait_minutes": _r(df["wait"].quantile(0.9)),
        "by_department": dept,
    }


def lab_turnaround(labs: pd.DataFrame) -> dict:
    empty = {"completed_orders": 0, "average_turnaround_hours": None, "median_turnaround_hours": None, "by_test": [], "by_priority": []}
    if not len(labs):
        return empty
    df = labs[labs["status"] == "COMPLETED"].dropna(subset=["ordered_at", "completed_at"]).copy()
    df["tat"] = (df["completed_at"] - df["ordered_at"]).dt.total_seconds() / 3600
    df = df[df["tat"] >= 0]
    if not len(df):
        return empty
    return {
        "completed_orders": len(df),
        "average_turnaround_hours": _r(df["tat"].mean()),
        "median_turnaround_hours": _r(df["tat"].median()),
        "by_test": [{"test_code": k, "average_hours": _r(v.mean()), "count": int(v.count())} for k, v in df.groupby("test_code")["tat"]],
        "by_priority": [{"priority": k, "average_hours": _r(v.mean()), "count": int(v.count())} for k, v in df.groupby("priority")["tat"]],
    }


def population(patients: pd.DataFrame) -> dict:
    if not len(patients):
        return {"total_patients": 0, "age_bands": [], "gender": [], "blood_groups": []}
    df = patients.copy()
    dob = pd.to_datetime(df["date_of_birth"], errors="coerce")
    today = pd.Timestamp.now().normalize()
    age = ((today - dob).dt.days / 365.25).astype("float")
    bands = pd.cut(age, bins=[-1, 17, 34, 49, 64, 200], labels=["0-17", "18-34", "35-49", "50-64", "65+"])
    count = lambda s: [{"label": str(k), "count": int(v)} for k, v in s.items()]
    return {
        "total_patients": len(df),
        "age_bands": count(bands.value_counts().reindex(["0-17", "18-34", "35-49", "50-64", "65+"], fill_value=0)),
        "gender": count(df["gender"].fillna("UNKNOWN").value_counts()),
        "blood_groups": count(df["blood_group"].fillna("Unknown").value_counts()),
    }
