import { beforeAll, describe, expect, it } from 'vitest';
import { addDays, as, getApp, login, q, today, type Session } from '../helpers.js';

let sites: Record<string, string>;
let shifts: Record<string, string>;
let hr: Session;
let ops: Session;
beforeAll(async () => {
  sites = Object.fromEntries((await q(`SELECT code, id FROM sites`)).map((r) => [r.code, r.id]));
  shifts = Object.fromEntries((await q(`SELECT code, id FROM shifts`)).map((r) => [r.code, r.id]));
  hr = await as('hr');
  ops = await as('ops');
});

const newEmployee = (code: string, extra: Record<string, unknown> = {}) => ({
  employee_code: code,
  first_name: 'ทดสอบ',
  last_name: 'ระบบ',
  employment_type: 'daily',
  daily_wage: 400,
  home_site_id: sites.S03,
  ...extra,
});

describe('employee CRUD + PII protection', () => {
  let id: string;
  it('creates with validated Thai ID, stores it encrypted only', async () => {
    const bad = await hr.call('POST', '/api/employees', newEmployee('T-BAD', { national_id: '1101700203451' }));
    expect(bad.status).toBe(400);
    expect(bad.body.error.fields.national_id).toBeTruthy();
    const r = await hr.call('POST', '/api/employees', newEmployee('T-0001', { national_id: '1101700203450', bank_account_no: '123-4-56789-0' }));
    expect(r.status).toBe(201);
    id = r.body.data.id;
    expect(r.body.data.national_id_masked).toMatch(/3450$/);
    expect(r.body.data.national_id_enc).toBeUndefined();
    expect(JSON.stringify(r.body)).not.toContain('1101700203450');
    const [row] = await q(`SELECT national_id_enc, national_id_last4 FROM employees WHERE id = $1`, [id]);
    expect(row.national_id_enc).not.toContain('1101700203450');
  });
  it('rejects duplicate employee code and duplicate national id', async () => {
    expect((await hr.call('POST', '/api/employees', newEmployee('T-0001'))).status).toBe(409);
    const dup = await hr.call('POST', '/api/employees', newEmployee('T-0002', { national_id: '1101700203450' }));
    expect(dup.status).toBe(409);
  });
  it('validates required fields with Thai messages', async () => {
    const r = await hr.call('POST', '/api/employees', { employee_code: 'T-0003' });
    expect(r.status).toBe(400);
    expect(r.body.error.fields.first_name).toBe('จำเป็นต้องระบุ');
    const wage = await hr.call('POST', '/api/employees', newEmployee('T-0004', { daily_wage: 0 }));
    expect(wage.body.error.fields.daily_wage).toContain('ค่าแรง');
  });
  it('updates with audit trail; status change requires reason', async () => {
    const noReason = await hr.call('PATCH', `/api/employees/${id}`, { status: 'suspended' });
    expect(noReason.status).toBe(400);
    const ok = await hr.call('PATCH', `/api/employees/${id}`, { status: 'suspended', status_reason: 'ทดสอบพักงาน', _reason: 'ทดสอบ' });
    expect(ok.status).toBe(200);
    const audit = await q(`SELECT old_values, new_values, reason FROM audit_logs WHERE entity_type = 'employees' AND entity_id = $1 AND action = 'update'`, [id]);
    expect(audit[0].old_values.status).toBe('active');
    expect(audit[0].new_values.status).toBe('suspended');
  });
  it('full PII only via permission-gated, audited endpoint', async () => {
    const sup = await as('supervisor');
    expect((await sup.call('GET', `/api/employees/${id}/sensitive`)).status).toBe(403);
    const r = await hr.call('GET', `/api/employees/${id}/sensitive`);
    expect(r.body.data.national_id).toBe('1101700203450');
    const [a] = await q(`SELECT action FROM audit_logs WHERE entity_id = $1 AND action = 'view_sensitive'`, [id]);
    expect(a).toBeTruthy();
  });
  it('resigning an employee disables the linked login and revokes sessions', async () => {
    const r = await hr.call('POST', '/api/employees', newEmployee('T-RES1'));
    const empId = r.body.data.id;
    const admin = await as('admin');
    const u = await admin.call('POST', '/api/admin/users', { email: 'resign@demo.rsc.local', full_name: 'Resign Test', role_codes: ['security_guard'], employee_id: empId, password: 'Resign12345' });
    expect(u.status).toBe(201);
    await q(`UPDATE users SET must_change_password = false WHERE email = 'resign@demo.rsc.local'`);
    const { app } = await getApp();
    const s = await login(app, 'resign@demo.rsc.local', 'Resign12345');
    expect((await s.call('GET', '/api/auth/me')).status).toBe(200);
    expect((await hr.call('PATCH', `/api/employees/${empId}`, { status: 'resigned', status_reason: 'ลาออก' })).status).toBe(200);
    expect((await s.call('GET', '/api/auth/me')).status).toBe(401);
    const [usr] = await q(`SELECT is_active FROM users WHERE email = 'resign@demo.rsc.local'`);
    expect(usr.is_active).toBe(false);
  });

  it('soft delete requires reason', async () => {
    expect((await hr.call('DELETE', `/api/employees/${id}`, {})).status).toBe(400);
    expect((await hr.call('DELETE', `/api/employees/${id}`, { reason: 'ทดสอบลบ' })).status).toBe(204);
    expect((await hr.call('GET', `/api/employees/${id}`)).status).toBe(404);
    const [row] = await q(`SELECT deleted_at FROM employees WHERE id = $1`, [id]);
    expect(row.deleted_at).not.toBeNull();
  });
});

