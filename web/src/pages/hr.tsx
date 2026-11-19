import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Row } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtMoney } from '../lib/format';
import { label } from '../lib/labels';
import { ResourcePage } from '../components/resource';
import { Button, Loading, StatusBadge, useToast } from '../components/ui';
import { employeesConfig } from '../resources';

function EmployeeDetail({ r }: { r: Row }) {
  const { can } = useAuth();
  const toast = useToast();
  const [pii, setPii] = useState<Row | null>(null);
  const summary = useQuery({ queryKey: ['emp-summary', r.id], queryFn: () => api<{ data: Row }>(`/employees/${r.id}/summary`) });
  const s = summary.data?.data;
  const item = (l: string, v: unknown) => (
    <div className="border-b border-slate-100 py-1">
      <dt className="text-xs text-slate-500">{l}</dt>
      <dd className="text-sm font-medium">{(v as string) ?? '-'}</dd>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-semibold">
          {r.employee_code} {r.prefix ?? ''}
          {r.full_name} {r.nickname && `(${r.nickname})`}
        </h3>
        <StatusBadge value={r.status} />
      </div>
      <dl className="grid grid-cols-2 gap-x-6 sm:grid-cols-3">
        {item('ตำแหน่ง', r.position)}
        {item('หน่วยงาน', r.home_site_name)}
        {item('ประเภท', label('employment_type', r.employment_type))}
        {item('ค่าจ้าง', r.employment_type === 'monthly' ? `${fmtMoney(r.monthly_salary)} /เดือน` : `${fmtMoney(r.daily_wage)} /วัน`)}
        {item('ค่าตำแหน่ง/เดินทาง/เบี้ยขยัน', `${fmtMoney(r.position_allowance, 0)} / ${fmtMoney(r.travel_allowance, 0)} / ${fmtMoney(r.diligence_allowance, 0)}`)}
        {item('โทรศัพท์', r.phone)}
        {item('เลขบัตรประชาชน', pii?.national_id ?? r.national_id_masked)}
        {item('บัญชีธนาคาร', `${r.bank_name ?? '-'} ${pii?.bank_account_no ?? r.bank_account_masked ?? ''}`)}
        {item('ใบอนุญาต รปภ.', `${r.license_no ?? '-'} (หมดอายุ ${fmtDate(r.license_expiry)})`)}
        {item('ประวัติอาชญากรรม', `${r.criminal_check_result ?? '-'} (${fmtDate(r.criminal_check_date)})`)}
        {item('ตรวจสุขภาพ', `${r.health_check_result ?? '-'} (${fmtDate(r.health_check_date)})`)}
        {item('ติดต่อฉุกเฉิน', `${r.emergency_contact_name ?? '-'} ${r.emergency_contact_phone ?? ''} ${r.emergency_contact_relation ?? ''}`)}
        {item('วันเริ่มงาน', fmtDate(r.hire_date))}
        {item('วันลาออก', fmtDate(r.resign_date))}
        {item('เหตุผลสถานะ', r.status_reason)}
      </dl>
      {can('employees:read_sensitive') && !pii && (
        <Button
          size="sm"
          variant="warning"
          onClick={async () => {
            try {
              const d = await api<{ data: Row }>(`/employees/${r.id}/sensitive`);
              setPii(d.data);
              toast('การเปิดดูข้อมูลส่วนบุคคลถูกบันทึกใน Audit Log', 'info');
            } catch (e) {
              toast(e instanceof Error ? e.message : 'ไม่สำเร็จ', 'error');
            }
          }}
          data-testid="reveal-pii"
        >
          🔓 แสดงเลขบัตร/บัญชีเต็ม (บันทึก Audit)
        </Button>
      )}
      <div>
        <h4 className="mb-1 text-sm font-semibold">สรุปย้อนหลัง</h4>
        {summary.isLoading ? (
          <Loading />
        ) : (
          s && (
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
              <div>ลงเวลา 90 วัน: <b>{s.attendance_90d}</b></div>
              <div>สายรวม 90 วัน: <b>{s.late_minutes_90d} นาที</b></div>
              <div>ขาดงาน 90 วัน: <b>{s.absences_90d}</b></div>
              <div>ลาใน 1 ปี: <b>{s.leaves_365d}</b></div>
              <div>เงินเบิกค้างหัก: <b>{fmtMoney(s.outstanding_advances)}</b></div>
              <div>อุปกรณ์ถือครอง: <b>{s.equipment_held}</b></div>
            </div>
          )
        )}
      </div>
    </div>
  );
}

export function EmployeesPage() {
  return <ResourcePage config={{ ...employeesConfig, detail: (r) => <EmployeeDetail r={r} /> }} />;
}
