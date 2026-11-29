-- 0009_compliance_settings.sql
-- Labour-law / licensing compliance switches (effective-dated, editable in Settings).
-- Values chosen conservatively; HR/Legal must confirm before go-live (LEGAL_COMPLIANCE_CHECKLIST.md).

INSERT INTO settings_rates (key, value, effective_from, description) VALUES
  ('license_check_mode',        1, '2025-01-01',
   'ตรวจใบอนุญาต รปภ. ตอนจัดเวร: 0=ไม่ตรวจ, 1=ห้ามจัดเวรถ้าใบอนุญาตหมดอายุก่อนวันปฏิบัติงาน, 2=ห้ามทั้งหมดอายุและไม่มีข้อมูลใบอนุญาต (พ.ร.บ.ธุรกิจรักษาความปลอดภัย 2558)'),
  ('max_consecutive_work_days', 6, '2025-01-01',
   'จำนวนวันทำงานติดต่อกันสูงสุดก่อนต้องมีวันหยุดประจำสัปดาห์ (พ.ร.บ.คุ้มครองแรงงาน ม.28) — เกินต้อง override พร้อมเหตุผล และจ่ายค่าทำงานในวันหยุด'),
  ('sso_include_ot',            0, '2025-01-01',
   'นำค่าล่วงเวลา (OT) รวมในฐานคำนวณเงินสมทบประกันสังคม: 0=ไม่รวม, 1=รวม — ต้องยืนยันการตีความ "ค่าจ้าง" ตาม พ.ร.บ.ประกันสังคม กับสำนักงานประกันสังคม/ที่ปรึกษากฎหมาย')
ON CONFLICT (key, effective_from) DO NOTHING;
