# REPAIR REPORT

> ปัญหาที่พบจากการตรวจแบบ Evidence-based (TODO/mock/hard-code scan, ปุ่ม/ฟอร์ม/Dashboard, Permission, FK/Transaction, Error handling, Responsive, Typecheck/Test/Build) และการแก้ไข

## Evidence scan results (ก่อนแก้)

| Scan | Command | Result |
|---|---|---|
| TODO/FIXME/XXX/HACK | `grep -rnE "TODO|FIXME|XXX|HACK" server/src web/src scripts` | 0 |
| mock/fake/dummy/lorem | `grep -rniE "mock|fake|dummy|lorem" server/src web/src` | 1 ที่ตั้งใจ (`dummyHash` ป้องกัน timing attack ตอน login) |
| console.* ใน runtime | `grep -rn "console\." server/src web/src` | เฉพาะ CLI (`migrate-cli`, `create-admin`) และ pg pool error |
| Hard-coded dashboard values | grep `value={<literal>}` ใน dashboard | 0 — ทุก KPI มาจาก `/api/dashboard` (SQL) |
| ปุ่มทุกปุ่มมี action | ปุ่มทั้งหมดใน ResourcePage สร้างจาก config (`actions`→ endpoint จริง) + E2E กดสร้าง/บันทึก/ค้นหา | ไม่พบปุ่มว่าง |
| Form บันทึก DB จริง | ทุก form ใช้ `ResourceForm` → POST/PATCH API → DB; E2E ยืนยันข้อมูลปรากฏหลังบันทึก | ผ่าน |
| Secrets | grep pattern key/secret/password/token | พบ 1: รหัสผ่าน DB dev ใน test setup (R-07) |

## Repairs

