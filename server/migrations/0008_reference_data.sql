-- 0008_reference_data.sql
-- Reference data required in EVERY environment (incl. production): roles, permissions,
-- role-permission matrix, default shift templates, default business rates.
-- NOTE: This is NOT demo data. Demo data lives in server/seed and never runs automatically.

INSERT INTO roles (code, name_th, name_en, data_scope, sort_order) VALUES
  ('super_admin',         'ผู้ดูแลระบบสูงสุด',        'Super Admin',            'all',            1),
  ('executive',           'ผู้บริหาร',                'Executive',              'all',            2),
  ('operations_manager',  'ผู้จัดการฝ่ายปฏิบัติการ',   'Operations Manager',     'all',            3),
  ('area_manager',        'ผู้จัดการเขต',             'Area Manager',           'assigned_sites', 4),
  ('inspector',           'สายตรวจ/ผู้ตรวจ',          'Inspector',              'assigned_sites', 5),
  ('site_supervisor',     'หัวหน้าหน่วย',             'Site Supervisor',        'assigned_sites', 6),
  ('security_guard',      'พนักงานรักษาความปลอดภัย',   'Security Guard',         'self',           7),
  ('hr_officer',          'เจ้าหน้าที่บุคคล',          'HR Officer',             'all',            8),
  ('payroll_officer',     'เจ้าหน้าที่เงินเดือน',       'Payroll Officer',        'all',            9),
  ('accountant',          'นักบัญชี',                 'Accountant',             'all',            10),
  ('sales_officer',       'เจ้าหน้าที่ขาย',            'Sales Officer',          'all',            11),
  ('client_viewer',       'ลูกค้า (ดูข้อมูล)',         'Client Viewer',          'client',         12),
  ('ai_operator',         'เจ้าหน้าที่ศูนย์ AI',        'AI Monitoring Operator', 'all',            13);

