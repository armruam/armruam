# HANDOVER — RSC Security Management System v0.1.0

> จัดทำจากสถานะจริงของ Repository (branch `claude/rsc-security-system-continuation-owcohv`, 2026-11-19). ทุกฟังก์ชันที่ระบุว่า "พร้อม" มีโค้ดและผลทดสอบรองรับใน TEST_REPORT.md; รายการที่ยังไม่ทดสอบ/ไม่มีระบุไว้ในข้อ 15

## 1. ภาพรวมระบบ

ระบบศูนย์กลางของ บริษัท รักษาความปลอดภัย รวมพล เซฟตี้ คอนโทรล จำกัด (ทะเบียน 0105535087644) สำหรับบริหาร ลูกค้า→โครงการ→สัญญา, พนักงาน→ตารางเวร→ลงเวลา→เงินเบิก→Payroll, งานปฏิบัติการ (Incident, รายงาน, ตรวจจุด, ส่งมอบเวร, บันทึกหน่วยงาน), คุณภาพ (ตรวจ, Corrective Action), อุปกรณ์, การขาย (CRM, Costing, ใบเสนอราคา), บัญชีลูกหนี้ (Invoice, รับชำระ, Aging), Dashboard ผู้บริหาร และ AI Security Integration — ทุก Approve/Unapprove/Delete/Cancel/Edit/Export บันทึก Audit Log

**ระดับความพร้อม:** Demo ✅ • Pilot ✅ (DB จริง + Permission + Backup + Audit + Test) • Production ⏳ ต้องทำ GO_LIVE_CHECKLIST และ Pilot 1 หน่วยงาน 30 วัน

## 2. Technology Stack

| Layer | Technology |
|---|---|
| Frontend | React 18, TypeScript, Vite 6, Tailwind CSS 3, TanStack Query 5, React Router 7, PWA (manifest + service worker), IndexedDB offline queue |
| Backend | Node.js 22, Fastify 5, zod 4, pg, @fastify/helmet/cookie/rate-limit/multipart/cors/static, nodemailer, file-type |
| Database | PostgreSQL 16 (pgcrypto, citext, btree_gist), 8 SQL migrations, 64 tables, 61 triggers |
| Testing | Vitest 4 (unit + integration on real PostgreSQL), Playwright (E2E), shell smoke test |
| Ops | Dockerfile (non-root, healthcheck), docker-compose, backup/restore scripts |

## 3. รายชื่อโมดูล

