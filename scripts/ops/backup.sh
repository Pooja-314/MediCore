#!/usr/bin/env bash
# Logical backup of a MediCore database (read-only on the source: pg_dump never modifies data).
#   SOURCE_DATABASE_URL=postgresql://... ./scripts/ops/backup.sh [output-dir]
# Produces <dir>/medicore-<UTC timestamp>.dump (custom format) + .sha256 + row-count manifest (.counts.tsv).
# Requires pg_dump >= the server's major version. The URL is never echoed (it contains credentials).
set -euo pipefail
: "${SOURCE_DATABASE_URL:?set SOURCE_DATABASE_URL (never commit it)}"
OUT_DIR="${1:-backups}"
mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$OUT_DIR/medicore-$STAMP.dump"
HOST="$(printf '%s' "$SOURCE_DATABASE_URL" | sed -E 's#^[a-z]+://([^@]*@)?([^/:?]+).*#\2#')"
echo "Backing up host=$HOST → $FILE"
pg_dump --format=custom --no-owner --no-privileges --compress=6 --dbname="$SOURCE_DATABASE_URL" --file="$FILE"
sha256sum "$FILE" > "$FILE.sha256"
psql "$SOURCE_DATABASE_URL" -At -F $'\t' -f "$(dirname "$0")/row-counts.sql" > "$FILE.counts.tsv"
chmod 600 "$FILE" "$FILE.sha256" "$FILE.counts.tsv"
echo "OK: $(du -h "$FILE" | cut -f1), $(wc -l < "$FILE.counts.tsv") tables counted"
