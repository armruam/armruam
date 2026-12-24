import type { Row } from '../lib/api';
import { fmtDate, fmtDateTime, fmtMoney, fmtNum, todayISO } from '../lib/format';
import { label, opts } from '../lib/labels';
import type { FieldDef, ResourceConfig } from '../components/resource';
import { Badge, StatusBadge } from '../components/ui';

// ---------------- shared remote lookups ----------------
export const R = {
  sites: { endpoint: '/lookups/sites', label: (r: Row) => `${r.code} ${r.name}` },
  clients: { endpoint: '/clients', label: (r: Row) => `${r.code} ${r.name}` },
  employees: { endpoint: '/lookups/employees', label: (r: Row) => `${r.employee_code} ${r.full_name}`, query: { status: 'active' } },
  allEmployees: { endpoint: '/lookups/employees', label: (r: Row) => `${r.employee_code} ${r.full_name}` },
  shifts: { endpoint: '/shifts', label: (r: Row) => `${r.code} ${r.name}` },
  posts: { endpoint: '/posts', label: (r: Row) => `${r.site_name} • ${r.name}`, query: (v: Row) => (v.site_id ? { site_id: v.site_id } : {}) },
  users: { endpoint: '/lookups/users', label: (r: Row) => r.full_name },
  branches: { endpoint: '/branches', label: (r: Row) => r.name },
  draftRuns: { endpoint: '/payroll-runs', label: (r: Row) => `${r.run_no} (${fmtDate(r.period_start)}–${fmtDate(r.period_end)})`, query: { status: 'draft' } },
  issuedInvoices: { endpoint: '/invoices', label: (r: Row) => `${r.doc_no} ${r.client_name} (${fmtMoney(r.outstanding)})`, query: { status: 'issued,partially_paid', doc_type: 'invoice,tax_invoice' } },
  contracts: { endpoint: '/contracts', label: (r: Row) => `${r.contract_no} v${r.version} ${r.title}`, query: { status: 'active' } },
  vendors: { endpoint: '/ai-vendors', label: (r: Row) => r.name },
  opportunities: { endpoint: '/opportunities', label: (r: Row) => `${r.opp_no} ${r.prospect_name}` },
  routes: { endpoint: '/patrol-routes', label: (r: Row) => `${r.site_name} • ${r.name}` },
  inspections: { endpoint: '/inspections', label: (r: Row) => `${r.inspection_no} ${r.site_name}` },
  incidents: { endpoint: '/incidents', label: (r: Row) => `${r.incident_no} ${r.title}` },
};

const sev = [
  { value: 'low', label: 'ต่ำ' },
  { value: 'medium', label: 'ปานกลาง' },
  { value: 'high', label: 'สูง' },
  { value: 'critical', label: 'วิกฤต' },
];
const statusOpts = (...k: [string, string][]) => k.map(([value, l]) => ({ value, label: l }));

const reasonAction = (key: string, l: string, perm: string, from: string[], tone: 'primary' | 'danger' | 'success' | 'warning' | 'secondary' = 'secondary', reason: boolean | 'optional' = true) => ({
  key,
  label: l,
  perm,
  when: (r: Row) => from.includes(r.status),
  reason,
  tone,
});

// =============================================================== ORGANIZATION
export const clientsConfig: ResourceConfig = {
  title: 'ลูกค้า',
  endpoint: '/clients',
  perms: { read: 'clients:read', write: 'clients:write', delete: 'clients:delete', export: 'clients:export' },
  createLabel: 'เพิ่มลูกค้า',
  attachments: true,
  columns: [
    { key: 'code', label: 'รหัส', sort: 'code' },
    { key: 'name', label: 'ชื่อลูกค้า', sort: 'name' },
    { key: 'industry', label: 'ประเภทธุรกิจ' },
    { key: 'phone', label: 'โทรศัพท์' },
    { key: 'site_count', label: 'หน่วยงาน' },
    { key: 'credit_term_days', label: 'เครดิต (วัน)' },
    { key: 'status', label: 'สถานะ', sort: 'status' },
  ],
  filters: [{ key: 'status', label: 'สถานะ', options: statusOpts(['active', 'ใช้งาน'], ['inactive', 'ไม่ใช้งาน']) }],
  form: [
    { name: 'code', label: 'รหัสลูกค้า', required: true, hint: 'A-Z 0-9 - _' },
    { name: 'name', label: 'ชื่อลูกค้า', required: true },
    { name: 'tax_id', label: 'เลขประจำตัวผู้เสียภาษี (13 หลัก)' },
    { name: 'branch_label', label: 'สาขา (สำหรับใบกำกับภาษี)', defaultValue: 'สำนักงานใหญ่' },
    { name: 'phone', label: 'โทรศัพท์', type: 'tel' },
    { name: 'email', label: 'อีเมล', type: 'email' },
    { name: 'industry', label: 'ประเภทธุรกิจ' },
    { name: 'credit_term_days', label: 'เครดิต (วัน)', type: 'number', defaultValue: 30, min: 0, max: 365 },
    { name: 'status', label: 'สถานะ', type: 'select', options: statusOpts(['active', 'ใช้งาน'], ['inactive', 'ไม่ใช้งาน']), defaultValue: 'active', required: true },
    { name: 'address', label: 'ที่อยู่', type: 'textarea' },
    { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
  ],
};

export const branchesConfig: ResourceConfig = {
  title: 'สาขา',
  endpoint: '/branches',
  perms: { read: ['branches:read', 'sites:read'], write: 'branches:write', delete: 'branches:write' },
  createLabel: 'เพิ่มสาขา',
  columns: [
    { key: 'code', label: 'รหัส' },
    { key: 'name', label: 'ชื่อสาขา' },
    { key: 'phone', label: 'โทรศัพท์' },
    { key: 'address', label: 'ที่อยู่' },
    { key: 'is_active', label: 'ใช้งาน' },
  ],
  form: [
    { name: 'code', label: 'รหัสสาขา', required: true },
    { name: 'name', label: 'ชื่อสาขา', required: true },
    { name: 'phone', label: 'โทรศัพท์', type: 'tel' },
    { name: 'is_active', label: 'ใช้งาน', type: 'checkbox', defaultValue: true },
    { name: 'address', label: 'ที่อยู่', type: 'textarea' },
  ],
};

export const contactsConfig: ResourceConfig = {
  title: 'ผู้ติดต่อลูกค้า',
  endpoint: '/client-contacts',
  perms: { read: 'clients:read', write: 'clients:write', delete: 'clients:write' },
  createLabel: 'เพิ่มผู้ติดต่อ',
  columns: [
    { key: 'client_name', label: 'ลูกค้า' },
    { key: 'name', label: 'ชื่อ' },
    { key: 'position', label: 'ตำแหน่ง' },
    { key: 'phone', label: 'โทรศัพท์' },
    { key: 'email', label: 'อีเมล' },
    { key: 'is_primary', label: 'ผู้ติดต่อหลัก' },
  ],
  filters: [{ key: 'client_id', label: 'ลูกค้า', remote: R.clients }],
  form: [
    { name: 'client_id', label: 'ลูกค้า', type: 'remote', remote: R.clients, required: true, createOnly: true },
    { name: 'name', label: 'ชื่อ-นามสกุล', required: true },
    { name: 'position', label: 'ตำแหน่ง' },
    { name: 'phone', label: 'โทรศัพท์', type: 'tel' },
    { name: 'email', label: 'อีเมล', type: 'email' },
    { name: 'is_primary', label: 'ผู้ติดต่อหลัก', type: 'checkbox' },
  ],
};

const siteStatus = statusOpts(['preparing', 'เตรียมเปิด'], ['active', 'ใช้งาน'], ['suspended', 'ระงับ'], ['closed', 'ปิด']);
export const sitesConfig: ResourceConfig = {
  title: 'หน่วยงาน/โครงการ',
  endpoint: '/sites',
  perms: { read: 'sites:read', write: 'sites:write', delete: 'sites:delete', export: 'sites:read' },
  createLabel: 'เพิ่มหน่วยงาน',
  attachments: true,
  columns: [
    { key: 'code', label: 'รหัส', sort: 'code' },
    { key: 'name', label: 'หน่วยงาน', sort: 'name' },
    { key: 'client_name', label: 'ลูกค้า' },
    { key: 'area', label: 'พื้นที่', sort: 'area' },
    { key: 'required_headcount', label: 'อัตรากำลัง' },
    { key: 'active_guards', label: 'พนักงานประจำ' },
    { key: 'area_manager_name', label: 'ผจก.เขต' },
    { key: 'status', label: 'สถานะ', sort: 'status' },
  ],
  filters: [
    { key: 'client_id', label: 'ลูกค้า', remote: R.clients },
    { key: 'status', label: 'สถานะ', options: siteStatus },
  ],
  form: [
    { name: 'code', label: 'รหัสหน่วยงาน', required: true },
    { name: 'name', label: 'ชื่อหน่วยงาน', required: true },
    { name: 'client_id', label: 'ลูกค้า', type: 'remote', remote: R.clients, required: true },
    { name: 'branch_id', label: 'สาขาที่ดูแล', type: 'remote', remote: R.branches },
    { name: 'area', label: 'พื้นที่/โซน' },
    { name: 'status', label: 'สถานะ', type: 'select', options: siteStatus, defaultValue: 'active', required: true },
    { name: 'latitude', label: 'ละติจูด', type: 'number', step: '0.000001' },
    { name: 'longitude', label: 'ลองจิจูด', type: 'number', step: '0.000001' },
    { name: 'geofence_radius_m', label: 'รัศมี Geofence (เมตร)', type: 'number', defaultValue: 200, min: 20, max: 5000 },
    { name: 'required_headcount', label: 'อัตรากำลังที่ต้องการ (คน)', type: 'number', defaultValue: 0 },
    { name: 'area_manager_user_id', label: 'ผู้จัดการเขต', type: 'remote', remote: R.users },
    { name: 'supervisor_user_id', label: 'หัวหน้าหน่วย', type: 'remote', remote: R.users },
    { name: 'start_date', label: 'วันเริ่มให้บริการ', type: 'date' },
    { name: 'address', label: 'ที่อยู่', type: 'textarea' },
    { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
  ],
};

export const postsConfig: ResourceConfig = {
  title: 'จุดปฏิบัติงาน',
  endpoint: '/posts',
  perms: { read: 'sites:read', write: 'sites:write', delete: 'sites:write' },
  createLabel: 'เพิ่มจุด',
  columns: [
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'code', label: 'รหัส' },
    { key: 'name', label: 'ชื่อจุด' },
    { key: 'is_active', label: 'ใช้งาน' },
  ],
  filters: [{ key: 'site_id', label: 'หน่วยงาน', remote: R.sites }],
  form: [
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true, createOnly: true },
    { name: 'code', label: 'รหัสจุด', required: true },
    { name: 'name', label: 'ชื่อจุด', required: true },
    { name: 'is_active', label: 'ใช้งาน', type: 'checkbox', defaultValue: true },
    { name: 'description', label: 'รายละเอียด', type: 'textarea' },
  ],
};

