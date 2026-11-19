type Tone = 'gray' | 'blue' | 'green' | 'yellow' | 'red' | 'purple' | 'orange';

const S: Record<string, [string, Tone]> = {
  // generic
  active: ['ใช้งาน', 'green'],
  inactive: ['ไม่ใช้งาน', 'gray'],
  draft: ['ฉบับร่าง', 'gray'],
  submitted: ['ส่งแล้ว', 'blue'],
  pending: ['รออนุมัติ', 'yellow'],
  approved: ['อนุมัติแล้ว', 'green'],
  rejected: ['ไม่อนุมัติ', 'red'],
  cancelled: ['ยกเลิก', 'gray'],
  closed: ['ปิดแล้ว', 'purple'],
  open: ['เปิด', 'blue'],
  // employees
  suspended: ['พักงาน', 'orange'],
  resigned: ['ลาออก', 'gray'],
  blacklisted: ['Blacklist', 'red'],
  // sites
  preparing: ['เตรียมเปิด', 'yellow'],
  // contracts
  expired: ['หมดอายุ', 'gray'],
  terminated: ['ยกเลิกสัญญา', 'red'],
  superseded: ['ถูกแทนที่', 'gray'],
  // schedules
  planned: ['วางแผน', 'gray'],
  confirmed: ['เข้างานแล้ว', 'blue'],
  completed: ['เสร็จสิ้น', 'green'],
  absent: ['ขาดงาน', 'red'],
  no_show: ['ไม่มาปฏิบัติงาน', 'red'],
  leave: ['ลา', 'yellow'],
  swapped: ['สลับเวร', 'purple'],
  corrected: ['แก้ไขแล้ว', 'orange'],
  // advances / payroll
  attached: ['ผูก Payroll', 'purple'],
  deducted: ['หักแล้ว', 'green'],
  reviewed: ['ตรวจทานแล้ว', 'blue'],
  paid: ['จ่ายแล้ว', 'green'],
  locked: ['ล็อก', 'purple'],
  reversed: ['Reverse แล้ว', 'red'],
  // incidents
  reported: ['แจ้งเหตุ', 'red'],
  acknowledged: ['รับทราบ', 'yellow'],
  responding: ['กำลังตอบสนอง', 'orange'],
  controlled: ['ควบคุมได้', 'blue'],
  investigating: ['สอบสวน', 'purple'],
  // handover
  accepted: ['รับมอบแล้ว', 'green'],
  // CA
  in_progress: ['กำลังดำเนินการ', 'blue'],
  pending_verification: ['รอตรวจสอบหลักฐาน', 'yellow'],
  // equipment
  in_stock: ['ในคลัง', 'green'],
  assigned: ['เบิกจ่าย', 'blue'],
  repair: ['ซ่อม', 'orange'],
  lost: ['สูญหาย', 'red'],
  retired: ['ปลดระวาง', 'gray'],
  // billing
  issued: ['ออกแล้ว', 'blue'],
  partially_paid: ['ชำระบางส่วน', 'yellow'],
  recorded: ['บันทึกแล้ว', 'green'],
  voided: ['Void', 'gray'],
  not_due: ['ยังไม่ถึงกำหนด', 'gray'],
  due_soon: ['ใกล้ครบกำหนด', 'yellow'],
  overdue: ['เกินกำหนด', 'red'],
  disputed: ['โต้แย้ง', 'orange'],
  sent: ['ส่งลูกค้าแล้ว', 'blue'],
  // crm
  lead: ['Lead', 'gray'],
  qualified: ['Qualified', 'blue'],
  survey: ['สำรวจ', 'blue'],
  costing: ['คิดต้นทุน', 'blue'],
  proposal: ['เสนอราคา', 'purple'],
  negotiation: ['เจรจา', 'orange'],
  won: ['Won', 'green'],
  mobilization: ['เตรียมเข้าหน่วย', 'green'],
  // AI
  new: ['ใหม่', 'red'],
  escalated: ['ยกระดับ', 'orange'],
  resolved: ['แก้ไขแล้ว', 'green'],
  false_alarm: ['แจ้งเตือนผิดพลาด', 'gray'],
  online: ['ออนไลน์', 'green'],
  offline: ['ออฟไลน์', 'red'],
  maintenance: ['ซ่อมบำรุง', 'yellow'],
  // severity
  low: ['ต่ำ', 'gray'],
  medium: ['ปานกลาง', 'yellow'],
  high: ['สูง', 'orange'],
  critical: ['วิกฤต', 'red'],
  normal: ['ปกติ', 'green'],
  issue: ['พบปัญหา', 'red'],
};

