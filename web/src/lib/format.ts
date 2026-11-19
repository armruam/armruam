const tz = 'Asia/Bangkok';

export function fmtMoney(v: unknown, digits = 2): string {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return '-';
  return n.toLocaleString('th-TH', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtNum(v: unknown, digits = 0): string {
  if (v === null || v === undefined || v === '') return '-';
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString('th-TH', { maximumFractionDigits: digits }) : '-';
}

export function fmtDate(v: unknown): string {
  if (!v) return '-';
  const s = String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00+07:00`) : new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString('th-TH', { timeZone: tz, year: 'numeric', month: 'short', day: 'numeric' });
}

export function fmtDateTime(v: unknown): string {
  if (!v) return '-';
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString('th-TH', { timeZone: tz, year: '2-digit', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function fmtTime(v: unknown): string {
  if (!v) return '-';
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleTimeString('th-TH', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
}

export function todayISO(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function addDaysISO(d: string, n: number) {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

/** datetime-local input value (Bangkok) <-> ISO with offset */
export function toLocalInput(v: unknown): string {
  if (!v) return '';
  const d = new Date(String(v));
  const b = new Date(d.getTime() + 7 * 3600_000);
  return b.toISOString().slice(0, 16);
}
export function fromLocalInput(v: string): string | null {
  return v ? `${v}:00+07:00` : null;
}

export function fmtPct(v: unknown) {
  if (v === null || v === undefined) return '-';
  return `${fmtNum(v, 1)}%`;
}
