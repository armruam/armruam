import { useQuery } from '@tanstack/react-query';
import { api, type Row } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime, todayISO } from '../lib/format';
import { label, opts } from '../lib/labels';
import { Attachments, History, ResourcePage, type ResourceConfig } from '../components/resource';
import { Loading, StatusBadge } from '../components/ui';
import { incidentsListColumns, R, severityOptions } from '../resources';

const FLOW = ['reported', 'acknowledged', 'responding', 'controlled', 'investigating', 'closed'];
const FLOW_TH: Record<string, string> = {
  reported: 'แจ้งเหตุ',
  acknowledged: 'รับทราบ',
  responding: 'กำลังตอบสนอง',
  controlled: 'ควบคุมได้',
  investigating: 'สอบสวน',
  closed: 'ปิดเหตุการณ์',
};

function Timeline({ id }: { id: string }) {
  const { data, isLoading } = useQuery({ queryKey: ['incident-timeline', id], queryFn: () => api<{ data: Row[] }>(`/incidents/${id}/timeline`) });
  if (isLoading) return <Loading />;
  return (
    <ol className="relative ml-2 border-l border-slate-200">
      {data?.data.map((a) => (
        <li key={a.id} className="mb-3 ml-4">
          <span className="absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full border border-white bg-rsc-700" />
          <p className="text-xs text-slate-500">
            {fmtDateTime(a.created_at)} • {a.created_by_name ?? '-'}
          </p>
          <p className="text-sm">
            {a.action_type === 'status_change' ? (
              <>
                {a.from_status ? `${FLOW_TH[a.from_status]} → ` : ''}
                <b>{FLOW_TH[a.to_status] ?? a.to_status}</b>
              </>
            ) : (
              <b>{a.action_type}</b>
            )}{' '}
            {a.note && <span className="text-slate-600">— {a.note}</span>}
          </p>
        </li>
      ))}
    </ol>
  );
}

function IncidentDetail({ r }: { r: Row }) {
  const { can } = useAuth();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-semibold">
          {r.incident_no} {r.title}
        </h3>
        <StatusBadge value={r.severity} />
        <StatusBadge value={r.status} />
      </div>
      <div className="flex flex-wrap gap-1">
        {FLOW.map((s, i) => (
          <span key={s} className={`rounded px-2 py-1 text-xs ${FLOW.indexOf(r.status) >= i ? 'bg-rsc-800 text-white' : 'bg-slate-100 text-slate-500'}`}>
            {i + 1}. {FLOW_TH[s]}
          </span>
        ))}
      </div>
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
        {[
          ['หน่วยงาน', r.site_name],
          ['ประเภท', label('category', r.category)],
          ['เวลาเกิดเหตุ', fmtDateTime(r.occurred_at)],
          ['สถานที่', r.location_text],
          ['ผู้แจ้ง', r.reported_by_name],
          ['ผู้อนุมัติปิด', r.closed_by_name],
          ['พิกัด', r.latitude ? `${r.latitude}, ${r.longitude}` : '-'],
          ['เลขแจ้งความ', r.police_report_no],
        ].map(([k, v]) => (
          <div key={k as string}>
            <dt className="text-slate-500">{k}</dt>
            <dd className="font-medium">{v ?? '-'}</dd>
          </div>
        ))}
      </dl>
      {[
        ['รายละเอียด', r.description],
        ['ผู้เกี่ยวข้อง', r.people_involved],
        ['การตอบสนอง', r.response_taken],
        ['สาเหตุ (Root Cause)', r.root_cause],
        ['การแก้ไข (Corrective Action)', r.corrective_action],
        ['บันทึกการปิด', r.close_note],
      ]
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k as string}>
            <h4 className="text-sm font-semibold text-slate-700">{k}</h4>
            <p className="whitespace-pre-wrap text-sm text-slate-700">{v}</p>
          </div>
        ))}
      <div>
        <h4 className="mb-2 text-sm font-semibold text-slate-700">Timeline</h4>
        <Timeline id={r.id} />
      </div>
      <Attachments entityType="incidents" entityId={r.id} canUpload={can('files:upload') && r.status !== 'closed'} />
      {can('audit:read') && (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">Audit Log</summary>
          <History entityType="incidents" entityId={r.id} />
        </details>
      )}
    </div>
  );
}