INSERT INTO permissions (code, module, description) VALUES
  ('dashboard:view',           'dashboard',  'ดู Executive Dashboard'),
  ('users:manage',             'admin',      'จัดการผู้ใช้ บทบาท และสิทธิ์'),
  ('audit:read',               'admin',      'ดู Audit Log'),
  ('settings:manage',          'admin',      'จัดการค่าตั้งระบบและอัตรา'),
  ('branches:read',            'org',        'ดูสาขา'),
  ('branches:write',           'org',        'จัดการสาขา'),
  ('clients:read',             'org',        'ดูลูกค้า'),
  ('clients:write',            'org',        'เพิ่ม/แก้ไขลูกค้า'),
  ('clients:delete',           'org',        'ลบลูกค้า'),
  ('clients:export',           'org',        'ส่งออกลูกค้า'),
  ('sites:read',               'org',        'ดูหน่วยงาน/โครงการ'),
  ('sites:write',              'org',        'เพิ่ม/แก้ไขหน่วยงาน จุด และผลัด'),
  ('sites:delete',             'org',        'ลบหน่วยงาน'),
  ('contracts:read',           'org',        'ดูสัญญา'),
  ('contracts:write',          'org',        'เพิ่ม/แก้ไขสัญญาฉบับร่าง'),
  ('contracts:approve',        'org',        'อนุมัติ/ล็อกสัญญา'),
  ('employees:read',           'hr',         'ดูพนักงาน'),
  ('employees:write',          'hr',         'เพิ่ม/แก้ไขพนักงาน'),
  ('employees:delete',         'hr',         'ลบพนักงาน'),
  ('employees:export',         'hr',         'ส่งออกพนักงาน'),
  ('employees:read_sensitive', 'hr',         'ดูเลขบัตรประชาชน/บัญชีธนาคารแบบเต็ม'),
  ('schedules:read',           'workforce',  'ดูตารางเวร'),
  ('schedules:write',          'workforce',  'จัดตารางเวร'),
  ('leave:read',               'workforce',  'ดูใบลา'),
  ('leave:request',            'workforce',  'ยื่นใบลา'),
  ('leave:approve',            'workforce',  'อนุมัติใบลา'),
  ('overtime:read',            'workforce',  'ดู OT'),
  ('overtime:request',         'workforce',  'ขอ OT'),
  ('overtime:approve',         'workforce',  'อนุมัติ OT'),
  ('attendance:read',          'workforce',  'ดูการลงเวลา'),
  ('attendance:checkin',       'workforce',  'ลงเวลาเข้า-ออกงาน'),
  ('attendance:write',         'workforce',  'ขอแก้ไขเวลา/บันทึกแทน'),
  ('attendance:approve',       'workforce',  'อนุมัติแก้ไขเวลาและปิดงวด'),
  ('advances:read',            'payroll',    'ดูเงินเบิก'),
  ('advances:request',         'payroll',    'สร้าง/ส่งคำขอเงินเบิก'),
  ('advances:approve',         'payroll',    'อนุมัติ/ปฏิเสธเงินเบิก'),
  ('advances:manage',          'payroll',    'ผูก/ถอด/หักเงินเบิกกับ Payroll'),
  ('payroll:read',             'payroll',    'ดูเงินเดือน (ตามขอบเขต)'),
  ('payroll:prepare',          'payroll',    'สร้าง/คำนวณ/ตรวจทาน Payroll'),
  ('payroll:approve',          'payroll',    'อนุมัติ Payroll'),
  ('payroll:pay',              'payroll',    'บันทึกจ่าย Payroll'),
  ('payroll:lock',             'payroll',    'ล็อก Payroll'),
  ('payroll:reverse',          'payroll',    'Reverse Payroll'),
  ('payroll:export',           'payroll',    'ส่งออก Payroll'),
  ('patrol:read',              'operations', 'ดูข้อมูลตรวจจุด'),
  ('patrol:write',             'operations', 'จัดการเส้นทาง/จุดตรวจ'),
  ('patrol:scan',              'operations', 'สแกนจุดตรวจ'),
  ('reports:read',             'operations', 'ดูรายงานประจำวัน/ส่งมอบเวร/บันทึกหน่วยงาน'),
  ('reports:write',            'operations', 'บันทึกรายงานประจำวัน/ส่งมอบเวร/บันทึกหน่วยงาน'),
  ('reports:acknowledge',      'operations', 'รับทราบรายงาน'),
  ('incidents:read',           'operations', 'ดูเหตุการณ์'),
  ('incidents:report',         'operations', 'แจ้งเหตุการณ์'),
  ('incidents:manage',         'operations', 'จัดการสถานะเหตุการณ์'),
  ('incidents:close',          'operations', 'อนุมัติปิดเหตุการณ์'),
  ('inspections:read',         'quality',    'ดูผลตรวจคุณภาพ'),
  ('inspections:write',        'quality',    'บันทึกผลตรวจคุณภาพ'),
  ('corrective:read',          'quality',    'ดู Corrective Action'),
  ('corrective:write',         'quality',    'สร้าง/อัปเดต Corrective Action'),
  ('corrective:close',         'quality',    'ปิด Corrective Action'),
  ('equipment:read',           'equipment',  'ดูอุปกรณ์'),
  ('equipment:write',          'equipment',  'จัดการ/เบิกจ่าย/รับคืนอุปกรณ์'),
  ('crm:read',                 'sales',      'ดู CRM'),
  ('crm:write',                'sales',      'จัดการ CRM'),
  ('quotations:read',          'sales',      'ดูใบเสนอราคา'),
  ('quotations:write',         'sales',      'สร้าง/คำนวณใบเสนอราคา'),
  ('quotations:approve',       'sales',      'ส่ง/ยืนยันใบเสนอราคา'),
  ('billing:read',             'billing',    'ดูเอกสารวางบิล/ลูกหนี้'),
  ('billing:write',            'billing',    'สร้างเอกสารฉบับร่าง'),
  ('billing:issue',            'billing',    'ออกเลขที่เอกสาร'),
  ('billing:cancel',           'billing',    'ยกเลิกเอกสาร/ออกใบลดหนี้'),
  ('billing:payment',          'billing',    'บันทึก/Void รับชำระ'),
  ('billing:export',           'billing',    'ส่งออกลูกหนี้'),
  ('ai:read',                  'ai',         'ดูเหตุการณ์ AI'),
  ('ai:operate',               'ai',         'รับทราบ/ยกระดับ/ปิดเหตุการณ์ AI'),
  ('ai:manage',                'ai',         'จัดการผู้ให้บริการและอุปกรณ์ AI'),
  ('files:upload',             'files',      'อัปโหลดไฟล์แนบ');

-- super_admin gets everything
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p WHERE r.code = 'super_admin';

CREATE TEMP TABLE _rp (role_code text, perm text) ON COMMIT DROP;
INSERT INTO _rp (role_code, perm)
SELECT 'executive', unnest(ARRAY[
  'dashboard:view','audit:read','branches:read','clients:read','clients:export','sites:read','contracts:read','contracts:approve',
  'employees:read','employees:export','schedules:read','leave:read','overtime:read','attendance:read','advances:read',
  'payroll:read','payroll:approve','payroll:lock','payroll:reverse','payroll:export','patrol:read','reports:read','incidents:read','incidents:close',
  'inspections:read','corrective:read','equipment:read','crm:read','quotations:read','quotations:approve',
  'billing:read','billing:cancel','billing:export','ai:read'])
