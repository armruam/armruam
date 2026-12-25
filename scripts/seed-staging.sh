#!/usr/bin/env bash
# Load SYNTHETIC TEST DATA into STAGING (never production). Run once on a freshly migrated staging database,
# after scripts/deploy-staging.sh succeeded. Demo users are <role>@demo.rsc.local with SEED_DEMO_PASSWORD.
#
#   export SEED_DEMO_PASSWORD="$(<secret-manager read rsc-staging-seed-password>)"   # never type it on the command line
#   IMAGE=registry.example.com/rsc-sms:<tag> ENV_FILE=/etc/rsc/staging.env ./scripts/seed-staging.sh
#
# Guards (also enforced again inside the image by seedGuard()):
#   - ENV_FILE must contain DEPLOY_ENV=staging and be chmod 600
#   - IMAGE must carry an explicit version tag (not :latest)
#   - SEED_DEMO_PASSWORD must be exported (≥16 chars); it is passed by name, so it never appears in `ps` or shell history
#   - the seed refuses a database that already has clients (re-seed = new empty database)
set -euo pipefail

: "${IMAGE:?IMAGE is required (same tested tag that is deployed)}"
ENV_FILE="${ENV_FILE:-/etc/rsc/staging.env}"

TAG="${IMAGE##*/}"
if [[ "$TAG" != *:* || "$TAG" == *:latest ]]; then echo "[seed] refuse: IMAGE must have an explicit version tag (not :latest)" >&2; exit 2; fi
[ -f "$ENV_FILE" ] || { echo "[seed] ENV_FILE $ENV_FILE not found" >&2; exit 2; }
perm=$(stat -c '%a' "$ENV_FILE"); [ "$perm" = "600" ] || { echo "[seed] ENV_FILE must be chmod 600 (is $perm)" >&2; exit 2; }
grep -qx 'DEPLOY_ENV=staging' "$ENV_FILE" || { echo "[seed] refuse: $ENV_FILE has no DEPLOY_ENV=staging line — test data is for staging only" >&2; exit 2; }
if grep -qE '^ALLOW_DEMO_SEED=(1|true)$' "$ENV_FILE"; then echo "[seed] refuse: keep ALLOW_DEMO_SEED=false in $ENV_FILE (it is enabled for this one-off command only)" >&2; exit 2; fi
[ -n "${SEED_DEMO_PASSWORD:-}" ] || { echo "[seed] export SEED_DEMO_PASSWORD from the secret manager first" >&2; exit 2; }
[ "${#SEED_DEMO_PASSWORD}" -ge 16 ] || { echo "[seed] SEED_DEMO_PASSWORD must be at least 16 characters" >&2; exit 2; }
export SEED_DEMO_PASSWORD

echo "[seed] preflight"
docker run --rm --env-file "$ENV_FILE" -e NODE_ENV=production "$IMAGE" node server/dist/cli/preflight.js

echo "[seed] loading synthetic test data (staging)"
docker run --rm --env-file "$ENV_FILE" -e NODE_ENV=production -e ALLOW_DEMO_SEED=true -e SEED_DEMO_PASSWORD \
  "$IMAGE" node server/dist/seed/seed-demo.js

echo "[seed] done — preflight now reports 'demo accounts present' as WARN (staging). Never copy this database to production."
