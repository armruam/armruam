# DEPLOYMENT

> สถานะ: **พร้อม Deploy ระดับ Pilot** — ยังไม่ได้ Deploy ไปบัญชี Production ใดๆ และยังไม่ได้ใช้ข้อมูลจริง (ต้องมี Credential ด้านล่างจากเจ้าของระบบ)

## 1. Target topology

```
Internet ─TLS─► Reverse proxy (nginx/Caddy/Cloud LB, HTTPS, HSTS)
                 └─► rsc-sms container(s) :3000  (Node 22, non-root)
                       ├─► PostgreSQL 16 (managed, private network, daily backup + PITR)
                       └─► Persistent volume /var/lib/rsc/storage (private files)
```
Minimum: 1 vCPU / 1 GB RAM app, PostgreSQL 2 vCPU / 4 GB, 20 GB storage volume. Run **one** app instance until rate-limit/storage are moved to shared services (KNOWN_LIMITATIONS L-06/L-07).

## 2. Environment variables (audited)

| Variable | Required | Production value / rule | Checked at startup |
|---|---|---|---|
| `NODE_ENV` | ✅ | `production` | enables secure cookies, HSTS, upgrade-insecure-requests |
| `DEPLOY_ENV` | ✅ | `production` | `production` \| `staging` — unset with `NODE_ENV=production` = production (test-data seed refused, demo accounts = preflight FAIL); `staging` allows `scripts/seed-staging.sh` |
| `DATABASE_URL` | ✅ | `postgres://rsc_app:<pw>@<host>:5432/rsc` (non-superuser) | required |
| `DATABASE_SSL` | | `true` for managed DB | |
| `DATABASE_POOL_MAX` | | 10 | 1–100 |
| `APP_BASE_URL` | ✅ | `https://<domain>` — used in password-reset links & CORS origin | must be https in production |
| `CORS_ORIGINS` | | empty (same-origin) | |
| `SESSION_SECRET` | ✅ | `openssl rand -hex 32` | ≥32 chars, placeholder rejected |
| `PII_ENCRYPTION_KEY` | ✅ | `openssl rand -hex 32` (**back up offline**) | 64 hex chars |
| `SESSION_IDLE_MINUTES` / `SESSION_ABSOLUTE_HOURS` | | 60 / 12 | |
| `LOGIN_MAX_ATTEMPTS` / `LOGIN_LOCK_MINUTES` | | 5 / 15 | |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_LOGIN_MAX` | | 600 / 10 per minute | |
| `TRUST_PROXY` | | `true` behind proxy (correct client IP in audit log) | |
| `STORAGE_DIR` | ✅ | `/var/lib/rsc/storage` (persistent, `chmod 750`, owned by app user) | `/api/ready` writes a probe file |
| `UPLOAD_MAX_MB` / `SIGNED_URL_TTL_SECONDS` | | 10 / 300 | |
| `SMTP_URL` / `MAIL_FROM` | recommended | `smtps://user:pass@smtp.example.com:465` | warns when missing |
| `LOG_LEVEL` | | `info` | |
| `ALLOW_DEMO_SEED` | | `false` | startup fails if `true` in production |
| `MIGRATE_ON_START` | | `false` (run migration as release step) | |
| `DISABLE_ALERT_SCAN` | | `false` | |
| `TZ_BUSINESS` | | `Asia/Bangkok` | |

Template without secrets: **`.env.example`**.

## 3. Credentials needed (single list)

