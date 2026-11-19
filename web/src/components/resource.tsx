import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, downloadFile, type ListResponse, type Row } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtDateTime, fmtMoney, fromLocalInput, toLocalInput } from '../lib/format';
import { Button, Card, ConfirmDialog, EmptyState, ErrorState, Field, Forbidden, inputCls, Loading, Modal, PageHeader, StatusBadge, cx, useToast } from './ui';

export interface Option {
  value: string;
  label: string;
}
export interface FieldDef {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'number' | 'money' | 'date' | 'datetime' | 'select' | 'remote' | 'checkbox' | 'email' | 'tel' | 'password' | 'checklist';
  required?: boolean;
  options?: Option[];
  remote?: { endpoint: string; label: (r: Row) => string; query?: Record<string, unknown> | ((v: Row) => Record<string, unknown>) };
  createOnly?: boolean;
  editOnly?: boolean;
  hint?: string;
  defaultValue?: unknown;
  wide?: boolean;
  showIf?: (v: Row) => boolean;
  min?: number;
  max?: number;
  step?: string;
}
export interface ColumnDef {
  key: string;
  label: string;
  render?: (r: Row) => ReactNode;
  sort?: string;
  className?: string;
  mobile?: boolean; // shown on mobile card view
}
export interface FilterDef {
  key: string;
  label: string;
  options?: Option[];
  remote?: FieldDef['remote'];
}
export interface ActionDef {
  key: string;
  label: string;
  perm: string | string[];
  when?: (r: Row) => boolean;
  endpoint?: (r: Row) => string;
  confirm?: string;
  reason?: boolean | 'optional';
  tone?: 'primary' | 'danger' | 'success' | 'warning' | 'secondary';
  fields?: FieldDef[];
  body?: (r: Row, v: Row) => Row;
  onDone?: (r: Row, result: unknown) => void;
}
export interface ResourceConfig {
  title: string;
  subtitle?: string;
  endpoint: string; // '/clients'
  entityType?: string; // for attachments/history; default endpoint without '/'
  perms: { read: string | string[]; write?: string | string[]; delete?: string; export?: string };
  columns: ColumnDef[];
  filters?: FilterDef[];
  dateFilter?: boolean;
  form?: FieldDef[];
  canEdit?: (r: Row) => boolean;
  canDelete?: (r: Row) => boolean;
  actions?: ActionDef[];
  attachments?: boolean;
  createLabel?: string;
  defaultQuery?: Record<string, unknown>;
  detail?: (r: Row) => ReactNode;
  headerExtra?: ReactNode;
  noCreate?: boolean;
  searchPlaceholder?: string;
}

const asArr = (p: string | string[] | undefined) => (p === undefined ? [] : Array.isArray(p) ? p : [p]);

// ---------------------------------------------------------------- RemoteSelect
export function RemoteSelect({ value, onChange, remote, error, placeholder = '-- เลือก --', testId, values }: {
  value: string | null | undefined;
  onChange: (v: string | null) => void;
  remote: NonNullable<FieldDef['remote']>;
  error?: string;
  placeholder?: string;
  testId?: string;
  values?: Row;
}) {
  const query = typeof remote.query === 'function' ? remote.query(values ?? {}) : remote.query;
  const { data, isLoading, isError } = useQuery({
    queryKey: ['options', remote.endpoint, query],
    queryFn: () => api<ListResponse>(remote.endpoint, { query: { pageSize: 200, ...query } }),
    staleTime: 60_000,
  });
  return (
    <select className={inputCls(error)} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} data-testid={testId} disabled={isLoading}>
      <option value="">{isLoading ? 'กำลังโหลด...' : isError ? 'โหลดตัวเลือกไม่สำเร็จ' : placeholder}</option>
      {data?.data.map((r) => (
        <option key={r.id} value={r.id}>
          {remote.label(r)}
        </option>
      ))}
    </select>
  );
}

