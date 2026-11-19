import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, type Row } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtDateTime, fmtMoney, fmtTime } from '../lib/format';
import { flushQueue, listQueued, sendOrQueue, uuid, type QueuedItem } from '../lib/offline';
import { Button, Card, EmptyState, ErrorState, Field, inputCls, Loading, PageHeader, StatusBadge, useToast } from '../components/ui';

interface Geo {
  latitude: number;
  longitude: number;
  accuracy_m: number;
}
function getPosition(): Promise<Geo | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy_m: Math.round(p.coords.accuracy) }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    );
  });
}

/** Resize photo client-side (max 1280px, JPEG 0.75) to keep payload small for mobile networks. */
async function compressPhoto(file: File): Promise<string> {
  const img = document.createElement('img');
  const url = URL.createObjectURL(file);
  await new Promise((res, rej) => {
    img.onload = res;
    img.onerror = rej;
    img.src = url;
  });
  const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  return c.toDataURL('image/jpeg', 0.75);
}

export function MePage() {
  const { me, can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState<QueuedItem[]>([]);
  const [online, setOnline] = useState(navigator.onLine);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['me-schedule'], queryFn: () => api<{ data: Row[] }>('/me/schedule') });

  const refreshQueue = async () => setQueued(await listQueued());
  useEffect(() => {
    void refreshQueue();
    const on = () => {
      setOnline(true);
      void flushQueue().then(() => {
        void refreshQueue();
        void refetch();
      });
    };
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, [refetch]);

  if (!me?.user.employee_id) {
    return (
      <div>
        <PageHeader title="งานของฉัน" />
        <EmptyState title="บัญชีนี้ไม่ได้ผูกกับข้อมูลพนักงาน" hint="ติดต่อผู้ดูแลระบบเพื่อผูกบัญชีกับรหัสพนักงาน" />
      </div>
    );
  }
  const rows = data?.data ?? [];
  const now = Date.now();
  const current = rows.find((r) => !r.check_out_at && new Date(r.start_at).getTime() - 2 * 3600_000 <= now && new Date(r.end_at).getTime() >= now - 4 * 3600_000);

  const act = async (kind: 'in' | 'out', row: Row) => {
    setBusy(true);
    try {
      const geo = await getPosition();
      if (!geo) toast('ไม่สามารถอ่านพิกัด GPS ได้ ระบบจะบันทึกโดยไม่มีพิกัด', 'info');
      const body: Row = { ...(geo ?? {}), client_ref: uuid(), device_info: navigator.userAgent.slice(0, 200), photo_base64: photo ?? undefined };
      if (kind === 'in') body.schedule_id = row.id;
      else body.attendance_id = row.attendance_id;
      const r = await sendOrQueue(kind === 'in' ? '/attendance/check-in' : '/attendance/check-out', body);
      toast(r.queued ? 'ออฟไลน์: บันทึกไว้ในเครื่อง จะส่งอัตโนมัติเมื่อมีอินเทอร์เน็ต' : kind === 'in' ? 'ลงเวลาเข้างานสำเร็จ' : 'ลงเวลาออกงานสำเร็จ', r.queued ? 'info' : 'success');
      setPhoto(null);
      await refreshQueue();
      void qc.invalidateQueries({ queryKey: ['me-schedule'] });
    } catch (e) {
      toast(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="งานของฉัน" subtitle={`${me.user.employee_code ?? ''} ${me.user.employee_name ?? me.user.full_name}`} />
      {!online && <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">ออฟไลน์ — การลงเวลาจะถูกเก็บไว้ในเครื่องและส่งอัตโนมัติ</div>}
      {queued.length > 0 && (
        <Card title={`รายการรอส่ง (${queued.length})`} className="mb-4" actions={<Button size="sm" variant="secondary" onClick={() => void flushQueue().then(refreshQueue)}>ส่งตอนนี้</Button>}>
          <ul className="space-y-1 text-sm">
            {queued.map((q) => (
              <li key={q.id} className="flex justify-between">
                <span>{q.path.includes('check-in') ? 'เข้างาน' : q.path.includes('check-out') ? 'ออกงาน' : 'สแกนจุดตรวจ'} • {fmtDateTime(q.body.captured_at)}</span>
                {q.lastError && <span className="text-xs text-red-600">{q.lastError}</span>}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {can('attendance:checkin') && (
        <Card title="ลงเวลาปฏิบัติงาน" className="mb-4">
          {isLoading ? (
            <Loading />
          ) : error ? (
            <ErrorState error={error} onRetry={() => void refetch()} />
          ) : current ? (
            <div className="space-y-3">
              <div className="rounded-lg bg-rsc-50 p-3 text-sm">
                <p className="font-semibold text-rsc-900">
                  {current.site_name} • {current.post_name ?? '-'}
                </p>
                <p className="text-slate-600">
                  {current.shift_name} ({fmtTime(current.start_at)}–{fmtTime(current.end_at)}) {fmtDate(current.work_date)}
                </p>
                {current.check_in_at && <p className="mt-1 text-emerald-700">เข้างานแล้ว {fmtTime(current.check_in_at)}</p>}
              </div>
              <Field label="ถ่ายรูปยืนยัน (แนะนำ)">
                <input ref={fileRef} type="file" accept="image/*" capture="user" className={inputCls()} onChange={async (e) => e.target.files?.[0] && setPhoto(await compressPhoto(e.target.files[0]))} />
              </Field>
              {photo && <img src={photo} alt="รูปยืนยัน" className="h-32 rounded-lg object-cover" />}
              {!current.check_in_at ? (
                <Button size="lg" className="w-full" variant="success" loading={busy} onClick={() => act('in', current)} data-testid="checkin-btn">
                  ✅ ลงเวลาเข้างาน (GPS)
                </Button>
              ) : (
                <Button size="lg" className="w-full" variant="warning" loading={busy} onClick={() => act('out', current)} data-testid="checkout-btn">
                  🏁 ลงเวลาออกงาน
                </Button>
              )}
            </div>
          ) : (
            <EmptyState title="ไม่มีเวรในช่วงเวลานี้" hint="ปุ่มลงเวลาจะแสดงก่อนเริ่มเวร 2 ชั่วโมง หากลืมลงเวลาให้ยื่นคำขอแก้ไขเวลา" />
          )}
        </Card>
      )}
      <Card title="ตารางเวรของฉัน (14 วัน)">
        {isLoading ? (
          <Loading />
        ) : !rows.length ? (
          <EmptyState title="ยังไม่มีเวร" />
        ) : (
          <ul className="divide-y">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <div>
                  <p className="font-medium">
                    {fmtDate(r.work_date)} • {r.shift_name}
                  </p>
                  <p className="text-xs text-slate-500">
                    {r.site_name} {r.post_name ? `• ${r.post_name}` : ''} • {fmtTime(r.start_at)}–{fmtTime(r.end_at)}
                  </p>
                </div>
                <StatusBadge value={r.status} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

export function PayslipsPage() {
  const { data, isLoading, error } = useQuery({ queryKey: ['payslips'], queryFn: () => api<{ data: Row[] }>('/me/payslips') });
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="สลิปเงินเดือนของฉัน" subtitle="แสดงเฉพาะรอบที่อนุมัติแล้ว" />
      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} />
      ) : !data?.data.length ? (
        <EmptyState title="ยังไม่มีสลิปเงินเดือน" />
      ) : (
        <div className="space-y-3">
          {data.data.map((p) => (
            <Card key={p.id} title={`${p.run_no} • งวด ${fmtDate(p.period_start)} – ${fmtDate(p.period_end)}`} actions={<StatusBadge value={p.run_status} />}>
              <div className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
                <dl className="space-y-1">
                  <h4 className="font-semibold text-emerald-700">รายได้</h4>
                  {[
                    ['ค่าแรง', p.regular_pay],
                    ['OT', p.ot_pay],
                    ['ค่าตำแหน่ง', p.position_allowance],
                    ['ค่าเดินทาง', p.travel_allowance],
                    ['เบี้ยขยัน', p.diligence_allowance],
                    ['รายได้อื่น', p.other_income],
                  ].map(([l, v]) => (
                    <div key={l as string} className="flex justify-between">
                      <dt>{l}</dt>
                      <dd>{fmtMoney(v)}</dd>
                    </div>
                  ))}
                  <div className="flex justify-between border-t pt-1 font-semibold">
                    <dt>รวมรายได้</dt>
                    <dd>{fmtMoney(p.gross_income)}</dd>
                  </div>
                </dl>
                <dl className="space-y-1">
                  <h4 className="font-semibold text-red-700">รายการหัก</h4>
                  {[
                    ['เงินเบิก', p.advance_deduction],
                    ['ขาดงาน', p.absence_deduction],
                    ['มาสาย', p.late_deduction],
                    ['ประกันสังคม', p.sso_employee],
                    ['ภาษี ณ ที่จ่าย', p.withholding_tax],
                    ['หักอื่น', p.other_deduction],
                  ].map(([l, v]) => (
                    <div key={l as string} className="flex justify-between">
                      <dt>{l}</dt>
                      <dd>{fmtMoney(v)}</dd>
                    </div>
                  ))}
                  <div className="flex justify-between border-t pt-1 font-semibold">
                    <dt>รวมหัก</dt>
                    <dd>{fmtMoney(p.total_deduction)}</dd>
                  </div>
                </dl>
              </div>
              <p className="mt-3 rounded-lg bg-rsc-50 p-3 text-right text-lg font-bold text-rsc-900">รับสุทธิ {fmtMoney(p.net_pay)} บาท</p>
              <p className="mt-1 text-xs text-slate-500">
                ทำงาน {p.days_worked} วัน • OT {p.ot_hours} ชม. • สาย {p.late_minutes} นาที • ขาด {p.absence_days} วัน
              </p>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

export function PatrolScanPage() {
  const toast = useToast();
  const [code, setCode] = useState('');
  const [result, setResult] = useState<'normal' | 'issue'>('normal');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<Row | null>(null);
  const submit = async () => {
    if (!code.trim()) return toast('กรุณาสแกนหรือกรอกรหัส QR', 'error');
    if (result === 'issue' && !note.trim()) return toast('กรุณาระบุรายละเอียดปัญหา', 'error');
    setBusy(true);
    try {
      const geo = await getPosition();
      const r = await sendOrQueue('/patrol/scan', { qr_code: code.trim(), result, note: note || undefined, ...(geo ?? {}) });
      if (r.queued) toast('ออฟไลน์: บันทึกไว้ในเครื่องแล้ว', 'info');
      else {
        setLast((r.data as { data: Row }).data);
        toast('บันทึกการตรวจจุดแล้ว');
      }
      setCode('');
      setNote('');
      setResult('normal');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto max-w-lg">
      <PageHeader title="สแกนจุดตรวจ (Guard Patrol)" subtitle="ใช้เครื่องสแกน QR หรือแอปกล้อง แล้ววางรหัสในช่องนี้" />
      <Card>
        <div className="space-y-3">
          <Field label="รหัส QR จุดตรวจ" required>
            <input className={inputCls()} value={code} onChange={(e) => setCode(e.target.value)} placeholder="RSC-PP-..." autoFocus data-testid="qr-input" />
          </Field>
          <Field label="ผลการตรวจ">
            <div className="flex gap-2">
              <Button variant={result === 'normal' ? 'success' : 'secondary'} onClick={() => setResult('normal')} type="button">
                ปกติ
              </Button>
              <Button variant={result === 'issue' ? 'danger' : 'secondary'} onClick={() => setResult('issue')} type="button">
                พบปัญหา
              </Button>
            </div>
          </Field>
          <Field label="หมายเหตุ" required={result === 'issue'}>
            <textarea className={inputCls()} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Button size="lg" className="w-full" loading={busy} onClick={submit} data-testid="scan-btn">
            บันทึกการตรวจ
          </Button>
          {last && (
            <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">
              ✔ {last.route_name} • {last.point_name} • {fmtDateTime(last.scanned_at)}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

export function NotificationsPage() {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['notifications'], queryFn: () => api<{ data: Row[] }>('/notifications') });
  const markRead = async (id: string) => {
    await api(`/notifications/${id}/read`, { method: 'POST' });
    void qc.invalidateQueries({ queryKey: ['notifications'] });
    void qc.invalidateQueries({ queryKey: ['notifications-unread'] });
  };
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="การแจ้งเตือน" />
      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !data?.data.length ? (
        <EmptyState title="ไม่มีการแจ้งเตือน" />
      ) : (
        <ul className="space-y-2">
          {data.data.map((n) => (
            <li key={n.id} className={`rounded-lg border p-3 ${n.read_at ? 'border-slate-200 bg-white' : n.severity === 'critical' ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold">{n.title}</p>
                  {n.body && <p className="text-xs text-slate-600">{n.body}</p>}
                  <p className="mt-1 text-[11px] text-slate-500">{fmtDateTime(n.created_at)}</p>
                </div>
                {!n.read_at && (
                  <Button size="sm" variant="ghost" onClick={() => void markRead(n.id)}>
                    อ่านแล้ว
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