const incidentsConfig: ResourceConfig = {
  title: 'Incident Report',
  subtitle: 'Reported → Acknowledged → Responding → Controlled → Investigating → Closed',
  endpoint: '/incidents',
  perms: { read: 'incidents:read', write: 'incidents:report', export: 'incidents:read' },
  createLabel: 'แจ้งเหตุการณ์',
  dateFilter: true,
  columns: incidentsListColumns,
  filters: [
    { key: 'site_id', label: 'หน่วยงาน', remote: R.sites },
    { key: 'severity', label: 'ระดับ', options: severityOptions },
    { key: 'status', label: 'สถานะ', options: FLOW.map((s) => ({ value: s, label: FLOW_TH[s] })) },
    { key: 'category', label: 'ประเภท', options: opts('category') },
  ],
  canEdit: (r) => r.status !== 'closed',
  detail: (r) => <IncidentDetail r={r} />,
  form: [
    { name: 'site_id', label: 'หน่วยงาน', type: 'remote', remote: R.sites, required: true, createOnly: true },
    { name: 'title', label: 'หัวข้อเหตุการณ์', required: true, wide: true },
    { name: 'category', label: 'ประเภท', type: 'select', options: opts('category'), required: true },
    { name: 'severity', label: 'ระดับความรุนแรง', type: 'select', options: severityOptions, required: true },
    { name: 'occurred_at', label: 'เวลาเกิดเหตุ', type: 'datetime', required: true, defaultValue: () => new Date().toISOString() },
    { name: 'location_text', label: 'สถานที่เกิดเหตุ' },
    { name: 'latitude', label: 'ละติจูด', type: 'number', step: '0.000001' },
    { name: 'longitude', label: 'ลองจิจูด', type: 'number', step: '0.000001' },
    { name: 'description', label: 'รายละเอียด', type: 'textarea', required: true },
    { name: 'people_involved', label: 'ผู้เกี่ยวข้อง', type: 'textarea' },
    { name: 'response_taken', label: 'การตอบสนอง', type: 'textarea' },
    { name: 'police_report_no', label: 'เลขที่แจ้งความ (ถ้ามี)' },
  ],
  actions: [
    {
      key: 'status',
      label: 'เปลี่ยนสถานะ',
      perm: 'incidents:manage',
      when: (r) => r.status !== 'closed',
      confirm: 'เลือกสถานะถัดไป การปิดเหตุการณ์ต้องระบุ Root Cause, Corrective Action และสิทธิ์อนุมัติปิด',
      tone: 'primary',
      fields: [
        { name: 'to_status', label: 'สถานะใหม่', type: 'select', options: FLOW.slice(1).map((s) => ({ value: s, label: FLOW_TH[s] })), required: true },
        { name: 'note', label: 'บันทึก', type: 'textarea', required: true },
        { name: 'response_taken', label: 'การตอบสนอง', type: 'textarea' },
        { name: 'root_cause', label: 'Root Cause', type: 'textarea', showIf: (v) => ['investigating', 'closed'].includes(v.to_status) },
        { name: 'corrective_action', label: 'Corrective Action', type: 'textarea', showIf: (v) => ['investigating', 'closed'].includes(v.to_status) },
      ],
    },
    {
      key: 'actions',
      label: 'เพิ่มบันทึก',
      perm: 'incidents:report',
      when: (r) => r.status !== 'closed',
      fields: [
        { name: 'action_type', label: 'ประเภท', type: 'select', options: [{ value: 'note', label: 'บันทึก' }, { value: 'response', label: 'การตอบสนอง' }, { value: 'evidence', label: 'หลักฐาน' }, { value: 'escalation', label: 'ยกระดับ' }], required: true, defaultValue: 'note' },
        { name: 'note', label: 'รายละเอียด', type: 'textarea', required: true },
      ],
    },
  ],
};

export function IncidentsPage() {
  return <ResourcePage config={incidentsConfig} />;
}

export { todayISO };