// ---------------------------------------------------------------- Form
export function FormFields({ fields, values, setValues, errors, mode }: { fields: FieldDef[]; values: Row; setValues: (v: Row) => void; errors: Record<string, string>; mode: 'create' | 'edit' }) {
  const set = (k: string, v: unknown) => setValues({ ...values, [k]: v });
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {fields
        .filter((f) => (mode === 'create' ? !f.editOnly : !f.createOnly))
        .filter((f) => !f.showIf || f.showIf(values))
        .map((f) => {
          const err = errors[f.name];
          const v = values[f.name];
          const id = `f-${f.name}`;
          let input: ReactNode;
          switch (f.type) {
            case 'textarea':
              input = <textarea id={id} name={f.name} className={inputCls(err)} rows={3} value={v ?? ''} onChange={(e) => set(f.name, e.target.value)} />;
              break;
            case 'select':
              input = (
                <select id={id} name={f.name} className={inputCls(err)} value={v ?? ''} onChange={(e) => set(f.name, e.target.value || null)}>
                  <option value="">-- เลือก --</option>
                  {f.options?.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              );
              break;
            case 'remote':
              input = <RemoteSelect value={v} onChange={(x) => set(f.name, x)} remote={f.remote!} error={err} testId={id} values={values} />;
              break;
            case 'checklist': {
              const items: { item: string; passed: boolean; note?: string }[] = Array.isArray(v) ? v : [];
              const upd = (next: typeof items) => set(f.name, next);
              input = (
                <div className="space-y-2" data-testid={`checklist-${f.name}`}>
                  {items.map((it, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      <input className={`${inputCls()} min-w-0 flex-1`} value={it.item} placeholder="หัวข้อตรวจ" onChange={(e) => upd(items.map((x, j) => (j === i ? { ...x, item: e.target.value } : x)))} />
                      <label className="flex items-center gap-1 text-sm">
                        <input type="checkbox" checked={it.passed} onChange={(e) => upd(items.map((x, j) => (j === i ? { ...x, passed: e.target.checked } : x)))} /> ผ่าน
                      </label>
                      <button type="button" className="text-xs text-red-600" onClick={() => upd(items.filter((_, j) => j !== i))}>
                        ลบ
                      </button>
                    </div>
                  ))}
                  <button type="button" className="text-sm text-rsc-700 hover:underline" onClick={() => upd([...items, { item: '', passed: true }])}>
                    + เพิ่มหัวข้อตรวจ
                  </button>
                  {items.length > 0 && (
                    <p className="text-xs text-slate-500">
                      ผ่าน {items.filter((x) => x.passed).length}/{items.length} = {Math.round((items.filter((x) => x.passed).length / items.length) * 100)}%
                    </p>
                  )}
                </div>
              );
              break;
            }
            case 'checkbox':
              input = (
                <span className="flex items-center gap-2 py-2">
                  <input id={id} name={f.name} type="checkbox" className="h-4 w-4 rounded border-slate-300" checked={!!v} onChange={(e) => set(f.name, e.target.checked)} />
                  <span className="text-sm text-slate-600">{f.hint ?? 'ใช่'}</span>
                </span>
              );
              break;
            case 'datetime':
              input = <input id={id} name={f.name} type="datetime-local" className={inputCls(err)} value={toLocalInput(v)} onChange={(e) => set(f.name, fromLocalInput(e.target.value))} />;
              break;
            case 'number':
            case 'money':
              input = (
                <input
                  id={id}
                  name={f.name}
                  type="number"
                  inputMode="decimal"
                  step={f.step ?? (f.type === 'money' ? '0.01' : 'any')}
                  min={f.min}
                  max={f.max}
                  className={inputCls(err)}
                  value={v ?? ''}
                  onChange={(e) => set(f.name, e.target.value === '' ? null : Number(e.target.value))}
                />
              );
              break;
            default:
              input = <input id={id} name={f.name} type={f.type ?? 'text'} className={inputCls(err)} value={v ?? ''} onChange={(e) => set(f.name, e.target.value)} autoComplete="off" />;
          }
          return (
            <div key={f.name} className={f.wide || f.type === 'textarea' || f.type === 'checklist' ? 'sm:col-span-2' : ''}>
              <Field label={f.label} required={f.required} error={err} hint={f.type === 'checkbox' ? undefined : f.hint}>
                {input}
              </Field>
            </div>
          );
        })}
    </div>
  );
}

