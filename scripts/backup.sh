#!/usr/bin/env bash
# Backup PostgreSQL database + private file storage.
#   DATABASE_URL=... STORAGE_DIR=/var/lib/rsc/storage BACKUP_DIR=/var/backups/rsc ./scripts/backup.sh
# Produces: rsc-db-<ts>.dump (pg_dump custom format), rsc-files-<ts>.tar.gz, and SHA256SUMS-<ts>.
# Optional: BACKUP_GPG_RECIPIENT=ops@raumpol.com to encrypt outputs (recommended for off-site copies).
# Optional: BACKUP_RETENTION_DAYS (default 30) prunes local backups older than N days.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
STORAGE_DIR="${STORAGE_DIR:-./storage}"
RETENTION="${BACKUP_RETENTION_DAYS:-30}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
DB_FILE="$BACKUP_DIR/rsc-db-$TS.dump"
FILES_FILE="$BACKUP_DIR/rsc-files-$TS.tar.gz"

echo "[backup] dumping database..."
pg_dump --format=custom --no-owner --no-privileges --compress=9 --file="$DB_FILE" "$DATABASE_URL"

if [ -d "$STORAGE_DIR" ]; then
  echo "[backup] archiving file storage $STORAGE_DIR ..."
  tar -czf "$FILES_FILE" -C "$STORAGE_DIR" .
else
  echo "[backup] WARNING: storage dir $STORAGE_DIR not found; skipping files archive"
  FILES_FILE=""
fi

( cd "$BACKUP_DIR" && sha256sum "$(basename "$DB_FILE")" ${FILES_FILE:+"$(basename "$FILES_FILE")"} > "SHA256SUMS-$TS" )

if [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
  for f in "$DB_FILE" $FILES_FILE; do
    gpg --batch --yes --encrypt --recipient "$BACKUP_GPG_RECIPIENT" --output "$f.gpg" "$f" && shred -u "$f"
  done
  echo "[backup] encrypted with GPG recipient $BACKUP_GPG_RECIPIENT"
fi

# Verify the dump is readable (lists the table of contents)
if [ -f "$DB_FILE" ]; then
  pg_restore --list "$DB_FILE" > /dev/null
  echo "[backup] dump verified: $(pg_restore --list "$DB_FILE" | grep -c 'TABLE DATA') tables"
fi

find "$BACKUP_DIR" -maxdepth 1 -type f -name 'rsc-*' -mtime +"$RETENTION" -print -delete || true
echo "[backup] done: $DB_FILE ${FILES_FILE}"
