# RSC Security Management System

ระบบบริหารงานรักษาความปลอดภัยครบวงจรของ **บริษัท รักษาความปลอดภัย รวมพล เซฟตี้ คอนโทรล จำกัด** (RSC Security / Raumpol Safety Control Co., Ltd.)
ลูกค้าและโครงการ • สัญญา • พนักงาน • ตารางเวร • ลงเวลา GPS • เงินเบิก • Payroll • Incident • ตรวจจุด • รายงาน • QC/Corrective Action • อุปกรณ์ • CRM • Costing/ใบเสนอราคา • Invoice/ลูกหนี้ • Executive Dashboard • AI Security Integration • RBAC + Audit Log

## Quick start (development)

```bash
# 1) Requirements: Node 22, PostgreSQL 14+ (16 recommended)
npm ci
cp .env.example .env           # set DATABASE_URL, SESSION_SECRET, PII_ENCRYPTION_KEY (openssl rand -hex 32)
                               # dev: NODE_ENV=development, APP_BASE_URL=http://localhost:3000, ALLOW_DEMO_SEED=true
set -a; . ./.env; set +a
npm run migrate                # creates schema (8 migrations)
npm run seed:demo              # optional demo data (refuses NODE_ENV=production)
npm run dev:server             # API on :3000
npm run dev:web                # UI on :5173 (proxy /api -> :3000)
```

Production build: `npm run build && npm start` (server serves the built SPA). See **DEPLOYMENT.md**.

## Commands

| Command | Purpose |
|---|---|
| `npm run typecheck` | TypeScript (server + web) |
| `npm run lint` | ESLint |
| `npm test` | Unit + integration tests (needs `TEST_DATABASE_ADMIN_URL`, creates & drops a temp DB) |
| `npm run build` | Production build (server → `server/dist`, web → `web/dist`) |
| `npm run test:e2e` | Browser E2E (Playwright) against a running server with demo data (`BASE_URL`) |
| `npm run migrate` / `migrate:prod` | Apply migrations (dev via tsx / prod via dist) |
| `npm run create-admin` / `create-admin:prod` | Create first Super Admin (`ADMIN_EMAIL`, optional `ADMIN_PASSWORD`) |
| `npm run seed:demo` | Demo data (needs `ALLOW_DEMO_SEED=true`, never in production) |
| `scripts/backup.sh`, `scripts/restore.sh` | Backup/restore DB + files (DATA_BACKUP_RESTORE.md) |
| `scripts/smoke.sh` | Post-deployment smoke test |
| `npm run preflight` / `preflight:prod` | Pre-deployment environment checks (no secrets printed) |
| `scripts/deploy-staging.sh` | Staging deploy: preflight → backup → migrate → admin → up → smoke |
| `npm run payroll-report:prod -- <RUN_NO>` | Payroll reconciliation CSV for parallel run |

## Demo accounts (demo seed only)

Password for all: `Demo@12345` — `admin`, `executive`, `ops`, `area`, `inspector`, `supervisor`, `guard`, `hr`, `payroll`, `accountant`, `sales`, `client`, `ai` `@demo.rsc.local`

## Documentation

| Document | Content |
|---|---|
| [HANDOVER.md](HANDOVER.md) | เอกสารส่งมอบ (ภาพรวม, โมดูล, Route, ติดตั้ง, Deploy, Rollback, SOP) |
| [ADMIN_MANUAL.md](ADMIN_MANUAL.md) / [USER_MANUAL.md](USER_MANUAL.md) | คู่มือผู้ดูแล / ผู้ใช้ |
| [GO_LIVE_CHECKLIST.md](GO_LIVE_CHECKLIST.md) | Checklist ก่อนเปิดใช้งานจริง |
| [STAGING_RUNBOOK.md](STAGING_RUNBOOK.md) | ขั้นตอน Deploy Staging + เตรียม Pilot (ซ้อมแล้ว) |
| [LEGAL_COMPLIANCE_CHECKLIST.md](LEGAL_COMPLIANCE_CHECKLIST.md) | รายการยืนยันกฎหมาย/อัตราที่ HR-บัญชี-กฎหมายต้องลงนาม |
| [PAYROLL_VERIFICATION.md](PAYROLL_VERIFICATION.md) | ขั้นตอน Payroll parallel run + รายงานกระทบยอด |
| [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) / [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) | สถาปัตยกรรม / ฐานข้อมูล |
| [PERMISSION_MATRIX.md](PERMISSION_MATRIX.md) | สิทธิ์ตามบทบาท (สร้างจาก DB) |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Deploy, credentials, rollback, smoke test |
| [DATA_BACKUP_RESTORE.md](DATA_BACKUP_RESTORE.md) | สำรอง/กู้คืนข้อมูล |
| [SECURITY_CHECKLIST.md](SECURITY_CHECKLIST.md) | มาตรการความปลอดภัย |
| [TEST_REPORT.md](TEST_REPORT.md) / [AUDIT_REPORT.md](AUDIT_REPORT.md) / [REPAIR_REPORT.md](REPAIR_REPORT.md) | ผลทดสอบ / ผลตรวจ QA-Security / รายการแก้ไข |
| [BUILD_STATUS.md](BUILD_STATUS.md) / [CHANGELOG.md](CHANGELOG.md) | สถานะงาน / ประวัติเวอร์ชัน |
| [ASSUMPTIONS.md](ASSUMPTIONS.md) / [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) | สมมติฐาน / ข้อจำกัด |
