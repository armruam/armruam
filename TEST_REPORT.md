# TEST REPORT

> ผลจริงจากการรันในสภาพแวดล้อมพัฒนา (Linux, Node 22.23, PostgreSQL 16.15, Chromium/Playwright) วันที่ 2026-11-19 — ไม่มีรายการใดที่ระบุ "ผ่าน" โดยไม่ได้รันจริง

## Summary

| Check | Command | Result |
|---|---|---|
| Typecheck (server + web) | `npm run typecheck` | ✅ 0 errors |
| Lint | `npm run lint` | ✅ 0 errors, 0 warnings |
| Unit tests | `npx vitest run server/test/unit` | ✅ 31/31 (2026-12-24) |
| Integration tests (real PostgreSQL, fresh DB) | `npm test` | ✅ 109/109 (รวมทั้งหมด **140/140**, 12 files: unit 31) — รอบล่าสุด 2026-12-24 (หลังแก้ R-18/R-19/R-20) |
| Migration on brand-new DB | global test setup + `migrate:prod` on empty DB | ✅ 8/8 applied; re-run = no-op; tampered migration detected |
| Production build | `npm run build` | ✅ server tsc + vite (JS 448 kB / gzip 126 kB) |
| Clean install | `npm ci && npm run typecheck && npm run lint && npm run build` in a fresh copy | ✅ |
| Browser E2E (Playwright, desktop/tablet/mobile) | `BASE_URL=… npm run test:e2e` | ✅ **88/88** — รอบล่าสุด 2026-12-24 บน Docker image โหมด staging + ข้อมูลทดสอบ (`E2E_PASSWORD` = รหัสลับ) |
| Post-deploy smoke | `scripts/smoke.sh` (with login) | ✅ 13/13 |
| Backup → restore into new DB | `scripts/backup.sh` → `scripts/restore.sh` | ✅ 64 tables restored, row counts match, migrations no-op |
| Docker image | `docker build` + run (NODE_ENV=production) | ✅ migrate OK, `/api/ready` 200, HSTS+CSP, non-root uid 999, HEALTHCHECK healthy |
| Dependency vulnerabilities | `npm audit` | ✅ 0 (after upgrading zod 4, react-router 7, vitest 4, nodemailer 10) |

## How to run

```bash
export TEST_DATABASE_ADMIN_URL=postgres://<role-with-CREATEDB>:<pw>@localhost:5432/postgres
npm test                                  # creates rsc_test_<random>, migrates, seeds demo, runs, drops
KEEP_TEST_DB=true npm test                # keep DB for inspection

# E2E: start a server with demo data first
npm run build && npm start &              # with .env pointing to a seeded DB
BASE_URL=http://localhost:3000 npm run test:e2e   # screenshots + results.json in test-results/e2e/
```

## Coverage of required test areas (Master Prompt §11)

