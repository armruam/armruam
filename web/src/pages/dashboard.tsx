import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Row } from '../lib/api';
import { fmtMoney, fmtNum, fmtPct, todayISO } from '../lib/format';
import { Card, ErrorState, inputCls, Loading, PageHeader, StatCard } from '../components/ui';

const METRIC_TH: Record<string, string> = {
  revenue: 'รายได้',
  gross_profit: 'Gross Profit',
  net_margin: 'Net Margin (%)',
  headcount: 'พนักงาน Active',
  incidents: 'Incident',
  sla: 'SLA (%)',
  turnover: 'Turnover (%)',
  overdue_ar: 'ลูกหนี้เกินกำหนด',
  pipeline: 'Pipeline (ถ่วงน้ำหนัก)',
};

function Bars({ rows }: { rows: Row[] }) {
  const max = Math.max(1, ...rows.map((r) => Math.max(Number(r.revenue), Number(r.cost))));
  return (
    <div className="flex h-48 items-end gap-3 overflow-x-auto pb-6" role="img" aria-label="กราฟรายได้และต้นทุน 6 เดือน">
      {rows.map((r) => (
        <div key={r.month} className="flex min-w-[48px] flex-1 flex-col items-center gap-1">
          <div className="flex h-40 w-full items-end justify-center gap-1">
            <div className="w-1/2 rounded-t bg-rsc-700" style={{ height: `${(Number(r.revenue) / max) * 100}%` }} title={`รายได้ ${fmtMoney(r.revenue, 0)}`} />
            <div className="w-1/2 rounded-t bg-amber-400" style={{ height: `${(Number(r.cost) / max) * 100}%` }} title={`ต้นทุน ${fmtMoney(r.cost, 0)}`} />
          </div>
          <span className="text-[11px] text-slate-500">{r.month.slice(5)}/{r.month.slice(2, 4)}</span>
        </div>
      ))}
    </div>
  );
}

