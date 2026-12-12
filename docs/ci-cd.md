# CI/CD

## `ci.yml` (push to `main`, pull requests, manual)
| Job | Steps |
|---|---|
| **backend** | `npm ci` (cached) → `prisma generate` → `prisma validate` → ESLint (0 warnings) → `tsc --noEmit` → Vitest/Supertest suite on a disposable PostgreSQL service → `prisma migrate deploy` on an empty DB → `npm run build` → boot check of the production-only dependency set → `npm audit` (informational) |
| **ai-service** | pip install (cached) → `ruff check` → `ruff format --check` → `pytest` (mock provider, fake HTTP transports) |
| **frontend** | `npm ci` (cached) + `.next/cache` cache → `next lint` → `tsc --noEmit` → Vitest → `next build` (standalone) → asserts `server.js` exists and that no server secret names appear in the client bundle |
| **docker** | Generates an ephemeral `.env` with random masked secrets and a *local* DB → `docker compose config` (both profiles) → `docker compose build` → `up --wait` (health checks) → curl `/health`, `/ready`, `/login` and API login → asserts containers run as non-root → logs on failure → `down -v` |

CI uses **no repository secrets** and never references Neon. Generated values are masked with `::add-mask::`.

TypeScript formatting is enforced by ESLint rules. A separate Prettier check was not added, because it would mean reformatting the whole codebase in one unrelated diff. Python formatting is enforced with `ruff format --check`.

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