export const requirementsConfig: ResourceConfig = {
  title: 'อัตรากำลังต่อจุด/ผลัด',
  endpoint: '/post-requirements',
  perms: { read: 'sites:read', write: 'sites:write', delete: 'sites:write' },
  createLabel: 'เพิ่มอัตรากำลัง',
  columns: [
    { key: 'post_name', label: 'จุด' },
    { key: 'shift_name', label: 'ผลัด' },
    { key: 'headcount', label: 'จำนวนคน' },
  ],
  form: [
    { name: 'post_id', label: 'จุด', type: 'remote', remote: R.posts, required: true, createOnly: true },
    { name: 'shift_id', label: 'ผลัด', type: 'remote', remote: R.shifts, required: true, createOnly: true },
    { name: 'headcount', label: 'จำนวนคน', type: 'number', required: true, defaultValue: 1, min: 1, max: 50 },
  ],
};

export const shiftsConfig: ResourceConfig = {
  title: 'ผลัดการทำงาน',
  endpoint: '/shifts',
  perms: { read: ['schedules:read', 'sites:read'], write: 'sites:write', delete: 'sites:write' },
  createLabel: 'เพิ่มผลัด',
  columns: [
    { key: 'code', label: 'รหัส' },
    { key: 'name', label: 'ชื่อ' },
    { key: 'shift_type', label: 'ประเภท', render: (r) => (r.shift_type === 'day' ? 'กลางวัน' : r.shift_type === 'night' ? 'กลางคืน' : 'อื่นๆ') },
    { key: 'start_time', label: 'เริ่ม' },
    { key: 'end_time', label: 'สิ้นสุด' },
    { key: 'hours', label: 'ชั่วโมง' },
  ],
  form: [
    { name: 'code', label: 'รหัส', required: true },
    { name: 'name', label: 'ชื่อผลัด', required: true },
    { name: 'shift_type', label: 'ประเภท', type: 'select', options: statusOpts(['day', 'กลางวัน'], ['night', 'กลางคืน'], ['other', 'อื่นๆ']), required: true },
    { name: 'start_time', label: 'เวลาเริ่ม (HH:MM)', required: true },
    { name: 'end_time', label: 'เวลาสิ้นสุด (HH:MM)', required: true },
    { name: 'hours', label: 'จำนวนชั่วโมง', type: 'number', required: true },
  ],
};

export const contractsConfig: ResourceConfig = {
  title: 'สัญญาบริการ',
  endpoint: '/contracts',
  perms: { read: 'contracts:read', write: 'contracts:write', delete: 'contracts:write' },
  createLabel: 'เพิ่มสัญญา',
  attachments: true,
  dateFilter: true,
  columns: [
    { key: 'contract_no', label: 'เลขที่สัญญา', render: (r) => `${r.contract_no} v${r.version}` },
    { key: 'client_name', label: 'ลูกค้า' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'start_date', label: 'เริ่ม', sort: 'start_date' },
    { key: 'end_date', label: 'สิ้นสุด', sort: 'end_date' },
    { key: 'monthly_value', label: 'มูลค่า/เดือน', sort: 'monthly_value', className: 'text-right' },
    { key: 'status', label: 'สถานะ', render: (r) => <span className="inline-flex gap-1"><StatusBadge value={r.status} />{r.locked_at && <Badge tone="purple">ล็อก</Badge>}</span> },
  ],
  filters: [
    { key: 'client_id', label: 'ลูกค้า', remote: R.clients },
    { key: 'status', label: 'สถานะ', options: statusOpts(['draft', 'ร่าง'], ['active', 'มีผล'], ['terminated', 'ยกเลิก'], ['superseded', 'ถูกแทนที่']) },
  ],
  canEdit: (r) => !r.locked_at,
  canDelete: (r) => r.status === 'draft',
  form: [
    { name: 'contract_no', label: 'เลขที่สัญญา', required: true },
    { name: 'client_id', label: 'ลูกค้า', type: 'remote', remote: R.clients, required: true },
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites },
    { name: 'title', label: 'ชื่อสัญญา', required: true, wide: true },
    { name: 'start_date', label: 'วันเริ่ม', type: 'date', required: true },
    { name: 'end_date', label: 'วันสิ้นสุด', type: 'date', required: true },
    { name: 'monthly_value', label: 'มูลค่าต่อเดือน (ก่อน VAT)', type: 'money', required: true },
    { name: 'guards_count', label: 'จำนวน รปภ.', type: 'number', defaultValue: 0 },
    { name: 'billing_day', label: 'วันวางบิล', type: 'number', defaultValue: 25, min: 1, max: 31 },
    { name: 'payment_term_days', label: 'เครดิตชำระ (วัน)', type: 'number', defaultValue: 30 },
    { name: 'penalty_terms', label: 'เงื่อนไขค่าปรับ', type: 'textarea' },
    { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
  ],
  actions: [
    { key: 'activate', label: 'อนุมัติ/ล็อกสัญญา', perm: 'contracts:approve', when: (r) => r.status === 'draft', reason: true, tone: 'success' },
    { key: 'new-version', label: 'สร้างเวอร์ชันใหม่', perm: 'contracts:write', when: (r) => !!r.locked_at && r.status === 'active', reason: true },
    { key: 'terminate', label: 'ยกเลิกสัญญา', perm: 'contracts:approve', when: (r) => r.status === 'active', reason: true, tone: 'danger' },
  ],
};

