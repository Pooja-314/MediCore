from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query

from app.analytics import metrics
from app.analytics.processing import process
from app.analytics.repository import DataRepository, since_days
from app.api.deps import get_repo, require_service_token
from app.schemas.analytics import (
    AppointmentAnalytics,
    LabTurnaroundAnalytics,
    Overview,
    PopulationAnalytics,
    ProcessRequest,
    ProcessResponse,
    WaitTimeAnalytics,
)

router = APIRouter(prefix="/analytics", tags=["analytics"], dependencies=[Depends(require_service_token)])
Days = Query(30, ge=1, le=365, description="Look-back window in days")


def _safe(fn):
    try:
        return fn()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=503, detail="Analytics data source unavailable") from e


@router.get("/overview", response_model=Overview)
def overview(days: int = Days, repo: DataRepository = Depends(get_repo)):
    def run():
        appts = repo.appointments(since_days(days))
        labs = repo.lab_orders(since_days(days))
        util, _, _ = metrics.utilization(appts, repo.doctors(), days)
        return Overview(
            generated_at=datetime.now(UTC),
            period_days=days,
            appointments=metrics.rates(appts),
            utilization_rate=util,
            average_wait_minutes=metrics.wait_times(appts)["average_wait_minutes"],
            average_lab_turnaround_hours=metrics.lab_turnaround(labs)["average_turnaround_hours"],
            open_lab_backlog=repo.open_lab_backlog(),
            total_patients=len(repo.patients()),
            data_source=repo.name,
        )

    return _safe(run)


@router.get("/appointments", response_model=AppointmentAnalytics)
def appointments(days: int = Days, repo: DataRepository = Depends(get_repo)):
    def run():
        appts = repo.appointments(since_days(days))
        util, booked, available = metrics.utilization(appts, repo.doctors(), days)
        return AppointmentAnalytics(
            period_days=days,
            **metrics.rates(appts),
            utilization_rate=util,
            booked_minutes=booked,
            available_minutes=available,
            by_department=metrics.by_department(appts),
            by_day=metrics.by_day(appts),
        )

    return _safe(run)


@router.get("/wait-times", response_model=WaitTimeAnalytics)
def wait_times(days: int = Days, repo: DataRepository = Depends(get_repo)):
    return _safe(lambda: WaitTimeAnalytics(period_days=days, **metrics.wait_times(repo.appointments(since_days(days)))))


@router.get("/lab-turnaround", response_model=LabTurnaroundAnalytics)
def lab_turnaround(days: int = Days, repo: DataRepository = Depends(get_repo)):
    return _safe(lambda: LabTurnaroundAnalytics(period_days=days, **metrics.lab_turnaround(repo.lab_orders(since_days(days))), open_backlog=repo.open_lab_backlog()))


@router.get("/population", response_model=PopulationAnalytics)
def population(repo: DataRepository = Depends(get_repo)):
    return _safe(lambda: PopulationAnalytics(**metrics.population(repo.patients())))


@router.post("/process-data", response_model=ProcessResponse)
def process_data(body: ProcessRequest):
    """Validate, normalise (units), de-duplicate and summarise uploaded synthetic datasets."""
    return process(body)