UNION ALL SELECT 'operations_manager', unnest(ARRAY[
  'dashboard:view','branches:read','clients:read','sites:read','sites:write','contracts:read','employees:read','employees:write','employees:export',
  'schedules:read','schedules:write','leave:read','leave:approve','overtime:read','overtime:approve',
  'attendance:read','attendance:write','attendance:approve','advances:read','advances:request','advances:approve','payroll:read',
  'patrol:read','patrol:write','patrol:scan','reports:read','reports:write','reports:acknowledge',
  'incidents:read','incidents:report','incidents:manage','incidents:close','inspections:read','inspections:write',
  'corrective:read','corrective:write','corrective:close','equipment:read','equipment:write','ai:read','ai:operate','files:upload'])
UNION ALL SELECT 'area_manager', unnest(ARRAY[
  'dashboard:view','clients:read','sites:read','contracts:read','employees:read','schedules:read','schedules:write',
  'leave:read','leave:approve','overtime:read','overtime:approve','attendance:read','attendance:write','attendance:approve',
  'advances:read','advances:request','advances:approve','patrol:read','patrol:write','reports:read','reports:write','reports:acknowledge',
  'incidents:read','incidents:report','incidents:manage','incidents:close','inspections:read','inspections:write',
  'corrective:read','corrective:write','corrective:close','equipment:read','ai:read','ai:operate','files:upload'])
UNION ALL SELECT 'inspector', unnest(ARRAY[
  'sites:read','employees:read','schedules:read','attendance:read','patrol:read','reports:read','incidents:read','incidents:report',
  'inspections:read','inspections:write','corrective:read','corrective:write','equipment:read','files:upload'])
UNION ALL SELECT 'site_supervisor', unnest(ARRAY[
  'sites:read','employees:read','schedules:read','schedules:write','leave:read','leave:request','overtime:read','overtime:request',
  'attendance:read','attendance:checkin','attendance:write','advances:read','advances:request','patrol:read','patrol:scan',
  'reports:read','reports:write','incidents:read','incidents:report','incidents:manage','corrective:read','corrective:write',
  'equipment:read','ai:read','files:upload'])
UNION ALL SELECT 'security_guard', unnest(ARRAY[
  'schedules:read','leave:read','leave:request','attendance:read','attendance:checkin','advances:read','advances:request',
  'payroll:read','patrol:read','patrol:scan','reports:read','reports:write','incidents:read','incidents:report','files:upload'])
UNION ALL SELECT 'hr_officer', unnest(ARRAY[
  'dashboard:view','clients:read','sites:read','employees:read','employees:write','employees:delete','employees:export','employees:read_sensitive',
  'schedules:read','leave:read','leave:approve','attendance:read','equipment:read','equipment:write','files:upload'])
UNION ALL SELECT 'payroll_officer', unnest(ARRAY[
  'sites:read','employees:read','employees:read_sensitive','schedules:read','leave:read','overtime:read','overtime:approve',
  'attendance:read','attendance:approve','advances:read','advances:approve','advances:manage',
  'payroll:read','payroll:prepare','payroll:pay','payroll:export','files:upload'])
UNION ALL SELECT 'accountant', unnest(ARRAY[
  'dashboard:view','clients:read','sites:read','contracts:read','quotations:read','advances:read','payroll:read','payroll:pay',
  'billing:read','billing:write','billing:issue','billing:cancel','billing:payment','billing:export','files:upload'])
UNION ALL SELECT 'sales_officer', unnest(ARRAY[
  'clients:read','clients:write','sites:read','contracts:read','contracts:write','crm:read','crm:write',
  'quotations:read','quotations:write','billing:read','files:upload'])
UNION ALL SELECT 'client_viewer', unnest(ARRAY[
  'sites:read','contracts:read','patrol:read','reports:read','incidents:read','inspections:read','corrective:read','billing:read'])
UNION ALL SELECT 'ai_operator', unnest(ARRAY[
  'sites:read','ai:read','ai:operate','incidents:read','incidents:report','files:upload']);

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM _rp x JOIN roles r ON r.code = x.role_code JOIN permissions p ON p.code = x.perm;

-- Default shift templates (12-hour pattern is the industry norm; 8-hour also provided)
INSERT INTO shifts (code, name, shift_type, start_time, end_time, hours) VALUES
  ('D12', 'กะกลางวัน 07:00-19:00', 'day',   '07:00', '19:00', 12),
  ('N12', 'กะกลางคืน 19:00-07:00', 'night', '19:00', '07:00', 12),
  ('D8',  'กะเช้า 08:00-16:00',    'day',   '08:00', '16:00', 8),
  ('E8',  'กะบ่าย 16:00-24:00',    'other', '16:00', '00:00', 8),
  ('N8',  'กะดึก 00:00-08:00',     'night', '00:00', '08:00', 8);