// =============================================================== HR
const empStatus = statusOpts(['active', 'ปฏิบัติงาน'], ['suspended', 'พักงาน'], ['resigned', 'ลาออก'], ['blacklisted', 'Blacklist']);
export const employeeFields: FieldDef[] = [
  { name: 'employee_code', label: 'รหัสพนักงาน', required: true },
  { name: 'prefix', label: 'คำนำหน้า' },
  { name: 'first_name', label: 'ชื่อ', required: true },
  { name: 'last_name', label: 'นามสกุล', required: true },
  { name: 'nickname', label: 'ชื่อเล่น' },
  { name: 'national_id', label: 'เลขบัตรประชาชน (13 หลัก)', hint: 'เข้ารหัสในฐานข้อมูล แสดงเฉพาะ 4 หลักท้าย' },
  { name: 'birth_date', label: 'วันเกิด', type: 'date' },
  { name: 'gender', label: 'เพศ', type: 'select', options: statusOpts(['male', 'ชาย'], ['female', 'หญิง'], ['other', 'อื่นๆ']) },
  { name: 'phone', label: 'โทรศัพท์', type: 'tel' },
  { name: 'email', label: 'อีเมล', type: 'email' },
  { name: 'position', label: 'ตำแหน่ง', defaultValue: 'พนักงานรักษาความปลอดภัย' },
  { name: 'home_site_id', label: 'หน่วยงานประจำ', type: 'remote', remote: R.sites },
  { name: 'employment_type', label: 'ประเภทการจ้าง', type: 'select', options: opts('employment_type'), defaultValue: 'daily', required: true },
  { name: 'daily_wage', label: 'ค่าแรงต่อวัน', type: 'money', showIf: (v) => v.employment_type !== 'monthly' },
  { name: 'monthly_salary', label: 'เงินเดือน', type: 'money', showIf: (v) => v.employment_type === 'monthly' },
  { name: 'position_allowance', label: 'ค่าตำแหน่ง/เดือน', type: 'money' },
  { name: 'travel_allowance', label: 'ค่าเดินทาง/เดือน', type: 'money' },
  { name: 'diligence_allowance', label: 'เบี้ยขยัน/เดือน', type: 'money' },
  { name: 'bank_name', label: 'ธนาคาร' },
  { name: 'bank_account_no', label: 'เลขบัญชี', hint: 'เข้ารหัสในฐานข้อมูล' },
  { name: 'bank_account_name', label: 'ชื่อบัญชี' },
  { name: 'license_no', label: 'เลขใบอนุญาต รปภ.' },
  { name: 'license_expiry', label: 'ใบอนุญาตหมดอายุ', type: 'date' },
  { name: 'criminal_check_date', label: 'วันตรวจประวัติอาชญากรรม', type: 'date' },
  { name: 'criminal_check_result', label: 'ผลตรวจประวัติ', type: 'select', options: statusOpts(['pending', 'รอผล'], ['clear', 'ผ่าน'], ['flagged', 'พบประวัติ']) },
  { name: 'health_check_date', label: 'วันตรวจสุขภาพ', type: 'date' },
  { name: 'health_check_result', label: 'ผลตรวจสุขภาพ', type: 'select', options: statusOpts(['pending', 'รอผล'], ['fit', 'ผ่าน'], ['unfit', 'ไม่ผ่าน']) },
  { name: 'emergency_contact_name', label: 'บุคคลติดต่อฉุกเฉิน' },
  { name: 'emergency_contact_phone', label: 'เบอร์ติดต่อฉุกเฉิน', type: 'tel' },
  { name: 'emergency_contact_relation', label: 'ความสัมพันธ์' },
  { name: 'hire_date', label: 'วันเริ่มงาน', type: 'date' },
  { name: 'status', label: 'สถานะ', type: 'select', options: empStatus, defaultValue: 'active', required: true },
  { name: 'status_reason', label: 'เหตุผลสถานะ', showIf: (v) => v.status && v.status !== 'active', required: true },
  { name: 'resign_date', label: 'วันที่ลาออก', type: 'date', showIf: (v) => v.status === 'resigned' },
  { name: 'sso_enrolled', label: 'ประกันสังคม', type: 'checkbox', defaultValue: true, hint: 'ขึ้นทะเบียนประกันสังคม' },
  { name: 'address', label: 'ที่อยู่', type: 'textarea' },
  { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
];

export const employeesConfig: ResourceConfig = {
  title: 'พนักงาน',
  endpoint: '/employees',
  perms: { read: 'employees:read', write: 'employees:write', delete: 'employees:delete', export: 'employees:export' },
  createLabel: 'เพิ่มพนักงาน',
  attachments: true,
  searchPlaceholder: 'ค้นหารหัส ชื่อ เบอร์โทร ใบอนุญาต',
  columns: [
    { key: 'employee_code', label: 'รหัส', sort: 'employee_code' },
    { key: 'full_name', label: 'ชื่อ-นามสกุล', sort: 'first_name' },
    { key: 'position', label: 'ตำแหน่ง' },
    { key: 'home_site_name', label: 'หน่วยงาน' },
    { key: 'phone', label: 'โทรศัพท์' },
    {
      key: 'license_expiry',
      label: 'ใบอนุญาตหมดอายุ',
      sort: 'license_expiry',
      render: (r) =>
        r.license_expiry ? (
          <span className={r.license_days_left < 0 ? 'font-semibold text-red-600' : r.license_days_left <= 30 ? 'font-semibold text-amber-600' : ''}>
            {fmtDate(r.license_expiry)} {r.license_days_left <= 30 && `(${r.license_days_left} วัน)`}
          </span>
        ) : (
          '-'
        ),
    },
    { key: 'national_id_masked', label: 'เลขบัตร' },
    { key: 'status', label: 'สถานะ', sort: 'status' },
  ],
  filters: [
    { key: 'home_site_id', label: 'หน่วยงาน', remote: R.sites },
    { key: 'status', label: 'สถานะ', options: empStatus },
    { key: 'employment_type', label: 'ประเภท', options: opts('employment_type') },
  ],
  form: employeeFields,
};

export const empDocsConfig: ResourceConfig = {
  title: 'เอกสารพนักงาน',
  endpoint: '/employee-documents',
  perms: { read: 'employees:read', write: 'employees:write', delete: 'employees:write' },
  createLabel: 'เพิ่มเอกสาร',
  attachments: true,
  columns: [
    { key: 'employee_code', label: 'รหัส' },
    { key: 'employee_name', label: 'พนักงาน' },
    { key: 'doc_type', label: 'ประเภท', render: (r) => label('doc_type', r.doc_type) },
    { key: 'doc_no', label: 'เลขที่' },
    { key: 'expiry_date', label: 'หมดอายุ', render: (r) => (r.expiry_date ? <span className={r.days_left <= 30 ? 'font-semibold text-amber-600' : ''}>{fmtDate(r.expiry_date)}</span> : '-') },
  ],
  filters: [{ key: 'employee_id', label: 'พนักงาน', remote: R.allEmployees }],
  form: [
    { name: 'employee_id', label: 'พนักงาน', type: 'remote', remote: R.allEmployees, required: true, createOnly: true },
    { name: 'doc_type', label: 'ประเภทเอกสาร', type: 'select', options: opts('doc_type').filter((o) => !['billing_note', 'invoice', 'tax_invoice', 'receipt', 'credit_note'].includes(o.value)), required: true },
    { name: 'doc_no', label: 'เลขที่เอกสาร' },
    { name: 'issue_date', label: 'วันออก', type: 'date' },
    { name: 'expiry_date', label: 'วันหมดอายุ', type: 'date' },
    { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
  ],
};

export const trainingConfig: ResourceConfig = {
  title: 'ประวัติอบรม',
  endpoint: '/employee-training',
  perms: { read: 'employees:read', write: 'employees:write', delete: 'employees:write' },
  createLabel: 'เพิ่มการอบรม',
  attachments: true,
  dateFilter: true,
  columns: [
    { key: 'employee_name', label: 'พนักงาน' },
    { key: 'course_name', label: 'หลักสูตร' },
    { key: 'training_date', label: 'วันที่' },
    { key: 'hours', label: 'ชั่วโมง' },
    { key: 'result', label: 'ผล', render: (r) => (r.result === 'passed' ? 'ผ่าน' : r.result === 'failed' ? 'ไม่ผ่าน' : r.result ? 'เข้าร่วม' : '-') },
    { key: 'expiry_date', label: 'หมดอายุ' },
  ],
  filters: [{ key: 'employee_id', label: 'พนักงาน', remote: R.allEmployees }],
  form: [
    { name: 'employee_id', label: 'พนักงาน', type: 'remote', remote: R.allEmployees, required: true, createOnly: true },
    { name: 'course_name', label: 'หลักสูตร', required: true },
    { name: 'provider', label: 'ผู้จัด' },
    { name: 'training_date', label: 'วันที่อบรม', type: 'date', required: true },
    { name: 'hours', label: 'ชั่วโมง', type: 'number' },
    { name: 'result', label: 'ผล', type: 'select', options: statusOpts(['passed', 'ผ่าน'], ['failed', 'ไม่ผ่าน'], ['attended', 'เข้าร่วม']) },
    { name: 'certificate_no', label: 'เลขที่ใบรับรอง' },
    { name: 'expiry_date', label: 'วันหมดอายุ', type: 'date' },
  ],
};

// =============================================================== WORKFORCE
export const schedulesConfig: ResourceConfig = {
  title: 'ตารางเวร',
  endpoint: '/schedules',
  perms: { read: 'schedules:read', write: 'schedules:write', delete: 'schedules:write', export: 'schedules:read' },
  createLabel: 'จัดเวร',
  dateFilter: true,
  defaultQuery: { from: todayISO(), sort: 'work_date', order: 'asc' },
  columns: [
    { key: 'work_date', label: 'วันที่', sort: 'work_date' },
    { key: 'shift_code', label: 'ผลัด' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'post_name', label: 'จุด' },
    { key: 'employee_name', label: 'พนักงาน', render: (r) => `${r.employee_code} ${r.employee_name}` },
    { key: 'assignment_type', label: 'ประเภท', render: (r) => label('assignment_type', r.assignment_type) },
    { key: 'status', label: 'สถานะ', sort: 'status' },
  ],
  filters: [
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
    { key: 'employee_id', label: 'พนักงาน', remote: R.allEmployees },
    {
      key: 'status',
      label: 'สถานะ',
      options: statusOpts(['planned', 'วางแผน'], ['confirmed', 'เข้างานแล้ว'], ['completed', 'เสร็จสิ้น'], ['no_show', 'ไม่มา'], ['absent', 'ขาด'], ['leave', 'ลา'], ['cancelled', 'ยกเลิก']),
    },
  ],
  canEdit: (r) => ['planned', 'confirmed'].includes(r.status),
  canDelete: (r) => r.status === 'planned',
  form: [
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true },
    { name: 'post_id', label: 'จุดปฏิบัติงาน', type: 'remote', remote: R.posts },
    { name: 'work_date', label: 'วันที่', type: 'date', required: true, defaultValue: todayISO },
    { name: 'shift_id', label: 'ผลัด', type: 'remote', remote: R.shifts, required: true },
    { name: 'employee_id', label: 'พนักงาน', type: 'remote', remote: R.employees, required: true },
    { name: 'assignment_type', label: 'ประเภท', type: 'select', options: opts('assignment_type'), defaultValue: 'regular' },
    { name: 'override_hours_limit', label: 'อนุญาตเกินชั่วโมงกำหนด', type: 'checkbox', hint: 'ต้องระบุเหตุผล (บันทึก Audit)' },
    { name: 'override_reason', label: 'เหตุผลการเกินชั่วโมง', showIf: (v) => !!v.override_hours_limit, required: true },
    { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
  ],
  actions: [
    {
      key: 'replace',
      label: 'จัดคนแทน',
      perm: 'schedules:write',
      when: (r) => ['planned', 'confirmed'].includes(r.status),
      reason: true,
      fields: [
        { name: 'replacement_employee_id', label: 'พนักงานที่มาแทน', type: 'remote', remote: R.employees, required: true },
        { name: 'mark_as', label: 'บันทึกคนเดิมเป็น', type: 'select', options: statusOpts(['no_show', 'ไม่มาปฏิบัติงาน'], ['absent', 'ขาดงาน'], ['leave', 'ลา']), defaultValue: 'no_show', required: true },
      ],
    },
    { key: 'cancel', label: 'ยกเลิกเวร', perm: 'schedules:write', when: (r) => ['planned', 'confirmed'].includes(r.status), reason: true, tone: 'danger' },
  ],
};

export const swapsConfig: ResourceConfig = {
  title: 'คำขอสลับเวร',
  endpoint: '/shift-swaps',
  perms: { read: 'schedules:read', write: 'schedules:write' },
  createLabel: 'ขอสลับเวร',
  columns: [
    { key: 'work_date', label: 'วันที่' },
    { key: 'shift_code', label: 'ผลัด' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'from_employee_name', label: 'จาก' },
    { key: 'to_employee_name', label: 'ไปยัง' },
    { key: 'reason', label: 'เหตุผล' },
    { key: 'status', label: 'สถานะ' },
  ],
  filters: [{ key: 'status', label: 'สถานะ', options: statusOpts(['pending', 'รออนุมัติ'], ['approved', 'อนุมัติ'], ['rejected', 'ไม่อนุมัติ']) }],
  canEdit: () => false,
  form: [
    { name: 'schedule_id', label: 'เวรที่จะสลับ', type: 'remote', remote: { endpoint: '/schedules', label: (r) => `${fmtDate(r.work_date)} ${r.shift_code} ${r.employee_name} @${r.site_name}`, query: { status: 'planned,confirmed', from: todayISO() } }, required: true },
    { name: 'to_employee_id', label: 'พนักงานที่รับเวร', type: 'remote', remote: R.employees, required: true },
    { name: 'reason', label: 'เหตุผล', type: 'textarea', required: true },
  ],
  actions: [reasonAction('approve', 'อนุมัติ', 'schedules:write', ['pending'], 'success', 'optional'), reasonAction('reject', 'ไม่อนุมัติ', 'schedules:write', ['pending'], 'danger')],
};

export const leaveConfig: ResourceConfig = {
  title: 'ใบลา',
  endpoint: '/leave-requests',
  perms: { read: 'leave:read', write: 'leave:request' },
  createLabel: 'ยื่นใบลา',
  dateFilter: true,
  attachments: true,
  columns: [
    { key: 'employee_name', label: 'พนักงาน', render: (r) => `${r.employee_code} ${r.employee_name}` },
    { key: 'leave_type', label: 'ประเภท', render: (r) => label('leave_type', r.leave_type) },
    { key: 'start_date', label: 'ตั้งแต่' },
    { key: 'end_date', label: 'ถึง' },
    { key: 'days', label: 'วัน' },
    { key: 'reason', label: 'เหตุผล' },
    { key: 'status', label: 'สถานะ' },
  ],
  filters: [
    { key: 'status', label: 'สถานะ', options: statusOpts(['pending', 'รออนุมัติ'], ['approved', 'อนุมัติ'], ['rejected', 'ไม่อนุมัติ'], ['cancelled', 'ยกเลิก']) },
    { key: 'leave_type', label: 'ประเภท', options: opts('leave_type') },
  ],
  canEdit: (r) => r.status === 'pending',
  form: [
    { name: 'employee_id', label: 'พนักงาน (เว้นว่าง = ตนเอง)', type: 'remote', remote: R.employees },
    { name: 'leave_type', label: 'ประเภทการลา', type: 'select', options: opts('leave_type'), required: true },
    { name: 'start_date', label: 'ตั้งแต่วันที่', type: 'date', required: true },
    { name: 'end_date', label: 'ถึงวันที่', type: 'date', required: true },
    { name: 'is_paid', label: 'ลาโดยได้รับค่าจ้าง', type: 'checkbox' },
    { name: 'reason', label: 'เหตุผล', type: 'textarea', required: true },
  ],
  actions: [
    reasonAction('approve', 'อนุมัติ', 'leave:approve', ['pending'], 'success', 'optional'),
    reasonAction('reject', 'ไม่อนุมัติ', 'leave:approve', ['pending'], 'danger'),
    { key: 'cancel', label: 'ยกเลิกใบลา', perm: 'leave:request', when: (r) => ['pending', 'approved'].includes(r.status), reason: true },
  ],
};

export const overtimeConfig: ResourceConfig = {
  title: 'OT',
  endpoint: '/overtime',
  perms: { read: 'overtime:read', write: 'overtime:request' },
  createLabel: 'ขอ OT',
  dateFilter: true,
  columns: [
    { key: 'work_date', label: 'วันที่' },
    { key: 'employee_name', label: 'พนักงาน', render: (r) => `${r.employee_code} ${r.employee_name}` },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'hours', label: 'ชั่วโมง' },
    { key: 'rate_multiplier', label: 'อัตรา (เท่า)' },
    { key: 'reason', label: 'เหตุผล' },
    { key: 'payroll_run_id', label: 'ใน Payroll', render: (r) => (r.payroll_run_id ? '✔' : '-') },
    { key: 'status', label: 'สถานะ' },
  ],
  filters: [
    { key: 'status', label: 'สถานะ', options: statusOpts(['pending', 'รออนุมัติ'], ['approved', 'อนุมัติ'], ['rejected', 'ไม่อนุมัติ']) },
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
  ],
  canEdit: (r) => r.status === 'pending',
  form: [
    { name: 'employee_id', label: 'พนักงาน', type: 'remote', remote: R.employees, required: true },
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true },
    { name: 'work_date', label: 'วันที่', type: 'date', required: true, defaultValue: todayISO },
    { name: 'hours', label: 'จำนวนชั่วโมง', type: 'number', required: true, min: 0.5, max: 12, step: '0.5' },
    {
      name: 'rate_multiplier', label: 'อัตรา OT (เท่า)', type: 'number', defaultValue: 1.5, step: '0.25', min: 1, max: 3,
      hint: 'งานเฝ้าดูแลสถานที่: OT วันทำงาน ≥ 1.25 เท่า, OT วันหยุด ≥ 2.5 เท่า — ชั่วโมงที่ลงเวลาแล้วระบบคิด OT ให้อัตโนมัติ ใช้คำขอนี้เติมส่วนต่างวันหยุดเท่านั้น (ดู LEGAL L6)',
    },
    { name: 'reason', label: 'เหตุผล', type: 'textarea', required: true },
  ],
  actions: [
    reasonAction('approve', 'อนุมัติ', 'overtime:approve', ['pending'], 'success', 'optional'),
    reasonAction('reject', 'ไม่อนุมัติ', 'overtime:approve', ['pending'], 'danger'),
    { key: 'unapprove', label: 'ยกเลิกอนุมัติ', perm: 'overtime:approve', when: (r) => r.status === 'approved' && !r.payroll_run_id, reason: true, tone: 'warning' },
  ],
};

