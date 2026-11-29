# GO-LIVE CHECKLIST

> กฎ: "ถ้าไม่มี Test, Audit Log, Backup และผู้รับผิดชอบ ระบบยังไม่ถือว่าพร้อมใช้งานจริง" — ทุกข้อต้องมีผู้ลงชื่อรับรอง

## A. Infrastructure & Security (IT)

- [ ] Staging deploy ตาม **STAGING_RUNBOOK.md** สำเร็จ และ `preflight --strict` ไม่มี FAIL/WARN ที่ยังไม่ยอมรับ

- [ ] Credentials ตาม DEPLOYMENT.md §3 ครบ อยู่ใน secret manager (ไม่มีใน git / chat)
- [ ] `PII_ENCRYPTION_KEY` สำรอง offline 2 ผู้ถือ
- [ ] HTTPS + HSTS, `APP_BASE_URL` = โดเมนจริง, `TRUST_PROXY=true`
- [ ] PostgreSQL managed: private network, SSL, backup อัตโนมัติ + PITR, role แอปไม่ใช่ superuser
- [ ] Storage volume ถาวร + อยู่ใน backup
- [ ] `scripts/backup.sh` ตั้ง cron + ทดสอบ `restore.sh` สำเร็จ 1 ครั้งบนเครื่องจริง (บันทึกวันที่)
- [ ] `npm test` / E2E บน staging ผ่าน, `npm audit` = 0, smoke test ผ่านบน production
- [ ] ไม่มีบัญชี `@demo.rsc.local` ในฐานข้อมูล production
- [ ] SMTP ตั้งค่าและทดสอบรีเซ็ตรหัสผ่านจริง (หรือยอมรับ L-05 และใช้ admin reset)
- [ ] Monitoring: แจ้งเตือนเมื่อ `/api/ready` ≠ 200 และ error rate สูง; log เก็บ ≥ 90 วัน

## B. Configuration (HR / Payroll / Accounting)

- [ ] **LEGAL_COMPLIANCE_CHECKLIST.md ลงนามครบ (L1–L13)** และบันทึกค่าที่ยืนยันในระบบพร้อมเหตุผล
- [ ] Payroll parallel run ตาม **PAYROLL_VERIFICATION.md** ผ่าน (ส่วนต่างที่อธิบายไม่ได้ = 0)
- [ ] `license_check_mode` = 2 หลังนำเข้าข้อมูลใบอนุญาตครบ

- [ ] ตรวจค่าใน ค่าตั้งระบบ → อัตราและสูตร: ค่าแรงขั้นต่ำ, ประกันสังคม (อัตรา/ฐาน/เพดานตามปี), OT, ชั่วโมงสูงสุด, ภาษี, VAT, WHT, วงเงินเบิก, ค่า Costing (ASSUMPTIONS A5–A23)
- [ ] ผลัด (shifts) ตรงกับสัญญาลูกค้า
- [ ] เป้าหมาย KPI เดือนแรก
- [ ] รูปแบบเลขที่เอกสาร (INV/TIV/RC/CN) ได้รับอนุมัติจากฝ่ายบัญชี; ใบกำกับภาษีทางการยังออกจากระบบบัญชีเดิมจนกว่าจะมี template (L-04)

## C. Master data (Operations / HR)

- [ ] สาขา, ลูกค้า (เลขผู้เสียภาษี), หน่วยงาน Pilot 1 แห่ง (พิกัด + รัศมี Geofence ทดสอบหน้างาน)
- [ ] จุดปฏิบัติงาน + อัตรากำลังต่อจุด/ผลัด
- [ ] สัญญา (อนุมัติ/ล็อก) ของหน่วยงาน Pilot
- [ ] พนักงานหน่วยงาน Pilot (เลขบัตร, บัญชี, ใบอนุญาต + วันหมดอายุ, ค่าแรง)
- [ ] ผู้ใช้ตามบทบาท + หน่วยงานที่เข้าถึง; บัญชี รปภ. ผูกพนักงาน; บัญชีลูกค้าผูกลูกค้า
- [ ] Super Admin ≥ 2 คน (break-glass), เปลี่ยนรหัสผ่านชั่วคราวแล้ว
- [ ] จุดตรวจ QR พิมพ์และติดตั้งหน้างาน

## D. Process & People

- [ ] ผู้รับผิดชอบระบบ (System owner), ผู้อนุมัติ Payroll (ไม่ใช่ผู้จัดทำ), ผู้ดูแล Audit Log รายสัปดาห์ — ระบุชื่อ
- [ ] อบรม: รปภ. (ลงเวลา/สแกนจุด/แจ้งเหตุบนมือถือ), หัวหน้าหน่วย, HR, Payroll, บัญชี (USER_MANUAL.md)
- [ ] SOP การรับแจ้งปัญหา (HANDOVER §17) ประกาศใช้
- [ ] แผนสำรองเมื่อระบบล่ม: ใบลงเวลากระดาษ → "ขอแก้ไขเวลา" ภายหลัง

## E. Pilot 30 วัน (1 หน่วยงาน) — วัดผลก่อนขยาย

| ตัวชี้วัด | เป้าหมาย | วิธีวัดในระบบ |
|---|---|---|
| Attendance ครบ | ≥ 98% ของเวร | Dashboard SLA, รายงานการลงเวลา |
| ตารางเวรผิด | 0 เวรซ้อน (ระบบป้องกัน), จัดคนแทนภายใน 1 ชม. | อัตรากำลังขาด, การแจ้งเตือน |
| เงินเดือนตรง | ส่วนต่างกับวิธีเดิม = 0 หลังอธิบายได้ | เทียบ Payroll run กับ Excel เดิม 1 รอบขนาน (parallel run) |
| รายงานส่งครบ | Daily report ทุกผลัด | รายงานประจำวัน filter หน่วยงาน |
| ใช้งานมือถือได้ | ≥ 90% รปภ. ลงเวลาเองได้ | source = online/offline vs manual |
| งานที่บัญชีต้องแก้มือ | บันทึกเป็น backlog | ติดตามใน SOP |

- [ ] Parallel run Payroll 1 รอบกับวิธีเดิม และ HR/บัญชีลงนามรับรองผล
- [ ] ทบทวนผล Pilot และอนุมัติขยายโดยผู้บริหาร