| Credential | Service | Where to put it | Minimum privilege | How to verify |
|---|---|---|---|---|
| PostgreSQL app role `rsc_app` + password | Managed PostgreSQL (e.g. Cloud SQL / RDS / DigitalOcean) | `DATABASE_URL` secret | Owner of database `rsc` only (CREATE on schema public; **no SUPERUSER**). Extensions `pgcrypto`, `citext`, `btree_gist` must be allowed (trusted extensions on PG13+) | `npm run migrate:prod` → `applied=8`; `/api/ready` → `database: ok` |
| Backup read role (optional) | PostgreSQL | backup job env | `pg_read_all_data` or owner (for pg_dump) | `scripts/backup.sh` → "dump verified" |
| `SESSION_SECRET` | App | secret manager → env | n/a (random) | app starts; login works |
| `PII_ENCRYPTION_KEY` | App | secret manager → env + offline vault | n/a (random) | create employee with national ID → `/api/employees/:id/sensitive` returns it |
| SMTP account / API key | Email provider (Google Workspace SMTP relay, SES, SendGrid…) | `SMTP_URL` | send-only for `MAIL_FROM` domain (use API key/app password, **not** a personal mailbox password) | request password reset → `email_outbox.sent_at` set |
| TLS certificate | Reverse proxy | proxy config (Let's Encrypt automatic) | domain owner | `curl -I https://<domain>/api/health` shows HSTS |
| DNS record | Domain registrar for raumpol.com | A/CNAME `sms.raumpol.com` | DNS edit for one record | `dig sms.raumpol.com` |
| Container registry / hosting account | Cloud provider | CI/CD | push image + deploy one service | `docker push`, service healthy |
| AI vendor webhook secret | Generated **by this system** (AI Vendors → Rotate secret) | Vendor's console | per-vendor | `/api/integrations/ai/<code>/events` returns 201 for signed test event |
| First Super Admin email | — | `ADMIN_EMAIL` for `create-admin` | — | login + forced password change |

No personal passwords are required; every integration uses a service account / API key / generated secret.

## 4. Release procedure

> Staging: ใช้ **STAGING_RUNBOOK.md** + `scripts/deploy-staging.sh` (ซ้อมแล้ว) — ด้านล่างคือขั้นตอนทั่วไป

```bash
# Build image (CI)
docker build -t registry.example.com/rsc-sms:<version> .
# (behind a corporate TLS-intercepting proxy: --secret id=npm_ca,src=ca.crt --network=host)
docker push registry.example.com/rsc-sms:<version>

# 1) Backup production (DB + files)          -> scripts/backup.sh
# 2) Migrate (release step, idempotent)
docker run --rm --env-file prod.env registry.example.com/rsc-sms:<version> node server/dist/db/migrate-cli.js
# 3) First deployment only: create Super Admin (prints temporary password once)
docker run --rm --env-file prod.env -e ADMIN_EMAIL=it@raumpol.com registry.example.com/rsc-sms:<version> node server/dist/cli/create-admin.js
# 4) Deploy new container (keep previous image tag for rollback)
# 5) Smoke test
BASE_URL=https://sms.raumpol.com SMOKE_EMAIL=<read-only exec account> SMOKE_PASSWORD=... ./scripts/smoke.sh
```

**Never** load test data into production: the seed refuses unless `DEPLOY_ENV=staging` (or local dev), and staging requires a secret `SEED_DEMO_PASSWORD` (`scripts/seed-staging.sh`).

## 5. Deployment checklist

- [ ] All §3 credentials provisioned in secret manager (none in git)
- [ ] `PII_ENCRYPTION_KEY` copied to offline vault (2 custodians)
- [ ] Managed PostgreSQL: private network, SSL, automated backups + PITR enabled
- [ ] Storage volume persistent, backed up, permission 750 app user
- [ ] Reverse proxy: HTTPS only, HTTP→HTTPS redirect, `TRUST_PROXY=true`, body limit ≥ 10 MB (check-in photos)
- [ ] `npm audit` = 0, tests green on release commit (`npm test`, `npm run test:e2e` on staging)
- [ ] Backup taken immediately before migration
- [ ] `migrate-cli` output `applied=N` with no errors
- [ ] Container healthcheck healthy; `/api/ready` 200
- [ ] `scripts/smoke.sh` all PASS
- [ ] Settings → อัตราและสูตร reviewed by HR/Accounting (min wage, SSO cap, tax) — ASSUMPTIONS A8–A10
- [ ] Demo data **not** present (`SELECT count(*) FROM users WHERE email LIKE '%@demo.rsc.local'` = 0)
- [ ] Super Admin changed temporary password; 2nd admin account created (break-glass)

## 6. Rollback plan

| Situation | Action |
|---|---|
| New version fails smoke test, **no migration** in release | Redeploy previous image tag; run smoke test |
| New version fails, migration was applied | Migrations are additive/forward-only. 1) Redeploy previous image (old code tolerates new tables/columns when migrations only add) → smoke test. 2) If a migration is incompatible: stop app, restore DB from the pre-release backup into a **new** database (`restore.sh`), point `DATABASE_URL` to it, start previous image, smoke test. Data entered after the backup must be re-keyed — announce a freeze window during releases. |
| Data corruption discovered later | Use PITR (managed DB) to a timestamp before the incident into a new instance; compare with Audit Log (`audit_logs`) to identify affected records; correct via Reversal/Adjustment (never edit locked data) |
| Leaked secret | Rotate `SESSION_SECRET` (forces all logouts); rotate DB password; rotate vendor webhook secrets; `PII_ENCRYPTION_KEY` rotation requires a re-encryption job (not yet implemented — KNOWN_LIMITATIONS L-12) |

Release rules: record image tag + migration list in CHANGELOG; keep the previous 3 image tags; releases only outside 06:00–09:00 shift-change peak.

## 7. Post-deployment smoke test

`scripts/smoke.sh` (read-only) checks: `/api/health`, `/api/ready` (DB, migrations, storage), SPA index + deep link, auth required, CSP/nosniff/HSTS headers, login, `/auth/me`, dashboard, notifications, CSRF rejection, logout. Manual 10-minute follow-up:
1. Guard account on a phone: open `/me`, allow location, check-in on a test schedule at a pilot site → appears in การลงเวลา
2. Supervisor: create daily report + attach photo → open attachment
3. Accountant: open AR Aging; Payroll officer: open latest Payroll run
4. Admin: Audit Log shows the above actions with IP