| ID | ปัญหา | สาเหตุ | วิธีแก้ | ไฟล์ที่แก้ | Test ที่ยืนยัน | ก่อน → หลัง |
|---|---|---|---|---|---|---|
| R-01 | Dashboard Margin เดือนปัจจุบัน 97.4% (ผิด) | รายได้นับตาม `issue_date` (ใบแจ้งหนี้งวด ต.ค. ออก 1 พ.ย.) แต่ต้นทุนนับตาม `period_start` ของ Payroll | รับรู้รายได้ตาม `coalesce(period_start, issue_date)`; เพิ่ม `labour_cost_final` + แถบเตือนเมื่อเดือนนั้นยังไม่มี Payroll อนุมัติ | `server/src/modules/dashboard.ts`, `web/src/pages/dashboard.tsx` | `platform.test.ts` (revenue = SQL, labour_cost_final), E2E dashboard | Nov: รายได้ 1,375,000 ต้นทุน 0 → Oct: รายได้และต้นทุนอยู่เดือนเดียวกัน; Nov แสดงคำเตือน |
| R-02 | zod advisory (High) | zod 3.25 | อัปเกรด zod 4.6.7; แปล issue format ใหม่เป็นไทย (`invalid_format`, `invalid_value`, `invalid_union` → ข้อความเฉพาะเจาะจงของ branch); refined schemas กำหนด `updateSchema` ชัดเจน + fail-fast ตอน start | `package.json`, `server/src/lib/errors.ts`, `server/src/lib/resource.ts`, `server/src/modules/{org,hr,workforce,attendance}.ts` | test ทั้งชุด 116/116 (รวมข้อความไทย `จำเป็นต้องระบุ`, checksum) | `npm audit`: 1 high → 0 |
| R-03 | Rate limit ผิดหน่วย + ทำงานหลังค้น DB | `@fastify/rate-limit` default key = IP; hook ระดับ route ทำงานหลัง app-level `onRequest` session hook | `keyGenerator` = hash ของ session token (ไม่มี session ใช้ IP); ย้าย session hook ไป `preValidation` | `server/src/app.ts`, `server/src/lib/session.ts`, `server/src/config.ts`, `.env.example` | `ratelimit.test.ts` (2 sessions แยก bucket, anonymous ถูกจำกัด) | E2E crawl เคยได้ 429 ×4 → 0 |
| R-04 | หน้าเว็บ logout เองเมื่อ API ช้า/429 | `AuthProvider.refresh` ตั้ง `me=null` ทุก error | ล้าง session เฉพาะ 401; error ชั่วคราว retry backoff 1-2-4-8 วินาที | `web/src/lib/auth.tsx` | E2E crawl 3 หน้าที่เคยว่าง → ผ่าน | 84/88 → 88/88 |
| R-05 | ตรวจทาน Payroll ไม่ได้ ("ยอดสุทธิติดลบ") | auto-attach เงินเบิกเก่าให้พนักงานที่ไม่มีการลงเวลาในงวด | attach เฉพาะพนักงานที่มี attendance ในงวดหรือเป็นรายเดือน; เงินเบิกที่เหลือรอรอบถัดไป | `server/src/modules/payroll.ts` | `payroll.test.ts` regression + lifecycle | review 422 → 200; net < 0 = 0 ราย |
| R-06 | Dropdown "โหลดตัวเลือกไม่สำเร็จ" | ใช้ `/api/sites`, `/api/employees` ที่ต้องมีสิทธิ์อ่านเต็ม | เพิ่ม `/api/lookups/sites`, `/api/lookups/employees` (ฟิลด์น้อย, กรองตาม Data Scope) | `server/src/modules/system.ts`, `web/src/resources/index.tsx` | `rbac-scope.test.ts` (guard เห็น S01 + ตนเองเท่านั้น), E2E guard routes | guard: broken select → ปกติ |
| R-07 | Secret ใน source | default connection string ใน `global-setup.ts` | บังคับ `TEST_DATABASE_ADMIN_URL` | `server/test/global-setup.ts` | `npm test` ด้วย env | grep secret = 0 |
| R-08 | react-router / vitest advisories | เวอร์ชันเก่า | react-router-dom 7.18.6, vitest 4.1.12 (+ `.npmrc legacy-peer-deps` แก้ npm resolver bug) | `package.json`, `vitest.config.ts`, `.npmrc` | typecheck, test, E2E | audit 3 → 0 |
| R-09 | Reset email ไม่ถูกส่ง | มีแต่ outbox insert | `mailer.ts` (nodemailer, retry ≤5, purge body ที่มีลิงก์หลังส่ง/1 วัน) + interval ใน `index.ts` | `server/src/lib/mailer.ts`, `server/src/index.ts` | `jobs.test.ts` | ไม่มีการส่ง → ส่ง/ลองใหม่/purge |
| R-10 | ปุ่มบนมือถือล้น | ข้อความยาวใน header | ข้อความสั้น/ไอคอนบนจอเล็ก + `whitespace-nowrap` | `web/src/components/Layout.tsx` | E2E overflow checks, screenshot | 3 บรรทัด → 1 บรรทัด |
| R-11 | ไม่มีช่อง Checklist | FieldDef ไม่มีชนิด list | ฟิลด์ `checklist` พร้อมค่าเริ่มต้น 6 หัวข้อ, คะแนนคำนวณฝั่ง server | `web/src/components/resource.tsx`, `web/src/resources/index.tsx` | E2E inspection 4/6 → 66.67 | — |
| R-12 | ไม่มีหน้าสาขา | ขาด config | `branchesConfig` + route + เมนู | `web/src/resources/index.tsx`, `web/src/App.tsx`, `web/src/components/Layout.tsx` | E2E route `/branches` | — |
| R-15 | **Critical** — PATCH reset ฟิลด์ที่ไม่ได้ส่ง | zod 4 ใส่ค่า `.default()` ให้ฟิลด์ใน `.partial()` ด้วย; engine เขียนทุก key ที่ parse ได้ | `updateRow` เขียนเฉพาะ key ที่ client ส่งมาจริง (กรองด้วย raw body) | `server/src/lib/resource.ts` | `compliance.test.ts` (PATCH phone → ค่าแรง/เบี้ย/สถานะ/SSO ไม่เปลี่ยน; client credit term ไม่เปลี่ยน) | ค่าแรงถูก reset เป็น 0 → คงเดิม |
| C1 | ใบอนุญาต รปภ. หมดอายุยังจัดเวรได้ | ไม่มีการตรวจตอนจัดเวร | ตรวจใน `checkHourLimits` ทุกเส้นทาง (จัดเวร/สร้างกลุ่ม/คนแทน/สลับเวร), override ไม่ได้; `license_check_mode` 0/1/2 | `server/src/modules/workforce.ts`, `server/migrations/0009_compliance_settings.sql` | `compliance.test.ts` C1 | จัดได้ → 422 LICENSE_EXPIRED |
| C2 | ไม่มีวันหยุดประจำสัปดาห์ | ไม่มีการนับวันติดต่อกัน | นับวันทำงานติดต่อกัน (ทั้งก่อนและหลังวันที่จัด) เกิน `max_consecutive_work_days` ต้อง override | `server/src/modules/workforce.ts` | `compliance.test.ts` C2 (รวมกรณีเติมช่องว่าง) | 7 วันได้ → 422 |
| C3 | ค่าแรงต่ำกว่าขั้นต่ำ | `min_daily_wage` ไม่ถูกใช้ | ตรวจตอนบันทึกพนักงาน + `below_min_wage` ใน calc_detail + Review gate | `server/src/modules/hr.ts`, `server/src/domain/payroll-calc.ts`, `server/src/modules/payroll.ts` | `compliance.test.ts` C3, `domain.test.ts` | บันทึก/อนุมัติได้ → ถูกบล็อก |
| C4 | ฐาน ปกส. ไม่รวม OT (ตีความได้ 2 แบบ) | hard-code | ค่าตั้ง `sso_include_ot` (default 0) + แสดงใน calc_detail | `server/src/domain/payroll-calc.ts` | `domain.test.ts` (520 vs 875 บาท) | — |
| R-17 | CI แดง: ชำระครบแล้วแต่ GET ยังได้ `partially_paid` | `reply.send()` ถูกเรียก **ภายใน** callback ของ `withTx()` → response ออกก่อน `COMMIT`; ถ้า COMMIT fail client ยังได้ 201 | ตั้ง status แล้ว `return` payload ให้ Fastify ส่งหลัง `withTx()` commit แล้ว (9 จุด) | `server/src/modules/{billing,payroll,org,sales,workforce,quality,ai}.ts` | `tx-commit.test.ts`: COMMIT fail → 422 + ไม่มีแถว, read-after-write, static guard สแกน `server/src` | 3/3 fail → 3/3 pass; CI race หาย |
| R-16 | Caddy restart loop ตอนซ้อม deploy | `email` directive ว่าง | บังคับ `ACME_EMAIL`; volume ไฟล์เป็น external | `deploy/staging/compose.yml`, `scripts/deploy-staging.sh` | ซ้อม deploy รอบ 2 ผ่าน | 502/restart → SUCCESS |
| R-18 | **High (security)** — staging จะมีบัญชีทดสอบรหัสสาธารณะ | seed ใช้รหัส `Demo@12345` ที่อยู่ใน repo, `must_change_password=false`; เดิม staging ห้ามมีข้อมูลทดสอบ (preflight FAIL) แต่ต้องการ staging พร้อมข้อมูลทดสอบ | `DEPLOY_ENV` (fail-safe = production), seed บน staging บังคับ `SEED_DEMO_PASSWORD` ลับ ≥16 ตัว, production ปฏิเสธเสมอ, preflight staging = WARN / production = FAIL, `scripts/seed-staging.sh` | `server/src/config.ts`, `server/src/seed/seed-demo.ts` (ย้ายจาก `server/seed/`), `server/src/cli/preflight.ts`, `scripts/seed-staging.sh`, `deploy/staging/staging.env.template` | `domain.test.ts` (seed guard 5 tests) + ซ้อมจริงบน PostgreSQL: production ปฏิเสธ, รหัสสาธารณะใช้ไม่ได้ | รหัสสาธารณะบนเว็บจริง → รหัสลับจาก Secret Manager |
| R-19 | **High (กฎหมาย)** — อัตรา OT ไม่ตรงกฎที่มีผล | กฎกระทรวง OT งานเฝ้าดูแลสถานที่ พ.ศ. 2568 มีผล 24 เม.ย. 2569 (1.25/2.5 เท่า) แต่เอกสารอ้าง ม.61/63 (1.5/3); ตั้ง `ot_multiplier` ต่ำกว่าขั้นต่ำได้; ฟอร์มคำขอ OT ใส่ 1.25 ไม่ได้ (step 0.5) | ขั้นต่ำ 1.25 ที่ API ค่าตั้ง, step 0.25, วิธีเติม OT วันหยุด (L6) | `server/src/modules/system.ts`, `web/src/resources/index.tsx`, LEGAL L6 | `compliance.test.ts` (1.2 → 422, 1.25 → 201), `domain.test.ts` (วันหยุด 12 ชม. = 1,300 บาท) | ตั้ง 1.0 ได้ → ปฏิเสธ |
| R-20 | Medium (กฎหมาย) — เพดานประกันสังคมปี 2572+ ไม่มี | migration มีถึง 17,500 เท่านั้น | migration `0010` เพิ่ม 20,000 (2029-01-01) และ 23,000 (2032-01-01) | `server/migrations/0010_legal_rates_2569.sql` | `compliance.test.ts` (6 วันที่ขอบ) | 17,500 ตลอดไป → ตามกฎกระทรวง |
| R-14 | พนักงานลาออกยัง login ได้ | สถานะ HR ไม่เชื่อมกับบัญชีผู้ใช้ | `afterWrite` ของ employees: resigned/blacklisted → ปิดบัญชี + revoke session + audit | `server/src/modules/hr.ts` | `workforce.test.ts` (session → 401 หลังลาออก) | login ได้ → ถูกปิดทันที |
| R-13 | pg deprecation warning ระหว่างคำนวณ Payroll | `Promise.all` บน transaction client เดียว | query ตามลำดับ | `server/src/modules/payroll.ts` | seed + payroll tests | warning → none |

## Refactor ที่ทำเพื่อลดโค้ดซ้ำ (ไม่เปลี่ยนพฤติกรรม)

- CRUD ทุกโมดูลผ่าน `defineResource/registerResource` (41 resources) แทนการเขียน route ซ้ำ
- Workflow approve/reject/cancel ทุกโมดูลผ่าน `registerTransition` (44 transitions) — บันทึก approvals + audit + SoD จุดเดียว
- UI ทุกรายการใช้ `ResourcePage` (list/search/filter/sort/export/form/actions/attachments/history) แทนหน้าเฉพาะ
