# MediCore Analytics & AI Service (FastAPI)

Separately deployable Python service that owns **operational analytics** and the **LLM provider boundary**.
It reads the PostgreSQL system of record with read-only queries and never writes business data.
It produces no diagnoses or treatment recommendations.

## Run
```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
cp .env.example .env            # DATABASE_URL, SERVICE_TOKEN, LLM_* (leave LLM_API_KEY empty for the mock)
uvicorn app.main:app --port 8000 --reload
pytest -q                       # 25 tests, deterministic (no live model calls)
```
Docs: http://localhost:8000/docs

## Endpoints (all except /health, /ready need `x-service-token`)
| Method | Path | Purpose |
|---|---|---|
| GET | /health, /ready | liveness / readiness (DB ping, active LLM provider) |
| GET | /analytics/overview?days=30 | rates, utilization, avg wait, lab TAT, backlog |
| GET | /analytics/appointments | utilization, completion / cancellation / no-show, by department & day |
| GET | /analytics/wait-times | avg / median / p90 check-in → seen (minutes) |
| GET | /analytics/lab-turnaround | avg / median order → completion (hours) by test & priority |
| GET | /analytics/population | synthetic age bands, gender, blood groups |
| POST | /analytics/process-data | validate, de-duplicate, normalise units, report on raw datasets |
| POST | /ai/generate | grounded answer from allow-listed context (provider or mock) |
| GET | /ai/metrics | request count, fallbacks, latency, token usage |

Sample input with deliberate defects: `sample_data/process_input_v1.json`
```bash
curl -s localhost:8000/analytics/process-data -H 'x-service-token: dev-internal-token' \
  -H 'content-type: application/json' -d @sample_data/process_input_v1.json
```
Benchmark: `tests/test_processing.py::test_process_benchmark_10k_rows` processes 10,000 rows (asserts < 15 s; typically well under 2 s locally).

## Design notes
- `DataRepository` protocol → `PostgresRepository` (read-only transaction, statement timeout) or `InMemoryRepository` (tests).
- `LLMProvider` protocol → `OpenAICompatibleProvider` (timeouts, bounded retries with backoff on 429/5xx, concurrency semaphore) or `MockProvider`. Any provider failure degrades to the mock (`fallback_used: true`).
- Prompts are versioned in `app/services/prompts.py` (`ops-assistant/v1.2`); the request must name a known version.
- Context keys are allow-listed; anything else the caller sends is dropped before prompting.
