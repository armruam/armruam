#!/usr/bin/env bash
# Staging deployment: preflight -> backup -> migrate -> (first run) create admin -> deploy -> readiness -> smoke.
# Runs on the staging VM (Docker + Compose). Reads secrets only from ENV_FILE (rendered from the secret manager).
#
#   IMAGE=registry.example.com/rsc-sms:<tag> DOMAIN=staging-sms.raumpol.com ACME_EMAIL=it@raumpol.com ENV_FILE=/etc/rsc/staging.env \
#   [ADMIN_EMAIL=it@raumpol.com] [SMOKE_EMAIL=... SMOKE_PASSWORD=...] ./scripts/deploy-staging.sh
#
# Rollback: re-run with the previous IMAGE tag (recorded in $STATE_DIR/last-good-image). See DEPLOYMENT.md §6.
set -euo pipefail

: "${IMAGE:?IMAGE is required (tested image tag, never :latest)}"
: "${DOMAIN:?DOMAIN is required}"
: "${ACME_EMAIL:?ACME_EMAIL is required (TLS certificate notices)}"
ENV_FILE="${ENV_FILE:-/etc/rsc/staging.env}"
STATE_DIR="${STATE_DIR:-/var/lib/rsc-deploy}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/rsc}"
COMPOSE="docker compose -f $(dirname "$0")/../deploy/staging/compose.yml"
export IMAGE DOMAIN ENV_FILE ACME_EMAIL

TAG="${IMAGE##*/}"
if [[ "$TAG" != *:* || "$TAG" == *:latest ]]; then echo "[deploy] refuse: IMAGE must have an explicit version tag (not :latest)" >&2; exit 2; fi
[ -f "$ENV_FILE" ] || { echo "[deploy] ENV_FILE $ENV_FILE not found" >&2; exit 2; }
perm=$(stat -c '%a' "$ENV_FILE"); [ "$perm" = "600" ] || { echo "[deploy] ENV_FILE must be chmod 600 (is $perm)" >&2; exit 2; }
mkdir -p "$STATE_DIR" "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"

docker volume create rsc-staging_rsc_files >/dev/null
run() { docker run --rm --env-file "$ENV_FILE" -e NODE_ENV=production -v rsc-staging_rsc_files:/var/lib/rsc/storage "$IMAGE" "$@"; }

# SMOKE_INSECURE_TLS=1 only for a local rehearsal with Caddy's internal CA (never on real staging)
CURL_TLS=(); [ "${SMOKE_INSECURE_TLS:-}" = "1" ] && CURL_TLS=(-k)
if [ "${SKIP_PULL:-}" = "1" ]; then echo "[deploy] 1/7 using local image $IMAGE"; else echo "[deploy] 1/7 pull $IMAGE"; docker pull "$IMAGE" >/dev/null; fi

echo "[deploy] 2/7 preflight"
run node server/dist/cli/preflight.js || { echo "[deploy] preflight FAILED — nothing changed" >&2; exit 1; }

echo "[deploy] 3/7 backup before migration"
DB_URL=$(grep -E '^DATABASE_URL=' "$ENV_FILE" | head -1 | cut -d= -f2-)
if docker run --rm postgres:16 psql "$DB_URL" -Atc "select to_regclass('public.schema_migrations') is not null" 2>/dev/null | grep -q t; then
  TS=$(date -u +%Y%m%dT%H%M%SZ)
  docker run --rm -v "$BACKUP_DIR":/backup postgres:16 pg_dump --format=custom --no-owner --no-privileges --file="/backup/rsc-db-$TS.dump" "$DB_URL"
  docker run --rm -v "$BACKUP_DIR":/backup postgres:16 pg_restore --list "/backup/rsc-db-$TS.dump" >/dev/null
  echo "[deploy]     backup OK: $BACKUP_DIR/rsc-db-$TS.dump"
else
  echo "[deploy]     empty database — no backup needed"
fi

echo "[deploy] 4/7 migrate"
run node server/dist/db/migrate-cli.js

echo "[deploy] 5/7 first Super Admin (only if none exists)"
if [ -n "${ADMIN_EMAIL:-}" ]; then
  set +e; run env ADMIN_EMAIL="$ADMIN_EMAIL" node server/dist/cli/create-admin.js; rc=$?; set -e
  [ $rc -eq 0 ] || [ $rc -eq 2 ] || { echo "[deploy] create-admin failed ($rc)" >&2; exit 1; }
fi

echo "[deploy] 6/7 start containers"
PREV=$(cat "$STATE_DIR/last-good-image" 2>/dev/null || echo none)
$COMPOSE up -d --remove-orphans
for i in $(seq 1 30); do
  if curl -fsS "${CURL_TLS[@]}" "https://$DOMAIN/api/ready" >/dev/null 2>&1; then break; fi
  sleep 5
  [ "$i" -eq 30 ] && { echo "[deploy] /api/ready not healthy after 150s — ROLLBACK: IMAGE=$PREV $0" >&2; exit 1; }
done

echo "[deploy] 7/7 smoke test"
if BASE_URL="https://$DOMAIN" "$(dirname "$0")/smoke.sh"; then
  echo "$IMAGE" > "$STATE_DIR/last-good-image"
  echo "[deploy] SUCCESS $IMAGE (previous: $PREV)"
else
  echo "[deploy] SMOKE FAILED — roll back with: IMAGE=$PREV ENV_FILE=$ENV_FILE DOMAIN=$DOMAIN $0" >&2
  exit 1
fi
