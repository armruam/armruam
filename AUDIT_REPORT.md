# AUDIT REPORT — Independent QA & Security Audit

> Scope: code, database, UI and test evidence of RSC Security Management System as of commit on branch `claude/rsc-security-system-continuation-owcohv` (2026-11-19).
> Principle: a check is marked **ผ่าน** only when a test/command was actually executed; evidence is listed per item.

## 1. สิ่งที่ตรวจ / วิธีตรวจ / ผลจริง

| # | สิ่งที่ตรวจ | วิธีตรวจ | ผลจริง | หลักฐาน |
|---|---|---|---|---|
| 1 | ทุก Route เปิดได้ | Playwright crawl ทุกลิงก์ในเมนู (admin 52 routes + guard 17 routes บนมือถือ) ตรวจ h1, ไม่ blank/404/error, ไม่มี JS console error | ผ่าน 52/52 + 17/17 | `test-results/e2e/results.json` |
| 2 | Navigation ไม่มี Dead Link | ลิงก์ทั้งหมดใน `NAV` ตรงกับ Route ใน `App.tsx`; crawl ไม่พบ `not-found` | ผ่าน | E2E |
| 3 | CRUD สำคัญทำงานครบ | Integration tests: employees, schedules, advances, payroll runs, incidents, invoices, quotations, clients (UI) | ผ่าน | `workforce/payroll/billing/operations.test.ts`, E2E create client |
| 4 | Permission ถูกบังคับที่ Backend | เรียก API ตรงด้วย 9 บทบาท 14 กรณี + write ที่ไม่มีสิทธิ์ | ผ่าน (403 ทุกกรณีที่ต้องปฏิเสธ) | `rbac-scope.test.ts` |
| 5 | ไม่เข้าถึงข้อมูลข้ามโครงการโดยแก้ URL | Area manager / client / guard ขอ ID ของหน่วยงานอื่นทั้ง GET/PATCH/สร้าง | ผ่าน (404/403) | `rbac-scope.test.ts`, ไฟล์แนบ `operations.test.ts` |
| 6 | Payroll ไม่หักเงินเบิกซ้ำ | ผูกซ้ำผ่าน API, UPDATE ตรงใน DB, รอบ regular ซ้ำงวด, Reverse แล้วคำนวณใหม่ | ผ่าน (หักครั้งเดียวเสมอ) | `payroll.test.ts` |
| 7 | ตารางเวรไม่ซ้อน | API + INSERT ตรง → exclusion constraint | ผ่าน | `workforce.test.ts` |
| 8 | Invoice Number ไม่ซ้ำ | ออกเอกสาร 8 ใบพร้อมกัน + INSERT ซ้ำตรง DB | ผ่าน | `billing.test.ts` |
| 9 | Approval/Reversal มี Audit Log | ตรวจตาราง `approvals` และ `audit_logs` (actor, IP, session, reason) | ผ่าน | `payroll.test.ts`, `platform.test.ts` |
| 10 | Upload ป้องกันไฟล์อันตราย | EXE ปลอมเป็น JPG, SVG, HTML, นามสกุลไม่ตรงเนื้อหา | ผ่าน (400 ทุกกรณี) | `operations.test.ts` |
| 11 | Private File ไม่เปิด Public | ไฟล์อยู่นอก web root, ต้องมี session + signed URL 5 นาทีผูกผู้ใช้ + สิทธิ์รายการต้นทาง; response มี CSP sandbox | ผ่าน | `operations.test.ts` |
| 12 | Form มี Validation | ข้อความไทยจาก zod ทั้งฝั่ง server, required ฝั่ง client, error ระดับ field | ผ่าน | `workforce.test.ts`, E2E |
| 13 | Dashboard ใช้ข้อมูลจริง | เทียบค่า API กับ SQL ตรง; scan ไม่พบค่า hard-code | ผ่าน (หลังแก้ R-01) | `platform.test.ts`, grep |
| 14 | Mobile Layout ใช้งานได้ | Pixel 7 / iPad viewport ตรวจ horizontal overflow ทุกหน้าของ guard | ผ่าน (หลังแก้ R-05) | E2E + screenshots |
| 15 | Empty/Loading/Error/Permission State | Component กลาง `Loading/EmptyState/ErrorState/Forbidden` ใช้ใน ResourcePage และทุกหน้าเฉพาะ; E2E ตรวจ Forbidden | ผ่าน | `web/src/components/ui.tsx`, E2E |
| 16 | Migration ใช้กับฐานข้อมูลใหม่ได้ | ทุกการรัน test สร้าง DB ใหม่ + migrate; `migrate:prod` บน DB ว่าง; Docker container | ผ่าน | global-setup, TEST_REPORT |
| 17 | Backup/Restore มีขั้นตอนชัดเจน | รัน `backup.sh` → `restore.sh` เข้า DB ใหม่ ตรวจจำนวนแถว | ผ่าน | DATA_BACKUP_RESTORE.md |
| 18 | Production Build ผ่าน | `npm run build`, clean `npm ci`, Docker build | ผ่าน | TEST_REPORT |
| 19 | ไม่มี Secret ใน Source Code | grep รูปแบบ key/secret/password/token; `.env` ใน `.gitignore`; ลบรหัสผ่าน DB ที่ hard-code ใน test setup (R-07) | ผ่าน (เหลือเฉพาะ fixture ใน test/seed ที่ระบุว่า demo) | grep output |
| 20 | ไม่มี PII ใน Log โดยไม่จำเป็น | logger serializer ไม่บันทึก body/query; redact cookie/csrf/signature; grep log หลัง E2E ไม่พบอีเมล/รหัสผ่าน/เลขบัตร | ผ่าน | `app.ts`, `/tmp` log grep = 0 |

