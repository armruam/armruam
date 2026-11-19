# DATA BACKUP & RESTORE

## What must be backed up

| Item | Location | Tool |
|---|---|---|
| PostgreSQL database (all business data, audit log) | `DATABASE_URL` | `pg_dump --format=custom` |
| Private files (photos, evidence, documents) | `STORAGE_DIR` volume | `tar.gz` |
| Encryption key `PII_ENCRYPTION_KEY` and `SESSION_SECRET` | secret manager | **manual, offline copy** — without the PII key, encrypted national IDs/bank accounts cannot be read |

## Schedule (recommended)

| Frequency | Action | Retention |
|---|---|---|
| Daily 02:00 (Asia/Bangkok) | `scripts/backup.sh` (DB + files) → copy to off-site storage (encrypted with `BACKUP_GPG_RECIPIENT`) | 30 days local, 12 months off-site monthly copy |
| Continuous (if managed DB) | Provider PITR (point-in-time recovery) | 7–35 days |
| Monthly | **Restore drill** into a new database and run smoke test | record result in ops log |

Cron example:
```cron
0 2 * * * cd /opt/rsc && set -a && . ./.env && set +a && BACKUP_DIR=/var/backups/rsc BACKUP_GPG_RECIPIENT=ops@raumpol.com ./scripts/backup.sh >> /var/log/rsc-backup.log 2>&1
```

## Backup

```bash
set -a; . ./.env; set +a
BACKUP_DIR=/var/backups/rsc STORAGE_DIR=/var/lib/rsc/storage ./scripts/backup.sh
# -> rsc-db-<UTC>.dump, rsc-files-<UTC>.tar.gz, SHA256SUMS-<UTC>; dump verified with pg_restore --list
```

## Restore (always into a NEW database first)

```bash
createdb -h <host> -U <owner> rsc_restore_20261119
TARGET_DATABASE_URL=postgres://<owner>:<pw>@<host>:5432/rsc_restore_20261119 \
DUMP=/var/backups/rsc/rsc-db-<UTC>.dump \
FILES=/var/backups/rsc/rsc-files-<UTC>.tar.gz TARGET_STORAGE_DIR=/var/lib/rsc/storage-restore \
./scripts/restore.sh
DATABASE_URL=postgres://.../rsc_restore_20261119 npm run migrate:prod     # applies newer migrations if any (no-op otherwise)
```
The script refuses a non-empty target unless `CONFIRM_OVERWRITE=yes`, verifies checksums, and prints row counts (migrations/users/employees/audit_logs).

Switch production to the restored DB by changing `DATABASE_URL` (and `STORAGE_DIR`) and restarting the app, then run `scripts/smoke.sh`.

## Verified drill (2026-11-19, dev environment)

| Step | Result |
|---|---|
| `backup.sh` on demo DB | dump verified — 64 tables; files archive created; SHA256SUMS written |
| `restore.sh` into new DB `rsc_restore_test` | checksums OK; migrations=8, users=13, employees=60, audit rows restored |
| `migrate` on restored DB | `applied=0 already=8` (schema identical) |

## Notes

- `audit_logs` is append-only via trigger; `pg_restore` uses INSERT/COPY so restore works, but rows cannot be edited afterwards (by design).
- Demo reset (`SEED_RESET=true`) temporarily disables that trigger and is refused when `NODE_ENV=production`.
- Restoring an older backup over newer data loses intervening transactions — prefer PITR for production incidents.