export function DashboardPage() {
  const [f, setF] = useState<Row>({ month: todayISO().slice(0, 7) });
  const filters = useQuery({ queryKey: ['dash-filters'], queryFn: () => api<{ data: Row }>('/dashboard/filters') });
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['dashboard', f], queryFn: () => api<{ data: Row }>('/dashboard', { query: f }) });
  const k = data?.data.kpis;
  const sel = (key: string, label: string, options: { value: string; label: string }[]) => (
    <select className={inputCls()} value={f[key] ?? ''} onChange={(e) => setF({ ...f, [key]: e.target.value || undefined })} aria-label={label}>
      <option value="">{label}: ทั้งหมด</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
  const fd = filters.data?.data;
  return (
    <div>
      <PageHeader title="Executive Dashboard" subtitle="ข้อมูลจริงจากฐานข้อมูล อัปเดตทุกครั้งที่เปิด" />
      <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-5">
        <input type="month" className={inputCls()} value={f.month} onChange={(e) => setF({ ...f, month: e.target.value })} aria-label="เดือน" />
        {sel('client_id', 'ลูกค้า', (fd?.clients ?? []).map((c: Row) => ({ value: c.id, label: c.name })))}
        {sel('site_id', 'หน่วยงาน', (fd?.sites ?? []).map((s: Row) => ({ value: s.id, label: `${s.code} ${s.name}` })))}
        {sel('area', 'พื้นที่', (fd?.areas ?? []).map((a: string) => ({ value: a, label: a })))}
        {sel('owner_user_id', 'ผู้รับผิดชอบ', (fd?.owners ?? []).map((o: Row) => ({ value: o.id, label: o.full_name })))}
      </div>
      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : k ? (
        <div className="space-y-4">
          {!k.labour_cost_final && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800" role="status" data-testid="labour-pending">
              ⚠️ ยังไม่มี Payroll ที่อนุมัติสำหรับเดือนนี้ — ต้นทุนค่าแรง, Gross Profit และ Net Margin ยังไม่รวมค่าแรงจริง
            </div>
          )}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard testId="kpi-revenue" label="รายได้รายเดือน (ก่อน VAT)" value={fmtMoney(k.revenue, 0)} sub="ตามงวดบริการของใบแจ้งหนี้ที่ออกแล้ว หักใบลดหนี้" />
            <StatCard testId="kpi-cost" label="ต้นทุนรวม" value={fmtMoney(k.total_cost, 0)} sub={`ค่าแรง ${fmtMoney(k.labour_cost, 0)}`} tone="yellow" />
            <StatCard testId="kpi-gp" label="Gross Profit" value={fmtMoney(k.gross_profit, 0)} sub={`Gross Margin ${fmtPct(k.gross_margin)}`} tone={k.gross_profit >= 0 ? 'green' : 'red'} />
            <StatCard label="Net Margin" value={fmtPct(k.net_margin)} sub="จากต้นทุนที่บันทึกในระบบ" tone={k.net_margin >= 0 ? 'green' : 'red'} />
            <StatCard label="ลูกค้า / โครงการ" value={`${k.clients} / ${k.sites}`} />
            <StatCard label="พนักงาน Active" value={fmtNum(k.active_employees)} sub={`ใบอนุญาตใกล้หมด ${k.license_expiring} คน`} />
            <StatCard label="อัตรากำลังขาด (วันนี้)" value={fmtNum(k.today_shortage)} sub={`จัดได้ ${k.today_filled_slots}/${k.today_required_slots} ตำแหน่ง • ขาดประจำ ${k.headcount_gap}`} tone={k.today_shortage > 0 ? 'red' : 'green'} />
            <StatCard label="OT (ชั่วโมง)" value={fmtNum(k.ot_hours, 1)} tone="yellow" />
            <StatCard label="Turnover" value={fmtPct(k.turnover_pct)} sub={`ลาออก ${k.resigned} คน`} tone="gray" />
            <StatCard label="Incident เดือนนี้" value={fmtNum(k.incidents.total)} sub={`วิกฤต ${k.incidents.critical} • สูง ${k.incidents.high} • ค้าง ${k.incidents.open}`} tone={k.incidents.critical > 0 ? 'red' : 'blue'} />
            <StatCard label="SLA การจัดกำลังพล" value={k.sla_fulfillment_pct == null ? '-' : fmtPct(k.sla_fulfillment_pct)} sub={`ไม่มาปฏิบัติงาน ${k.no_show} ครั้ง`} tone="green" />
            <StatCard label="ลูกหนี้ค้างชำระ" value={fmtMoney(k.ar.outstanding, 0)} sub={`เกินกำหนด ${fmtMoney(k.ar.overdue, 0)} • โต้แย้ง ${fmtMoney(k.ar.disputed, 0)}`} tone={Number(k.ar.overdue) > 0 ? 'red' : 'green'} />
            <StatCard label="Sales Pipeline (ถ่วงน้ำหนัก)" value={fmtMoney(k.pipeline.weighted ?? 0, 0)} sub={`${k.pipeline.open ?? 0} โอกาส • Won ${k.pipeline.won_month ?? 0} / Lost ${k.pipeline.lost_month ?? 0}`} />
            <StatCard label="AI Security" value={`${k.ai.devices_online}/${k.ai.devices_total} ออนไลน์`} sub={`เหตุค้าง ${k.ai.events_open} • ด่วน ${k.ai.events_urgent}`} tone={k.ai.events_urgent > 0 ? 'red' : 'green'} />
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <Card title="รายได้ vs ต้นทุน (6 เดือน)" className="lg:col-span-2">
              <Bars rows={data!.data.trend} />
              <div className="flex gap-4 text-xs text-slate-500">
                <span>
                  <span className="mr-1 inline-block h-2 w-3 bg-rsc-700" />
                  รายได้
                </span>
                <span>
                  <span className="mr-1 inline-block h-2 w-3 bg-amber-400" />
                  ต้นทุนค่าแรง
                </span>
              </div>
            </Card>
            <Card title="เป้าหมาย vs ผลจริง">
              {!data!.data.vsTarget.length ? (
                <p className="text-sm text-slate-500">ยังไม่ได้ตั้งเป้าหมายเดือนนี้ (ตั้งที่ ค่าตั้งระบบ)</p>
              ) : (
                <ul className="space-y-3">
                  {data!.data.vsTarget.map((t: Row) => (
                    <li key={t.metric}>
                      <div className="flex justify-between text-sm">
                        <span>{METRIC_TH[t.metric] ?? t.metric}</span>
                        <span className="text-slate-500">
                          {fmtNum(t.actual, 1)} / {fmtNum(t.target, 1)}
                        </span>
                      </div>
                      <div className="mt-1 h-2 rounded bg-slate-100">
                        <div className="h-2 rounded bg-rsc-700" style={{ width: `${Math.min(100, Number(t.achievement_pct ?? 0))}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}
