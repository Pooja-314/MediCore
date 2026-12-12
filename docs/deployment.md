# Deployment guide (Assessment 14) — procedure, not yet executed

## Production checklist
- [ ] Images built by CI (`docker` job green) or released with `release-images.yml` (manual)
- [ ] `NODE_ENV=production`, `ENVIRONMENT=production` (ai-service)
- [ ] `JWT_SECRET` ≥32 random chars and `AI_SERVICE_TOKEN` ≥24 random chars in a secret manager (the services refuse placeholders)
- [ ] `DATABASE_URL` → Neon pooled endpoint with `sslmode=require`; `prisma migrate deploy` run deliberately against the **direct** endpoint after creating a Neon branch/backup
- [ ] `SEED_ON_START=false` (the seed refuses Neon anyway)
- [ ] `AI_DATABASE_URL` → read-only role for the ai-service
- [ ] `CORS_ORIGINS` = exact production frontend origin(s), no `*`; `TRUST_PROXY` = number of proxy hops
- [ ] `NEXT_PUBLIC_API_URL` = public HTTPS API URL (build arg)
- [ ] `LLM_PROVIDER`/`LLM_API_KEY`/`LLM_MODEL` injected into the ai-service only; `python -m scripts.llm_smoke` or Settings → Run live LLM check passes
- [ ] TLS terminated at the proxy; backend and frontend reachable only through it; ai-service, Redis and Postgres not publicly reachable
- [ ] Health checks wired to the platform (`/ready` backend, `/health` ai-service, `/login` frontend)
- [ ] Backups and restore test scheduled; alerting on 5xx, AI fallbacks (`/ai/metrics`) and DENIED audit spikes


## Target (example)
A single VM or a container platform (Render, Railway, Fly.io, ECS) with managed PostgreSQL 16 (with the `btree_gist` extension available) and managed Redis.

1. **Secrets:** store `JWT_SECRET` (≥32 random bytes), `POSTGRES_PASSWORD`/`DATABASE_URL`, `AI_SERVICE_TOKEN` and `LLM_API_KEY` in the platform's secret manager, never in the repo. Rotate `JWT_SECRET` to invalidate all sessions.
2. **Build:** `docker compose build`, or push the images built by CI to a registry. Set the `NEXT_PUBLIC_API_URL` build argument to the public API URL.
3. **Migrate:** run `docker compose --profile migrate run --rm migrate` (`prisma migrate deploy`) deliberately, with `SEED_ON_START=false`. The seed refuses managed-cloud hosts such as Neon unconditionally, and refuses production unless `ALLOW_SEED=true` on a disposable database.
4. **HTTPS:**
   - Terminate TLS at a reverse proxy (Caddy, nginx or the platform's load balancer) for `app.example.com` (frontend) and `api.example.com` (backend).
   - Set `CORS_ORIGINS=https://app.example.com`.
   - The backend uses `trust proxy`.
   - Example Caddyfile:
     ```
     app.example.com { reverse_proxy frontend:3000 }
     api.example.com { reverse_proxy backend:4000 }
     ```
5. **Least privilege:**
   - The DB is reachable only from the private network.
   - Give the ai-service a read-only role:
     ```sql
     CREATE ROLE medicore_ro LOGIN PASSWORD '…';
     GRANT CONNECT ON DATABASE medicore TO medicore_ro;
     GRANT USAGE ON SCHEMA public TO medicore_ro;
     GRANT SELECT ON ALL TABLES IN SCHEMA public TO medicore_ro;
     ```
   - The ai-service has no public ingress.
6. **Backups:**
   - Daily `pg_dump -Fc` (or managed PITR), retained 30 days, stored encrypted off-host.
   - **Restore validation** every month: `pg_restore` into a scratch DB, run `npm run db:migrate:fallback` (it should be a no-op), and check row counts and a sample `GET /ready`.
7. **Audit retention:**
   - The `AuditLog` table is append-only.
   - Archive rows older than N months to cold storage with a privileged maintenance role. The trigger must be disabled under change control, and the archival itself must be logged.
8. **Monitoring:**
   - Health checks: `/health` and `/ready` on the backend and the ai-service.
   - Alerts: 5xx rate, p95 latency, failed notifications (`GET /notifications` meta counts), AI fallbacks (`/ai/metrics.fallbacks`), and spikes in DENIED audit events.
   - Ship JSON logs to a log store.
9. **Incident contacts:** keep an on-call rota and escalation list (Engineering on-call, Security lead, Clinical operations lead, DPO/privacy contact) in `incident-runbook.md`.
10. **AI controls in production:**
    - `AI_ENABLED` is the kill switch.
    - The provider and model are set by env.
    - Rate limits stay on.
    - Keep `LLM_PROVIDER=mock` in staging unless a sandbox key is approved.