export function validateRequired(fields: FieldDef[], values: Row, mode: 'create' | 'edit') {
  const errs: Record<string, string> = {};
  for (const f of fields) {
    if (!f.required) continue;
    if (mode === 'create' && f.editOnly) continue;
    if (mode === 'edit' && f.createOnly) continue;
    if (f.showIf && !f.showIf(values)) continue;
    const v = values[f.name];
    if (v === undefined || v === null || v === '') errs[f.name] = 'จำเป็นต้องระบุ';
  }
  return errs;
}

function initialValues(fields: FieldDef[], row?: Row | null): Row {
  const v: Row = {};
  for (const f of fields) {
    if (row && row[f.name] !== undefined) v[f.name] = f.type === 'date' && row[f.name] ? String(row[f.name]).slice(0, 10) : row[f.name];
    else if (!row && f.defaultValue !== undefined) v[f.name] = typeof f.defaultValue === 'function' ? (f.defaultValue as () => unknown)() : f.defaultValue;
  }
  return v;
}

function cleanPayload(fields: FieldDef[], values: Row, mode: 'create' | 'edit', original?: Row | null) {
  const out: Row = {};
  for (const f of fields) {
    if (mode === 'create' && f.editOnly) continue;
    if (mode === 'edit' && f.createOnly) continue;
    if (f.showIf && !f.showIf(values)) continue;
    let v = values[f.name];
    if (v === undefined) continue;
    if (v === '' && f.type !== 'text' && f.type !== 'textarea') v = null;
    if (f.type === 'checklist' && Array.isArray(v)) v = (v as { item: string }[]).filter((x) => x.item && x.item.trim());
    if (mode === 'edit' && original && JSON.stringify(original[f.name] ?? null) === JSON.stringify(v ?? null)) continue;
    out[f.name] = v;
  }
  return out;
}

export function ResourceForm({ open, onClose, fields, row, endpoint, title, onSaved }: { open: boolean; onClose: () => void; fields: FieldDef[]; row: Row | null; endpoint: string; title: string; onSaved: (r: Row) => void }) {
  const mode = row ? 'edit' : 'create';
  const [values, setValues] = useState<Row>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState('');
  const toast = useToast();
  useEffect(() => {
    if (open) {
      setValues(initialValues(fields, row));
      setErrors({});
      setFormErr('');
    }
  }, [open, row, fields]);
  const submit = async () => {
    const req = validateRequired(fields, values, mode);
    setErrors(req);
    if (Object.keys(req).length) {
      setFormErr('กรุณากรอกข้อมูลที่จำเป็นให้ครบ');
      return;
    }
    setBusy(true);
    setFormErr('');
    try {
      const body = cleanPayload(fields, values, mode, row);
      const r = row ? await api<{ data: Row }>(`${endpoint}/${row.id}`, { method: 'PATCH', body }) : await api<{ data: Row }>(endpoint, { method: 'POST', body });
      toast(row ? 'บันทึกการแก้ไขแล้ว' : 'เพิ่มข้อมูลแล้ว');
      onSaved(r.data);
      onClose();
    } catch (e) {
      if (e instanceof ApiError) {
        setErrors(e.fields ?? (e.details && typeof e.details === 'object' && 'field' in (e.details as Row) ? { [(e.details as Row).field]: e.message } : {}));
        setFormErr(e.message);
      } else setFormErr('เกิดข้อผิดพลาด');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      wide={fields.length > 8}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            ยกเลิก
          </Button>
          <Button onClick={submit} loading={busy} data-testid="save-btn">
            บันทึก
          </Button>
        </>
      }
    >
      {formErr && (
        <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert" data-testid="form-error">
          {formErr}
        </div>
      )}
      <FormFields fields={fields} values={values} setValues={setValues} errors={errors} mode={mode} />
    </Modal>
  );
}