export function statusLabel(v: unknown): [string, Tone] {
  const k = String(v ?? '');
  return S[k] ?? [k || '-', 'gray'];
}

export const LABELS: Record<string, Record<string, string>> = {
  category: {
    theft: 'ลักทรัพย์', intrusion: 'บุกรุก', fire: 'อัคคีภัย', accident: 'อุบัติเหตุ', medical: 'เจ็บป่วย', vandalism: 'ทำลายทรัพย์สิน',
    dispute: 'ทะเลาะวิวาท', suspicious: 'ต้องสงสัย', equipment: 'อุปกรณ์ขัดข้อง', alarm: 'สัญญาณเตือน', other: 'อื่นๆ',
  },
  leave_type: { sick: 'ลาป่วย', personal: 'ลากิจ', annual: 'ลาพักร้อน', maternity: 'ลาคลอด', ordination: 'ลาบวช', military: 'ลารับราชการทหาร', other: 'อื่นๆ' },
  doc_type: {
    billing_note: 'ใบวางบิล', invoice: 'ใบแจ้งหนี้', tax_invoice: 'ใบกำกับภาษี/ใบแจ้งหนี้', receipt: 'ใบเสร็จรับเงิน', credit_note: 'ใบลดหนี้',
    id_card: 'บัตรประชาชน', guard_license: 'ใบอนุญาต รปภ.', criminal_record: 'ตรวจประวัติอาชญากรรม', health_check: 'ผลตรวจสุขภาพ',
    application: 'ใบสมัครงาน', employment_contract: 'สัญญาจ้าง', house_registration: 'ทะเบียนบ้าน', education: 'วุฒิการศึกษา', other: 'อื่นๆ',
  },
  log_type: { visitor: 'ผู้มาติดต่อ', vehicle: 'ยานพาหนะ', contractor: 'ผู้รับเหมา', key: 'กุญแจ', parcel: 'พัสดุ', lost_found: 'ของหาย/เก็บได้', drill: 'ซ้อมแผนฉุกเฉิน' },
  equipment_category: {
    radio: 'วิทยุสื่อสาร', phone: 'โทรศัพท์', flashlight: 'ไฟฉาย', baton_light: 'กระบองไฟ', reflective_vest: 'เสื้อสะท้อนแสง', uniform: 'เครื่องแบบ',
    guard_scan: 'Guard Scan', access_card: 'Access Card', key: 'กุญแจ', first_aid: 'ปฐมพยาบาล', other: 'อื่นๆ',
  },
  inspection_type: {
    site_audit: 'Site Audit', surprise: 'ตรวจกะทันหัน', uniform: 'ตรวจเครื่องแบบ', attendance: 'ตรวจการเข้างาน', patrol: 'ตรวจการตรวจจุด',
    report_accuracy: 'ความถูกต้องของรายงาน', client_complaint: 'ข้อร้องเรียนลูกค้า',
  },
  device_type: {
    ai_cctv: 'AI CCTV', face_access: 'Face Access', visitor_qr: 'Visitor QR', patrol_gps: 'Patrol GPS', lpr: 'LPR', fire_detection: 'AI Fire Detection',
    panic_button: 'Panic Button', incident_app: 'Incident App', drone: 'Drone', command_center: 'Command Center',
  },
  employment_type: { daily: 'รายวัน', monthly: 'รายเดือน' },
  assignment_type: { regular: 'ประจำ', relief: 'ทดแทน', replacement: 'แทนคนขาด', overtime: 'OT' },
  method: { transfer: 'โอน', cheque: 'เช็ค', cash: 'เงินสด', other: 'อื่นๆ', phone: 'โทรศัพท์', email: 'อีเมล', visit: 'เข้าพบ', letter: 'จดหมาย', line: 'LINE' },
  run_type: { regular: 'ปกติ', adjustment: 'ปรับปรุง', reversal: 'Reversal' },
  role: {
    super_admin: 'Super Admin', executive: 'ผู้บริหาร', operations_manager: 'ผจก.ปฏิบัติการ', area_manager: 'ผจก.เขต', inspector: 'ผู้ตรวจ',
    site_supervisor: 'หัวหน้าหน่วย', security_guard: 'รปภ.', hr_officer: 'HR', payroll_officer: 'Payroll', accountant: 'บัญชี',
    sales_officer: 'ขาย', client_viewer: 'ลูกค้า', ai_operator: 'ศูนย์ AI',
  },
};

export const opts = (group: string) => Object.entries(LABELS[group] ?? {}).map(([value, label]) => ({ value, label }));
export const label = (group: string, v: unknown) => LABELS[group]?.[String(v)] ?? String(v ?? '-');
