"""Validation, normalisation and reporting for raw synthetic appointment and lab datasets."""

from __future__ import annotations

import math
import time

import pandas as pd

from app.analytics import metrics
from app.schemas.analytics import ProcessRequest, ProcessResponse, Rejection

# Canonical units and accepted conversions (factor multiplies the incoming value).
REFERENCE = {
    "glucose": {"unit": "mg/dL", "convert": {"mmol/L": 18.016}, "low": 70, "high": 99},
    "hemoglobin": {"unit": "g/dL", "convert": {"g/L": 0.1}, "low": 12, "high": 17.5},
    "creatinine": {"unit": "mg/dL", "convert": {"umol/L": 1 / 88.4, "µmol/L": 1 / 88.4}, "low": 0.6, "high": 1.3},
    "sodium": {"unit": "mmol/L", "convert": {"mEq/L": 1.0}, "low": 135, "high": 145},
    "potassium": {"unit": "mmol/L", "convert": {"mEq/L": 1.0}, "low": 3.5, "high": 5.1},
    "wbc": {"unit": "10^3/uL", "convert": {"10^9/L": 1.0}, "low": 4, "high": 11},
    "hba1c": {"unit": "%", "convert": {}, "low": None, "high": 5.7},
}
VALID_STATUSES = {"SCHEDULED", "CONFIRMED", "CHECKED_IN", "COMPLETED", "CANCELLED", "NO_SHOW"}


def _ts(v):
    if v in (None, ""):
        return None
    t = pd.to_datetime(v, utc=True, errors="coerce")
    return None if pd.isna(t) else t


def process(req: ProcessRequest) -> ProcessResponse:
    t0 = time.perf_counter()
    rejected: list[Rejection] = []

    # ---------------- appointments ----------------
    appts, seen = [], set()
    dup_a = 0
    for i, a in enumerate(req.appointments):
        if a.id and a.id in seen:
            dup_a += 1
            continue
        status = (a.status or "").upper().strip()
        start = _ts(a.scheduled_start)
        if status not in VALID_STATUSES:
            rejected.append(Rejection(dataset="appointments", index=i, reason=f"invalid status '{a.status}'"))
            continue
        if start is None:
            rejected.append(Rejection(dataset="appointments", index=i, reason="missing or malformed scheduled_start"))
            continue
        cin, seen_at = _ts(a.checked_in_at), _ts(a.seen_at)
        if cin is not None and seen_at is not None and seen_at < cin:
            rejected.append(Rejection(dataset="appointments", index=i, reason="seen_at is before checked_in_at"))
            continue
        if a.id:
            seen.add(a.id)
        appts.append(
            {
                "id": a.id,
                "department": (a.department or "Unknown").strip(),
                "status": status,
                "start_time": start,
                "end_time": start + pd.Timedelta(minutes=30),
                "checked_in_at": cin,
                "seen_at": seen_at,
            }
        )

    # ---------------- lab results ----------------
    labs, seen_l = [], set()
    dup_l = conversions = 0
    for i, r in enumerate(req.lab_results):
        if r.id and r.id in seen_l:
            dup_l += 1
            continue
        analyte = (r.analyte or "").strip().lower()
        ref = REFERENCE.get(analyte)
        if not analyte:
            rejected.append(Rejection(dataset="lab_results", index=i, reason="missing analyte"))
            continue
        try:
            value = float(r.value)  # type: ignore[arg-type]
            if math.isnan(value) or math.isinf(value):
                raise ValueError
        except (TypeError, ValueError):
            rejected.append(Rejection(dataset="lab_results", index=i, reason=f"non-numeric value '{r.value}'"))
            continue
        unit = (r.unit or "").strip()
        if ref:
            if unit == ref["unit"]:
                pass
            elif unit in ref["convert"]:
                value = round(value * ref["convert"][unit], 3)
                unit = ref["unit"]
                conversions += 1
            else:
                rejected.append(Rejection(dataset="lab_results", index=i, reason=f"unit '{unit}' not valid for {analyte} (expected {ref['unit']})"))
                continue
        if value < 0:
            rejected.append(Rejection(dataset="lab_results", index=i, reason="negative value"))
            continue
        ordered, completed = _ts(r.ordered_at), _ts(r.completed_at)
        if r.id:
            seen_l.add(r.id)
        out_of_range = bool(ref and ((ref["low"] is not None and value < ref["low"]) or (ref["high"] is not None and value > ref["high"])))
        labs.append(
            {
                "id": r.id,
                "test_code": (r.test_code or analyte).upper(),
                "priority": "ROUTINE",
                "status": "COMPLETED" if completed else "IN_PROGRESS",
                "ordered_at": ordered,
                "completed_at": completed,
                "analyte": analyte,
                "value": value,
                "unit": unit,
                "outside_reference": out_of_range,
            }
        )

    adf = pd.DataFrame(appts)
    ldf = pd.DataFrame(labs)
    report: dict = {}
    if len(adf):
        report["appointments"] = {**metrics.rates(adf), "wait_times": metrics.wait_times(adf), "by_department": metrics.by_department(adf)}
    if len(ldf):
        report["laboratory"] = {
            "turnaround": metrics.lab_turnaround(ldf),
            "results_outside_reference_range": int(ldf["outside_reference"].sum()),
            "by_analyte": [{"analyte": k, "count": len(g), "mean": round(float(g["value"].mean()), 2), "unit": g["unit"].iloc[0]} for k, g in ldf.groupby("analyte")],
            "note": "Reference-range counts are operational data-quality indicators, not clinical interpretations.",
        }

    return ProcessResponse(
        received={"appointments": len(req.appointments), "lab_results": len(req.lab_results)},
        accepted={"appointments": len(appts), "lab_results": len(labs)},
        duplicates_removed={"appointments": dup_a, "lab_results": dup_l},
        rejected=rejected,
        unit_conversions=conversions,
        report=report,
        processing_ms=round((time.perf_counter() - t0) * 1000, 2),
    )