describe('schedule conflicts and hour limits', () => {
  let emp: string;
  const day = addDays(today(), 40);
  beforeAll(async () => {
    const r = await hr.call('POST', '/api/employees', newEmployee('T-SCH1'));
    emp = r.body.data.id;
  });
  it('prevents overlapping shifts (DB exclusion constraint)', async () => {
    const a = await ops.call('POST', '/api/schedules', { site_id: sites.S03, shift_id: shifts.D12, employee_id: emp, work_date: day });
    expect(a.status).toBe(201);
    const b = await ops.call('POST', '/api/schedules', { site_id: sites.S04, shift_id: shifts.D8, employee_id: emp, work_date: day, override_hours_limit: true, override_reason: 'test' });
    expect(b.status).toBe(409);
    expect(b.body.error.message).toContain('ซ้อน');
    // Adjacent night shift (19:00 -> 07:00) does not overlap day shift (07:00 -> 19:00) but exceeds daily hours
    const c = await ops.call('POST', '/api/schedules', { site_id: sites.S03, shift_id: shifts.N12, employee_id: emp, work_date: day });
    expect(c.status).toBe(422);
    expect(c.body.error.details.code).toBe('DAILY_HOURS_EXCEEDED');
    const d = await ops.call('POST', '/api/schedules', { site_id: sites.S03, shift_id: shifts.N12, employee_id: emp, work_date: day, override_hours_limit: true, override_reason: 'ขาดกำลังพลฉุกเฉิน' });
    expect(d.status).toBe(201);
    expect(d.body.data.notes).toContain('OVERRIDE');
  });
  it('database rejects overlap even when bypassing the API', async () => {
    const [s] = await q(`SELECT * FROM schedules WHERE employee_id = $1 AND work_date = $2 LIMIT 1`, [emp, day]);
    await expect(
      q(`INSERT INTO schedules (site_id, shift_id, employee_id, work_date, start_at, end_at) VALUES ($1,$2,$3,$4,$5,$6)`, [s.site_id, s.shift_id, emp, day, s.start_at, s.end_at]),
    ).rejects.toThrow(/schedules_no_overlap/);
  });
  it('cancelling frees the slot', async () => {
    const [s] = await q(`SELECT id FROM schedules WHERE employee_id = $1 AND work_date = $2 AND shift_id = $3`, [emp, day, shifts.D12]);
    expect((await ops.call('POST', `/api/schedules/${s.id}/cancel`, {})).status).toBe(422); // reason required
    expect((await ops.call('POST', `/api/schedules/${s.id}/cancel`, { reason: 'ลูกค้าลดกำลังพล' })).status).toBe(200);
    // D8 (08-16) overlapped the cancelled D12 (07-19); now accepted (override only for the daily-hours rule with the existing N12)
    const again = await ops.call('POST', '/api/schedules', { site_id: sites.S03, shift_id: shifts.D8, employee_id: emp, work_date: day, override_hours_limit: true, override_reason: 'ทดสอบ' });
    expect(again.status).toBe(201);
  });
  it('weekly hour limit uses the effective-dated rate', async () => {
    // Future rate: max 60 h/week from 2030-01-07 (a Monday) — proves config with effective date drives the rule
    await q(`INSERT INTO settings_rates (key, value, effective_from, description) VALUES ('max_hours_per_week', 60, '2030-01-07', 'test')`);
    const r = await hr.call('POST', '/api/employees', newEmployee('T-SCH2'));
    const e2 = r.body.data.id;
    for (let i = 0; i < 5; i++) {
      const res = await ops.call('POST', '/api/schedules', { site_id: sites.S03, shift_id: shifts.D12, employee_id: e2, work_date: addDays('2030-01-07', i) });
      expect(res.status).toBe(201);
    }
    const sixth = await ops.call('POST', '/api/schedules', { site_id: sites.S03, shift_id: shifts.D12, employee_id: e2, work_date: '2030-01-12' });
    expect(sixth.status).toBe(422);
    expect(sixth.body.error.details.code).toBe('WEEKLY_HOURS_EXCEEDED');
    const nextWeek = await ops.call('POST', '/api/schedules', { site_id: sites.S03, shift_id: shifts.D12, employee_id: e2, work_date: '2030-01-14' });
    expect(nextWeek.status).toBe(201);
  });
  it('bulk generate reports conflicts instead of failing', async () => {
    const res = await ops.call('POST', '/api/schedules/generate', { site_id: sites.S03, from: day, to: addDays(day, 2), assignments: [{ employee_id: emp, shift_id: shifts.D8 }] });
    expect(res.status).toBe(200);
    expect(res.body.data.conflicts.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data.created).toBe(2);
  });
  it('coverage report shows shortages', async () => {
    const r = await ops.call('GET', `/api/schedules/coverage?site_id=${sites.S01}&from=${addDays(today(), 60)}&to=${addDays(today(), 61)}`);
    expect(r.status).toBe(200);
    expect(r.body.data.summary.short).toBeGreaterThan(0);
  });
});

