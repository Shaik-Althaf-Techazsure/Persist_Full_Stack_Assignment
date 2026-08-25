#!/usr/bin/env bash
#
# Backs up the database and the uploaded files.
#
#   ./deploy/backup.sh /var/backups/sfs
#
# Suggested crontab entry (daily at 03:15):
#   15 3 * * * /srv/secure-file-storage/deploy/backup.sh /var/backups/sfs >> /var/log/sfs-backup.log 2>&1
#
# A backup you have never restored is a hypothesis, not a backup. Test the
# restore path at least once — the commands are at the bottom of this file.

set -euo pipefail

DEST="${1:-/var/backups/sfs}"
STAMP="$(date +%Y-%m-%d_%H%M%S)"
KEEP_DAYS="${KEEP_DAYS:-14}"

# Addressed through compose rather than by container name, so this keeps
# working regardless of the project name or how many replicas are running.
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
PROJECT="${COMPOSE_PROJECT_NAME:-$(basename "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)")}"
DB_USER="${POSTGRES_USER:-sfs}"
DB_NAME="${POSTGRES_DB:-sfs}"
UPLOADS_VOLUME="${UPLOADS_VOLUME:-${PROJECT}_sfs-uploads}"

cd "$(dirname "${BASH_SOURCE[0]}")/.."

mkdir -p "$DEST"

echo "[$(date -Is)] Backing up database -> $DEST/db_$STAMP.sql.gz"
# --clean --if-exists makes the dump replayable onto a populated database.
docker compose -f "$COMPOSE_FILE" exec -T postgres \
  pg_dump -U "$DB_USER" -d "$DB_NAME" --clean --if-exists \
  | gzip -9 > "$DEST/db_$STAMP.sql.gz"

echo "[$(date -Is)] Backing up uploads -> $DEST/uploads_$STAMP.tar.gz"
# Read the volume through a throwaway container so this works whether or not
# the API is running.
docker run --rm \
  -v "$UPLOADS_VOLUME":/data:ro \
  -v "$DEST":/backup \
  alpine:latest \
  tar czf "/backup/uploads_$STAMP.tar.gz" -C /data .

echo "[$(date -Is)] Pruning backups older than $KEEP_DAYS days"
find "$DEST" -name 'db_*.sql.gz'      -mtime "+$KEEP_DAYS" -delete
find "$DEST" -name 'uploads_*.tar.gz' -mtime "+$KEEP_DAYS" -delete

echo "[$(date -Is)] Done. Current backups:"
ls -lh "$DEST" | tail -n +2

# --- Restore -----------------------------------------------------------------
# Database:
#   gunzip -c db_YYYY-MM-DD_HHMMSS.sql.gz \
#     | docker compose -f docker-compose.prod.yml exec -T postgres psql -U sfs -d sfs
#
# Uploads:
#   docker run --rm -v "$(basename "$PWD")_sfs-uploads":/data -v "$PWD":/backup alpine \
#     sh -c 'rm -rf /data/* && tar xzf /backup/uploads_YYYY-MM-DD_HHMMSS.tar.gz -C /data'
#
# The two must be restored from the same timestamp. A database newer than the
# uploads leaves rows pointing at files that do not exist; the reverse leaves
# orphaned blobs, which the GC sweeper will not remove because it only knows
# about keys the database told it to delete.
