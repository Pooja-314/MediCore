# Backup & restore

Two layers of protection. Neither one touches production data while it runs.

| Layer | Tool | RPO / RTO target | Notes |
|---|---|---|---|
| Primary | **Neon point-in-time restore (PITR)**. Neon keeps history for the project's retention window. | RPO ≈ seconds; RTO ≈ minutes | Restore into a **new branch**, verify it, then repoint `DATABASE_URL`. Never restore over the primary branch. |
| Secondary | **Logical dumps** with `scripts/ops/backup.sh` (`pg_dump -Fc`, plus a SHA-256 checksum and an exact row-count manifest) | RPO = backup frequency (daily suggested); RTO ≈ minutes for the current data size | Read-only against the source. Store dumps encrypted, outside the repository. `backups/` is git-ignored. |

## Logical backup

```bash
# pg_dump must be >= the server major version (Neon: check with SELECT version())
SOURCE_DATABASE_URL='<set in your shell, never commit>' ./scripts/ops/backup.sh backups/
```

This writes three files:
- `backups/medicore-<UTC>.dump`: the custom-format dump.
- `.dump.sha256`: the integrity checksum.
- `.dump.counts.tsv`: the exact row count of every table.

The output folder is `chmod 700` and the files are `chmod 600`. The script never prints the connection string.

## Restore drill (verification)

```bash
./scripts/ops/restore-verify.sh backups/medicore-<UTC>.dump            # → local DB medicore_restore_check
```

Safety guards (the script refuses to continue otherwise):
- The target host must be local: `localhost`, `127.0.0.1` or the compose `postgres` service.
- The scratch database name must contain `restore` or `scratch`.

The drill does the following:
1. Verifies the checksum.
2. Re-creates the scratch database and the `vector` and `btree_gist` extensions.
3. Runs `pg_restore`.
4. Compares the exact row counts of every table against the manifest. Any difference fails the script.

### Evidence: drill executed 2026-12-12 (local, synthetic data)

```
Backing up host=localhost → /tmp/mc-backups/medicore-20261212T143648Z.dump
OK: 240K, 27 tables counted
/tmp/mc-backups/medicore-20261212T143648Z.dump: OK
VERIFIED: 27 tables, 2546 rows match the backup manifest (restore took 0s)
REFUSED: scratch database name must contain 'restore' or 'scratch'        # guard test: target "medicore"
REFUSED: restore target host 'ep-x.neon.tech' is not local                 # guard test: remote target
```

The dump includes the `KnowledgeChunk.embedding` pgvector column, the HNSW index and the append-only audit trigger. All of them were restored and counted.

## Production recovery procedure (Neon)

1. **Declare** the incident. Note the last known good time T (from the audit log or application logs).
2. In the Neon console, create a branch from the primary **at time T**. This is non-destructive: the primary branch is untouched.
3. Point a staging backend at the branch's connection string. Check `/ready`, a few known records and the latest `AuditLog` entries.
4. Repoint the production backend's `DATABASE_URL` (on Render) to the verified branch, or promote the branch. The owner performs this step; it is not automated.
5. Afterwards, take a fresh logical backup of the new primary and record the incident in `docs/incidents/`.

## Not yet done (manual / owner)

- Scheduling daily logical backups. Suggested: a GitHub Actions cron job with `SOURCE_DATABASE_URL` stored as a secret, uploading to encrypted storage. This needs an owner decision on the storage location.
- Running the drill against a **Neon branch** (not the primary). This needs Neon credentials, which are intentionally unavailable to the assistant.