describe('attendance', () => {
  let guard: Session;
  let scheduleId: string;
  beforeAll(async () => {
    guard = await as('guard');
    const empId = guard.me.user.employee_id;
    // a schedule that started 20 minutes ago at S01
    const start = new Date(Date.now() - 20 * 60_000);
    const end = new Date(start.getTime() + 8 * 3600_000);
    await q(`UPDATE schedules SET status = 'cancelled' WHERE employee_id = $1 AND tstzrange(start_at,end_at) && tstzrange($2,$3) AND status NOT IN ('cancelled','swapped')`, [empId, start, end]);
    const [s] = await q(
      `INSERT INTO schedules (site_id, shift_id, employee_id, work_date, start_at, end_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [sites.S01, shifts.D8, empId, today(), start, end],
    );
    scheduleId = s.id;
  });
  it('check-in with GPS inside geofence, late minutes computed, idempotent', async () => {
    const [site] = await q(`SELECT latitude, longitude FROM sites WHERE id = $1`, [sites.S01]);
    const ref = crypto.randomUUID();
    const body = { schedule_id: scheduleId, latitude: Number(site.latitude) + 0.0005, longitude: Number(site.longitude), client_ref: ref };
    const r = await guard.call('POST', '/api/attendance/check-in', body);
    expect(r.status).toBe(201);
    expect(r.body.data.within_geofence_in).toBe(true);
    expect(r.body.data.late_minutes).toBeGreaterThanOrEqual(19);
    const dup = await guard.call('POST', '/api/attendance/check-in', body);
    expect(dup.status).toBe(200);
    expect(dup.body.duplicate).toBe(true);
    const again = await guard.call('POST', '/api/attendance/check-in', { ...body, client_ref: crypto.randomUUID() });
    expect(again.status).toBe(422);
  });
  it('check-out computes worked minutes and completes schedule', async () => {
    const [a] = await q(`SELECT id FROM attendance WHERE schedule_id = $1`, [scheduleId]);
    const r = await guard.call('POST', '/api/attendance/check-out', { attendance_id: a.id, latitude: 1, longitude: 1 });
    expect(r.status).toBe(200);
    expect(r.body.data.within_geofence_out).toBe(false);
    expect(r.body.data.early_leave_minutes).toBeGreaterThan(400);
    const [s] = await q(`SELECT status FROM schedules WHERE id = $1`, [scheduleId]);
    expect(s.status).toBe('completed');
  });
  it('offline records older than 72h are refused', async () => {
    const r = await guard.call('POST', '/api/attendance/check-in', { site_id: sites.S01, captured_at: new Date(Date.now() - 80 * 3600_000).toISOString(), client_ref: crypto.randomUUID() });
    expect(r.status).toBe(422);
  });
  it('guard cannot check in on behalf of others', async () => {
    const [other] = await q(`SELECT id FROM employees WHERE id <> $1 LIMIT 1`, [guard.me.user.employee_id]);
    const r = await guard.call('POST', '/api/attendance/check-in', { site_id: sites.S01, employee_id: other.id });
    expect(r.status).toBe(403);
  });
  it('manual correction requires approval by someone else; closed period is locked', async () => {
    const corr = await guard.call('POST', '/api/attendance-corrections', {
      site_id: sites.S01,
      work_date: addDays(today(), -1),
      requested_check_in: `${addDays(today(), -1)}T07:00:00+07:00`,
      requested_check_out: `${addDays(today(), -1)}T19:00:00+07:00`,
      reason: 'ลืมลงเวลา',
    });
    expect(corr.status).toBe(201);
    expect((await guard.call('POST', `/api/attendance-corrections/${corr.body.data.id}/approve`)).status).toBe(403);
    const area = await as('area');
    const ap = await area.call('POST', `/api/attendance-corrections/${corr.body.data.id}/approve`, { reason: 'ตรวจสอบแล้ว' });
    expect(ap.status).toBe(200);
    const [att] = await q(`SELECT source, status FROM attendance WHERE id = (SELECT attendance_id FROM attendance_corrections WHERE id = $1)`, [corr.body.data.id]);
    expect(att.status).toBe('corrected');
    // closed previous-month period from seed blocks direct modification
    await expect(q(`UPDATE attendance SET late_minutes = 0 WHERE work_date = (SELECT period_start FROM attendance_periods WHERE status = 'closed' LIMIT 1)`)).rejects.toThrow(/ปิดงวด/);
  });
});
