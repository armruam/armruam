import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, downloadFile, type Row } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtDateTime, fmtMoney, todayISO } from '../lib/format';
import { label } from '../lib/labels';
import { FormFields, History, ResourcePage, type ResourceConfig, validateRequired } from '../components/resource';
import { Button, Card, ConfirmDialog, EmptyState, ErrorState, Loading, Modal, PageHeader, StatCard, StatusBadge, useToast } from '../components/ui';
import { R } from '../resources';

const runsConfig: ResourceConfig = {
  title: 'Payroll',
  subtitle: 'Draft → Reviewed → Approved → Paid → Locked • แก้ไขรอบที่ล็อกแล้วต้องใช้ Reversal/Adjustment',
  endpoint: '/payroll-runs',
  perms: { read: ['payroll:prepare', 'payroll:approve', 'payroll:pay', 'payroll:lock'], write: 'payroll:prepare' },
  createLabel: 'สร้างรอบเงินเดือน',
  columns: [
    { key: 'run_no', label: 'เลขที่', render: (r) => <Link className="font-medium text-rsc-700 hover:underline" to={`/payroll/${r.id}`}>{r.run_no}</Link> },
    { key: 'run_type', label: 'ประเภท', render: (r) => label('run_type', r.run_type) },
    { key: 'period_start', label: 'งวด', render: (r) => `${fmtDate(r.period_start)} – ${fmtDate(r.period_end)}` },
    { key: 'site_name', label: 'หน่วยงาน', render: (r) => r.site_name ?? 'ทุกหน่วยงาน' },
    { key: 'employee_count', label: 'พนักงาน' },
    { key: 'total_net', label: 'สุทธิ', className: 'text-right' },
    { key: 'status', label: 'สถานะ' },
  ],
  filters: [{ key: 'status', label: 'สถานะ', options: ['draft', 'reviewed', 'approved', 'paid', 'locked', 'reversed', 'cancelled'].map((v) => ({ value: v, label: v })) }],
  canEdit: (r) => r.status === 'draft',
  form: [
    { name: 'run_type', label: 'ประเภท', type: 'select', options: [{ value: 'regular', label: 'ปกติ' }, { value: 'adjustment', label: 'ปรับปรุง (Adjustment)' }], defaultValue: 'regular', createOnly: true, required: true },
    { name: 'site_id', label: 'หน่วยงาน (เว้นว่าง = ทุกหน่วยงาน)', type: 'remote', remote: R.sites, createOnly: true },
    { name: 'period_start', label: 'งวดตั้งแต่', type: 'date', required: true, createOnly: true },
    { name: 'period_end', label: 'งวดถึง', type: 'date', required: true, createOnly: true },
    { name: 'pay_date', label: 'วันจ่าย', type: 'date', required: true, defaultValue: todayISO },
    { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
  ],
};

export function PayrollRunsPage() {
  return <ResourcePage config={runsConfig} />;
}

type Step = { key: string; label: string; perm: string; from: string[]; reason?: boolean; tone?: 'primary' | 'success' | 'danger' | 'warning' | 'secondary' };
const STEPS: Step[] = [
  { key: 'review', label: 'ตรวจทาน (Review)', perm: 'payroll:prepare', from: ['draft'], tone: 'primary' },
  { key: 'unreview', label: 'ย้อนกลับเป็น Draft', perm: 'payroll:prepare', from: ['reviewed'], reason: true, tone: 'secondary' },
  { key: 'approve', label: 'อนุมัติ', perm: 'payroll:approve', from: ['reviewed'], tone: 'success' },
  { key: 'unapprove', label: 'ยกเลิกอนุมัติ', perm: 'payroll:approve', from: ['approved'], reason: true, tone: 'warning' },
  { key: 'mark-paid', label: 'บันทึกจ่ายแล้ว', perm: 'payroll:pay', from: ['approved'], tone: 'success' },
  { key: 'lock', label: 'ล็อกรอบ', perm: 'payroll:lock', from: ['paid'], tone: 'primary' },
  { key: 'reverse', label: 'Reverse', perm: 'payroll:reverse', from: ['approved', 'paid', 'locked'], reason: true, tone: 'danger' },
  { key: 'cancel', label: 'ยกเลิกรอบ', perm: 'payroll:prepare', from: ['draft', 'reviewed'], reason: true, tone: 'danger' },
];

export function PayrollRunDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const [step, setStep] = useState<Step | null>(null);
  const [adjOpen, setAdjOpen] = useState(false);
  const [adj, setAdj] = useState<Row>({ adj_type: 'income' });
  const [adjErr, setAdjErr] = useState<Record<string, string>>({});
  const [calcBusy, setCalcBusy] = useState(false);
  const run = useQuery({ queryKey: ['run', id], queryFn: () => api<{ data: Row }>(`/payroll-runs/${id}`) });
  const items = useQuery({ queryKey: ['run-items', id], queryFn: () => api<{ data: Row[] }>(`/payroll-runs/${id}/items`) });
  const adjs = useQuery({ queryKey: ['run-adj', id], queryFn: () => api<{ data: Row[] }>(`/payroll-runs/${id}/adjustments`) });
  const reload = () => {
    void qc.invalidateQueries({ queryKey: ['run', id] });
    void qc.invalidateQueries({ queryKey: ['run-items', id] });
    void qc.invalidateQueries({ queryKey: ['run-adj', id] });
  };
  if (run.isLoading) return <Loading />;
  if (run.error) return <ErrorState error={run.error} />;
  const r = run.data!.data;
  const calc = async () => {
    setCalcBusy(true);
    try {
      const res = await api<{ data: { employees: number; skipped: unknown[] } }>(`/payroll-runs/${id}/calculate`, { method: 'POST' });
      toast(`คำนวณแล้ว ${res.data.employees} คน${res.data.skipped.length ? ` (ข้าม ${res.data.skipped.length} คนที่อยู่ในรอบอื่น)` : ''}`);
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'คำนวณไม่สำเร็จ', 'error');
    } finally {
      setCalcBusy(false);
    }
  };
  const fields = [
    { name: 'employee_id', label: 'พนักงาน', type: 'remote' as const, remote: R.allEmployees, required: true },
    { name: 'adj_type', label: 'ประเภท', type: 'select' as const, options: [{ value: 'income', label: 'รายได้เพิ่ม' }, { value: 'deduction', label: 'รายการหัก' }], required: true },
    { name: 'amount', label: 'จำนวนเงิน', type: 'money' as const, required: true },
    { name: 'reason', label: 'เหตุผล', type: 'textarea' as const, required: true },
  ];
  return (
    <div>
      <PageHeader
        title={`Payroll ${r.run_no}`}
        subtitle={`${label('run_type', r.run_type)} • งวด ${fmtDate(r.period_start)} – ${fmtDate(r.period_end)} • จ่าย ${fmtDate(r.pay_date)} • ${r.site_name ?? 'ทุกหน่วยงาน'}`}
        actions={
          <>
            <Button variant="secondary" onClick={() => nav('/payroll')}>
              ← กลับ
            </Button>
            {r.status === 'draft' && can('payroll:prepare') && (
              <Button onClick={calc} loading={calcBusy} data-testid="calc-btn">
                คำนวณ Payroll
              </Button>
            )}
            {['approved', 'paid', 'locked'].includes(r.status) && can('payroll:export') && (
              <Button variant="secondary" onClick={() => void downloadFile(`/payroll-runs/${id}/export`, {}, `${r.run_no}.csv`)}>
                ⬇ ไฟล์โอนเงิน CSV
              </Button>
            )}
            {STEPS.filter((s) => s.from.includes(r.status) && can(s.perm)).map((s) => (
              <Button key={s.key} variant={s.tone} onClick={() => setStep(s)} data-testid={`step-${s.key}`}>
                {s.label}
              </Button>
            ))}
          </>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <StatCard label="สถานะ" value={<StatusBadge value={r.status} />} sub={r.calculated_at ? `คำนวณ ${fmtDateTime(r.calculated_at)}` : 'ยังไม่คำนวณ/ต้องคำนวณใหม่'} />
        <StatCard label="พนักงาน" value={r.employee_count} />
        <StatCard label="รายได้รวม" value={fmtMoney(r.total_gross)} tone="green" />
        <StatCard label="รายการหักรวม" value={fmtMoney(r.total_deduction)} tone="yellow" />
        <StatCard label="สุทธิ" value={fmtMoney(r.total_net)} />
      </div>
      <Card className="mb-4" title="ผู้ดำเนินการ (Segregation of Duties)">
        <dl className="grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
          <div>
            <dt className="text-slate-500">จัดทำ</dt>
            <dd>{r.created_by_name ?? '-'}</dd>
          </div>
          <div>
            <dt className="text-slate-500">ตรวจทาน</dt>
            <dd>{r.reviewed_by_name ?? '-'}</dd>
          </div>
          <div>
            <dt className="text-slate-500">อนุมัติ</dt>
            <dd>{r.approved_by_name ?? '-'}</dd>
          </div>
          <div>
            <dt className="text-slate-500">อ้างอิง Reversal</dt>
            <dd>{r.reverses_run_no ?? r.reversal_reason ?? '-'}</dd>
          </div>
        </dl>
      </Card>
      <Card
        className="mb-4"
        title="Adjustments"
        actions={
          r.status === 'draft' && can('payroll:prepare') ? (
            <Button size="sm" onClick={() => setAdjOpen(true)}>
              + เพิ่ม Adjustment
            </Button>
          ) : undefined
        }
      >
        {adjs.isLoading ? (
          <Loading />
        ) : !adjs.data?.data.length ? (
          <p className="text-sm text-slate-500">ไม่มีรายการปรับปรุง</p>
        ) : (
          <ul className="divide-y text-sm">
            {adjs.data.data.map((a) => (
              <li key={a.id} className="flex justify-between py-1">
                <span>
                  {a.employee_code} {a.employee_name} • {a.adj_type === 'income' ? 'รายได้' : 'หัก'} • {a.reason}
                </span>
                <span className="font-medium">{fmtMoney(a.amount)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="รายการพนักงาน">
        {items.isLoading ? (
          <Loading />
        ) : items.error ? (
          <ErrorState error={items.error} />
        ) : !items.data?.data.length ? (
          <EmptyState title="ยังไม่มีรายการ" hint={r.status === 'draft' ? 'กด "คำนวณ Payroll" เพื่อดึงข้อมูลการลงเวลา OT เงินเบิก' : undefined} />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs" data-testid="payroll-items">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  {['รหัส', 'ชื่อ', 'วัน', 'ค่าแรง', 'OT ชม.', 'OT', 'ค่าตำแหน่ง', 'เดินทาง', 'เบี้ยขยัน', 'อื่น', 'รวมได้', 'เงินเบิก', 'ขาด/สาย', 'ปกส.', 'ภาษี', 'หักอื่น', 'สุทธิ'].map((h) => (
                    <th key={h} className="whitespace-nowrap px-2 py-2 text-right first:text-left [&:nth-child(2)]:text-left">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {items.data.data.map((i) => (
                  <tr key={i.id} className={i.is_void ? 'text-slate-400 line-through' : Number(i.net_pay) < 0 ? 'bg-red-50' : ''}>
                    <td className="px-2 py-1">{i.employee_code}</td>
                    <td className="whitespace-nowrap px-2 py-1">{i.employee_name}</td>
                    <td className="px-2 py-1 text-right">{i.days_worked}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(i.regular_pay)}</td>
                    <td className="px-2 py-1 text-right">{i.ot_hours}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(i.ot_pay)}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(i.position_allowance)}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(i.travel_allowance)}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(i.diligence_allowance)}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(i.other_income)}</td>
                    <td className="px-2 py-1 text-right font-medium">{fmtMoney(i.gross_income)}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(i.advance_deduction)}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(Number(i.absence_deduction) + Number(i.late_deduction))}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(i.sso_employee)}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(i.withholding_tax)}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(i.other_deduction)}</td>
                    <td className="px-2 py-1 text-right font-semibold">{fmtMoney(i.net_pay)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {can('audit:read') && (
        <Card className="mt-4" title="ประวัติ (Audit Log)">
          <History entityType="payroll-runs" entityId={id!} />
        </Card>
      )}
      {step && (
        <ConfirmDialog
          open
          title={step.label}
          message={step.key === 'reverse' ? 'ระบบจะสร้างรอบ Reversal (ยอดติดลบ) และคืนสถานะเงินเบิกให้หักใหม่ได้ครั้งเดียวในรอบที่ถูกต้อง' : `ยืนยัน "${step.label}" รอบ ${r.run_no}?`}
          tone={step.tone}
          confirmText={step.label}
          requireReason={step.reason ? true : undefined}
          onClose={() => setStep(null)}
          onConfirm={async (reason) => {
            await api(`/payroll-runs/${id}/${step.key}`, { method: 'POST', body: reason ? { reason } : {} });
            toast(`${step.label}สำเร็จ`);
            reload();
          }}
        />
      )}
      <Modal
        open={adjOpen}
        title="เพิ่ม Adjustment"
        onClose={() => setAdjOpen(false)}
        footer={
          <Button
            onClick={async () => {
              const e = validateRequired(fields, adj, 'create');
              setAdjErr(e);
              if (Object.keys(e).length) return;
              try {
                await api(`/payroll-runs/${id}/adjustments`, { body: adj });
                toast('เพิ่ม Adjustment แล้ว — กรุณาคำนวณใหม่');
                setAdjOpen(false);
                setAdj({ adj_type: 'income' });
                reload();
              } catch (er) {
                toast(er instanceof Error ? er.message : 'ไม่สำเร็จ', 'error');
              }
            }}
          >
            บันทึก
          </Button>
        }
      >
        <FormFields fields={fields} values={adj} setValues={setAdj} errors={adjErr} mode="create" />
      </Modal>
    </div>
  );
}