## 2. ปัญหาที่พบ (ระดับความรุนแรง) และสถานะ

| ID | Severity | ปัญหา | สถานะ |
|---|---|---|---|
| R-01 | **High** | Dashboard รับรู้รายได้ตามวันออกเอกสาร แต่ต้นทุนตามงวด Payroll → Margin เดือนปัจจุบันเพี้ยน (97.4%) อาจทำให้ผู้บริหารตัดสินใจผิด | ✅ แก้แล้ว |
| R-02 | **High** | `zod` < 4.6.6 มีช่องโหว่ memory exhaustion (GHSA-mrhx-c7xc-m3w5) | ✅ อัปเกรด zod 4.6.7 |
| R-03 | **High** | Rate limit นับต่อ IP (สำนักงาน/NAT ใช้ IP เดียว = ผู้ใช้ทั้งออฟฟิศถูกบล็อก) และทำงานหลังการค้น session ใน DB (cookie ปลอมยิง DB ได้ไม่จำกัด) | ✅ แก้แล้ว |
| R-04 | Medium | Frontend logout ผู้ใช้เมื่อ `/auth/me` ได้ 429/5xx ชั่วคราว | ✅ แก้แล้ว |
| R-05 | Medium | Payroll auto-attach เงินเบิกให้พนักงานที่ไม่มีรายได้ในงวด → ยอดสุทธิติดลบ → ตรวจทานรอบไม่ได้ | ✅ แก้แล้ว + regression test |
| R-06 | Medium | Dropdown หน่วยงาน/พนักงานโหลดล้มเหลวสำหรับบทบาทที่ไม่มี `sites:read`/`employees:read` (เช่น รปภ.) | ✅ เพิ่ม scoped lookup API |
| R-07 | Medium | รหัสผ่าน DB dev hard-code ใน test setup | ✅ ย้ายไป env var |
| R-08 | Medium | `react-router` < 7.18 open redirect advisory; `vitest` 3 (dev) critical advisory | ✅ อัปเกรด |
| R-09 | Medium | อีเมลรีเซ็ตรหัสผ่านถูก queue แต่ไม่มีตัวส่ง; ลิงก์ (secret) ค้างใน DB | ✅ เพิ่ม SMTP outbox worker + purge |
| R-10 | Low | ปุ่มออกจากระบบบนมือถือตัดบรรทัด 3 ชั้น | ✅ แก้แล้ว |
| R-11 | Low | ฟอร์มตรวจคุณภาพกรอก Checklist ไม่ได้ (API รองรับแต่ UI ไม่มี) | ✅ เพิ่ม Checklist editor |
| R-12 | Low | ไม่มีเมนูจัดการสาขา (API มีแล้ว) | ✅ เพิ่มหน้า |
| R-15 | **Critical** | หลังอัปเกรด zod 4: PATCH ที่ส่งเพียงบางฟิลด์ทำให้ฟิลด์ที่ไม่ได้ส่งถูก reset เป็นค่า default (เช่น แก้เบอร์โทรพนักงาน → ค่าแรง/เบี้ย = 0, สถานะ = active) — ยังไม่ถูก deploy | ✅ แก้ที่ engine กลาง + regression test |
| C1 | **High** (กฎหมาย) | จัดเวร รปภ. ที่ใบอนุญาตหมดอายุได้ | ✅ ห้ามจัดเวร (ตั้งค่าได้) |
| C2 | **High** (กฎหมาย) | จัดเวรติดต่อกัน 7 วันได้ ไม่มีวันหยุดประจำสัปดาห์ | ✅ ต้อง override พร้อมเหตุผล |
| C3 | **High** (กฎหมาย) | ค่าแรงต่ำกว่าค่าจ้างขั้นต่ำบันทึกได้และจ่ายได้ | ✅ บล็อกตอนบันทึก + Payroll review gate |
| C4 | Medium (ตีความกฎหมาย) | ฐานประกันสังคมรวม OT หรือไม่ | ✅ ตั้งค่าได้ `sso_include_ot` + ต้องให้ฝ่ายกฎหมายยืนยัน (LEGAL L3) |
| R-17 | **High** | 9 endpoints (สร้างใบแจ้งหนี้, รับชำระ, Reversal/Adjustment Payroll, สร้างเวอร์ชันสัญญา/ใบเสนอราคา, จัดคนแทน, มอบอุปกรณ์, AI→Incident) ส่ง 201 **ก่อน COMMIT** — ถ้า COMMIT ล้มเหลว ผู้ใช้เห็น "สำเร็จ" แต่ข้อมูลหาย, และอ่านทันทีอาจได้ค่าเก่า (พบจาก CI) | ✅ ส่ง response หลัง COMMIT + static guard test |
| R-18 | **High** | บัญชีข้อมูลทดสอบใช้รหัสสาธารณะใน repo — ถ้าโหลดลง staging ที่เปิดบนอินเทอร์เน็ต ใครก็ login เป็น admin ได้ | ✅ staging ต้องใช้รหัสลับจาก Secret Manager; production ปฏิเสธเสมอ |
| R-19 | **High** (กฎหมาย) | อัตรา OT ตามกฎกระทรวงงานเฝ้าดูแลสถานที่ พ.ศ. 2568 (มีผล 24 เม.ย. 2569) ยังไม่สะท้อนในระบบ/เอกสาร; ตั้ง OT ต่ำกว่าขั้นต่ำได้ | ✅ ขั้นต่ำ 1.25 บังคับที่ API + วิธีเติม OT วันหยุด 2.5 เท่า |
| R-20 | Medium (กฎหมาย) | เพดานค่าจ้างประกันสังคม 2572–2574 / 2575+ ไม่มีในระบบ | ✅ migration 0010 |
| R-16 | Medium | ไฟล์ deploy staging: Caddy ไม่ start เมื่อ ACME_EMAIL ว่าง (พบตอนซ้อม) | ✅ บังคับระบุ |
| R-14 | **High** | พนักงานที่ลาออก/Blacklist ยัง login ได้จนกว่า admin จะปิดเอง | ✅ ปิดบัญชีอัตโนมัติ + revoke session |
| R-13 | Low | Concurrent queries บน transaction client (pg deprecation) ใน Payroll calculate | ✅ แก้เป็น sequential |