export const attendanceConfig: ResourceConfig = {
  title: 'การลงเวลา',
  endpoint: '/attendance',
  perms: { read: 'attendance:read', export: 'attendance:read' },
  dateFilter: true,
  noCreate: true,
  attachments: true,
  columns: [
    { key: 'work_date', label: 'วันที่', sort: 'work_date' },
    { key: 'employee_name', label: 'พนักงาน', render: (r) => `${r.employee_code} ${r.employee_name}` },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'shift_code', label: 'ผลัด' },
    { key: 'check_in_at', label: 'เข้า', render: (r) => fmtDateTime(r.check_in_at) },
    { key: 'check_out_at', label: 'ออก', render: (r) => fmtDateTime(r.check_out_at) },
    { key: 'late_minutes', label: 'สาย (นาที)', sort: 'late_minutes', render: (r) => (r.late_minutes > 0 ? <span className="font-semibold text-amber-600">{r.late_minutes}</span> : '0') },
    { key: 'worked_minutes', label: 'ทำงาน (ชม.)', render: (r) => fmtNum(r.worked_minutes / 60, 1) },
    { key: 'within_geofence_in', label: 'ในพื้นที่', render: (r) => (r.within_geofence_in === false ? <Badge tone="red">นอกพื้นที่ {r.check_in_distance_m}ม.</Badge> : r.within_geofence_in ? '✔' : '-') },
    { key: 'source', label: 'ที่มา', render: (r) => (r.source === 'offline' ? <Badge tone="yellow">ออฟไลน์</Badge> : r.source === 'manual' ? <Badge tone="orange">บันทึกแทน</Badge> : 'ออนไลน์') },
  ],
  filters: [
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
    { key: 'employee_id', label: 'พนักงาน', remote: R.allEmployees },
    { key: 'within_geofence_in', label: 'Geofence', options: statusOpts(['true', 'ในพื้นที่'], ['false', 'นอกพื้นที่']) },
  ],
};

