# CI/CD

## `ci.yml` (push to `main`, pull requests, manual)
| Job | Steps |
|---|---|
| **backend** | `npm ci` (cached) → `prisma generate` → `prisma validate` → ESLint (0 warnings) → `tsc --noEmit` → Vitest/Supertest suite on a disposable PostgreSQL service → `prisma migrate deploy` on an empty DB → `npm run build` → boot check of the production-only dependency set → `npm audit` (blocks on critical; JSON report artifact). The suite includes the golden-set eval (fallback path) and incident drills |
| **ai-service** | pip install (cached) → `ruff check` → `ruff format --check` → `pytest` (mock provider, fake HTTP transports, JUnit artifact) → `pip-audit` (blocks) |
| **ai-eval** | Postgres + pgvector service; starts the real ai-service with mock LLM and embeddings → runs `tests/evals.test.ts` with `EVAL_AI_SERVICE_URL` → fails below thresholds or on any restricted-document leak; report in the job summary + artifact |
| **e2e** | Postgres + pgvector service → backend deps + Playwright Chromium → `npm run e2e:build` → 13 Playwright journeys (backend and Next.js started by Playwright, DB reset and seeded) → HTML/JUnit report artifact |
| **frontend** | `npm ci` (cached) + `.next/cache` cache → `next lint` → `tsc --noEmit` → Vitest → `next build` (standalone) → asserts `server.js` exists and that no server secret names appear in the client bundle |
| **docker** | Generates an ephemeral `.env` with random masked secrets and a *local* DB → `docker compose config` (both profiles) → `docker compose build` → **Trivy** (fixable CRITICAL blocks) → postgres `up --wait` → one-shot `run --rm migrate` → `up --wait` (health checks) → curl `/health`, `/ready`, `/login` and API login → asserts containers run as non-root → logs on failure → `down -v` |

CI uses **no repository secrets** and never references Neon. Generated values are masked with `::add-mask::`.

TypeScript formatting is enforced by ESLint rules. A separate Prettier check was not added, because it would mean reformatting the whole codebase in one unrelated diff. Python formatting is enforced with `ruff format --check`.

## `codeql.yml` and `dependabot.yml`
CodeQL runs security-and-quality queries for JavaScript/TypeScript and Python on pushes, pull requests and a weekly schedule. Dependabot opens weekly update PRs for npm (backend and frontend), pip, the three Dockerfiles and GitHub Actions.

## First GitHub run (run 48967450868) and fix
- backend, ai-service and frontend passed. The red annotation on backend came from the informational `npm audit` step.
- **docker failed** for two reasons:
  1. Redis under `cap_drop: ALL` could not `chown`/`setuid` in its entrypoint. Fixed by running it as `user: "999:999"`.
  2. `up --wait` waited on the one-shot `migrate` container. Fixed by moving it to a `migrate` profile and running it explicitly.
- The fix is on `feat/assessment-improvements`. **A green re-run has not been observed yet.**

## `release-images.yml` (manual only)
- Builds the `backend`, `backend-migrate`, `ai-service` and `frontend` images and pushes them to `ghcr.io/<owner>/medicore-*:<sha>`.
- Runs only via **Actions → Release images → Run workflow**, inside the `production` environment.
- **It does not deploy anything.**

Before first use:
1. Create the `production` environment with required reviewers (Settings → Environments).
2. Set the repository variable `NEXT_PUBLIC_API_URL` to your public API URL (Settings → Variables). It is public, not a secret.

## Recommended repository settings (need owner approval)
Protect `main`:
- Require pull requests.
- Require the CI checks `backend`, `ai-service`, `frontend` and `docker`.
- Block force-pushes.

See `change-review.md`.
