# Git workflow & clinical change review (Assessment 10)

> These are the procedures to configure on GitHub. Branch protection and reviewers must be enabled by the repository owner; they are **not** active until then.

- **Branches:** `main` is protected. Work on `feat/*`, `fix/*`, `chore/*` and merge through pull requests (squash merge).
- **Branch protection (Settings → Branches → `main`):**
  - Require a pull request with at least 1 approval. Require 2 approvals for paths in `CODEOWNERS`.
  - Require the `CI` checks (`backend`, `ai-service`, `frontend`, `docker`) to pass.
  - Dismiss stale approvals, block force pushes and deletions, and require linear history.
- **Explicit review triggers:** `.github/CODEOWNERS` routes access control (`permissions.ts`, `access.ts`, `middleware/`), clinical schema and migrations (`prisma/`) and AI artifacts (`modules/ai`, `ai-service/app/services`) to dedicated reviewers. The PR template has a sensitive-change checklist.
- **Migration review:**
  - Every migration is SQL in `prisma/migrations/` and is reviewed for destructive operations, table locks (for example adding constraints on large tables), backfills and a rollback plan.
  - CI applies all migrations to an empty database.
- **AI artifacts as reviewed code:** prompt versions, tool schemas, intents, guardrail patterns and evaluation tests live in the repo. A change requires a version bump and updated evaluation tests, and CI runs them with the mock provider (no live model calls).
- **Issues:** use the bug template, which asks for a request ID and severity, and labels such as `security`, `data-integrity`, `ai`, `migration`.
- **Commits:** conventional style (`feat(appointments): …`) and small, reviewable commits.