export const correctionsConfig: ResourceConfig = {
  title: 'คำขอแก้ไขเวลา',
  endpoint: '/attendance-corrections',
  perms: { read: 'attendance:read', write: ['attendance:write', 'attendance:checkin'] },
  createLabel: 'ขอแก้ไขเวลา',
  attachments: true,
  columns: [
    { key: 'work_date', label: 'วันที่' },
    { key: 'employee_name', label: 'พนักงาน', render: (r) => `${r.employee_code} ${r.employee_name}` },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'requested_check_in', label: 'เวลาเข้าที่ขอ', render: (r) => fmtDateTime(r.requested_check_in) },
    { key: 'requested_check_out', label: 'เวลาออกที่ขอ', render: (r) => fmtDateTime(r.requested_check_out) },
    { key: 'reason', label: 'เหตุผล' },
    { key: 'status', label: 'สถานะ' },
  ],
  filters: [{ key: 'status', label: 'สถานะ', options: statusOpts(['pending', 'รออนุมัติ'], ['approved', 'อนุมัติ'], ['rejected', 'ไม่อนุมัติ']) }],
  canEdit: () => false,
  form: [
    { name: 'employee_id', label: 'พนักงาน (เว้นว่าง = ตนเอง)', type: 'remote', remote: R.employees },
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true },
    { name: 'work_date', label: 'วันที่ทำงาน', type: 'date', required: true },
    { name: 'requested_check_in', label: 'เวลาเข้างาน', type: 'datetime', required: true },
    { name: 'requested_check_out', label: 'เวลาออกงาน', type: 'datetime' },
    { name: 'reason', label: 'เหตุผล', type: 'textarea', required: true },
  ],
  actions: [
    reasonAction('approve', 'อนุมัติ', 'attendance:approve', ['pending'], 'success', 'optional'),
    reasonAction('reject', 'ไม่อนุมัติ', 'attendance:approve', ['pending'], 'danger'),
    { key: 'cancel', label: 'ยกเลิกคำขอ', perm: 'attendance:checkin', when: (r) => r.status === 'pending' },
  ],
};

export const periodsConfig: ResourceConfig = {
  title: 'งวดเวลาทำงาน (ปิดงวด)',
  endpoint: '/attendance-periods',
  perms: { read: 'attendance:read', write: 'attendance:approve' },
  createLabel: 'สร้างงวด',
  columns: [
    { key: 'period_start', label: 'ตั้งแต่' },
    { key: 'period_end', label: 'ถึง' },
    { key: 'status', label: 'สถานะ' },
    { key: 'closed_at', label: 'ปิดเมื่อ' },
  ],
  canEdit: () => false,
  form: [
    { name: 'period_start', label: 'ตั้งแต่วันที่', type: 'date', required: true },
    { name: 'period_end', label: 'ถึงวันที่', type: 'date', required: true },
  ],
  actions: [reasonAction('close', 'ปิดงวด (ล็อกข้อมูล)', 'attendance:approve', ['open'], 'warning'), reasonAction('reopen', 'เปิดงวดใหม่', 'attendance:approve', ['closed'], 'danger')],
};

// =============================================================== ADVANCES
export const advancesConfig: ResourceConfig = {
  title: 'เงินเบิกรายวัน',
  endpoint: '/advances',
  perms: { read: 'advances:read', write: 'advances:request', delete: 'advances:request', export: 'advances:read' },
  createLabel: 'สร้างคำขอเบิก',
  dateFilter: true,
  attachments: true,
  columns: [
    { key: 'advance_no', label: 'เลขที่', sort: 'advance_no' },
    { key: 'request_date', label: 'วันที่', sort: 'request_date' },
    { key: 'employee_name', label: 'พนักงาน', render: (r) => `${r.employee_code} ${r.employee_name}` },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'amount', label: 'จำนวนเงิน', sort: 'amount', className: 'text-right' },
    { key: 'payroll_run_no', label: 'รอบเงินเดือน' },
    { key: 'status', label: 'สถานะ', sort: 'status' },
  ],
  filters: [
    {
      key: 'status',
      label: 'สถานะ',
      options: statusOpts(['draft', 'ร่าง'], ['submitted', 'ส่งแล้ว'], ['approved', 'อนุมัติ'], ['attached', 'ผูก Payroll'], ['deducted', 'หักแล้ว'], ['rejected', 'ไม่อนุมัติ'], ['cancelled', 'ยกเลิก']),
    },
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
  ],
  canEdit: (r) => r.status === 'draft',
  canDelete: (r) => r.status === 'draft',
  form: [
    { name: 'employee_id', label: 'พนักงาน (เว้นว่าง = ตนเอง)', type: 'remote', remote: R.employees },
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true },
    { name: 'request_date', label: 'วันที่เบิก', type: 'date', required: true, defaultValue: todayISO },
    { name: 'amount', label: 'จำนวนเงิน (บาท)', type: 'money', required: true, min: 1 },
    { name: 'reason', label: 'เหตุผล', type: 'textarea', required: true },
  ],
  actions: [
    { key: 'submit', label: 'ส่งขออนุมัติ', perm: 'advances:request', when: (r) => r.status === 'draft', tone: 'primary' },
    reasonAction('approve', 'อนุมัติ', 'advances:approve', ['submitted'], 'success', 'optional'),
    reasonAction('reject', 'ไม่อนุมัติ', 'advances:approve', ['submitted'], 'danger'),
    reasonAction('unapprove', 'ยกเลิกอนุมัติ', 'advances:approve', ['approved'], 'warning'),
    {
      key: 'attach',
      label: 'ผูกกับ Payroll',
      perm: 'advances:manage',
      when: (r) => r.status === 'approved',
      reason: 'optional',
      fields: [{ name: 'payroll_run_id', label: 'รอบเงินเดือน (draft)', type: 'remote', remote: R.draftRuns, required: true }],
    },
    reasonAction('detach', 'ถอดจาก Payroll', 'advances:manage', ['attached'], 'warning'),
    { key: 'mark-deducted', label: 'บันทึกว่าหักแล้ว', perm: 'advances:manage', when: (r) => r.status === 'attached' && ['paid', 'locked'].includes(r.payroll_run_status) },
    reasonAction('revert-deducted', 'ย้อนสถานะหัก', 'advances:manage', ['deducted'], 'danger'),
    { key: 'cancel', label: 'ยกเลิก', perm: 'advances:request', when: (r) => ['draft', 'submitted', 'approved'].includes(r.status), reason: true, tone: 'danger' },
  ],
};

// =============================================================== OPERATIONS
export const dailyReportsConfig: ResourceConfig = {
  title: 'รายงานประจำวัน',
  endpoint: '/daily-reports',
  perms: { read: 'reports:read', write: 'reports:write' },
  createLabel: 'เขียนรายงาน',
  dateFilter: true,
  attachments: true,
  columns: [
    { key: 'report_no', label: 'เลขที่' },
    { key: 'report_date', label: 'วันที่', sort: 'report_date' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'shift_name', label: 'ผลัด' },
    { key: 'manpower_actual', label: 'กำลังพล', render: (r) => `${r.manpower_actual}/${r.manpower_planned}` },
    { key: 'summary', label: 'สรุป', className: 'max-w-xs truncate' },
    { key: 'status', label: 'สถานะ' },
  ],
  filters: [
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
    { key: 'status', label: 'สถานะ', options: statusOpts(['draft', 'ร่าง'], ['submitted', 'ส่งแล้ว'], ['acknowledged', 'รับทราบ']) },
  ],
  canEdit: (r) => r.status === 'draft',
  form: [
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true, createOnly: true },
    { name: 'report_date', label: 'วันที่', type: 'date', required: true, defaultValue: todayISO, createOnly: true },
    { name: 'shift_id', label: 'ผลัด', type: 'remote', remote: R.shifts, createOnly: true },
    { name: 'manpower_planned', label: 'กำลังพลตามแผน', type: 'number', defaultValue: 0 },
    { name: 'manpower_actual', label: 'กำลังพลจริง', type: 'number', defaultValue: 0 },
    { name: 'weather', label: 'สภาพอากาศ' },
    { name: 'summary', label: 'สรุปเหตุการณ์', type: 'textarea', required: true },
    { name: 'issues', label: 'ปัญหา/ข้อสังเกต', type: 'textarea' },
  ],
  actions: [
    { key: 'submit', label: 'ส่งรายงาน', perm: 'reports:write', when: (r) => r.status === 'draft', tone: 'primary' },
    { key: 'acknowledge', label: 'รับทราบ', perm: 'reports:acknowledge', when: (r) => r.status === 'submitted', tone: 'success' },
  ],
};

