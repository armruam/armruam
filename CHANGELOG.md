# CHANGELOG

## [0.1.1] — 2026-11-29 (Staging-ready, rehearsed; awaiting IT credentials)

### Fixed
- **R-15 (Critical)**: partial updates (PATCH) reset omitted fields to schema defaults after the zod 4 upgrade (e.g. editing a phone number zeroed wages) — updates now only write fields the client sent
- **C1** guard licence enforced when scheduling (expired → blocked; mode 2 also requires licence data)
- **C2** weekly rest day: >6 consecutive working days requires override with reason
- **C3** statutory minimum wage enforced on employee save and as a payroll review gate
- **C4** SSO contribution base OT inclusion made configurable (`sso_include_ot`) pending legal confirmation
- R-16 staging compose: Caddy failed with empty ACME email
- **R-17 (High)**: 9 endpoints sent their 201 response before the transaction committed (stale read-after-write; a failed COMMIT was reported as success) — responses are now sent after COMMIT; static guard test prevents regressions

### Added (deployment & verification tooling — no new product features)
- `preflight` CLI (config, DB version/TLS/role/extensions, migration checksums, demo data, PII key, storage, SMTP) — never prints secrets
- `scripts/deploy-staging.sh` + `deploy/staging/` (Docker Compose, Caddy auto-HTTPS, hardened app container), rehearsed end-to-end
- `payroll-report` CLI for parallel-run reconciliation (no bank/ID numbers)
- GitHub Actions CI (typecheck, lint, tests on PostgreSQL 16, build, audit)
- STAGING_RUNBOOK.md, LEGAL_COMPLIANCE_CHECKLIST.md, PAYROLL_VERIFICATION.md

### Migrations in this release
`0009_compliance_settings`

## [0.1.0] — 2026-11-19 (Pilot-ready, not yet deployed)

### Added
- Phase 0–1: Repository bootstrap (empty repo found), PostgreSQL schema (8 migrations, 64 tables, 61 triggers), checksum-verified migration runner, session auth (scrypt, CSRF, lockout, reset, idle/absolute expiry), RBAC with 13 roles / 76 permissions and SQL data scope, append-only audit log, approvals log
- Phase 2: Branches, clients, contacts, sites (geofence), posts, shifts, post requirements, contracts with version lock; employees with AES-GCM PII, documents, training, site history, expiring-document report
- Phase 3: Schedules (no overlap, hour limits, replace/cancel, bulk generate, coverage), shift swaps, leave, OT, attendance (GPS/geofence, photo, offline queue idempotency), corrections with approval, attendance period close/lock
- Phase 4: Daily advances full lifecycle (draft→submitted→approved→attached→deducted, reject, cancel, detach, revert), payroll runs (calculate, review, approve, paid, lock, cancel, reversal, adjustments), payslips, bank CSV export
- Phase 5: Incidents (6-state lifecycle, timeline, close approval), daily reports, handovers, site logs (visitor/vehicle/contractor/key/parcel/lost&found/drill), patrol routes/points/QR scan/compliance
- Phase 6: CRM pipeline with stage history, site surveys, costing engine & quotations (versioning, send/accept/reject), invoices/tax invoices/receipts/credit notes with atomic numbering, payments (WHT, void), debt follow-ups, AR aging
- Phase 7: Inspections with checklist & score, corrective actions requiring evidence, equipment & uniform assignment/return/status
- Phase 8: Executive dashboard (revenue, cost, GP, margin, headcount, shortage, OT, turnover, incidents, SLA, AR, pipeline, AI, targets vs actual, 6-month trend) with filters
- Phase 9: AI security integration layer — vendor adapters (generic, AI CCTV, LPR, panic, fire), HMAC webhooks with replay protection, devices/heartbeat/offline detection, operator workflow, event → incident
- Phase 10: Responsive Thai UI (52 menu routes), PWA manifest/service worker, notifications + alert scan job, SMTP outbox, demo seed, unit/integration/E2E tests, backup/restore/smoke scripts, Dockerfile/compose, documentation set

### Fixed (from QA/Security audit — see REPAIR_REPORT.md)
- R-01 dashboard revenue recognition; R-03 session-keyed rate limit before auth lookup; R-04 transient-error logout; R-05 negative net from auto-attached advances; R-06 scoped dropdown lookups; R-07 secret in test setup; R-09 email delivery; R-10…R-13 UI/minor

### Security
- Upgraded zod 4.6.7 (GHSA-mrhx-c7xc-m3w5), react-router-dom 7.18.6, vitest 4.1.12, nodemailer 10.6 — `npm audit`: 0 vulnerabilities

### Migrations in this release
`0001_foundation` `0002_organization_hr` `0003_workforce` `0004_payroll` `0005_operations` `0006_commercial` `0007_ai_security` `0008_reference_data`