| # | Module | Key features | Evidence |
|---|---|---|---|
| A | Executive Dashboard | รายได้, ต้นทุน, GP, Net Margin, ลูกค้า/โครงการ, พนักงาน Active, อัตรากำลังขาด, OT, Turnover, Incident, SLA, ลูกหนี้, Pipeline, AI, เป้าหมาย vs จริง, กราฟ 6 เดือน; Filter เดือน/ลูกค้า/หน่วยงาน/พื้นที่/ผู้รับผิดชอบ | `platform.test.ts`, E2E |
| B | CRM & Sales Pipeline | Lead→…→Won/Lost→Mobilization, stage history, เหตุผลชนะ/แพ้, Next action | `billing.test.ts` (quotation flow), E2E route |
| C | Site Survey & Costing | ต้นทุนแรงงาน/OT/ทดแทน/ปกส./สวัสดิการ/เครื่องแบบ/อุปกรณ์/สายตรวจ/Guard Scan/บริหาร/Risk, ราคา = ต้นทุน ÷ (1−Margin), VAT, Break-even, ต่อคน/ต่อจุด | `domain.test.ts`, `billing.test.ts` |
| D | Employee & HR | ข้อมูลครบตาม spec, เข้ารหัสเลขบัตร/บัญชี, เอกสาร/อบรม/ประวัติประจำหน่วย, เตือนเอกสารใกล้หมดอายุ, สถานะ Active/Suspended/Resigned/Blacklisted | `workforce.test.ts`, `jobs.test.ts` |
| E | Scheduling & Workforce | ห้ามเวรซ้อน, จำกัดชั่วโมง, จัดคนแทน, สลับเวร, ลา, OT, สร้างกลุ่ม, อัตรากำลังขาด | `workforce.test.ts` |
| F | Attendance | Check-in/out GPS + รูป + Device + Geofence, สาย/ออกก่อน, แก้ไขเวลาพร้อมอนุมัติ, Offline queue, ปิดงวด | `workforce.test.ts`, E2E (mobile) |
| G | Daily Advance & Payroll | lifecycle ครบตาม spec, Payroll Draft→Reviewed→Approved→Paid→Locked, Reversal/Adjustment, สลิป, CSV โอนเงิน | `payroll.test.ts` |
| H | Security Operations | Daily report, Incident (6 สถานะ, timeline, ปิดต้องอนุมัติ), Guard patrol QR, Handover, Visitor/Vehicle/Contractor/Key/Parcel/Lost&Found/Drill | `operations.test.ts` |
| I | Quality Control | Inspection + checklist score, Corrective Action ปิดได้เมื่อมีหลักฐาน | `operations.test.ts`, E2E |
| J | Equipment & Uniform | In Stock/Assigned/Repair/Lost/Retired, เบิก-คืน, ประวัติ | `operations.test.ts` |
| K | Billing & AR | Billing note/Invoice/Tax invoice/Receipt/Credit note, เลขที่ไม่ซ้ำ, รับชำระ+WHT, Void, ติดตามหนี้, Not Due/Due Soon/Overdue/Disputed/Paid, Aging 0–30/31–60/61–90/>90 | `billing.test.ts` |
| L | AI Security | Vendor/Device/Event, Adapter pattern (5 adapters), HMAC webhook, heartbeat/offline, Ack/Escalate/Resolve/False alarm/Create incident, Command center | `platform.test.ts`, `domain.test.ts` |
| — | Admin | ผู้ใช้/บทบาท/หน่วยงานที่เข้าถึง, Permission matrix, Audit log, ค่าตั้งอัตรา (Effective date), เป้าหมาย KPI, การแจ้งเตือน | `rbac-scope.test.ts`, E2E |

## 4. URL / Route สำคัญ

UI (SPA): `/login`, `/` Dashboard, `/me` งานของฉัน (ลงเวลา), `/me/payslips`, `/clients`, `/sites`, `/contracts`, `/employees`, `/hr/expiring`, `/schedules`, `/schedules/planner`, `/attendance`, `/advances`, `/payroll`, `/payroll/:id`, `/incidents`, `/daily-reports`, `/patrol/scan`, `/inspections`, `/corrective-actions`, `/equipment`, `/crm`, `/quotations`, `/quotations/new`, `/invoices`, `/invoices/:id`, `/ar-aging`, `/ai`, `/ai-events`, `/admin/users`, `/admin/permissions`, `/admin/audit`, `/admin/settings` (ทั้งหมด 52 เมนู — ดู `web/src/components/Layout.tsx`)