export const handoversConfig: ResourceConfig = {
  title: 'ส่งมอบเวร',
  endpoint: '/handovers',
  perms: { read: 'reports:read', write: 'reports:write' },
  createLabel: 'บันทึกส่งมอบเวร',
  dateFilter: true,
  columns: [
    { key: 'handover_at', label: 'เวลา' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'from_employee_name', label: 'ผู้ส่ง' },
    { key: 'to_employee_name', label: 'ผู้รับ' },
    { key: 'equipment_ok', label: 'อุปกรณ์ครบ' },
    { key: 'keys_ok', label: 'กุญแจครบ' },
    { key: 'summary', label: 'สรุป', className: 'max-w-xs truncate' },
    { key: 'status', label: 'สถานะ' },
  ],
  filters: [{ key: 'site_id', label: 'หน่วยงาน', remote: R.sites }],
  canEdit: (r) => r.status === 'pending',
  form: [
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true, createOnly: true },
    { name: 'from_shift_id', label: 'จากผลัด', type: 'remote', remote: R.shifts },
    { name: 'to_shift_id', label: 'ไปผลัด', type: 'remote', remote: R.shifts },
    { name: 'from_employee_id', label: 'ผู้ส่งมอบ', type: 'remote', remote: R.employees },
    { name: 'to_employee_id', label: 'ผู้รับมอบ', type: 'remote', remote: R.employees },
    { name: 'equipment_ok', label: 'อุปกรณ์ครบ', type: 'checkbox', defaultValue: true },
    { name: 'keys_ok', label: 'กุญแจครบ', type: 'checkbox', defaultValue: true },
    { name: 'summary', label: 'สรุปการส่งมอบ', type: 'textarea', required: true },
    { name: 'pending_issues', label: 'เรื่องค้างดำเนินการ', type: 'textarea' },
  ],
  actions: [{ key: 'accept', label: 'รับมอบเวร', perm: 'reports:write', when: (r) => r.status === 'pending', tone: 'success' }],
};

export const siteLogsConfig: ResourceConfig = {
  title: 'บันทึกหน่วยงาน (Visitor/Vehicle/Key/Parcel ...)',
  endpoint: '/site-logs',
  perms: { read: 'reports:read', write: 'reports:write' },
  createLabel: 'เพิ่มบันทึก',
  dateFilter: true,
  attachments: true,
  columns: [
    { key: 'logged_at', label: 'เวลา' },
    { key: 'log_type', label: 'ประเภท', render: (r) => label('log_type', r.log_type) },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'subject_name', label: 'ชื่อ/รายการ' },
    { key: 'company', label: 'บริษัท' },
    { key: 'vehicle_plate', label: 'ทะเบียนรถ' },
    { key: 'purpose', label: 'วัตถุประสงค์' },
    { key: 'status', label: 'สถานะ' },
  ],
  filters: [
    { key: 'log_type', label: 'ประเภท', options: opts('log_type') },
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
  ],
  canEdit: (r) => r.status === 'open',
  form: [
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true, createOnly: true },
    { name: 'log_type', label: 'ประเภท', type: 'select', options: opts('log_type'), required: true, createOnly: true },
    { name: 'subject_name', label: 'ชื่อบุคคล/รายการ', required: true },
    { name: 'company', label: 'บริษัท/หน่วยงาน' },
    { name: 'id_card_last4', label: 'เลขบัตร 4 หลักท้าย', hint: 'ไม่เก็บเลขบัตรเต็ม (PDPA)' },
    { name: 'vehicle_plate', label: 'ทะเบียนรถ' },
    { name: 'purpose', label: 'วัตถุประสงค์' },
    { name: 'host_name', label: 'ผู้ที่มาติดต่อ' },
    { name: 'time_in', label: 'เวลาเข้า', type: 'datetime' },
    { name: 'item_description', label: 'รายละเอียดสิ่งของ/กุญแจ', type: 'textarea' },
    { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
  ],
  actions: [{ key: 'close', label: 'ปิด/ออก', perm: 'reports:write', when: (r) => r.status === 'open' }],
};

export const patrolRoutesConfig: ResourceConfig = {
  title: 'เส้นทางตรวจจุด',
  endpoint: '/patrol-routes',
  perms: { read: 'patrol:read', write: 'patrol:write', delete: 'patrol:write' },
  createLabel: 'เพิ่มเส้นทาง',
  columns: [
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'name', label: 'เส้นทาง' },
    { key: 'frequency_minutes', label: 'ความถี่ (นาที)' },
    { key: 'point_count', label: 'จำนวนจุด' },
    { key: 'is_active', label: 'ใช้งาน' },
  ],
  filters: [{ key: 'site_id', label: 'หน่วยงาน', remote: R.sites }],
  form: [
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true, createOnly: true },
    { name: 'name', label: 'ชื่อเส้นทาง', required: true },
    { name: 'frequency_minutes', label: 'ความถี่ (นาที)', type: 'number', defaultValue: 120, min: 10, max: 1440 },
    { name: 'is_active', label: 'ใช้งาน', type: 'checkbox', defaultValue: true },
    { name: 'description', label: 'รายละเอียด', type: 'textarea' },
  ],
};

export const patrolPointsConfig: ResourceConfig = {
  title: 'จุดตรวจ (QR)',
  endpoint: '/patrol-points',
  perms: { read: 'patrol:read', write: 'patrol:write', delete: 'patrol:write' },
  createLabel: 'เพิ่มจุดตรวจ',
  columns: [
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'route_name', label: 'เส้นทาง' },
    { key: 'sequence', label: 'ลำดับ' },
    { key: 'code', label: 'รหัส' },
    { key: 'name', label: 'ชื่อจุด' },
    { key: 'qr_code', label: 'รหัส QR', render: (r) => <code className="text-xs">{r.qr_code}</code> },
  ],
  filters: [{ key: 'route_id', label: 'เส้นทาง', remote: R.routes }],
  form: [
    { name: 'route_id', label: 'เส้นทาง', type: 'remote', remote: R.routes, required: true, createOnly: true },
    { name: 'code', label: 'รหัสจุด', required: true },
    { name: 'name', label: 'ชื่อจุด', required: true },
    { name: 'sequence', label: 'ลำดับ', type: 'number', defaultValue: 1 },
    { name: 'latitude', label: 'ละติจูด', type: 'number', step: '0.000001' },
    { name: 'longitude', label: 'ลองจิจูด', type: 'number', step: '0.000001' },
  ],
};

export const patrolLogsConfig: ResourceConfig = {
  title: 'ประวัติการตรวจจุด',
  endpoint: '/patrol-logs',
  perms: { read: 'patrol:read' },
  dateFilter: true,
  noCreate: true,
  columns: [
    { key: 'scanned_at', label: 'เวลา' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'route_name', label: 'เส้นทาง' },
    { key: 'point_name', label: 'จุด' },
    { key: 'employee_name', label: 'ผู้ตรวจ' },
    { key: 'result', label: 'ผล', render: (r) => <StatusBadge value={r.result} /> },
    { key: 'note', label: 'หมายเหตุ' },
  ],
  filters: [
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
    { key: 'result', label: 'ผล', options: statusOpts(['normal', 'ปกติ'], ['issue', 'พบปัญหา']) },
  ],
};