-- Business rates (editable from Settings; new rows with later effective_from override older ones)
INSERT INTO settings_rates (key, value, effective_from, description) VALUES
  ('min_daily_wage',              400,     '2025-01-01', 'ค่าแรงขั้นต่ำต่อวัน (บาท) – ใช้ตรวจเตือนเมื่อกำหนดค่าแรงต่ำกว่า'),
  ('standard_hours_per_day',      8,       '2025-01-01', 'ชั่วโมงทำงานปกติต่อวัน ส่วนเกินคิดเป็น OT'),
  ('max_hours_per_day',           12,      '2025-01-01', 'ชั่วโมงทำงานสูงสุดต่อวัน (ห้ามจัดเวรเกิน เว้นแต่ระบุเหตุผล override)'),
  ('max_hours_per_week',          84,      '2025-01-01', 'ชั่วโมงทำงานสูงสุดต่อสัปดาห์ รวม OT (48 ปกติ + 36 OT/วันหยุด)'),
  ('ot_multiplier',               1.5,     '2025-01-01', 'อัตรา OT วันทำงานปกติ (เท่าของค่าจ้างต่อชั่วโมง)'),
  ('late_grace_minutes',          5,       '2025-01-01', 'นาทีผ่อนผันมาสาย'),
  ('sso_rate',                    0.05,    '2025-01-01', 'อัตราเงินสมทบประกันสังคม (ลูกจ้าง/นายจ้าง)'),
  ('sso_wage_floor',              1650,    '2025-01-01', 'ฐานค่าจ้างขั้นต่ำสำหรับคำนวณประกันสังคม (ต่อเดือน)'),
  ('sso_wage_cap',                15000,   '2025-01-01', 'เพดานค่าจ้างสำหรับคำนวณประกันสังคม (ต่อเดือน)'),
  ('sso_wage_cap',                17500,   '2026-01-01', 'เพดานค่าจ้างประกันสังคม (ปรับตามกฎกระทรวง ตรวจสอบก่อนใช้งานจริง)'),
  ('pit_personal_allowance',      60000,   '2025-01-01', 'ค่าลดหย่อนส่วนตัวภาษีเงินได้ (ต่อปี)'),
  ('pit_expense_rate',            0.5,     '2025-01-01', 'อัตราหักค่าใช้จ่ายเงินได้ 40(1)'),
  ('pit_expense_cap',             100000,  '2025-01-01', 'เพดานหักค่าใช้จ่าย (ต่อปี)'),
  ('vat_rate',                    0.07,    '2025-01-01', 'ภาษีมูลค่าเพิ่ม'),
  ('wht_service_rate',            0.03,    '2025-01-01', 'ภาษีหัก ณ ที่จ่ายค่าบริการ'),
  ('ar_due_soon_days',            7,       '2025-01-01', 'จำนวนวันก่อนครบกำหนดที่ถือว่า Due Soon'),
  ('doc_expiry_alert_days',       30,      '2025-01-01', 'แจ้งเตือนเอกสารพนักงานก่อนหมดอายุ (วัน)'),
  ('advance_max_per_request',     5000,    '2025-01-01', 'วงเงินเบิกสูงสุดต่อครั้ง (บาท)'),
  ('costing_relief_ratio',        0.20,    '2025-01-01', 'สัดส่วนกำลังทดแทน (วันหยุด/ลา) ต่อกำลังประจำ'),
  ('costing_welfare_per_guard',   300,     '2025-01-01', 'สวัสดิการต่อคนต่อเดือน'),
  ('costing_uniform_per_guard',   250,     '2025-01-01', 'ค่าเครื่องแบบเฉลี่ยต่อคนต่อเดือน'),
  ('costing_equipment_per_post',  400,     '2025-01-01', 'ค่าอุปกรณ์ต่อจุดต่อเดือน'),
  ('costing_patrol_per_site',     3000,    '2025-01-01', 'ค่าสายตรวจต่อหน่วยงานต่อเดือน'),
  ('costing_guard_scan_per_site', 1500,    '2025-01-01', 'ค่าระบบ Guard Scan ต่อหน่วยงานต่อเดือน'),
  ('costing_admin_rate',          0.08,    '2025-01-01', 'ค่าใช้จ่ายบริหาร (สัดส่วนของต้นทุนตรง)'),
  ('costing_risk_reserve_rate',   0.03,    '2025-01-01', 'Risk Reserve (สัดส่วนของต้นทุนตรง)'),
  ('costing_target_margin',       0.20,    '2025-01-01', 'Target Margin เริ่มต้น');