API (prefix `/api`): `health`, `ready`, `auth/*` (login, logout, me, change-password, password-reset/*), `admin/users*`, `admin/permission-matrix`, `audit-logs`, `history/:type/:id`, `settings/rates`, `settings/kpi-targets`, `notifications`, `lookups/*`, CRUD resources (`clients`, `sites`, `employees`, `schedules`, `attendance`, `advances`, `payroll-runs`, `incidents`, `invoices`, `quotations`, … 41 resources, each with list/get/create/update/[delete]/[export]), workflow actions `/:resource/:id/:action` (44), `attendance/check-in|check-out`, `patrol/scan`, `schedules/generate|coverage`, `payroll-runs/:id/calculate|reverse|items|export`, `billing/ar-aging`, `costing/preview`, `dashboard`, `files*`, `integrations/ai/:vendor/events|heartbeat`

## 5. User Roles และ Permission

13 บทบาท (Super Admin, Executive, Operations Manager, Area Manager, Inspector, Site Supervisor, Security Guard, HR Officer, Payroll Officer, Accountant, Sales Officer, Client Viewer, AI Monitoring Operator) × 76 สิทธิ์ + Data scope (all / assigned_sites / client / self) — รายละเอียดใน **PERMISSION_MATRIX.md** (สร้างจาก DB)

## 6. วิธีติดตั้ง

```bash
git clone <repo> && cd <repo> && git checkout claude/rsc-security-system-continuation-owcohv
npm ci                       # Node 22
cp .env.example .env         # กรอกค่า (ข้อ 7)
set -a; . ./.env; set +a
npm run build
```
Docker: `docker build -t rsc-sms .` (ดู DEPLOYMENT.md)

## 7. Environment Variables

ตารางครบพร้อมกฎตรวจสอบใน **DEPLOYMENT.md §2**; ไฟล์ตัวอย่างไม่มี secret: **`.env.example`**. ค่าบังคับ: `NODE_ENV`, `DATABASE_URL`, `APP_BASE_URL` (https), `SESSION_SECRET`, `PII_ENCRYPTION_KEY`, `STORAGE_DIR`

## 8. วิธี Migration

```bash
npm run migrate          # dev (tsx)
npm run migrate:prod     # production (compiled) — หรือ docker run ... node server/dist/db/migrate-cli.js
```
Runner ใช้ advisory lock (กันรันซ้อน), ทุกไฟล์ใน transaction, บันทึก checksum (แก้ไฟล์ที่ apply แล้ว = error) — เพิ่ม migration ใหม่เป็นไฟล์ `0009_*.sql` เสมอ

## 9. วิธีสร้าง Admin คนแรก

```bash
ADMIN_EMAIL=it@raumpol.com ADMIN_NAME="ผู้ดูแลระบบ" npm run create-admin:prod
# แสดงรหัสผ่านชั่วคราวครั้งเดียว → login → ระบบบังคับเปลี่ยนรหัสผ่าน
```
รันซ้ำด้วยอีเมลเดิมจะไม่แก้ไขอะไร (exit code 2) — ทดสอบแล้วบน DB ใหม่

## 10. วิธี Backup/Restore

`scripts/backup.sh` / `scripts/restore.sh` — ขั้นตอน, ตารางเวลา, ผล drill จริงใน **DATA_BACKUP_RESTORE.md**

## 11. วิธี Deploy

**DEPLOYMENT.md §4** (build image → backup → migrate → create admin ครั้งแรก → deploy → smoke) + checklist §5

## 12. วิธี Rollback

**DEPLOYMENT.md §6** (redeploy image เดิม / restore DB ลงฐานใหม่ / PITR / rotate secret)

## 13. บัญชี Demo (เฉพาะ `npm run seed:demo`, ห้ามใช้ใน Production)

รหัสผ่านทุกบัญชี `Demo@12345`

| Email | Role | Scope |
|---|---|---|
| admin@demo.rsc.local | Super Admin | ทั้งหมด |
| executive@demo.rsc.local | Executive | ทั้งหมด |
| ops@demo.rsc.local | Operations Manager | ทั้งหมด |
| area@demo.rsc.local | Area Manager | S01, S02 |
| inspector@demo.rsc.local | Inspector | S01–S03 |
| supervisor@demo.rsc.local | Site Supervisor | S01 (ผูกพนักงาน G0001) |
| guard@demo.rsc.local | Security Guard | ตนเอง (G0006 @ S01) |
| hr@demo.rsc.local | HR Officer | ทั้งหมด |
| payroll@demo.rsc.local | Payroll Officer | ทั้งหมด |
| accountant@demo.rsc.local | Accountant | ทั้งหมด |
| sales@demo.rsc.local | Sales Officer | ทั้งหมด |
| client@demo.rsc.local | Client Viewer | ลูกค้า C001 (S01, S02) |
| ai@demo.rsc.local | AI Operator | ทั้งหมด |

Demo data: 3 ลูกค้า, 5 หน่วยงาน, 60 พนักงาน, ตารางเวร 2 เดือน, ~2,500 การลงเวลา, Payroll เดือนก่อน (locked) + เดือนนี้ (draft), เงินเบิก 24, Incident 12, ใบเสนอราคา 4, Invoice 16 (ออกแล้ว 15 + ร่าง 1) + รับชำระ, AI events 24, อุปกรณ์ 40

## 14. Test ที่รันและผลจริง

typecheck ✅ • lint ✅ • unit 23/23 ✅ • integration 107/107 ✅ (รวม 130, 2026-11-29) • staging rehearsal ✅ • E2E Playwright 88/88 ✅ • smoke 13/13 ✅ • backup→restore ✅ • Docker build/run ✅ • clean `npm ci` build ✅ • `npm audit` 0 ✅ — รายละเอียด **TEST_REPORT.md**, ผลตรวจ QA/Security **AUDIT_REPORT.md**, การแก้ไข **REPAIR_REPORT.md**

## 15. Known Limitations

ดู **KNOWN_LIMITATIONS.md** (สำคัญ: L-01 push GitHub ถูกปฏิเสธ, L-02 อัตราตามกฎหมายต้องยืนยัน, L-03 ไม่มีแบบฟอร์มราชการ/ปฏิทินวันหยุด, L-04 ใบกำกับภาษียังไม่ใช่ template ทางการ, L-05 SMTP ยังไม่ทดสอบจริง, L-06/L-07 single instance)

## 16. งานที่ควรทำใน Version ถัดไป (เรียงตามผลกระทบ)

1. Template PDF ใบกำกับภาษี/ใบเสร็จ/ใบเสนอราคาแบบทางการ (+ e-Tax Invoice)
2. ปฏิทินวันหยุดนักขัตฤกษ์ + OT วันหยุดอัตโนมัติ + โควตาวันลา
3. แบบฟอร์ม สปส.1-10, ภ.ง.ด.1, 50 ทวิ, ไฟล์โอนเงินตามรูปแบบธนาคาร
4. LINE/SMS แจ้งเตือน (เหตุวิกฤต, อัตรากำลังขาด, AI critical)
5. สแกน QR ด้วยกล้องในแอป + offline สำหรับรายงาน/Incident
6. Redis rate-limit + S3 storage เพื่อรองรับหลาย instance
7. แปลงใบเสนอราคา Won → สัญญา/หน่วยงานอัตโนมัติ
8. PDPA: consent, retention, data-subject request; เครื่องมือ rotate PII key
9. Adapter ของ vendor AI จริงตามสัญญา

## 17. SOP การรับแจ้งปัญหา

| ขั้น | ผู้รับผิดชอบ | เวลา | การดำเนินการ |
|---|---|---|---|
| 1. รับแจ้ง | Help desk / IT (สายด่วน 02-446-6400) | ทันที | บันทึก: ผู้แจ้ง, บทบาท, หน่วยงาน, หน้าจอ/URL, เวลา, ข้อความ error และ **Request ID** (แสดงใน error 500), screenshot |
| 2. จัดระดับ | IT | 15 นาที | **P1** ระบบล่ม/ลงเวลาไม่ได้ทั้งหน่วยงาน/ข้อมูลรั่ว • **P2** โมดูลเงิน (Payroll/Invoice) ผิด • **P3** ฟังก์ชันอื่นใช้ไม่ได้ • **P4** คำถาม/ปรับปรุง |
| 3. ตรวจเบื้องต้น | IT | P1 30 นาที, P2 4 ชม., P3 1 วันทำการ | `/api/ready`, log ตาม Request ID, Audit Log ของรายการ, สิทธิ์/Data scope ของผู้ใช้ |
| 4. แก้ไขชั่วคราว | IT + หัวหน้าหน่วย | — | ลงเวลาไม่ได้ → ใช้ offline queue หรือบันทึกกระดาษแล้ว "ขอแก้ไขเวลา"; Payroll ผิด → ห้ามแก้ตรง ใช้ Reverse/Adjustment |
| 5. แก้ถาวร | ผู้พัฒนา | ตาม SLA | branch + test + regression (`npm test`, E2E) + migration ใหม่ถ้าจำเป็น → release ตาม DEPLOYMENT.md |
| 6. ปิดงาน | IT | — | แจ้งผู้แจ้ง, บันทึกสาเหตุ/วิธีแก้, เพิ่ม test ป้องกันซ้ำ, ทบทวนใน CHANGELOG |
| เหตุด้านความปลอดภัย | IT + ผู้บริหาร | ทันที | ปิดบัญชีที่เกี่ยวข้อง, rotate secret, ตรวจ Audit Log (`view_sensitive`, `export`), แจ้ง DPO/สำนักงาน PDPC ภายใน 72 ชม. หากข้อมูลส่วนบุคคลรั่ว |

## 18. Checklist ก่อนเปิดใช้งานจริง

ดู **GO_LIVE_CHECKLIST.md**