// =============================================================== QUALITY & EQUIPMENT
export const inspectionsConfig: ResourceConfig = {
  title: 'ตรวจคุณภาพหน่วยงาน',
  endpoint: '/inspections',
  perms: { read: 'inspections:read', write: 'inspections:write' },
  createLabel: 'บันทึกการตรวจ',
  dateFilter: true,
  attachments: true,
  columns: [
    { key: 'inspection_no', label: 'เลขที่' },
    { key: 'inspected_at', label: 'วันที่ตรวจ', sort: 'inspected_at' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'inspection_type', label: 'ประเภท', render: (r) => label('inspection_type', r.inspection_type) },
    { key: 'score', label: 'คะแนน', sort: 'score', render: (r) => (r.score == null ? '-' : <span className={Number(r.score) < 80 ? 'font-semibold text-red-600' : 'font-semibold text-emerald-700'}>{fmtNum(r.score, 1)}</span>) },
    { key: 'inspector_name', label: 'ผู้ตรวจ' },
    { key: 'ca_count', label: 'CA' },
    { key: 'status', label: 'สถานะ' },
  ],
  filters: [
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
    { key: 'inspection_type', label: 'ประเภท', options: opts('inspection_type') },
  ],
  canEdit: (r) => r.status === 'draft',
  form: [
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true, createOnly: true },
    { name: 'inspection_type', label: 'ประเภทการตรวจ', type: 'select', options: opts('inspection_type'), required: true, createOnly: true },
    { name: 'checklist', label: 'Checklist การตรวจ', type: 'checklist', defaultValue: () => [
      { item: 'แต่งกายถูกระเบียบ/ครบชุด', passed: true },
      { item: 'บัตรประจำตัวและใบอนุญาตพร้อม', passed: true },
      { item: 'สมุดบันทึกเหตุการณ์ครบถ้วน', passed: true },
      { item: 'ตรวจจุดครบตามรอบ', passed: true },
      { item: 'อุปกรณ์สื่อสารพร้อมใช้งาน', passed: true },
      { item: 'ความรู้แผนฉุกเฉินของหน่วยงาน', passed: true },
    ] },
    { name: 'score', label: 'คะแนน (0-100) – เว้นว่างให้คำนวณจาก Checklist', type: 'number', min: 0, max: 100 },
    { name: 'findings', label: 'ข้อค้นพบ', type: 'textarea' },
  ],
  actions: [
    { key: 'submit', label: 'ส่งผลตรวจ', perm: 'inspections:write', when: (r) => r.status === 'draft', tone: 'primary' },
    { key: 'close', label: 'ปิดการตรวจ', perm: 'inspections:write', when: (r) => r.status === 'submitted' },
  ],
};

export const correctiveConfig: ResourceConfig = {
  title: 'Corrective Action',
  subtitle: 'ปิดงานได้เมื่อแนบไฟล์หลักฐานและบันทึกหลักฐานแล้วเท่านั้น',
  endpoint: '/corrective-actions',
  perms: { read: 'corrective:read', write: 'corrective:write' },
  createLabel: 'สร้าง CA',
  dateFilter: true,
  attachments: true,
  columns: [
    { key: 'ca_no', label: 'เลขที่' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'title', label: 'เรื่อง' },
    { key: 'owner_name', label: 'ผู้รับผิดชอบ' },
    { key: 'due_date', label: 'กำหนดเสร็จ', sort: 'due_date', render: (r) => <span className={r.is_overdue ? 'font-semibold text-red-600' : ''}>{fmtDate(r.due_date)}</span> },
    { key: 'evidence_count', label: 'หลักฐาน' },
    { key: 'status', label: 'สถานะ', sort: 'status' },
  ],
  filters: [
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
    { key: 'status', label: 'สถานะ', options: statusOpts(['open', 'เปิด'], ['in_progress', 'ดำเนินการ'], ['pending_verification', 'รอตรวจ'], ['closed', 'ปิด']) },
  ],
  canEdit: (r) => !['closed', 'cancelled'].includes(r.status),
  form: [
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true, createOnly: true },
    { name: 'inspection_id', label: 'อ้างอิงการตรวจ', type: 'remote', remote: R.inspections, createOnly: true },
    { name: 'incident_id', label: 'อ้างอิงเหตุการณ์', type: 'remote', remote: R.incidents, createOnly: true },
    { name: 'title', label: 'เรื่อง', required: true, wide: true },
    { name: 'owner_user_id', label: 'ผู้รับผิดชอบ', type: 'remote', remote: R.users },
    { name: 'due_date', label: 'กำหนดเสร็จ', type: 'date', required: true },
    { name: 'follow_up_date', label: 'วันติดตาม', type: 'date' },
    { name: 'description', label: 'รายละเอียด', type: 'textarea' },
  ],
  actions: [
    { key: 'start', label: 'เริ่มดำเนินการ', perm: 'corrective:write', when: (r) => r.status === 'open' },
    {
      key: 'request-verification',
      label: 'ส่งตรวจหลักฐาน',
      perm: 'corrective:write',
      when: (r) => ['open', 'in_progress'].includes(r.status),
      confirm: 'กรุณาแนบไฟล์หลักฐานก่อนส่งตรวจ (เปิด "ดู" เพื่อแนบไฟล์)',
      fields: [{ name: 'evidence_note', label: 'บันทึกหลักฐาน', type: 'textarea', required: true }],
    },
    { key: 'close', label: 'ปิด CA', perm: 'corrective:close', when: (r) => r.status === 'pending_verification', tone: 'success', confirm: 'ระบบจะตรวจว่ามีไฟล์หลักฐานก่อนปิด' },
    reasonAction('reopen', 'ส่งกลับแก้ไข', 'corrective:close', ['pending_verification'], 'warning'),
    reasonAction('cancel', 'ยกเลิก', 'corrective:close', ['open', 'in_progress', 'pending_verification'], 'danger'),
  ],
};

