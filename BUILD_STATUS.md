# BUILD STATUS

_Last updated: 2026-11-29 (Asia/Bangkok) — `main` (base) + working branch `claude/rsc-security-system-continuation-owcohv` (PR → main)_

## Phase ปัจจุบัน

**Staging preparation (v0.1.1)** — ซ้อม deploy ครบแล้ว, รอ Credential จากทีม IT
ระดับความพร้อม: **Pilot-ready** — ห้ามเพิ่มฟีเจอร์ใหม่จนกว่า Pilot ผ่าน (คำสั่งผู้ใช้ 2026-11-29)

## Phase summary

| Phase | Scope | Status | Evidence |
|---|---|---|---|
| 0 | ตรวจ Repository & Requirement | ✅ Repo ว่าง (ไม่มี commit/branch/PR/งานเดิม) → เริ่มใหม่ตาม Master Prompt | ASSUMPTIONS A1 |
| 1 | Architecture, Database, Authentication | ✅ | 8 migrations, `auth.test.ts`, `rbac-scope.test.ts` |
| 2 | Organization, Client, Site, Employee | ✅ | `workforce.test.ts`, E2E |
| 3 | Scheduling, Attendance, Workforce | ✅ | `workforce.test.ts` |
| 4 | Daily Advance & Payroll | ✅ | `payroll.test.ts`, `domain.test.ts` |
| 5 | Security Operations & Incident | ✅ | `operations.test.ts` |
| 6 | CRM, Costing, Quotation, Billing | ✅ | `billing.test.ts`, `domain.test.ts` |
| 7 | Equipment, Quality, Corrective Action | ✅ | `operations.test.ts`, E2E |
| 8 | Executive KPI Dashboard | ✅ | `platform.test.ts`, E2E |
| 9 | AI Security Integration Layer | ✅ (adapters + webhook; no real vendor) | `platform.test.ts` |
| 10 | Hardening, Testing, Deployment readiness, Docs | ✅ (QA audit R-01…R-14 fixed) | AUDIT_REPORT, REPAIR_REPORT, TEST_REPORT |
| 11 | Staging prep + Legal/Payroll review (v0.1.1) | ✅ R-15 (Critical) + C1–C4 fixed, preflight, deploy script rehearsed, CI, runbook | STAGING_RUNBOOK, LEGAL_COMPLIANCE_CHECKLIST, PAYROLL_VERIFICATION |

## งานที่เสร็จ (ตรวจด้วยหลักฐาน)

- Backend 41 resources + 44 workflow transitions + 81 custom endpoints; DB 64 tables / 61 triggers
- Frontend 52 menu routes (Thai, responsive, PWA, offline queue)
- Demo seed (ทุก Role, 3 ลูกค้า, 5 โครงการ, 60 พนักงาน, เวร 2 เดือน, attendance, payroll, incident, quotation, invoice, AI event)
- Docs: README, SYSTEM_ARCHITECTURE, DATABASE_SCHEMA, PERMISSION_MATRIX, ASSUMPTIONS, BUILD_STATUS, TEST_REPORT, DEPLOYMENT, CHANGELOG, KNOWN_LIMITATIONS, SECURITY_CHECKLIST, DATA_BACKUP_RESTORE, AUDIT_REPORT, REPAIR_REPORT, HANDOVER, ADMIN_MANUAL, USER_MANUAL, GO_LIVE_CHECKLIST
- Ops: `.env.example`, Dockerfile, docker-compose.yml, backup/restore/smoke/e2e scripts

## งานที่กำลังทำ

- ไม่มี

## งานค้าง / Blockers

| # | Item | Blocker | คำสั่ง/ขั้นตอนแก้ |
|---|---|---|---|
| B1 | ~~Push~~ ✅ แก้แล้ว 2026-11-29 — `main` สร้างจาก commit `f4a4cab`; งานต่อจากนี้ผ่าน PR | — | ตั้ง `main` เป็น default branch ใน GitHub Settings → Branches (ต้องทำโดยเจ้าของ repo) |
| B2 | Staging deploy | รอทีม IT: Managed PostgreSQL, VM + โดเมน, SMTP key ใน Secret Manager, อีเมล Super Admin | STAGING_RUNBOOK.md §1–§5 (`scripts/deploy-staging.sh`) |
| B3 | ยืนยันกฎหมาย/อัตรา (L1–L13 โดยเฉพาะ L3 ฐาน ปกส. รวม OT หรือไม่) | ต้องการการตัดสินใจของ HR/บัญชี/กฎหมาย | LEGAL_COMPLIANCE_CHECKLIST.md ลงนาม |
| B4 | SMTP จริง, AI vendor จริง, อุปกรณ์มือถือจริง | ต้องมีบัญชี/อุปกรณ์ | KNOWN_LIMITATIONS L-05, L-09, L-14 |

## Error ล่าสุด

- ไม่มี error ค้างใน typecheck/lint/test/build/E2E
- ไม่มี (push สำเร็จแล้ว)

## Test ล่าสุด (2026-11-29)

| Check | Result |
|---|---|
| `npm run typecheck` | ✅ |
| `npm run lint` | ✅ 0 problems |
| `npm test` (Vitest, real PostgreSQL) | ✅ **140/140** (12 files: unit 31, integration 109) — 2026-12-24, รวม R-18/R-19/R-20 (seed guard, OT floor 1.25, SSO cap 2572/2575) |
| Staging rehearsal (`deploy-staging.sh`, Docker + Caddy HTTPS) | ✅ SUCCESS (STAGING_RUNBOOK §8) |
| `npm run build` | ✅ |
| `npm audit` | ✅ 0 vulnerabilities |
| E2E Playwright | ✅ **88/88** (2026-12-24, Docker image โหมด staging) |
| `scripts/smoke.sh` | ✅ ALL PASSED (13) |
| Backup → restore new DB | ✅ |
| Docker build + run (production mode) | ✅ healthy |
| PII in server log | ✅ 0 matches |

## Migration ล่าสุด

`0009_compliance_settings.sql` (รวม 9) — ยังไม่เคย apply บน staging/production; migration ถัดไปต้องเป็นไฟล์ใหม่ `0010_*.sql` (ไฟล์ที่ apply แล้วห้ามแก้ — runner ตรวจ checksum)

## คำสั่งถัดไปที่ต้องทำ (สำหรับ Agent/ทีมที่รับช่วง)

```bash
# 0) เตรียม environment
service postgresql start                      # หรือ PostgreSQL ของคุณ
cp .env.example .env && $EDITOR .env          # dev: NODE_ENV=development, APP_BASE_URL=http://localhost:3000, ALLOW_DEMO_SEED=true, TEST_DATABASE_ADMIN_URL=...
npm ci && set -a && . ./.env && set +a
# 1) ยืนยันสถานะ
npm run typecheck && npm run lint && npm test && npm run build
# 2) เมื่อ IT ส่งมอบ Credential (ใน Secret Manager): STAGING_RUNBOOK.md §2–§5 → ./scripts/deploy-staging.sh
# 3) LEGAL_COMPLIANCE_CHECKLIST.md ลงนาม → PAYROLL_VERIFICATION.md parallel run → GO_LIVE_CHECKLIST.md → Pilot 1 หน่วยงาน 30 วัน
# 4) ห้ามเพิ่มฟีเจอร์ใหม่จนกว่า Pilot ผ่าน (backlog: HANDOVER.md §16)
```
