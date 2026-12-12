from datetime import datetime

from pydantic import BaseModel, Field


class RateBlock(BaseModel):
    total_appointments: int
    completed: int
    cancelled: int
    no_show: int
    completion_rate: float = Field(description="Completed / total, percent")
    cancellation_rate: float
    no_show_rate: float


class AppointmentAnalytics(RateBlock):
    period_days: int
    utilization_rate: float = Field(description="Booked minutes / available doctor minutes, percent")
    booked_minutes: int
    available_minutes: int
    by_department: list[dict]
    by_day: list[dict]


class WaitTimeAnalytics(BaseModel):
    period_days: int
    sample_size: int
    average_wait_minutes: float | None
    median_wait_minutes: float | None
    p90_wait_minutes: float | None
    by_department: list[dict]


class LabTurnaroundAnalytics(BaseModel):
    period_days: int
    completed_orders: int
    average_turnaround_hours: float | None
    median_turnaround_hours: float | None
    by_test: list[dict]
    by_priority: list[dict]
    open_backlog: int


class PopulationAnalytics(BaseModel):
    total_patients: int
    age_bands: list[dict]
    gender: list[dict]
    blood_groups: list[dict]
    note: str = "Synthetic population statistics. No clinical inference is made."


class Overview(BaseModel):
    generated_at: datetime
    period_days: int
    appointments: RateBlock
    utilization_rate: float
    average_wait_minutes: float | None
    average_lab_turnaround_hours: float | None
    open_lab_backlog: int
    total_patients: int
    data_source: str


# ---------------- process-data ----------------
class RawAppointment(BaseModel):
    id: str | None = None
    department: str | None = None
    status: str | None = None
    scheduled_start: str | None = None
    checked_in_at: str | None = None
    seen_at: str | None = None


class RawLabResult(BaseModel):
    id: str | None = None
    test_code: str | None = None
    analyte: str | None = None
    value: str | float | int | None = None
    unit: str | None = None
    ordered_at: str | None = None
    completed_at: str | None = None


class ProcessRequest(BaseModel):
    appointments: list[RawAppointment] = Field(default_factory=list, max_length=50_000)
    lab_results: list[RawLabResult] = Field(default_factory=list, max_length=50_000)


class Rejection(BaseModel):
    dataset: str
    index: int
    reason: str


class ProcessResponse(BaseModel):
    received: dict
    accepted: dict
    duplicates_removed: dict
    rejected: list[Rejection]
    unit_conversions: int
    report: dict
    processing_ms: float
