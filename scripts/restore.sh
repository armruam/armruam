#!/usr/bin/env bash
# Restore a backup into a TARGET database (default: a NEW database — never overwrite production by accident).
#   TARGET_DATABASE_URL=postgres://.../rsc_restore_test DUMP=backups/rsc-db-<ts>.dump [FILES=backups/rsc-files-<ts>.tar.gz] [TARGET_STORAGE_DIR=...] ./scripts/restore.sh
# To restore over an existing non-empty database you must set CONFIRM_OVERWRITE=yes.
set -euo pipefail

: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL is required}"
: "${DUMP:?DUMP (path to .dump) is required}"

if [ -f "$(dirname "$DUMP")/SHA256SUMS-$(basename "$DUMP" | sed -E 's/rsc-db-(.*)\.dump/\1/')" ]; then
  ( cd "$(dirname "$DUMP")" && sha256sum --check --ignore-missing "SHA256SUMS-$(basename "$DUMP" | sed -E 's/rsc-db-(.*)\.dump/\1/')" )
fi

TABLES=$(psql "$TARGET_DATABASE_URL" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")
if [ "$TABLES" != "0" ] && [ "${CONFIRM_OVERWRITE:-}" != "yes" ]; then
  echo "[restore] target database is not empty ($TABLES tables). Set CONFIRM_OVERWRITE=yes to continue." >&2
  exit 2
fi

echo "[restore] restoring $DUMP ..."
pg_restore --no-owner --no-privileges --clean --if-exists --exit-on-error --dbname="$TARGET_DATABASE_URL" "$DUMP"

if [ -n "${FILES:-}" ]; then
  : "${TARGET_STORAGE_DIR:?TARGET_STORAGE_DIR is required when FILES is set}"
  mkdir -p "$TARGET_STORAGE_DIR"
  tar -xzf "$FILES" -C "$TARGET_STORAGE_DIR"
  echo "[restore] files restored to $TARGET_STORAGE_DIR"
fi

echo "[restore] verification:"
psql "$TARGET_DATABASE_URL" -Atc "SELECT 'migrations=' || count(*) FROM schema_migrations"
psql "$TARGET_DATABASE_URL" -Atc "SELECT 'users=' || count(*) FROM users"
psql "$TARGET_DATABASE_URL" -Atc "SELECT 'employees=' || count(*) FROM employees"
psql "$TARGET_DATABASE_URL" -Atc "SELECT 'audit_logs=' || count(*) FROM audit_logs"
psql "$TARGET_DATABASE_URL" -Atc "SELECT 'attachments_missing_files=' || count(*) FROM attachments WHERE deleted_at IS NULL" || true
echo "[restore] done. Run: DATABASE_URL=\$TARGET_DATABASE_URL npm run migrate:prod   (applies any newer migrations)"
