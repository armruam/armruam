import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, downloadFile, type Row } from '../lib/api';
import { useAuth } from '../lib/auth';
import { addDaysISO, fmtDate, fmtMoney, fmtNum, todayISO } from '../lib/format';
import { label, opts } from '../lib/labels';
import { Attachments, FormFields, History, RemoteSelect, ResourcePage, useActionRunner, type ActionDef, type FieldDef, type ResourceConfig } from '../components/resource';
import { Button, Card, EmptyState, ErrorState, Field, inputCls, Loading, PageHeader, StatCard, StatusBadge, Tabs, useToast } from '../components/ui';
import { R } from '../resources';

// ---------------------------------------------------------------- CRM
const STAGES = ['lead', 'qualified', 'survey', 'costing', 'proposal', 'negotiation', 'won', 'lost', 'mobilization'];
const oppConfig: ResourceConfig = {
  title: 'โอกาสขาย',
  endpoint: '/opportunities',
  perms: { read: 'crm:read', write: 'crm:write', export: 'crm:read' },
  createLabel: 'เพิ่มโอกาสขาย',
  attachments: true,
  columns: [
    { key: 'opp_no', label: 'เลขที่' },
    { key: 'prospect_name', label: 'ลูกค้า/โครงการ' },
    { key: 'stage', label: 'สถานะ', sort: 'stage' },
    { key: 'expected_monthly_value', label: 'มูลค่า/เดือน', sort: 'expected_monthly_value', className: 'text-right' },
    { key: 'probability', label: '%', sort: 'probability' },
    { key: 'next_action', label: 'Next Action', render: (r) => <span className={r.action_overdue ? 'text-red-600' : ''}>{r.next_action ?? '-'} {r.next_action_date && `(${fmtDate(r.next_action_date)})`}</span> },
    { key: 'owner_name', label: 'ผู้รับผิดชอบ' },
  ],
  filters: [{ key: 'stage', label: 'สถานะ', options: STAGES.map((s) => ({ value: s, label: s })) }],
  canEdit: (r) => !['won', 'lost'].includes(r.stage),
  form: [
    { name: 'prospect_name', label: 'ชื่อลูกค้า/โครงการ', required: true, wide: true },
    { name: 'client_id', label: 'ลูกค้าเดิม (ถ้ามี)', type: 'remote', remote: R.clients },
    { name: 'contact_name', label: 'ผู้ติดต่อ' },
    { name: 'contact_phone', label: 'โทรศัพท์', type: 'tel' },
    { name: 'contact_email', label: 'อีเมล', type: 'email' },
    { name: 'num_posts', label: 'จำนวนจุด', type: 'number' },
    { name: 'num_shifts', label: 'จำนวนผลัด', type: 'number' },
    { name: 'survey_date', label: 'วันที่สำรวจ', type: 'date' },
    { name: 'budget', label: 'งบประมาณลูกค้า', type: 'money' },
    { name: 'expected_monthly_value', label: 'มูลค่าคาดการณ์/เดือน', type: 'money' },
    { name: 'probability', label: 'Probability (%)', type: 'number', min: 0, max: 100 },
    { name: 'competitors', label: 'คู่แข่ง' },
    { name: 'next_action', label: 'Next Action' },
    { name: 'next_action_date', label: 'วันที่ Next Action', type: 'date' },
    { name: 'owner_user_id', label: 'ผู้รับผิดชอบ', type: 'remote', remote: R.users },
    { name: 'requirement', label: 'ความต้องการ', type: 'textarea' },
  ],
  actions: [
    {
      key: 'stage',
      label: 'เปลี่ยนสถานะ',
      perm: 'crm:write',
      when: (r) => !['lost', 'mobilization'].includes(r.stage),
      tone: 'primary',
      fields: [
        { name: 'to_stage', label: 'สถานะใหม่', type: 'select', options: STAGES.map((s) => ({ value: s, label: s })), required: true },
        { name: 'win_loss_reason', label: 'เหตุผลที่ชนะ/แพ้', type: 'textarea', showIf: (v) => ['won', 'lost'].includes(v.to_stage), required: true },
        { name: 'note', label: 'บันทึก', type: 'textarea' },
      ],
    },
  ],
};

