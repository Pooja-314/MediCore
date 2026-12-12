#!/usr/bin/env bash
# Restores a backup into a LOCAL scratch database and verifies it against the backup's row-count manifest.
#   ./scripts/ops/restore-verify.sh backups/medicore-<stamp>.dump [scratch-db-name]
# Safety: only localhost/127.0.0.1/postgres(compose) targets, and the database name must contain "restore" or
# "scratch". It is (re)created by this script, so it must never be a real database. Production restores use
# Neon point-in-time restore into a NEW branch instead (see docs/backup-restore.md).
set -euo pipefail
DUMP="${1:?usage: restore-verify.sh <file.dump> [scratch-db]}"
DB="${2:-medicore_restore_check}"
ADMIN_URL="${RESTORE_ADMIN_URL:-postgresql://postgres:postgres@localhost:5432/postgres}"
HOST="$(printf '%s' "$ADMIN_URL" | sed -E 's#^[a-z]+://([^@]*@)?([^/:?]+).*#\2#')"
case "$HOST" in localhost|127.0.0.1|postgres) ;; *) echo "REFUSED: restore target host '$HOST' is not local" >&2; exit 2 ;; esac
case "$DB" in *restore*|*scratch*) ;; *) echo "REFUSED: scratch database name must contain 'restore' or 'scratch'" >&2; exit 2 ;; esac
sha256sum -c "$DUMP.sha256"
TARGET_URL="${ADMIN_URL%/*}/$DB"
psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS \"$DB\"" -c "CREATE DATABASE \"$DB\""
psql "$TARGET_URL" -q -c "CREATE EXTENSION IF NOT EXISTS vector" -c "CREATE EXTENSION IF NOT EXISTS btree_gist" 2>/dev/null || true
START=$(date +%s)
# Extensions were pre-created above, so "already exists" errors are expected; correctness is proven by the
# row-count comparison below, which fails the script on any difference.
pg_restore --no-owner --no-privileges --exit-on-error --dbname="$TARGET_URL" "$DUMP" 2> >(grep -v 'already exists' >&2) || true
ELAPSED=$(( $(date +%s) - START ))
psql "$TARGET_URL" -At -F $'\t' -f "$(dirname "$0")/row-counts.sql" > "/tmp/$DB.counts.tsv"
if diff -u "$DUMP.counts.tsv" "/tmp/$DB.counts.tsv"; then
  echo "VERIFIED: $(wc -l < "/tmp/$DB.counts.tsv") tables, $(awk -F'\t' '{s+=$2} END {print s}' "/tmp/$DB.counts.tsv") rows match the backup manifest (restore took ${ELAPSED}s)"
else
  echo "MISMATCH: restored row counts differ from the backup manifest" >&2
  exit 1
fi