export const equipmentConfig: ResourceConfig = {
  title: 'อุปกรณ์และเครื่องแบบ',
  endpoint: '/equipment',
  perms: { read: 'equipment:read', write: 'equipment:write', delete: 'equipment:write', export: 'equipment:read' },
  createLabel: 'เพิ่มอุปกรณ์',
  columns: [
    { key: 'asset_code', label: 'รหัส', sort: 'asset_code' },
    { key: 'category', label: 'ประเภท', render: (r) => label('equipment_category', r.category) },
    { key: 'name', label: 'ชื่อ' },
    { key: 'serial_no', label: 'Serial' },
    { key: 'holder_name', label: 'ผู้ถือครอง', render: (r) => (r.holder_name ? `${r.holder_code} ${r.holder_name}` : '-') },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'status', label: 'สถานะ', sort: 'status' },
  ],
  filters: [
    { key: 'category', label: 'ประเภท', options: opts('equipment_category') },
    { key: 'status', label: 'สถานะ', options: statusOpts(['in_stock', 'ในคลัง'], ['assigned', 'เบิกจ่าย'], ['repair', 'ซ่อม'], ['lost', 'สูญหาย'], ['retired', 'ปลดระวาง']) },
  ],
  canDelete: (r) => ['in_stock', 'retired'].includes(r.status),
  form: [
    { name: 'asset_code', label: 'รหัสทรัพย์สิน', required: true, createOnly: true },
    { name: 'category', label: 'ประเภท', type: 'select', options: opts('equipment_category'), required: true, createOnly: true },
    { name: 'name', label: 'ชื่ออุปกรณ์', required: true },
    { name: 'serial_no', label: 'Serial No.' },
    { name: 'size', label: 'ขนาด (เครื่องแบบ)' },
    { name: 'purchase_date', label: 'วันที่ซื้อ', type: 'date' },
    { name: 'cost', label: 'ราคา', type: 'money' },
    { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
  ],
  actions: [
    {
      key: 'assign',
      label: 'เบิกจ่าย',
      perm: 'equipment:write',
      when: (r) => r.status === 'in_stock',
      fields: [
        { name: 'employee_id', label: 'พนักงาน', type: 'remote', remote: R.employees },
        { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites },
        { name: 'expected_return', label: 'กำหนดคืน', type: 'date' },
        { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
      ],
      tone: 'primary',
    },
    {
      key: 'return',
      label: 'รับคืน',
      perm: 'equipment:write',
      when: (r) => r.status === 'assigned',
      fields: [
        { name: 'condition', label: 'สภาพ', type: 'select', options: statusOpts(['good', 'ปกติ'], ['damaged', 'ชำรุด'], ['lost', 'สูญหาย']), required: true, defaultValue: 'good' },
        { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
      ],
    },
    {
      key: 'status',
      label: 'เปลี่ยนสถานะ',
      perm: 'equipment:write',
      when: (r) => !['assigned', 'retired'].includes(r.status),
      reason: true,
      fields: [{ name: 'status', label: 'สถานะใหม่', type: 'select', options: statusOpts(['in_stock', 'ในคลัง'], ['repair', 'ซ่อม'], ['lost', 'สูญหาย'], ['retired', 'ปลดระวาง']), required: true }],
    },
  ],
};

export const assignmentsConfig: ResourceConfig = {
  title: 'ประวัติเบิก-คืนอุปกรณ์',
  endpoint: '/equipment-assignments',
  perms: { read: 'equipment:read' },
  noCreate: true,
  dateFilter: true,
  columns: [
    { key: 'asset_code', label: 'รหัส' },
    { key: 'equipment_name', label: 'อุปกรณ์' },
    { key: 'employee_name', label: 'พนักงาน' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'assigned_at', label: 'เบิกเมื่อ' },
    { key: 'assigned_by_name', label: 'ผู้จ่าย' },
    { key: 'returned_at', label: 'คืนเมื่อ' },
    { key: 'returned_condition', label: 'สภาพคืน' },
    { key: 'received_by_name', label: 'ผู้รับคืน' },
  ],
};

// =============================================================== SALES & BILLING
export const surveysConfig: ResourceConfig = {
  title: 'สำรวจหน้างาน (Site Survey)',
  endpoint: '/site-surveys',
  perms: { read: 'crm:read', write: 'crm:write' },
  createLabel: 'บันทึกการสำรวจ',
  attachments: true,
  columns: [
    { key: 'survey_date', label: 'วันที่' },
    { key: 'site_name', label: 'สถานที่' },
    { key: 'prospect_name', label: 'โอกาสขาย' },
    { key: 'num_posts', label: 'จุด' },
    { key: 'day_shift_guards', label: 'รปภ.กลางวัน' },
    { key: 'night_shift_guards', label: 'รปภ.กลางคืน' },
    { key: 'surveyed_by_name', label: 'ผู้สำรวจ' },
  ],
  form: [
    { name: 'opportunity_id', label: 'โอกาสขาย', type: 'remote', remote: R.opportunities },
    { name: 'site_name', label: 'ชื่อสถานที่', required: true },
    { name: 'survey_date', label: 'วันที่สำรวจ', type: 'date', required: true, defaultValue: todayISO },
    { name: 'num_posts', label: 'จำนวนจุด', type: 'number', defaultValue: 1 },
    { name: 'day_shift_guards', label: 'รปภ. กลางวัน', type: 'number', defaultValue: 1 },
    { name: 'night_shift_guards', label: 'รปภ. กลางคืน', type: 'number', defaultValue: 1 },
    { name: 'hours_per_shift', label: 'ชั่วโมง/ผลัด', type: 'number', defaultValue: 12 },
    { name: 'address', label: 'ที่อยู่', type: 'textarea' },
    { name: 'risk_points', label: 'จุดเสี่ยง', type: 'textarea' },
    { name: 'recommendations', label: 'ข้อเสนอแนะ', type: 'textarea' },
  ],
};

export const paymentsConfig: ResourceConfig = {
  title: 'รายการรับชำระ',
  endpoint: '/payments',
  perms: { read: 'billing:read' },
  noCreate: true,
  dateFilter: true,
  columns: [
    { key: 'payment_no', label: 'เลขที่' },
    { key: 'payment_date', label: 'วันที่' },
    { key: 'doc_no', label: 'เอกสาร' },
    { key: 'client_name', label: 'ลูกค้า' },
    { key: 'amount', label: 'จำนวนเงิน', className: 'text-right' },
    { key: 'wht_amount', label: 'หัก ณ ที่จ่าย', className: 'text-right', render: (r) => fmtMoney(r.wht_amount) },
    { key: 'method', label: 'วิธีชำระ', render: (r) => label('method', r.method) },
    { key: 'status', label: 'สถานะ' },
  ],
  actions: [reasonAction('void', 'Void', 'billing:payment', ['recorded'], 'danger')],
  filters: [{ key: 'status', label: 'สถานะ', options: statusOpts(['recorded', 'บันทึก'], ['voided', 'Void']) }],
};

// =============================================================== AI
export const aiEventsConfig: ResourceConfig = {
  title: 'เหตุการณ์จากระบบ AI',
  endpoint: '/ai-events',
  perms: { read: 'ai:read', export: 'ai:read' },
  noCreate: true,
  dateFilter: true,
  columns: [
    { key: 'occurred_at', label: 'เวลา', sort: 'occurred_at' },
    { key: 'severity', label: 'ระดับ', sort: 'severity' },
    { key: 'event_type', label: 'ประเภท' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'device_name', label: 'อุปกรณ์' },
    { key: 'description', label: 'รายละเอียด' },
    { key: 'incident_no', label: 'Incident' },
    { key: 'status', label: 'สถานะ', sort: 'status' },
  ],
  filters: [
    { key: 'status', label: 'สถานะ', options: statusOpts(['new', 'ใหม่'], ['acknowledged', 'รับทราบ'], ['escalated', 'ยกระดับ'], ['resolved', 'แก้ไขแล้ว'], ['false_alarm', 'ผิดพลาด']) },
    { key: 'severity', label: 'ระดับ', options: sev },
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
  ],
  actions: [
    { key: 'acknowledge', label: 'รับทราบ', perm: 'ai:operate', when: (r) => ['new', 'escalated'].includes(r.status), tone: 'primary' },
    reasonAction('escalate', 'ยกระดับ', 'ai:operate', ['new', 'acknowledged', 'escalated'], 'warning'),
    { key: 'create-incident', label: 'สร้าง Incident', perm: 'ai:operate', when: (r) => !r.incident_id && !['resolved', 'false_alarm'].includes(r.status), tone: 'danger' },
    reasonAction('resolve', 'ปิดเหตุการณ์', 'ai:operate', ['new', 'acknowledged', 'escalated'], 'success'),
    reasonAction('false-alarm', 'แจ้งเตือนผิดพลาด', 'ai:operate', ['new', 'acknowledged', 'escalated']),
  ],
};

export const aiDevicesConfig: ResourceConfig = {
  title: 'อุปกรณ์ AI Security',
  endpoint: '/ai-devices',
  perms: { read: 'ai:read', write: 'ai:manage', delete: 'ai:manage' },
  createLabel: 'เพิ่มอุปกรณ์',
  columns: [
    { key: 'device_code', label: 'รหัส' },
    { key: 'name', label: 'ชื่อ' },
    { key: 'device_type', label: 'ประเภท', render: (r) => label('device_type', r.device_type) },
    { key: 'vendor_name', label: 'ผู้ให้บริการ' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'last_heartbeat_at', label: 'Heartbeat ล่าสุด' },
    { key: 'open_events', label: 'เหตุค้าง' },
    { key: 'status', label: 'สถานะ' },
  ],
  filters: [
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
    { key: 'device_type', label: 'ประเภท', options: opts('device_type') },
    { key: 'status', label: 'สถานะ', options: statusOpts(['online', 'ออนไลน์'], ['offline', 'ออฟไลน์'], ['maintenance', 'ซ่อม'], ['retired', 'ปลดระวาง']) },
  ],
  form: [
    { name: 'vendor_id', label: 'ผู้ให้บริการ', type: 'remote', remote: R.vendors, required: true },
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true },
    { name: 'device_code', label: 'รหัสอุปกรณ์ (ตามระบบผู้ให้บริการ)', required: true },
    { name: 'device_type', label: 'ประเภท', type: 'select', options: opts('device_type'), required: true },
    { name: 'name', label: 'ชื่อ', required: true },
    { name: 'location_text', label: 'ตำแหน่งติดตั้ง' },
    { name: 'status', label: 'สถานะ', type: 'select', options: statusOpts(['online', 'ออนไลน์'], ['offline', 'ออฟไลน์'], ['maintenance', 'ซ่อม'], ['retired', 'ปลดระวาง']), defaultValue: 'offline' },
  ],
};

export const aiVendorsConfig: ResourceConfig = {
  title: 'ผู้ให้บริการ AI (Integration Adapter)',
  subtitle: 'Webhook: POST /api/integrations/ai/{code}/events พร้อม header x-rsc-timestamp และ x-rsc-signature (HMAC-SHA256)',
  endpoint: '/ai-vendors',
  perms: { read: 'ai:read', write: 'ai:manage' },
  createLabel: 'เพิ่มผู้ให้บริการ',
  columns: [
    { key: 'code', label: 'รหัส' },
    { key: 'name', label: 'ชื่อ' },
    { key: 'adapter', label: 'Adapter' },
    { key: 'device_count', label: 'อุปกรณ์' },
    { key: 'has_secret', label: 'มี Secret' },
    { key: 'is_active', label: 'ใช้งาน' },
  ],
  form: [
    { name: 'code', label: 'รหัส (a-z0-9_-)', required: true, createOnly: true },
    { name: 'name', label: 'ชื่อ', required: true },
    { name: 'adapter', label: 'Adapter', type: 'select', options: statusOpts(['generic', 'Generic (RSC format)'], ['cctv_ai', 'AI CCTV'], ['lpr', 'LPR'], ['panic', 'Panic Button'], ['fire', 'AI Fire']), required: true, defaultValue: 'generic' },
    { name: 'is_active', label: 'ใช้งาน', type: 'checkbox', defaultValue: true },
    { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
  ],
  actions: [
    {
      key: 'rotate-secret',
      label: 'สร้าง/เปลี่ยน Webhook Secret',
      perm: 'ai:manage',
      confirm: 'Secret เดิมจะใช้ไม่ได้ทันที และ Secret ใหม่จะแสดงเพียงครั้งเดียว',
      tone: 'warning',
      onDone: (_r, res) => {
        const d = (res as { data: { webhook_secret: string; webhook_url: string } }).data;
        window.prompt('คัดลอก Webhook Secret (แสดงครั้งเดียว)\nURL: ' + d.webhook_url, d.webhook_secret);
      },
    },
  ],
};

export const incidentsListColumns = [
  { key: 'incident_no', label: 'เลขที่', sort: 'incident_no' },
  { key: 'occurred_at', label: 'เวลาเกิดเหตุ', sort: 'occurred_at' },
  { key: 'site_name', label: 'หน่วยงาน' },
  { key: 'title', label: 'เรื่อง' },
  { key: 'category', label: 'ประเภท', render: (r: Row) => label('category', r.category) },
  { key: 'severity', label: 'ระดับ', sort: 'severity' },
  { key: 'status', label: 'สถานะ', sort: 'status' },
];
export const severityOptions = sev;
