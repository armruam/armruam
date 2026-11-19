import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Row } from '../lib/api';
import { useAuth } from '../lib/auth';
import { addDaysISO, fmtDate, fmtDateTime, fmtNum, todayISO } from '../lib/format';
import { label } from '../lib/labels';
import { FormFields, RemoteSelect, type FieldDef } from '../components/resource';
import { Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, Field, Forbidden, inputCls, Loading, Modal, PageHeader, StatusBadge, Tabs, useToast } from '../components/ui';
import { R } from '../resources';

// ---------------------------------------------------------------- Users
export function UsersPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Row | null | undefined>(undefined);
  const [values, setValues] = useState<Row>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: 'reset' | 'unlock' | 'delete'; row: Row } | null>(null);
  const users = useQuery({ queryKey: ['admin-users', q], queryFn: () => api<{ data: Row[] }>('/admin/users', { query: { q } }), enabled: can('users:manage') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api<{ data: Row[] }>('/lookups/roles') });
  const sites = useQuery({ queryKey: ['options', '/sites', 'all'], queryFn: () => api<{ data: Row[] }>('/sites', { query: { pageSize: 200 } }) });
  if (!can('users:manage')) return <Forbidden />;
  const open = async (row: Row | null) => {
    setErr('');
    if (row) {
      const full = await api<{ data: Row }>(`/admin/users/${row.id}`);
      setValues({ ...full.data, reason: '' });
    } else setValues({ role_codes: [], site_ids: [] });
    setEdit(row);
  };
  const toggle = (k: 'role_codes' | 'site_ids', v: string) => {
    const cur: string[] = values[k] ?? [];
    setValues({ ...values, [k]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] });
  };
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const body: Row = { full_name: values.full_name, phone: values.phone || null, role_codes: values.role_codes, site_ids: values.site_ids, employee_id: values.employee_id ?? null, client_id: values.client_id ?? null };
      if (edit) {
        body.is_active = values.is_active;
        body.reason = values.reason;
        await api(`/admin/users/${edit.id}`, { method: 'PATCH', body });
        toast('บันทึกผู้ใช้แล้ว');
      } else {
        body.email = values.email;
        if (values.password) body.password = values.password;
        const r = await api<{ temporaryPassword?: string }>('/admin/users', { body });
        if (r.temporaryPassword) window.prompt('รหัสผ่านชั่วคราว (แสดงครั้งเดียว ผู้ใช้ต้องเปลี่ยนเมื่อเข้าระบบครั้งแรก)', r.temporaryPassword);
        toast('สร้างผู้ใช้แล้ว');
      }
      setEdit(undefined);
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'ไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };
  const baseFields: FieldDef[] = [
    ...(edit ? [] : [{ name: 'email', label: 'อีเมล', type: 'email' as const, required: true }, { name: 'password', label: 'รหัสผ่าน (เว้นว่าง = สร้างอัตโนมัติ)', type: 'password' as const }]),
    { name: 'full_name', label: 'ชื่อ-นามสกุล', required: true },
    { name: 'phone', label: 'โทรศัพท์', type: 'tel' },
    { name: 'employee_id', label: 'ผูกกับพนักงาน (สำหรับ รปภ./หัวหน้าหน่วย)', type: 'remote', remote: R.allEmployees },
    { name: 'client_id', label: 'ผูกกับลูกค้า (สำหรับ Client Viewer)', type: 'remote', remote: R.clients },
    ...(edit ? [{ name: 'is_active', label: 'เปิดใช้งาน', type: 'checkbox' as const }, { name: 'reason', label: 'เหตุผลการแก้ไข', required: true }] : []),
  ];
  return (
    <div>
      <PageHeader title="ผู้ใช้งานระบบ" subtitle="กำหนดบทบาท (Role) และหน่วยงานที่เข้าถึงได้ (Data Scope)" actions={<Button onClick={() => void open(null)} data-testid="create-user">+ เพิ่มผู้ใช้</Button>} />
      <Card>
        <input className={`${inputCls()} mb-3 sm:w-72`} placeholder="ค้นหาชื่อ/อีเมล" value={q} onChange={(e) => setQ(e.target.value)} />
        {users.isLoading ? <Loading /> : users.error ? <ErrorState error={users.error} /> : !users.data?.data.length ? <EmptyState /> : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50"><tr>{['ชื่อ', 'อีเมล', 'บทบาท', 'หน่วยงาน', 'เข้าระบบล่าสุด', 'สถานะ', ''].map((h) => <th key={h} className="px-2 py-2 text-left">{h}</th>)}</tr></thead>
              <tbody className="divide-y">
                {users.data.data.map((u) => (
                  <tr key={u.id}>
                    <td className="px-2 py-2 font-medium">{u.full_name}</td>
                    <td className="px-2 py-2">{u.email}</td>
                    <td className="px-2 py-2"><div className="flex flex-wrap gap-1">{u.role_codes.map((r: string) => <Badge key={r} tone="blue">{label('role', r)}</Badge>)}</div></td>
                    <td className="px-2 py-2">{u.site_count || '-'}</td>
                    <td className="px-2 py-2">{fmtDateTime(u.last_login_at)}</td>
                    <td className="px-2 py-2">{!u.is_active ? <Badge tone="gray">ปิดใช้งาน</Badge> : u.locked_until && new Date(u.locked_until) > new Date() ? <Badge tone="red">ถูกล็อก</Badge> : <Badge tone="green">ใช้งาน</Badge>}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-right">
                      <Button size="sm" variant="secondary" onClick={() => void open(u)}>แก้ไข</Button>{' '}
                      <Button size="sm" variant="ghost" onClick={() => setConfirm({ kind: 'reset', row: u })}>รีเซ็ตรหัส</Button>
                      {u.locked_until && <Button size="sm" variant="ghost" onClick={() => setConfirm({ kind: 'unlock', row: u })}>ปลดล็อก</Button>}
                      <Button size="sm" variant="ghost" className="text-red-600" onClick={() => setConfirm({ kind: 'delete', row: u })}>ลบ</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Modal open={edit !== undefined} title={edit ? `แก้ไขผู้ใช้ ${edit.email}` : 'เพิ่มผู้ใช้'} onClose={() => setEdit(undefined)} wide footer={<><Button variant="secondary" onClick={() => setEdit(undefined)}>ยกเลิก</Button><Button onClick={save} loading={busy} data-testid="save-user">บันทึก</Button></>}>
        {err && <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{err}</div>}
        <FormFields fields={baseFields} values={values} setValues={setValues} errors={{}} mode="create" />
        <h4 className="mb-2 mt-4 text-sm font-semibold">บทบาท</h4>
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
          {roles.data?.data.map((r) => (
            <label key={r.code} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={(values.role_codes ?? []).includes(r.code)} onChange={() => toggle('role_codes', r.code)} />
              {r.name_th} <span className="text-[10px] text-slate-400">({r.data_scope})</span>
            </label>
          ))}
        </div>
        <h4 className="mb-2 mt-4 text-sm font-semibold">หน่วยงานที่เข้าถึงได้ (สำหรับบทบาทขอบเขต assigned_sites/self)</h4>
        <div className="grid max-h-48 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">
          {sites.data?.data.map((s) => (
            <label key={s.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={(values.site_ids ?? []).includes(s.id)} onChange={() => toggle('site_ids', s.id)} />
              {s.code} {s.name}
            </label>
          ))}
        </div>
      </Modal>
      {confirm && (
        <ConfirmDialog
          open
          title={confirm.kind === 'reset' ? 'รีเซ็ตรหัสผ่าน' : confirm.kind === 'unlock' ? 'ปลดล็อกบัญชี' : 'ลบผู้ใช้'}
          message={confirm.row.email}
          tone={confirm.kind === 'delete' ? 'danger' : 'primary'}
          requireReason
          onClose={() => setConfirm(null)}
          onConfirm={async (reason) => {
            const id = confirm.row.id;
            if (confirm.kind === 'delete') await api(`/admin/users/${id}`, { method: 'DELETE', body: { reason } });
            else {
              const r = await api<{ temporaryPassword?: string }>(`/admin/users/${id}/${confirm.kind === 'reset' ? 'reset-password' : 'unlock'}`, { body: { reason } });
              if (r.temporaryPassword) window.prompt('รหัสผ่านชั่วคราว (แสดงครั้งเดียว)', r.temporaryPassword);
            }
            toast('ดำเนินการแล้ว');
            void qc.invalidateQueries({ queryKey: ['admin-users'] });
          }}
        />
      )}
    </div>
  );
}

export function PermissionMatrixPage() {
  const { data, isLoading, error } = useQuery({ queryKey: ['perm-matrix'], queryFn: () => api<{ data: { roles: Row[]; permissions: Row[]; matrix: Record<string, string[]> } }>('/admin/permission-matrix') });
  if (isLoading) return <Loading />;
  if (error) return <ErrorState error={error} />;
  const d = data!.data;
  return (
    <div>
      <PageHeader title="Permission Matrix" subtitle="สิทธิ์ถูกบังคับที่ Backend ทุก API และกรองข้อมูลตามขอบเขต (Data Scope) ของบทบาท" />
      <Card>
        <div className="overflow-x-auto">
          <table className="min-w-full text-xs" data-testid="perm-matrix">
            <thead className="sticky top-0 bg-slate-50">
              <tr>
                <th className="px-2 py-2 text-left">สิทธิ์</th>
                {d.roles.map((r) => <th key={r.code} className="px-1 py-2 text-center" title={r.name_th}><div className="w-14 truncate">{label('role', r.code)}</div><div className="text-[9px] font-normal text-slate-400">{r.data_scope}</div></th>)}
              </tr>
            </thead>
            <tbody className="divide-y">
              {d.permissions.map((p) => (
                <tr key={p.code}>
                  <td className="whitespace-nowrap px-2 py-1"><code>{p.code}</code><div className="text-[10px] text-slate-500">{p.description}</div></td>
                  {d.roles.map((r) => <td key={r.code} className="text-center">{d.matrix[r.code]?.includes(p.code) ? <span className="text-emerald-600">●</span> : <span className="text-slate-200">·</span>}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

export function AuditLogPage() {
  const [f, setF] = useState<Row>({ from: addDaysISO(todayISO(), -7), to: todayISO(), page: 1 });
  const { data, isLoading, error } = useQuery({ queryKey: ['audit', f], queryFn: () => api<{ data: Row[]; total: number; pageSize: number }>('/audit-logs', { query: f }) });
  return (
    <div>
      <PageHeader title="Audit Log" subtitle="บันทึกแบบเพิ่มได้อย่างเดียว (append-only) ระบุผู้ดำเนินการ เวลา ค่าเดิม ค่าใหม่ เหตุผล IP และ Session" />
      <Card>
        <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-5">
          <input className={inputCls()} placeholder="ประเภทข้อมูล เช่น payroll-runs" value={f.entity_type ?? ''} onChange={(e) => setF({ ...f, entity_type: e.target.value || undefined, page: 1 })} />
          <input className={inputCls()} placeholder="การกระทำ เช่น approve" value={f.action ?? ''} onChange={(e) => setF({ ...f, action: e.target.value || undefined, page: 1 })} />
          <input className={inputCls()} placeholder="อีเมลผู้ดำเนินการ" value={f.actor ?? ''} onChange={(e) => setF({ ...f, actor: e.target.value || undefined, page: 1 })} />
          <input type="date" className={inputCls()} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, page: 1 })} />
          <input type="date" className={inputCls()} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value, page: 1 })} />
        </div>
        {isLoading ? <Loading /> : error ? <ErrorState error={error} /> : !data?.data.length ? <EmptyState title="ไม่พบรายการ" /> : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-full text-xs" data-testid="audit-table">
                <thead className="bg-slate-50"><tr>{['เวลา', 'ผู้ดำเนินการ', 'การกระทำ', 'ข้อมูล', 'เหตุผล', 'IP', 'รายละเอียด'].map((h) => <th key={h} className="px-2 py-2 text-left">{h}</th>)}</tr></thead>
                <tbody className="divide-y">
                  {data.data.map((a) => (
                    <tr key={a.id} className="align-top">
                      <td className="whitespace-nowrap px-2 py-1">{fmtDateTime(a.occurred_at)}</td>
                      <td className="px-2 py-1">{a.actor_email ?? '-'}</td>
                      <td className="px-2 py-1"><Badge tone={/delete|cancel|reverse|void|reject|unapprove/.test(a.action) ? 'red' : /approve|lock|issue/.test(a.action) ? 'green' : 'gray'}>{a.action}</Badge></td>
                      <td className="px-2 py-1">{a.entity_type}<div className="text-[10px] text-slate-400">{a.entity_id}</div></td>
                      <td className="px-2 py-1">{a.reason ?? '-'}</td>
                      <td className="px-2 py-1">{a.ip ?? '-'}</td>
                      <td className="px-2 py-1">
                        <details><summary className="cursor-pointer text-rsc-700">ดู</summary><pre className="max-h-48 max-w-md overflow-auto whitespace-pre-wrap text-[10px]">{JSON.stringify({ old: a.old_values, new: a.new_values }, null, 1)}</pre></details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex justify-between text-sm">
              <span>ทั้งหมด {fmtNum(data.total)} รายการ</span>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={f.page <= 1} onClick={() => setF({ ...f, page: f.page - 1 })}>ก่อนหน้า</Button>
                <Button size="sm" variant="secondary" disabled={f.page * data.pageSize >= data.total} onClick={() => setF({ ...f, page: f.page + 1 })}>ถัดไป</Button>
              </div>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}

export function SettingsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState('rates');
  const rates = useQuery({ queryKey: ['rates'], queryFn: () => api<{ data: Row[] }>('/settings/rates') });
  const targets = useQuery({ queryKey: ['kpi-targets'], queryFn: () => api<{ data: Row[] }>('/settings/kpi-targets') });
  const [rateForm, setRateForm] = useState<Row | null>(null);
  const [kpi, setKpi] = useState<Row>({ period_month: `${todayISO().slice(0, 7)}-01`, metric: 'revenue' });
  return (
    <div>
      <PageHeader title="ค่าตั้งระบบ" subtitle="สูตรค่าแรง OT ประกันสังคม VAT Margin ฯลฯ เก็บเป็น Config พร้อมวันที่มีผล (Effective Date) — แก้ได้โดยไม่ต้องแก้โค้ด" />
      <Tabs tabs={[{ key: 'rates', label: 'อัตราและสูตร' }, { key: 'kpi', label: 'เป้าหมาย KPI' }]} value={tab} onChange={setTab} />
      {tab === 'rates' ? (
        <Card>
          {rates.isLoading ? <Loading /> : rates.error ? <ErrorState error={rates.error} /> : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm" data-testid="rates-table">
                <thead className="bg-slate-50"><tr>{['รหัส', 'คำอธิบาย', 'ค่า', 'มีผลตั้งแต่', 'สถานะ', ''].map((h) => <th key={h} className="px-2 py-2 text-left">{h}</th>)}</tr></thead>
                <tbody className="divide-y">
                  {rates.data!.data.map((r) => (
                    <tr key={r.id} className={r.is_current ? '' : 'text-slate-400'}>
                      <td className="px-2 py-1"><code>{r.key}</code></td>
                      <td className="px-2 py-1">{r.description}</td>
                      <td className="px-2 py-1 text-right font-medium">{Number(r.value).toLocaleString('th-TH', { maximumFractionDigits: 4 })}</td>
                      <td className="px-2 py-1">{fmtDate(r.effective_from)}</td>
                      <td className="px-2 py-1">{r.is_current ? <Badge tone="green">ใช้อยู่</Badge> : new Date(r.effective_from) > new Date() ? <Badge tone="blue">อนาคต</Badge> : <Badge>ประวัติ</Badge>}</td>
                      <td className="px-2 py-1 text-right">{r.is_current && <Button size="sm" variant="secondary" onClick={() => setRateForm({ key: r.key, value: Number(r.value), effective_from: todayISO(), description: r.description })}>กำหนดค่าใหม่</Button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : (
        <Card title="ตั้งเป้าหมายรายเดือน">
          <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-4">
            <input type="month" className={inputCls()} value={kpi.period_month.slice(0, 7)} onChange={(e) => setKpi({ ...kpi, period_month: `${e.target.value}-01` })} />
            <select className={inputCls()} value={kpi.metric} onChange={(e) => setKpi({ ...kpi, metric: e.target.value })}>
              {['revenue', 'gross_profit', 'net_margin', 'headcount', 'incidents', 'sla', 'turnover', 'overdue_ar', 'pipeline'].map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            <input type="number" className={inputCls()} placeholder="ค่าเป้าหมาย" value={kpi.target_value ?? ''} onChange={(e) => setKpi({ ...kpi, target_value: e.target.value })} />
            <Button onClick={async () => {
              try {
                await api('/settings/kpi-targets', { body: kpi });
                toast('บันทึกเป้าหมายแล้ว');
                void qc.invalidateQueries({ queryKey: ['kpi-targets'] });
              } catch (e) {
                toast(e instanceof Error ? e.message : 'ไม่สำเร็จ', 'error');
              }
            }}>บันทึก</Button>
          </div>
          {targets.isLoading ? <Loading /> : (
            <ul className="divide-y text-sm">{targets.data?.data.map((t) => <li key={t.id} className="flex justify-between py-1"><span>{fmtDate(t.period_month)} • {t.metric}</span><b>{fmtNum(t.target_value, 2)}</b></li>)}</ul>
          )}
        </Card>
      )}
      {rateForm && (
        <ConfirmDialog
          open
          title={`กำหนดค่าใหม่: ${rateForm.key}`}
          message={rateForm.description}
          requireReason
          onClose={() => setRateForm(null)}
          onConfirm={async (reason) => {
            await api('/settings/rates', { body: { ...rateForm, reason } });
            toast('บันทึกค่าใหม่แล้ว (มีผลตามวันที่กำหนด)');
            void qc.invalidateQueries({ queryKey: ['rates'] });
          }}
        >
          <div className="mb-3 grid grid-cols-2 gap-2">
            <Field label="ค่าใหม่" required><input type="number" step="any" className={inputCls()} value={rateForm.value} onChange={(e) => setRateForm({ ...rateForm, value: Number(e.target.value) })} /></Field>
            <Field label="มีผลตั้งแต่" required><input type="date" className={inputCls()} value={rateForm.effective_from} onChange={(e) => setRateForm({ ...rateForm, effective_from: e.target.value })} /></Field>
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Schedule planner
export function SchedulePlannerPage() {
  const toast = useToast();
  const [site, setSite] = useState<string | null>(null);
  const [from, setFrom] = useState(todayISO());
  const [to, setTo] = useState(addDaysISO(todayISO(), 6));
  const [gen, setGen] = useState(false);
  const [assign, setAssign] = useState<Row[]>([{ employee_id: null, shift_id: null, post_id: null, days: [1, 2, 3, 4, 5, 6] }]);
  const [result, setResult] = useState<Row | null>(null);
  const cov = useQuery({ queryKey: ['coverage', site, from, to], queryFn: () => api<{ data: Row }>('/schedules/coverage', { query: { site_id: site ?? undefined, from, to } }) });
  const d = cov.data?.data;
  const DOW = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
  return (
    <div>
      <PageHeader title="วางแผนกำลังพล" subtitle="ตรวจอัตรากำลังขาดต่อจุด/ผลัด และสร้างตารางเวรแบบกลุ่ม (ระบบห้ามเวรซ้อนและตรวจชั่วโมงเกินกำหนด)" actions={<Button onClick={() => setGen(true)} disabled={!site} data-testid="generate-btn">สร้างตารางเวรอัตโนมัติ</Button>} />
      <Card className="mb-4">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <RemoteSelect value={site} onChange={setSite} remote={R.sites} placeholder="หน่วยงาน: ทั้งหมด" />
          <input type="date" className={inputCls()} value={from} onChange={(e) => setFrom(e.target.value)} />
          <input type="date" className={inputCls()} value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </Card>
      {cov.isLoading ? <Loading /> : cov.error ? <ErrorState error={cov.error} /> : d && (
        <Card title={`อัตรากำลังขาด ${d.summary.short} ช่อง (ขาด ${d.summary.missing} คน) จาก ${d.summary.slots} ช่อง`}>
          {!d.shortages.length ? <EmptyState title="กำลังพลครบทุกจุด" /> : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm" data-testid="coverage-table">
                <thead className="bg-slate-50"><tr>{['วันที่', 'หน่วยงาน', 'จุด', 'ผลัด', 'ต้องการ', 'จัดแล้ว', 'ขาด'].map((h) => <th key={h} className="px-2 py-2 text-left">{h}</th>)}</tr></thead>
                <tbody className="divide-y">
                  {d.shortages.slice(0, 300).map((r: Row, i: number) => (
                    <tr key={i}><td className="px-2 py-1">{fmtDate(r.work_date)}</td><td className="px-2 py-1">{r.site_name}</td><td className="px-2 py-1">{r.post_name}</td><td className="px-2 py-1">{r.shift_code}</td><td className="px-2 py-1">{r.required}</td><td className="px-2 py-1">{r.scheduled}</td><td className="px-2 py-1 font-semibold text-red-600">{r.required - r.scheduled}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
      <Modal open={gen} title="สร้างตารางเวรแบบกลุ่ม" onClose={() => { setGen(false); setResult(null); }} wide footer={<Button onClick={async () => {
        try {
          const r = await api<{ data: Row }>('/schedules/generate', { body: { site_id: site, from, to, assignments: assign.filter((a) => a.employee_id && a.shift_id).map((a) => ({ employee_id: a.employee_id, shift_id: a.shift_id, post_id: a.post_id, days_of_week: a.days })) } });
          setResult(r.data);
          toast(`สร้างเวร ${r.data.created} รายการ`);
          void cov.refetch();
        } catch (e) {
          toast(e instanceof Error ? e.message : 'ไม่สำเร็จ', 'error');
        }
      }}>สร้างเวร</Button>}>
        <p className="mb-3 text-sm text-slate-600">ช่วงวันที่ {fmtDate(from)} – {fmtDate(to)}</p>
        <div className="space-y-2">
          {assign.map((a, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 rounded-lg border p-2 sm:grid-cols-4">
              <RemoteSelect value={a.employee_id} onChange={(v) => setAssign(assign.map((x, j) => (j === i ? { ...x, employee_id: v } : x)))} remote={R.employees} placeholder="พนักงาน" />
              <RemoteSelect value={a.shift_id} onChange={(v) => setAssign(assign.map((x, j) => (j === i ? { ...x, shift_id: v } : x)))} remote={R.shifts} placeholder="ผลัด" />
              <RemoteSelect value={a.post_id} onChange={(v) => setAssign(assign.map((x, j) => (j === i ? { ...x, post_id: v } : x)))} remote={{ ...R.posts, query: { site_id: site } }} placeholder="จุด" />
              <div className="flex flex-wrap gap-1">
                {DOW.map((dl, k) => (
                  <button key={k} type="button" className={`rounded px-1.5 py-0.5 text-xs ${a.days.includes(k) ? 'bg-rsc-800 text-white' : 'bg-slate-100'}`} onClick={() => setAssign(assign.map((x, j) => (j === i ? { ...x, days: x.days.includes(k) ? x.days.filter((y: number) => y !== k) : [...x.days, k] } : x)))}>{dl}</button>
                ))}
              </div>
            </div>
          ))}
          <Button size="sm" variant="secondary" onClick={() => setAssign([...assign, { employee_id: null, shift_id: null, post_id: null, days: [1, 2, 3, 4, 5, 6] }])}>+ เพิ่มพนักงาน</Button>
        </div>
        {result && (
          <div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm">
            <p>สร้างแล้ว {result.created} รายการ • ข้าม {result.conflicts.length} รายการ</p>
            <ul className="mt-1 max-h-32 overflow-y-auto text-xs text-red-600">{result.conflicts.map((c: Row, i: number) => <li key={i}>{fmtDate(c.work_date)}: {c.reason}</li>)}</ul>
          </div>
        )}
      </Modal>
    </div>
  );
}

export function ExpiringDocsPage() {
  const [days, setDays] = useState(30);
  const { data, isLoading, error } = useQuery({ queryKey: ['expiring', days], queryFn: () => api<{ data: Row[] }>('/hr/expiring', { query: { days } }) });
  return (
    <div>
      <PageHeader title="เอกสาร/ใบอนุญาตใกล้หมดอายุ" actions={<select className={inputCls()} value={days} onChange={(e) => setDays(Number(e.target.value))}>{[7, 15, 30, 60, 90].map((d) => <option key={d} value={d}>ภายใน {d} วัน</option>)}</select>} />
      <Card>
        {isLoading ? <Loading /> : error ? <ErrorState error={error} /> : !data?.data.length ? <EmptyState title="ไม่มีเอกสารใกล้หมดอายุ" /> : (
          <table className="min-w-full text-sm" data-testid="expiring-table">
            <thead className="bg-slate-50"><tr>{['รหัส', 'พนักงาน', 'เอกสาร', 'เลขที่', 'หมดอายุ', 'เหลือ (วัน)'].map((h) => <th key={h} className="px-2 py-2 text-left">{h}</th>)}</tr></thead>
            <tbody className="divide-y">
              {data.data.map((r, i) => (
                <tr key={i}><td className="px-2 py-1">{r.employee_code}</td><td className="px-2 py-1">{r.employee_name}</td><td className="px-2 py-1">{label('doc_type', r.doc_type)}</td><td className="px-2 py-1">{r.doc_no ?? '-'}</td><td className="px-2 py-1">{fmtDate(r.expiry_date)}</td><td className={`px-2 py-1 font-semibold ${r.days_left < 0 ? 'text-red-600' : 'text-amber-600'}`}>{r.days_left < 0 ? `หมดแล้ว ${-r.days_left}` : r.days_left}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

export function AiCommandCenterPage() {
  const cc = useQuery({ queryKey: ['ai-cc'], queryFn: () => api<{ data: Row[] }>('/ai/command-center'), refetchInterval: 30_000 });
  const urgent = useQuery({ queryKey: ['ai-urgent'], queryFn: () => api<{ data: Row[] }>('/ai-events', { query: { status: 'new,escalated', pageSize: 20 } }), refetchInterval: 30_000 });
  return (
    <div>
      <PageHeader title="AI Central Command" subtitle="สถานะอุปกรณ์และเหตุการณ์ที่รอดำเนินการ (รีเฟรชทุก 30 วินาที)" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card title="สถานะรายหน่วยงาน" className="lg:col-span-1">
          {cc.isLoading ? <Loading /> : cc.error ? <ErrorState error={cc.error} /> : !cc.data?.data.length ? <EmptyState title="ยังไม่มีอุปกรณ์" /> : (
            <ul className="divide-y text-sm">
              {cc.data.data.map((s) => (
                <li key={s.site_id} className="flex items-center justify-between py-2">
                  <span>{s.site_name}</span>
                  <span className="flex gap-1"><Badge tone="green">{s.online} on</Badge>{s.offline > 0 && <Badge tone="red">{s.offline} off</Badge>}{s.pending_events > 0 && <Badge tone="orange">{s.pending_events} รอ</Badge>}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="เหตุการณ์รอดำเนินการ" className="lg:col-span-2">
          {urgent.isLoading ? <Loading /> : !urgent.data?.data.length ? <EmptyState title="ไม่มีเหตุการณ์ค้าง" /> : (
            <ul className="divide-y text-sm">
              {urgent.data.data.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span><StatusBadge value={e.severity} /> <b>{e.event_type}</b> • {e.site_name} • {e.device_name} • {fmtDateTime(e.occurred_at)}</span>
                  <StatusBadge value={e.status} />
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-slate-500">จัดการเหตุการณ์ (รับทราบ/ยกระดับ/สร้าง Incident/ปิด) ที่เมนู "เหตุการณ์ AI"</p>
        </Card>
      </div>
    </div>
  );
}