// ---------------------------------------------------------------- Attachments
export function Attachments({ entityType, entityId, canUpload }: { entityType: string; entityId: string; canUpload: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const key = ['files', entityType, entityId];
  const { data, isLoading, error, refetch } = useQuery({ queryKey: key, queryFn: () => api<{ data: Row[] }>('/files', { query: { entity_type: entityType, entity_id: entityId } }) });
  const upload = async (f: File) => {
    const fd = new FormData();
    fd.append('entity_type', entityType);
    fd.append('entity_id', entityId);
    fd.append('file', f);
    setBusy(true);
    try {
      await api('/files', { method: 'POST', body: fd });
      toast('อัปโหลดไฟล์แล้ว');
      void qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast(e instanceof Error ? e.message : 'อัปโหลดไม่สำเร็จ', 'error');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  const open = async (id: string) => {
    try {
      const r = await api<{ data: { url: string } }>(`/files/${id}/url`);
      window.open(r.data.url, '_blank', 'noopener');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'เปิดไฟล์ไม่สำเร็จ', 'error');
    }
  };
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-sm font-semibold text-slate-700">ไฟล์แนบ</h4>
        {canUpload && (
          <>
            <input ref={fileRef} type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,.mp4,.mov" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} data-testid="file-input" />
            <Button size="sm" variant="secondary" loading={busy} onClick={() => fileRef.current?.click()}>
              + แนบไฟล์
            </Button>
          </>
        )}
      </div>
      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !data?.data.length ? (
        <p className="text-sm text-slate-500">ยังไม่มีไฟล์แนบ (รองรับ JPG, PNG, WEBP, PDF, MP4)</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {data.data.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
              <button className="truncate text-left text-rsc-700 hover:underline" onClick={() => open(f.id)}>
                📎 {f.original_name}
              </button>
              <span className="shrink-0 text-xs text-slate-500">
                {(f.size_bytes / 1024).toFixed(0)} KB • {fmtDateTime(f.created_at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function History({ entityType, entityId }: { entityType: string; entityId: string }) {
  const { data, isLoading, error } = useQuery({ queryKey: ['history', entityType, entityId], queryFn: () => api<{ data: { audit: Row[]; approvals: Row[] } }>(`/history/${entityType}/${entityId}`) });
  if (isLoading) return <Loading />;
  if (error) return <ErrorState error={error} />;
  const items = data?.data.audit ?? [];
  if (!items.length) return <p className="text-sm text-slate-500">ไม่มีประวัติ</p>;
  return (
    <ol className="space-y-2 text-sm">
      {items.map((a) => (
        <li key={a.id} className="rounded-lg border border-slate-100 bg-slate-50 p-2">
          <div className="flex flex-wrap justify-between gap-2">
            <span className="font-medium text-slate-700">{a.action}</span>
            <span className="text-xs text-slate-500">
              {fmtDateTime(a.occurred_at)} • {a.actor_email ?? '-'} • IP {a.ip ?? '-'}
            </span>
          </div>
          {a.reason && <p className="text-xs text-slate-600">เหตุผล: {a.reason}</p>}
          {a.new_values && (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-slate-500">รายละเอียดค่าเดิม/ค่าใหม่</summary>
              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-white p-2 text-[11px] text-slate-600">
                {JSON.stringify({ old: a.old_values, new: a.new_values }, null, 2)}
              </pre>
            </details>
          )}
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------- Action runner
export function useActionRunner(endpoint: string, onDone: () => void) {
  const [pending, setPending] = useState<{ action: ActionDef; row: Row } | null>(null);
  const [values, setValues] = useState<Row>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const toast = useToast();
  const start = (action: ActionDef, row: Row) => {
    setValues(initialValues(action.fields ?? [], null));
    setErrors({});
    setPending({ action, row });
  };
  const dialog = pending ? (
    <ConfirmDialog
      open
      title={pending.action.label}
      message={pending.action.confirm ?? `ยืนยันการ${pending.action.label}?`}
      tone={pending.action.tone ?? 'primary'}
      confirmText={pending.action.label}
      requireReason={pending.action.reason === undefined ? undefined : pending.action.reason === true}
      onClose={() => setPending(null)}
      onConfirm={async (reason) => {
        const f = pending.action.fields ?? [];
        const errs = validateRequired(f, values, 'create');
        setErrors(errs);
        if (Object.keys(errs).length) throw new Error('กรุณากรอกข้อมูลให้ครบ');
        const base = { ...cleanPayload(f, values, 'create'), ...(reason ? { reason } : {}) };
        const body = pending.action.body ? pending.action.body(pending.row, { ...base, reason }) : base;
        const url = pending.action.endpoint ? pending.action.endpoint(pending.row) : `${endpoint}/${pending.row.id}/${pending.action.key}`;
        const res = await api(url, { method: 'POST', body });
        toast(`${pending.action.label}สำเร็จ`);
        pending.action.onDone?.(pending.row, res);
        onDone();
      }}
    >
      {pending.action.fields?.length ? (
        <div className="mb-3">
          <FormFields fields={pending.action.fields} values={values} setValues={setValues} errors={errors} mode="create" />
        </div>
      ) : null}
    </ConfirmDialog>
  ) : null;
  return { start, dialog };
}

// ---------------------------------------------------------------- Page
export function ResourcePage({ config }: { config: ResourceConfig }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ key: string; order: 'asc' | 'desc' } | null>(null);
  const [filters, setFilters] = useState<Row>({});
  const [range, setRange] = useState<{ from?: string; to?: string }>({});
  const [formRow, setFormRow] = useState<Row | null | undefined>(undefined);
  const [detail, setDetail] = useState<Row | null>(null);
  const [delRow, setDelRow] = useState<Row | null>(null);
  const entityType = config.entityType ?? config.endpoint.replace(/^\//, '');

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => setPage(1), [debounced, filters, range]);

  const query = useMemo(
    () => ({ ...config.defaultQuery, q: debounced || undefined, page, pageSize: 25, sort: sort?.key, order: sort?.order, ...filters, ...range }),
    [config.defaultQuery, debounced, page, sort, filters, range],
  );
  const listKey = ['list', config.endpoint, query];
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: listKey,
    queryFn: () => api<ListResponse>(config.endpoint, { query }),
    enabled: can(...asArr(config.perms.read)),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['list', config.endpoint] });
  };
  const runner = useActionRunner(config.endpoint, () => {
    refresh();
    setDetail(null);
  });

  if (!can(...asArr(config.perms.read))) return <Forbidden />;
  const canWrite = !!config.perms.write && can(...asArr(config.perms.write));
  const canDelete = !!config.perms.delete && can(config.perms.delete);
  const visibleActions = (r: Row) => (config.actions ?? []).filter((a) => can(...asArr(a.perm)) && (!a.when || a.when(r)));
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  const exportCsv = async () => {
    try {
      await downloadFile(`${config.endpoint}/export`, { ...query, page: undefined, pageSize: undefined }, `${entityType}.csv`);
      toast('ส่งออกไฟล์แล้ว');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'ส่งออกไม่สำเร็จ', 'error');
    }
  };

  const toggleSort = (c: ColumnDef) => {
    const key = c.sort ?? c.key;
    setSort((s) => (s?.key === key ? { key, order: s.order === 'asc' ? 'desc' : 'asc' } : { key, order: 'asc' }));
  };

  return (
    <div>
      <PageHeader
        title={config.title}
        subtitle={config.subtitle}
        actions={
          <>
            {config.headerExtra}
            {config.perms.export && can(config.perms.export) && (
              <Button variant="secondary" onClick={exportCsv} data-testid="export-btn">
                ⬇ ส่งออก CSV
              </Button>
            )}
            {canWrite && config.form && !config.noCreate && (
              <Button onClick={() => setFormRow(null)} data-testid="create-btn">
                + {config.createLabel ?? 'เพิ่มข้อมูล'}
              </Button>
            )}
          </>
        }
      />
      <Card>
        <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center">
          <input className={cx(inputCls(), 'lg:w-64')} placeholder={config.searchPlaceholder ?? 'ค้นหา...'} value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหา" data-testid="search-input" />
          {config.filters?.map((f) => (
            <div key={f.key} className="lg:w-48">
              {f.remote ? (
                <RemoteSelect value={filters[f.key]} onChange={(v) => setFilters({ ...filters, [f.key]: v ?? undefined })} remote={f.remote} placeholder={`${f.label}: ทั้งหมด`} />
              ) : (
                <select className={inputCls()} value={filters[f.key] ?? ''} onChange={(e) => setFilters({ ...filters, [f.key]: e.target.value || undefined })} aria-label={f.label}>
                  <option value="">{f.label}: ทั้งหมด</option>
                  {f.options?.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          ))}
          {config.dateFilter && (
            <div className="flex items-center gap-2">
              <input type="date" className={inputCls()} value={range.from ?? ''} onChange={(e) => setRange({ ...range, from: e.target.value || undefined })} aria-label="ตั้งแต่วันที่" />
              <span className="text-slate-400">–</span>
              <input type="date" className={inputCls()} value={range.to ?? ''} onChange={(e) => setRange({ ...range, to: e.target.value || undefined })} aria-label="ถึงวันที่" />
            </div>
          )}
          {isFetching && !isLoading && <span className="text-xs text-slate-400">กำลังอัปเดต...</span>}
        </div>

        {isLoading ? (
          <Loading />
        ) : error ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : !data?.data.length ? (
          <EmptyState
            title="ไม่พบข้อมูล"
            hint={debounced || Object.values(filters).some(Boolean) ? 'ลองเปลี่ยนคำค้นหาหรือตัวกรอง' : 'เริ่มต้นโดยกดปุ่มเพิ่มข้อมูล'}
            action={
              canWrite && config.form && !config.noCreate ? (
                <Button size="sm" onClick={() => setFormRow(null)}>
                  + {config.createLabel ?? 'เพิ่มข้อมูล'}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-200 text-sm" data-testid="data-table">
                <thead className="bg-slate-50">
                  <tr>
                    {config.columns.map((c) => (
                      <th key={c.key} className={cx('whitespace-nowrap px-3 py-2 text-left text-xs font-semibold text-slate-600', c.className)}>
                        <button className="inline-flex items-center gap-1 hover:text-slate-900" onClick={() => toggleSort(c)}>
                          {c.label}
                          {sort?.key === (c.sort ?? c.key) && <span>{sort.order === 'asc' ? '▲' : '▼'}</span>}
                        </button>
                      </th>
                    ))}
                    <th className="px-3 py-2 text-right text-xs font-semibold text-slate-600">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.data.map((r) => (
                    <tr key={r.id} className="hover:bg-rsc-50/40">
                      {config.columns.map((c) => (
                        <td key={c.key} className={cx('px-3 py-2 align-top', c.className)}>
                          {c.render ? c.render(r) : defaultCell(c.key, r[c.key])}
                        </td>
                      ))}
                      <td className="whitespace-nowrap px-3 py-2 text-right">
                        <RowButtons r={r} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* Mobile cards */}
            <ul className="space-y-2 md:hidden" data-testid="mobile-list">
              {data.data.map((r) => (
                <li key={r.id} className="rounded-lg border border-slate-200 p-3">
                  <button className="w-full text-left" onClick={() => setDetail(r)}>
                    {config.columns
                      .filter((c, i) => c.mobile ?? i < 4)
                      .map((c) => (
                        <div key={c.key} className="flex justify-between gap-3 py-0.5 text-sm">
                          <span className="text-slate-500">{c.label}</span>
                          <span className="text-right font-medium text-slate-800">{c.render ? c.render(r) : defaultCell(c.key, r[c.key])}</span>
                        </div>
                      ))}
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
              <span>
                ทั้งหมด {data.total.toLocaleString()} รายการ • หน้า {page}/{totalPages}
              </span>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  ก่อนหน้า
                </Button>
                <Button size="sm" variant="secondary" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>
                  ถัดไป
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {config.form && formRow !== undefined && (
        <ResourceForm
          open
          onClose={() => setFormRow(undefined)}
          fields={config.form}
          row={formRow}
          endpoint={config.endpoint}
          title={formRow ? `แก้ไข${config.title}` : `${config.createLabel ?? 'เพิ่ม' + config.title}`}
          onSaved={(saved) => {
            refresh();
            if (detail) setDetail(saved);
          }}
        />
      )}

      {detail && (
        <Modal open title={`รายละเอียด`} onClose={() => setDetail(null)} wide>
          <DetailView config={config} row={detail} />
          <div className="mt-4 flex flex-wrap gap-2 border-t pt-3">
            <RowButtons r={detail} inDetail />
          </div>
          {config.attachments && (
            <div className="mt-4 border-t pt-3">
              <Attachments entityType={entityType} entityId={detail.id} canUpload={can('files:upload') && canWrite} />
            </div>
          )}
          {can('audit:read') && (
            <details className="mt-4 border-t pt-3">
              <summary className="cursor-pointer text-sm font-semibold text-slate-700">ประวัติการแก้ไข (Audit Log)</summary>
              <div className="mt-2">
                <History entityType={entityType} entityId={detail.id} />
              </div>
            </details>
          )}
        </Modal>
      )}

      <ConfirmDialog
        open={!!delRow}
        title="ยืนยันการลบ"
        message="การลบจะถูกบันทึกใน Audit Log และอาจไม่สามารถกู้คืนได้"
        tone="danger"
        confirmText="ลบ"
        requireReason
        onClose={() => setDelRow(null)}
        onConfirm={async (reason) => {
          await api(`${config.endpoint}/${delRow!.id}`, { method: 'DELETE', body: { reason } });
          toast('ลบข้อมูลแล้ว');
          refresh();
          setDetail(null);
        }}
      />
      {runner.dialog}
    </div>
  );

  function RowButtons({ r, inDetail }: { r: Row; inDetail?: boolean }) {
    return (
      <div className={cx('flex flex-wrap gap-1', !inDetail && 'justify-end')}>
        {!inDetail && (
          <Button size="sm" variant="ghost" onClick={() => setDetail(r)} data-testid="view-btn">
            ดู
          </Button>
        )}
        {canWrite && config.form && (!config.canEdit || config.canEdit(r)) && (
          <Button size="sm" variant="secondary" onClick={() => setFormRow(r)} data-testid="edit-btn">
            แก้ไข
          </Button>
        )}
        {(inDetail ? visibleActions(r) : visibleActions(r).slice(0, 2)).map((a) => (
          <Button key={a.key} size="sm" variant={a.tone ?? 'secondary'} onClick={() => runner.start(a, r)} data-testid={`action-${a.key}`}>
            {a.label}
          </Button>
        ))}
        {canDelete && (!config.canDelete || config.canDelete(r)) && (inDetail || visibleActions(r).length < 2) && (
          <Button size="sm" variant="ghost" className="text-red-600" onClick={() => setDelRow(r)} data-testid="delete-btn">
            ลบ
          </Button>
        )}
      </div>
    );
  }
}

function defaultCell(key: string, v: unknown): ReactNode {
  if (v === null || v === undefined || v === '') return <span className="text-slate-400">-</span>;
  if (key === 'status' || key === 'severity' || key === 'stage' || key === 'ar_status') return <StatusBadge value={v} />;
  if (typeof v === 'boolean') return v ? '✔' : '—';
  if (/(_at)$/.test(key)) return fmtDateTime(v);
  if (/(date|_until|expiry|period_start|period_end)$/.test(key)) return fmtDate(v);
  if (/(amount|total|subtotal|value|price|cost|pay|income|deduction|budget|outstanding|salary|wage|allowance|profit)$/.test(key)) return fmtMoney(v);
  return String(v);
}

function DetailView({ config, row }: { config: ResourceConfig; row: Row }) {
  if (config.detail) return <>{config.detail(row)}</>;
  const keys = new Map<string, string>();
  config.columns.forEach((c) => keys.set(c.key, c.label));
  config.form?.forEach((f) => {
    if (!keys.has(f.name) && f.type !== 'remote' && f.type !== 'password') keys.set(f.name, f.label);
  });
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
      {[...keys.entries()].map(([k, l]) => {
        const col = config.columns.find((c) => c.key === k);
        return (
          <div key={k} className="flex justify-between gap-3 border-b border-slate-100 py-1 text-sm sm:block">
            <dt className="text-slate-500">{l}</dt>
            <dd className="text-right font-medium text-slate-800 sm:text-left">{col?.render ? col.render(row) : defaultCell(k, row[k])}</dd>
          </div>
        );
      })}
    </dl>
  );
}