export function CrmPage() {
  const [tab, setTab] = useState('board');
  const { data, isLoading, error } = useQuery({ queryKey: ['pipeline'], queryFn: () => api<{ data: Row[] }>('/crm/pipeline') });
  return (
    <div>
      <Tabs tabs={[{ key: 'board', label: 'Pipeline' }, { key: 'list', label: 'รายการโอกาสขาย' }]} value={tab} onChange={setTab} />
      {tab === 'board' ? (
        <div>
          <PageHeader title="Sales Pipeline" subtitle="Lead → Qualified → Survey → Costing → Proposal → Negotiation → Won/Lost → Mobilization" />
          {isLoading ? (
            <Loading />
          ) : error ? (
            <ErrorState error={error} />
          ) : (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9">
              {data!.data.map((s) => (
                <div key={s.stage} className="rounded-xl border bg-white p-3 shadow-sm">
                  <StatusBadge value={s.stage} />
                  <p className="mt-2 text-2xl font-bold">{s.count}</p>
                  <p className="text-xs text-slate-500">{fmtMoney(s.value, 0)} /เดือน</p>
                  <p className="text-xs text-slate-400">ถ่วงน้ำหนัก {fmtMoney(s.weighted_value, 0)}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <ResourcePage config={oppConfig} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Quotations
const quotationsList: ResourceConfig = {
  title: 'ใบเสนอราคาและการคำนวณต้นทุน',
  subtitle: 'ราคาขายก่อน VAT = ต้นทุนรวม ÷ (1 − Target Margin)',
  endpoint: '/quotations',
  perms: { read: 'quotations:read', write: 'quotations:write' },
  noCreate: true,
  dateFilter: true,
  columns: [
    { key: 'quotation_no', label: 'เลขที่', render: (r) => <Link className="font-medium text-rsc-700 hover:underline" to={`/quotations/${r.id}`}>{r.quotation_no}</Link> },
    { key: 'issue_date', label: 'วันที่', sort: 'issue_date' },
    { key: 'customer_name', label: 'ลูกค้า' },
    { key: 'total_cost', label: 'ต้นทุน', className: 'text-right' },
    { key: 'subtotal', label: 'ก่อน VAT', className: 'text-right' },
    { key: 'grand_total', label: 'รวม VAT', sort: 'grand_total', className: 'text-right' },
    { key: 'target_margin', label: 'Margin', render: (r) => `${fmtNum(Number(r.target_margin) * 100, 1)}%` },
    { key: 'status', label: 'สถานะ' },
  ],
  filters: [{ key: 'status', label: 'สถานะ', options: ['draft', 'sent', 'accepted', 'rejected', 'cancelled'].map((v) => ({ value: v, label: v })) }],
};

export function QuotationsPage() {
  const nav = useNavigate();
  const { can } = useAuth();
  return <ResourcePage config={{ ...quotationsList, headerExtra: can('quotations:write') ? <Button onClick={() => nav('/quotations/new')} data-testid="new-quotation">+ สร้างใบเสนอราคา</Button> : undefined }} />;
}

interface PostIn {
  name: string;
  day_guards: number;
  night_guards: number;
  hours_per_shift: number;
  days_per_month: number;
  daily_wage: number;
}

export function QuotationEditorPage() {
  const { id } = useParams();
  const editing = id && id !== 'new';
  const nav = useNavigate();
  const toast = useToast();
  const [head, setHead] = useState<Row>({ customer_name: '', title: 'ใบเสนอราคาบริการรักษาความปลอดภัย', issue_date: todayISO(), valid_until: addDaysISO(todayISO(), 30) });
  const [posts, setPosts] = useState<PostIn[]>([{ name: 'ป้อมทางเข้า', day_guards: 1, night_guards: 1, hours_per_shift: 12, days_per_month: 30, daily_wage: 400 }]);
  const [margin, setMargin] = useState(20);
  const [ov, setOv] = useState<Row>({ include_patrol: true, include_guard_scan: true });
  const [preview, setPreview] = useState<Row | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const existing = useQuery({ queryKey: ['quotation', id], queryFn: () => api<{ data: Row }>(`/quotations/${id}`), enabled: !!editing });
  useEffect(() => {
    const q = existing.data?.data;
    if (!q) return;
    setHead({ customer_name: q.customer_name, title: q.title, issue_date: q.issue_date, valid_until: q.valid_until, client_id: q.client_id, opportunity_id: q.opportunity_id, notes: q.notes });
    if (q.costing_inputs?.posts) setPosts(q.costing_inputs.posts);
    setMargin(Math.round(Number(q.target_margin) * 1000) / 10);
    setOv({ include_patrol: true, include_guard_scan: true, ...(q.costing_inputs?.overrides ?? {}) });
  }, [existing.data]);
  const costing = () => ({ posts, target_margin: margin / 100, overrides: Object.fromEntries(Object.entries(ov).filter(([, v]) => v !== '' && v !== null && v !== undefined)) });
  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const r = await api<{ data: Row }>('/costing/preview', { body: costing() });
        setPreview(r.data);
        setErr('');
      } catch (e) {
        setErr(e instanceof Error ? e.message : 'คำนวณไม่สำเร็จ');
      }
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posts, margin, ov]);
  const setPost = (i: number, k: keyof PostIn, v: string) => setPosts(posts.map((p, j) => (j === i ? { ...p, [k]: k === 'name' ? v : Number(v) } : p)));
  const save = async () => {
    if (!head.customer_name) return setErr('กรุณาระบุชื่อลูกค้า');
    setBusy(true);
    try {
      const body = { ...head, costing: costing() };
      const r = editing ? await api<{ data: Row }>(`/quotations/${id}`, { method: 'PATCH', body }) : await api<{ data: Row }>('/quotations', { body });
      toast('บันทึกใบเสนอราคาแล้ว');
      nav(`/quotations/${r.data.id}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };
  const t = preview?.result?.totals;
  const headFields: FieldDef[] = [
    { name: 'customer_name', label: 'ชื่อลูกค้า', required: true },
    { name: 'title', label: 'เรื่อง', required: true },
    { name: 'client_id', label: 'ลูกค้าในระบบ', type: 'remote', remote: R.clients },
    { name: 'opportunity_id', label: 'โอกาสขาย', type: 'remote', remote: R.opportunities },
    { name: 'issue_date', label: 'วันที่', type: 'date' },
    { name: 'valid_until', label: 'ยืนราคาถึง', type: 'date' },
    { name: 'notes', label: 'หมายเหตุ/เงื่อนไข', type: 'textarea' },
  ];
  return (
    <div>
      <PageHeader title={editing ? 'แก้ไขใบเสนอราคา' : 'สร้างใบเสนอราคา (Site Survey & Costing)'} actions={<><Button variant="secondary" onClick={() => nav('/quotations')}>ยกเลิก</Button><Button onClick={save} loading={busy} data-testid="save-quotation">บันทึก</Button></>} />
      {err && <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{err}</div>}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Card title="ข้อมูลใบเสนอราคา">
            <FormFields fields={headFields} values={head} setValues={setHead} errors={{}} mode="create" />
          </Card>
          <Card title="จุดปฏิบัติงานและอัตรากำลัง" actions={<Button size="sm" variant="secondary" onClick={() => setPosts([...posts, { name: `จุดที่ ${posts.length + 1}`, day_guards: 1, night_guards: 0, hours_per_shift: 12, days_per_month: 30, daily_wage: 400 }])}>+ เพิ่มจุด</Button>}>
            <div className="space-y-3">
              {posts.map((p, i) => (
                <div key={i} className="grid grid-cols-2 gap-2 rounded-lg border p-2 sm:grid-cols-7">
                  <input className={`${inputCls()} col-span-2`} value={p.name} onChange={(e) => setPost(i, 'name', e.target.value)} aria-label="ชื่อจุด" />
                  {(
                    [
                      ['day_guards', 'กลางวัน (คน)'],
                      ['night_guards', 'กลางคืน (คน)'],
                      ['hours_per_shift', 'ชม./ผลัด'],
                      ['days_per_month', 'วัน/เดือน'],
                      ['daily_wage', 'ค่าแรง/วัน'],
                    ] as [keyof PostIn, string][]
                  ).map(([k, l]) => (
                    <label key={k} className="text-[11px] text-slate-500">
                      {l}
                      <input type="number" className={inputCls()} value={p[k]} onChange={(e) => setPost(i, k, e.target.value)} />
                    </label>
                  ))}
                  {posts.length > 1 && (
                    <button className="text-xs text-red-600 sm:col-span-7 sm:text-right" onClick={() => setPosts(posts.filter((_, j) => j !== i))}>
                      ลบจุดนี้
                    </button>
                  )}
                </div>
              ))}
            </div>
          </Card>
          <Card title="สมมติฐานต้นทุน (เว้นว่าง = ใช้ค่าตั้งระบบตามวันที่มีผล)">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Field label="Target Margin (%)">
                <input type="number" className={inputCls()} value={margin} min={0} max={90} onChange={(e) => setMargin(Number(e.target.value))} data-testid="margin-input" />
              </Field>
              {(
                [
                  ['relief_ratio', 'กำลังทดแทน (สัดส่วน)'],
                  ['welfare_per_guard', 'สวัสดิการ/คน'],
                  ['uniform_per_guard', 'เครื่องแบบ/คน'],
                  ['equipment_per_post', 'อุปกรณ์/จุด'],
                  ['patrol_per_site', 'สายตรวจ/หน่วยงาน'],
                  ['guard_scan_per_site', 'Guard Scan/หน่วยงาน'],
                  ['admin_rate', 'ค่าบริหาร (สัดส่วน)'],
                  ['risk_reserve_rate', 'Risk Reserve (สัดส่วน)'],
                ] as [string, string][]
              ).map(([k, l]) => (
                <Field key={k} label={l}>
                  <input type="number" step="any" className={inputCls()} value={ov[k] ?? ''} placeholder={preview?.params?.[k] !== undefined ? String(preview.params[k]) : ''} onChange={(e) => setOv({ ...ov, [k]: e.target.value === '' ? undefined : Number(e.target.value) })} />
                </Field>
              ))}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={!!ov.include_patrol} onChange={(e) => setOv({ ...ov, include_patrol: e.target.checked })} /> รวมสายตรวจ
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={!!ov.include_guard_scan} onChange={(e) => setOv({ ...ov, include_guard_scan: e.target.checked })} /> รวม Guard Scan
              </label>
            </div>
          </Card>
        </div>
        <CostingSummary preview={preview} t={t} />
      </div>
    </div>
  );
}

function CostingSummary({ preview, t }: { preview: Row | null; t: Row | undefined }) {
  if (!t) return <Card title="ผลการคำนวณ"><Loading /></Card>;
  const row = (l: string, v: unknown, b?: boolean) => (
    <div className={`flex justify-between py-1 text-sm ${b ? 'border-t font-semibold' : ''}`}>
      <span>{l}</span>
      <span>{fmtMoney(v)}</span>
    </div>
  );
  return (
    <Card title="ผลการคำนวณ (ต่อเดือน)" className="h-fit xl:sticky xl:top-20">
      <div data-testid="costing-summary">
        <p className="mb-2 text-xs text-slate-500">
          ตำแหน่ง {t.positions} • กำลังพลรวมทดแทน {t.headcount} คน
        </p>
        {row('ค่าแรงปกติ', t.labour_cost)}
        {row('OT', t.ot_cost)}
        {row('กำลังทดแทน', t.relief_cost)}
        {row('ประกันสังคม (นายจ้าง)', t.sso_cost)}
        {row('สวัสดิการ', t.welfare_cost)}
        {row('เครื่องแบบ', t.uniform_cost)}
        {row('อุปกรณ์', t.equipment_cost)}
        {row('สายตรวจ', t.patrol_cost)}
        {row('Guard Scan', t.guard_scan_cost)}
        {row('ต้นทุนตรง', t.direct_cost, true)}
        {row('ค่าบริหาร', t.admin_cost)}
        {row('Risk Reserve', t.risk_reserve)}
        {row('ต้นทุนรวม', t.total_cost, true)}
        <div className="my-2 rounded-lg bg-rsc-50 p-2">
          {row('ราคาขายก่อน VAT', t.price_before_vat, true)}
          {row(`VAT ${fmtNum(Number(preview?.params?.vat_rate) * 100)}%`, t.vat_amount)}
          {row('ราคาสุทธิ', t.net_price, true)}
        </div>
        {row('กำไรรวม', t.profit)}
        <div className="flex justify-between py-1 text-sm">
          <span>Margin</span>
          <span>{fmtNum(Number(t.margin) * 100, 2)}%</span>
        </div>
        {row('ต้นทุนต่อคน', t.cost_per_guard)}
        {row('ต้นทุนต่อจุด', t.cost_per_post)}
        {row('ราคาต่อจุด', t.price_per_post)}
        {row('Break-even (ราคาต่ำสุดที่ไม่ขาดทุน)', t.break_even_price)}
      </div>
    </Card>
  );
}

export function QuotationDetailPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useAuth();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ['quotation', id], queryFn: () => api<{ data: Row }>(`/quotations/${id}`) });
  const runner = useActionRunner('/quotations', () => void qc.invalidateQueries({ queryKey: ['quotation', id] }));
  if (isLoading) return <Loading />;
  if (error) return <ErrorState error={error} />;
  const q = data!.data;
  const actions: ActionDef[] = [
    { key: 'send', label: 'ส่งให้ลูกค้า', perm: 'quotations:approve', when: (r) => r.status === 'draft', tone: 'primary' },
    { key: 'accept', label: 'ลูกค้ายอมรับ', perm: 'quotations:approve', when: (r) => r.status === 'sent', tone: 'success' },
    { key: 'reject', label: 'ลูกค้าปฏิเสธ', perm: 'quotations:approve', when: (r) => r.status === 'sent', reason: true, tone: 'danger' },
    { key: 'new-version', label: 'สร้างเวอร์ชันใหม่', perm: 'quotations:write', when: (r) => r.status !== 'draft', reason: true, onDone: (_r, res) => nav(`/quotations/${(res as { data: Row }).data.id}/edit`) },
    { key: 'cancel', label: 'ยกเลิก', perm: 'quotations:write', when: (r) => ['draft', 'sent'].includes(r.status), reason: true, tone: 'danger' },
  ];
  const t = q.costing_result?.totals;
  return (
    <div>
      <PageHeader
        title={`ใบเสนอราคา ${q.quotation_no}`}
        subtitle={`${q.customer_name} • ${fmtDate(q.issue_date)} – ยืนราคาถึง ${fmtDate(q.valid_until)}`}
        actions={
          <>
            <Button variant="secondary" onClick={() => nav('/quotations')}>← กลับ</Button>
            {q.status === 'draft' && can('quotations:write') && <Button variant="secondary" onClick={() => nav(`/quotations/${id}/edit`)}>แก้ไข</Button>}
            <Button variant="secondary" onClick={() => window.print()}>🖨 พิมพ์</Button>
            {actions.filter((a) => can(a.perm as string) && (!a.when || a.when(q))).map((a) => (
              <Button key={a.key} variant={a.tone ?? 'secondary'} onClick={() => runner.start(a, q)}>{a.label}</Button>
            ))}
          </>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <StatCard label="สถานะ" value={<StatusBadge value={q.status} />} />
        <StatCard label="ต้นทุนรวม" value={fmtMoney(q.total_cost)} tone="yellow" />
        <StatCard label="ราคาก่อน VAT" value={fmtMoney(q.subtotal)} />
        <StatCard label="รวม VAT" value={fmtMoney(q.grand_total)} tone="green" />
        <StatCard label="กำไร / Margin" value={fmtMoney(q.profit)} sub={`${fmtNum(Number(q.target_margin) * 100, 1)}%`} tone="green" />
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title="รายละเอียดต้นทุนรายจุด" className="xl:col-span-2">
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-slate-50">
                <tr>{['จุด', 'ตำแหน่ง', 'คน', 'แรงงาน', 'OT', 'ทดแทน', 'ปกส.', 'สวัสดิการ', 'เครื่องแบบ', 'อุปกรณ์', 'ต้นทุนตรง'].map((h) => <th key={h} className="px-2 py-2 text-right first:text-left">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y">
                {(q.costing_result?.lines ?? []).map((l: Row, i: number) => (
                  <tr key={i}>
                    <td className="px-2 py-1">{l.name}</td>
                    <td className="px-2 py-1 text-right">{l.positions}</td>
                    <td className="px-2 py-1 text-right">{l.headcount}</td>
                    {['regular_cost', 'ot_cost', 'relief_cost', 'sso_cost', 'welfare_cost', 'uniform_cost', 'equipment_cost', 'direct_cost'].map((k) => <td key={k} className="px-2 py-1 text-right">{fmtMoney(l[k])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <CostingSummary preview={{ params: { vat_rate: q.vat_rate } }} t={t} />
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="ไฟล์แนบ"><Attachments entityType="quotations" entityId={q.id} canUpload={can('files:upload', 'quotations:write')} /></Card>
        {can('audit:read') && <Card title="ประวัติ"><History entityType="quotations" entityId={q.id} /></Card>}
      </div>
      {runner.dialog}
    </div>
  );
}

// ---------------------------------------------------------------- Invoices
const invList: ResourceConfig = {
  title: 'เอกสารวางบิล / Invoice / ใบกำกับภาษี',
  subtitle: 'เลขที่เอกสารออกอัตโนมัติเมื่อกด "ออกเอกสาร" (ไม่ซ้ำ) • เอกสารที่ออกแล้วแก้ไขไม่ได้ ให้ยกเลิกหรือออกใบลดหนี้',
  endpoint: '/invoices',
  perms: { read: 'billing:read', write: 'billing:write', export: 'billing:export' },
  noCreate: true,
  dateFilter: true,
  columns: [
    { key: 'doc_no', label: 'เลขที่', render: (r) => <Link className="font-medium text-rsc-700 hover:underline" to={`/invoices/${r.id}`}>{r.doc_no ?? '(ร่าง)'}</Link> },
    { key: 'doc_type', label: 'ประเภท', render: (r) => label('doc_type', r.doc_type) },
    { key: 'issue_date', label: 'วันที่', sort: 'issue_date' },
    { key: 'client_name', label: 'ลูกค้า' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'total', label: 'ยอดรวม', sort: 'total', className: 'text-right' },
    { key: 'outstanding', label: 'คงค้าง', className: 'text-right' },
    { key: 'due_date', label: 'ครบกำหนด', sort: 'due_date', render: (r) => <span className={r.days_overdue > 0 ? 'font-semibold text-red-600' : ''}>{fmtDate(r.due_date)}{r.days_overdue > 0 && ` (+${r.days_overdue})`}</span> },
    { key: 'status', label: 'สถานะ', render: (r) => <span className="inline-flex gap-1"><StatusBadge value={r.status} />{r.is_disputed && <StatusBadge value="disputed" />}</span> },
  ],
  filters: [
    { key: 'doc_type', label: 'ประเภท', options: opts('doc_type').slice(0, 5) },
    { key: 'status', label: 'สถานะ', options: ['draft', 'issued', 'partially_paid', 'paid', 'cancelled'].map((v) => ({ value: v, label: v })) },
    { key: 'client_id', label: 'ลูกค้า', remote: R.clients },
  ],
};

export function InvoicesPage() {
  const nav = useNavigate();
  const { can } = useAuth();
  const toast = useToast();
  const [contract, setContract] = useState<string | null>(null);
  const [ps, setPs] = useState(`${todayISO().slice(0, 7)}-01`);
  const extra = can('billing:write') ? (
    <>
      <Button onClick={() => nav('/invoices/new')} data-testid="new-invoice">+ สร้างเอกสาร</Button>
      <div className="flex items-center gap-1">
        <div className="w-56"><RemoteSelect value={contract} onChange={setContract} remote={R.contracts} placeholder="ออกจากสัญญา..." /></div>
        <input type="month" className={inputCls()} value={ps.slice(0, 7)} onChange={(e) => setPs(`${e.target.value}-01`)} aria-label="งวด" />
        <Button
          variant="secondary"
          disabled={!contract}
          onClick={async () => {
            const end = addDaysISO(`${addDaysISO(ps, 32).slice(0, 7)}-01`, -1);
            try {
              const r = await api<{ data: Row }>('/invoices/from-contract', { body: { contract_id: contract, period_start: ps, period_end: end } });
              toast('สร้างใบแจ้งหนี้ฉบับร่างแล้ว');
              nav(`/invoices/${r.data.id}`);
            } catch (e) {
              toast(e instanceof Error ? e.message : 'ไม่สำเร็จ', 'error');
            }
          }}
        >
          สร้างจากสัญญา
        </Button>
      </div>
    </>
  ) : undefined;
  return <ResourcePage config={{ ...invList, headerExtra: extra }} />;
}

interface Item {
  description: string;
  quantity: number;
  unit: string;
  unit_price: number;
}

export function InvoiceEditorPage() {
  const { id } = useParams();
  const editing = id && id !== 'new';
  const nav = useNavigate();
  const toast = useToast();
  const [head, setHead] = useState<Row>({ doc_type: 'tax_invoice', issue_date: todayISO() });
  const [items, setItems] = useState<Item[]>([{ description: 'ค่าบริการรักษาความปลอดภัย', quantity: 1, unit: 'เดือน', unit_price: 0 }]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sp] = useSearchParams();
  const creditFor = sp.get('credit');
  const ref = useQuery({ queryKey: ['invoice', creditFor], queryFn: () => api<{ data: Row }>(`/invoices/${creditFor}`), enabled: !!creditFor && !editing });
  useEffect(() => {
    const r = ref.data?.data;
    if (!r) return;
    setHead({ doc_type: 'credit_note', client_id: r.client_id, site_id: r.site_id, ref_invoice_id: r.id, issue_date: todayISO(), vat_rate: Number(r.vat_rate) });
    setItems([{ description: `ลดหนี้อ้างอิง ${r.doc_no}`, quantity: 1, unit: 'รายการ', unit_price: 0 }]);
  }, [ref.data]);
  const ex = useQuery({ queryKey: ['invoice', id], queryFn: () => api<{ data: Row }>(`/invoices/${id}`), enabled: !!editing });
  const exItems = useQuery({ queryKey: ['invoice-items', id], queryFn: () => api<{ data: Row[] }>(`/invoices/${id}/items`), enabled: !!editing });
  useEffect(() => {
    if (ex.data) {
      const d = ex.data.data;
      setHead({ doc_type: d.doc_type, client_id: d.client_id, site_id: d.site_id, contract_id: d.contract_id, ref_invoice_id: d.ref_invoice_id, issue_date: d.issue_date, due_date: d.due_date, period_start: d.period_start, period_end: d.period_end, vat_rate: Number(d.vat_rate), notes: d.notes });
    }
    if (exItems.data) setItems(exItems.data.data.map((i) => ({ description: i.description, quantity: Number(i.quantity), unit: i.unit, unit_price: Number(i.unit_price) })));
  }, [ex.data, exItems.data]);
  const fields: FieldDef[] = [
    { name: 'doc_type', label: 'ประเภทเอกสาร', type: 'select', options: opts('doc_type').slice(0, 5), required: true, createOnly: true },
    { name: 'client_id', label: 'ลูกค้า', type: 'remote', remote: R.clients, required: true },
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: { ...R.sites, query: (v: Row) => (v.client_id ? { client_id: v.client_id } : {}) } },
    { name: 'ref_invoice_id', label: 'อ้างอิงใบแจ้งหนี้ (ใบลดหนี้/ใบเสร็จ)', type: 'remote', remote: R.issuedInvoices, showIf: (v) => ['credit_note', 'receipt'].includes(v.doc_type), required: false },
    { name: 'issue_date', label: 'วันที่เอกสาร', type: 'date' },
    { name: 'due_date', label: 'ครบกำหนด (เว้นว่าง = ตามเครดิตลูกค้า)', type: 'date' },
    { name: 'period_start', label: 'งวดบริการตั้งแต่', type: 'date' },
    { name: 'period_end', label: 'งวดบริการถึง', type: 'date' },
    { name: 'vat_rate', label: 'อัตรา VAT (0.07 = 7%)', type: 'number', step: '0.01' },
    { name: 'notes', label: 'หมายเหตุ', type: 'textarea' },
  ];
  const subtotal = items.reduce((a, i) => a + Number(i.quantity) * Number(i.unit_price), 0);
  const vatRate = head.vat_rate ?? (['billing_note', 'receipt'].includes(head.doc_type) ? 0 : 0.07);
  const save = async () => {
    const e: Record<string, string> = {};
    if (!head.client_id) e.client_id = 'จำเป็นต้องระบุ';
    if (head.doc_type === 'credit_note' && !head.ref_invoice_id) e.ref_invoice_id = 'ใบลดหนี้ต้องอ้างอิงใบแจ้งหนี้';
    setErrors(e);
    if (Object.keys(e).length || items.some((i) => !i.description || !(i.quantity > 0))) return setErr('กรุณากรอกข้อมูลให้ครบ (รายการต้องมีรายละเอียดและจำนวน > 0)');
    setBusy(true);
    try {
      const body: Row = Object.fromEntries(Object.entries({ ...head, items } as Row).filter(([, v]) => v !== '' && v !== undefined));
      if (editing) delete body.doc_type;
      const r = editing ? await api<{ data: Row }>(`/invoices/${id}`, { method: 'PATCH', body }) : await api<{ data: Row }>('/invoices', { body });
      toast('บันทึกเอกสารฉบับร่างแล้ว');
      nav(`/invoices/${r.data.id}`);
    } catch (er) {
      setErr(er instanceof Error ? er.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <PageHeader title={editing ? 'แก้ไขเอกสาร (ฉบับร่าง)' : 'สร้างเอกสารวางบิล/Invoice'} actions={<><Button variant="secondary" onClick={() => nav('/invoices')}>ยกเลิก</Button><Button onClick={save} loading={busy} data-testid="save-invoice">บันทึกฉบับร่าง</Button></>} />
      {err && <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{err}</div>}
      <Card title="ข้อมูลเอกสาร" className="mb-4"><FormFields fields={fields} values={head} setValues={setHead} errors={errors} mode={editing ? 'edit' : 'create'} /></Card>
      <Card title="รายการ" actions={<Button size="sm" variant="secondary" onClick={() => setItems([...items, { description: '', quantity: 1, unit: 'รายการ', unit_price: 0 }])}>+ เพิ่มรายการ</Button>}>
        <div className="space-y-2">
          {items.map((it, i) => (
            <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-12">
              <input className={`${inputCls()} col-span-2 sm:col-span-6`} placeholder="รายละเอียด" value={it.description} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
              <input type="number" className={`${inputCls()} sm:col-span-1`} value={it.quantity} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))} aria-label="จำนวน" />
              <input className={`${inputCls()} sm:col-span-1`} value={it.unit} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, unit: e.target.value } : x)))} aria-label="หน่วย" />
              <input type="number" step="0.01" className={`${inputCls()} sm:col-span-2`} value={it.unit_price} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, unit_price: Number(e.target.value) } : x)))} aria-label="ราคาต่อหน่วย" />
              <div className="flex items-center justify-end gap-2 sm:col-span-2">
                <span className="text-sm font-medium">{fmtMoney(it.quantity * it.unit_price)}</span>
                {items.length > 1 && <button className="text-xs text-red-600" onClick={() => setItems(items.filter((_, j) => j !== i))}>ลบ</button>}
              </div>
            </div>
          ))}
        </div>
        <div className="mt-4 ml-auto max-w-xs space-y-1 text-sm">
          <div className="flex justify-between"><span>รวมก่อน VAT</span><span>{fmtMoney(subtotal)}</span></div>
          <div className="flex justify-between"><span>VAT {fmtNum(vatRate * 100)}%</span><span>{fmtMoney(subtotal * vatRate)}</span></div>
          <div className="flex justify-between border-t pt-1 font-semibold"><span>รวมทั้งสิ้น</span><span>{fmtMoney(subtotal * (1 + vatRate))}</span></div>
        </div>
      </Card>
    </div>
  );
}

export function InvoiceDetailPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useAuth();
  const qc = useQueryClient();
  const inv = useQuery({ queryKey: ['invoice', id], queryFn: () => api<{ data: Row }>(`/invoices/${id}`) });
  const items = useQuery({ queryKey: ['invoice-items', id], queryFn: () => api<{ data: Row[] }>(`/invoices/${id}/items`) });
  const pays = useQuery({ queryKey: ['invoice-pays', id], queryFn: () => api<{ data: Row[] }>('/payments', { query: { invoice_id: id, pageSize: 100 } }) });
  const fups = useQuery({ queryKey: ['invoice-fups', id], queryFn: () => api<{ data: Row[] }>('/debt-followups', { query: { invoice_id: id, pageSize: 100 } }) });
  const reload = () => ['invoice', 'invoice-items', 'invoice-pays', 'invoice-fups'].forEach((k) => void qc.invalidateQueries({ queryKey: [k, id] }));
  const runner = useActionRunner('/invoices', reload);
  const payRunner = useActionRunner('/payments', reload);
  if (inv.isLoading) return <Loading />;
  if (inv.error) return <ErrorState error={inv.error} />;
  const d = inv.data!.data;
  const actions: ActionDef[] = [
    { key: 'issue', label: 'ออกเอกสาร (รันเลขที่)', perm: 'billing:issue', when: (r) => r.status === 'draft', tone: 'success', confirm: 'เมื่อออกเลขที่แล้วจะไม่สามารถแก้ไขยอดได้' },
    {
      key: 'payments',
      label: 'บันทึกรับชำระ',
      perm: 'billing:payment',
      when: (r) => ['issued', 'partially_paid'].includes(r.status) && ['invoice', 'tax_invoice'].includes(r.doc_type),
      tone: 'primary',
      fields: [
        { name: 'payment_date', label: 'วันที่รับชำระ', type: 'date', required: true, defaultValue: todayISO },
        { name: 'amount', label: 'จำนวนเงินที่ได้รับ', type: 'money', required: true },
        { name: 'wht_amount', label: 'ภาษีหัก ณ ที่จ่าย', type: 'money', defaultValue: 0 },
        { name: 'method', label: 'วิธีชำระ', type: 'select', options: ['transfer', 'cheque', 'cash', 'other'].map((v) => ({ value: v, label: label('method', v) })), required: true, defaultValue: 'transfer' },
        { name: 'reference', label: 'อ้างอิง' },
      ],
    },
    {
      key: 'dispute',
      label: d.is_disputed ? 'ยกเลิกสถานะโต้แย้ง' : 'ลูกค้าโต้แย้ง',
      perm: 'billing:write',
      when: (r) => ['issued', 'partially_paid'].includes(r.status),
      fields: [{ name: 'note', label: 'รายละเอียด', type: 'textarea', required: true }],
      body: (_r, v) => ({ disputed: !d.is_disputed, note: v.note }),
    },
    {
      key: 'followup',
      label: 'บันทึกติดตามหนี้',
      perm: 'billing:write',
      when: (r) => ['issued', 'partially_paid'].includes(r.status),
      endpoint: () => '/debt-followups',
      fields: [
        { name: 'method', label: 'ช่องทาง', type: 'select', options: ['phone', 'email', 'visit', 'letter', 'line'].map((v) => ({ value: v, label: label('method', v) })), required: true },
        { name: 'contact_person', label: 'ผู้ติดต่อ' },
        { name: 'note', label: 'รายละเอียด', type: 'textarea', required: true },
        { name: 'promised_pay_date', label: 'วันที่นัดชำระ', type: 'date' },
        { name: 'next_followup_date', label: 'ติดตามครั้งถัดไป', type: 'date' },
      ],
      body: (_r, v) => ({ ...v, invoice_id: d.id }),
    },
    { key: 'cancel', label: 'ยกเลิกเอกสาร', perm: 'billing:cancel', when: (r) => ['draft', 'issued'].includes(r.status) || (r.status === 'paid' && r.doc_type === 'receipt'), reason: true, tone: 'danger' },
  ];
  return (
    <div>
      <PageHeader
        title={`${label('doc_type', d.doc_type)} ${d.doc_no ?? '(ฉบับร่าง)'}`}
        subtitle={`${d.client_name}${d.site_name ? ` • ${d.site_name}` : ''} • วันที่ ${fmtDate(d.issue_date)} • ครบกำหนด ${fmtDate(d.due_date)}`}
        actions={
          <>
            <Button variant="secondary" onClick={() => nav('/invoices')}>← กลับ</Button>
            {d.status === 'draft' && can('billing:write') && <Button variant="secondary" onClick={() => nav(`/invoices/${id}/edit`)}>แก้ไข</Button>}
            <Button variant="secondary" onClick={() => window.print()}>🖨 พิมพ์</Button>
            {d.doc_type !== 'credit_note' && ['issued', 'partially_paid'].includes(d.status) && can('billing:cancel') && (
              <Button variant="secondary" onClick={() => nav(`/invoices/new?credit=${d.id}`)}>ออกใบลดหนี้</Button>
            )}
            {actions.filter((a) => can(a.perm as string) && (!a.when || a.when(d))).map((a) => (
              <Button key={a.key} variant={a.tone ?? 'secondary'} onClick={() => runner.start(a, d)} data-testid={`inv-${a.key}`}>{a.label}</Button>
            ))}
          </>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <StatCard label="สถานะ" value={<span className="inline-flex gap-1"><StatusBadge value={d.status} />{d.is_disputed && <StatusBadge value="disputed" />}</span>} />
        <StatCard label="ยอดรวม" value={fmtMoney(d.total)} />
        <StatCard label="ชำระแล้ว" value={fmtMoney(d.paid_amount)} tone="green" />
        <StatCard label="ลดหนี้" value={fmtMoney(d.credited_amount)} tone="gray" />
        <StatCard label="คงค้าง" value={fmtMoney(d.outstanding)} tone={Number(d.outstanding) > 0 ? 'red' : 'green'} sub={d.days_overdue > 0 ? `เกินกำหนด ${d.days_overdue} วัน` : undefined} />
      </div>
      <Card title="รายการ" className="mb-4">
        {items.isLoading ? <Loading /> : (
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50"><tr><th className="px-2 py-1 text-left">#</th><th className="px-2 py-1 text-left">รายละเอียด</th><th className="px-2 py-1 text-right">จำนวน</th><th className="px-2 py-1 text-right">ราคา/หน่วย</th><th className="px-2 py-1 text-right">จำนวนเงิน</th></tr></thead>
            <tbody className="divide-y">
              {items.data?.data.map((i) => <tr key={i.id}><td className="px-2 py-1">{i.line_no}</td><td className="px-2 py-1">{i.description}</td><td className="px-2 py-1 text-right">{fmtNum(i.quantity, 2)} {i.unit}</td><td className="px-2 py-1 text-right">{fmtMoney(i.unit_price)}</td><td className="px-2 py-1 text-right">{fmtMoney(i.amount)}</td></tr>)}
            </tbody>
            <tfoot className="text-sm">
              <tr><td colSpan={4} className="px-2 pt-2 text-right">รวมก่อน VAT</td><td className="px-2 pt-2 text-right">{fmtMoney(d.subtotal)}</td></tr>
              <tr><td colSpan={4} className="px-2 text-right">VAT {fmtNum(Number(d.vat_rate) * 100)}%</td><td className="px-2 text-right">{fmtMoney(d.vat_amount)}</td></tr>
              <tr className="font-semibold"><td colSpan={4} className="px-2 text-right">รวมทั้งสิ้น</td><td className="px-2 text-right">{fmtMoney(d.total)}</td></tr>
            </tfoot>
          </table>
        )}
      </Card>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="รายการรับชำระ">
          {!pays.data?.data.length ? <EmptyState title="ยังไม่มีการรับชำระ" /> : (
            <ul className="divide-y text-sm">
              {pays.data.data.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 py-2">
                  <span>{p.payment_no} • {fmtDate(p.payment_date)} • {label('method', p.method)} {p.reference && `• ${p.reference}`}</span>
                  <span className="flex items-center gap-2">
                    <b>{fmtMoney(Number(p.amount) + Number(p.wht_amount))}</b>
                    <StatusBadge value={p.status} />
                    {p.status === 'recorded' && can('billing:payment') && <Button size="sm" variant="ghost" className="text-red-600" onClick={() => payRunner.start({ key: 'void', label: 'Void การชำระ', perm: 'billing:payment', reason: true, tone: 'danger' }, p)}>Void</Button>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="การติดตามหนี้">
          {!fups.data?.data.length ? <EmptyState title="ยังไม่มีการติดตาม" /> : (
            <ul className="divide-y text-sm">
              {fups.data.data.map((f) => <li key={f.id} className="py-2"><b>{fmtDate(f.followup_date)}</b> • {label('method', f.method)} • {f.note} {f.promised_pay_date && `(นัดชำระ ${fmtDate(f.promised_pay_date)})`}</li>)}
            </ul>
          )}
        </Card>
        <Card title="ไฟล์แนบ"><Attachments entityType="invoices" entityId={d.id} canUpload={can('files:upload', 'billing:write')} /></Card>
        {can('audit:read') && <Card title="ประวัติ"><History entityType="invoices" entityId={d.id} /></Card>}
      </div>
      {runner.dialog}
      {payRunner.dialog}
    </div>
  );
}

export function ArAgingPage() {
  const { can } = useAuth();
  const [client, setClient] = useState<string | null>(null);
  const { data, isLoading, error } = useQuery({ queryKey: ['ar', client], queryFn: () => api<{ data: Row }>('/billing/ar-aging', { query: { client_id: client ?? undefined } }) });
  const d = data?.data;
  return (
    <div>
      <PageHeader
        title="ลูกหนี้ค้างชำระ (AR Aging)"
        subtitle={d ? `ณ วันที่ ${fmtDate(d.asOf)}` : undefined}
        actions={
          <>
            <div className="w-64"><RemoteSelect value={client} onChange={setClient} remote={R.clients} placeholder="ลูกค้า: ทั้งหมด" /></div>
            {can('billing:export') && <Button variant="secondary" onClick={() => void downloadFile('/billing/ar-aging', { format: 'csv', client_id: client ?? undefined }, 'ar-aging.csv')}>⬇ CSV</Button>}
          </>
        }
      />
      {isLoading ? <Loading /> : error ? <ErrorState error={error} /> : d && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-6">
            <StatCard label="คงค้างรวม" value={fmtMoney(d.total, 0)} />
            <StatCard label="ยังไม่ถึงกำหนด" value={fmtMoney(d.buckets.not_due, 0)} tone="gray" />
            <StatCard label="0–30 วัน" value={fmtMoney(d.buckets['0-30'], 0)} tone="yellow" />
            <StatCard label="31–60 วัน" value={fmtMoney(d.buckets['31-60'], 0)} tone="yellow" />
            <StatCard label="61–90 วัน" value={fmtMoney(d.buckets['61-90'], 0)} tone="red" />
            <StatCard label="มากกว่า 90 วัน" value={fmtMoney(d.buckets['90+'], 0)} tone="red" />
          </div>
          <Card>
            {!d.items.length ? <EmptyState title="ไม่มีลูกหนี้ค้างชำระ" /> : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm" data-testid="ar-table">
                  <thead className="bg-slate-50"><tr>{['เลขที่', 'ลูกค้า', 'หน่วยงาน', 'ครบกำหนด', 'ยอดเอกสาร', 'คงค้าง', 'สถานะ', 'อายุหนี้'].map((h) => <th key={h} className="px-2 py-2 text-left">{h}</th>)}</tr></thead>
                  <tbody className="divide-y">
                    {d.items.map((i: Row) => (
                      <tr key={i.id}>
                        <td className="px-2 py-1"><Link className="text-rsc-700 hover:underline" to={`/invoices/${i.id}`}>{i.doc_no}</Link></td>
                        <td className="px-2 py-1">{i.client_name}</td>
                        <td className="px-2 py-1">{i.site_name ?? '-'}</td>
                        <td className="px-2 py-1">{fmtDate(i.due_date)}</td>
                        <td className="px-2 py-1 text-right">{fmtMoney(i.total)}</td>
                        <td className="px-2 py-1 text-right font-semibold">{fmtMoney(i.outstanding)}</td>
                        <td className="px-2 py-1"><StatusBadge value={i.ar_status} /></td>
                        <td className="px-2 py-1">{i.bucket === 'not_due' ? '-' : `${i.bucket} วัน`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