ไม่เหลือ Critical/High ที่ยังไม่แก้ (ดู REPAIR_REPORT.md สำหรับสาเหตุ/วิธีแก้/ผลก่อน-หลัง)

## 3. ไฟล์ที่แก้จากการตรวจ

`server/src/modules/dashboard.ts`, `web/src/pages/dashboard.tsx`, `server/src/app.ts`, `server/src/lib/session.ts`, `server/src/config.ts`, `web/src/lib/auth.tsx`, `server/src/modules/payroll.ts`, `server/src/modules/system.ts`, `web/src/resources/index.tsx`, `web/src/components/resource.tsx`, `web/src/components/Layout.tsx`, `web/src/App.tsx`, `server/src/lib/errors.ts`, `server/src/lib/resource.ts`, `server/src/modules/{org,hr,workforce,attendance}.ts`, `server/src/lib/mailer.ts`, `server/src/index.ts`, `server/test/global-setup.ts`, `package.json`, `.npmrc`

## 4. Test ที่รันหลังแก้ (Regression)

`npm run typecheck` ✅ • `npm run lint` ✅ • `npm test` 127/127 ✅ (2026-11-29) • `npm run test:e2e` 88/88 ✅ • `scripts/smoke.sh` 13/13 ✅ • `npm audit` 0 ✅ • Docker build/run ✅

## 5. สิ่งที่ยังติดข้อจำกัด

ดู KNOWN_LIMITATIONS.md — สรุป: ยังไม่ได้ทดสอบ SMTP/AI vendor/อุปกรณ์มือถือจริง, rate-limit และ file storage เป็นแบบ single instance, ภาษี/ประกันสังคมเป็นค่าตั้งที่ต้องยืนยันกฎหมายก่อนใช้จริง, push ไป GitHub ถูกปฏิเสธ (403) ใน environment นี้