| Area | Test file → cases (all passing) |
|---|---|
| Authentication | `auth.test.ts`: cookie flags (HttpOnly, SameSite), no user enumeration, lockout after 5 failures (+audit), CSRF required, logout revokes, idle expiry, forced password change + policy, reset token single-use & hashed, no plaintext passwords/tokens in DB |
| Permission | `rbac-scope.test.ts`: 14 role×endpoint matrix cases, write without permission refused, super-admin grant rules, last-admin protection |
| Cross-project access (URL tampering) | `rbac-scope.test.ts`: list only assigned sites, GET/PATCH other site → 404, create for other site → 403, client viewer limited to own client, guard limited to own records, scoped dropdown lookups, SQL-injection-looking IDs → 404 |
| Employee CRUD | `workforce.test.ts`: Thai ID checksum, encryption at rest, duplicate code/ID → 409, Thai validation messages, audited update with reason, sensitive view gated + audited, resign → login disabled, soft delete with reason |
| Schedule conflict | `workforce.test.ts`: overlap → 409 (API + direct SQL), daily-hours limit, override with reason, cancel frees slot, weekly limit from effective-dated rate, bulk generate reports conflicts, coverage shortages |
| Attendance | `workforce.test.ts`: GPS geofence, late minutes, idempotent `client_ref`, check-out worked/early minutes, offline >72h refused, no check-in for others, correction needs other approver, closed period locked |
| Daily Advance lifecycle | `payroll.test.ts`: draft→submitted→approved, SoD, amount immutable (DB), limit, delete only draft, auto-attach only earners (regression) |
| Payroll calculation | `domain.test.ts` (7 cases: daily/monthly, OT, diligence, SSO cap & rounding, PIT brackets, adjustments, negative-net flag) + `payroll.test.ts` exact item amounts |
| Payroll approval | `payroll.test.ts`: review requires calc, approve needs `payroll:approve` & different user, paid → advances deducted, lock; locked run/items immutable via API & SQL |
| Payroll reversal | `payroll.test.ts`: reason+permission, mirror run negated & locked, originals voided, advances released, cannot reverse twice, corrected run deducts exactly once |
| Incident lifecycle | `operations.test.ts`: report + critical notification, future time rejected, forward-only, close needs permission + root cause + CA, closed immutable (API & DB), timeline |
| Quotation calculation | `domain.test.ts` (price = cost/(1−m), VAT, margin, break-even) + `billing.test.ts` API preview/save/send/lock/new version |
| Invoice and payment | `billing.test.ts`: numbers only at issue, 8 concurrent issues → unique, DB unique, issued immutable, permission, partial/over-payment (app+DB), credit note, WHT, void, no delete/edit payment, AR buckets = DB, duplicate period billing blocked |
| Audit Log | `platform.test.ts`: append-only at DB, delete/export audited with reason+IP, secrets redacted, viewer permission; payroll approvals with actor/session |
| File permission | `operations.test.ts`: EXE disguised as JPG, SVG, HTML, extension mismatch rejected; signed URL bound to user, expiry, tampering, no-session, other-client 404 |
| Dashboard aggregation | `platform.test.ts`: revenue = SQL sum for month, active employees = SQL count, labour cost final flag, scoped user sees less |
| AI integration | `platform.test.ts` + unit: HMAC/replay/unknown vendor rejected, adapters normalise 5 formats, idempotent duplicates, unknown device, notify, acknowledge/escalate/create incident |
| Jobs | `jobs.test.ts`: alert scan dedupe (license/offline device), outbox retry & purge |
| Legal compliance (v0.1.1) | `compliance.test.ts`: minimum wage on save + payroll review gate, licence expiry/missing (mode 1/2, not overridable), 7th consecutive day blocked/override, partial updates never reset omitted fields |
| Staging rehearsal (v0.1.1) | `scripts/deploy-staging.sh` end-to-end on Docker + Caddy HTTPS: preflight, backup, migrate, create-admin, smoke — STAGING_RUNBOOK §8 |
| Rate limiting | `ratelimit.test.ts`: per-session buckets (NAT-safe), anonymous per IP, Thai 429 message |

## E2E (Playwright) details — `test-results/e2e/results.json`

- Wrong-password error, unauthenticated redirect
- Admin: dashboard KPI from DB; **all 52 menu routes** render with heading, no 404/blank/error/JS console error/broken dropdown
- Create client: client-side required validation, server-side field error, save, search
- Inspection with checklist → score computed server-side (4/6 = 66.67)
- Payroll run detail renders items
- Guard on Pixel 7: lands on self-service page, no horizontal overflow, menu hides admin/billing/payroll, every guard route OK (no broken select/overflow), admin URL → Forbidden state, incidents as mobile cards, no JS errors
- Executive dashboard on iPad; client viewer sees only 2 own sites

Screenshots (copied to `docs/evidence/`): `dashboard-desktop.png`, `dashboard-tablet.png`, `payroll-detail.png`, `guard-mobile.png`, `incidents-mobile.png`.

## Not tested (environment limits) — see KNOWN_LIMITATIONS.md

- Real SMTP delivery (worker tested with stub transport)
- Real AI vendor devices (tested with signed sample payloads)
- Load/performance testing; multi-instance deployment
- Real GPS/camera hardware on phones (browser APIs exercised through UI code paths; API tested with coordinates)
