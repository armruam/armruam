import { beforeAll, describe, expect, it } from 'vitest';
import { addDays, as, q, type Session } from '../helpers.js';

let sites: Record<string, string>;
let shifts: Record<string, string>;
let hr: Session, ops: Session, payroll: Session;

beforeAll(async () => {
  sites = Object.fromEntries((await q(`SELECT code, id FROM sites`)).map((r) => [r.code, r.id]));
  shifts = Object.fromEntries((await q(`SELECT code, id FROM shifts`)).map((r) => [r.code, r.id]));
  [hr, ops, payroll] = await Promise.all([as('hr'), as('ops'), as('payroll')]);
});

const emp = (code: string, extra: Record<string, unknown> = {}) => ({
  employee_code: code,
  first_name: 'กฎหมาย',
  last_name: 'ทดสอบ',
  employment_type: 'daily',
  daily_wage: 450,
  home_site_id: sites.S04,
  ...extra,
});
const schedule = (employee_id: string, work_date: string, extra: Record<string, unknown> = {}) =>
  ops.call('POST', '/api/schedules', { site_id: sites.S04, shift_id: shifts.D8, employee_id, work_date, ...extra });

describe('C3 minimum wage', () => {
  it('rejects daily wage / monthly salary below the statutory minimum (effective-dated)', async () => {
    const d = await hr.call('POST', '/api/employees', emp('C-MW1', { daily_wage: 350 }));
    expect(d.status).toBe(422);
    expect(d.body.error.details.field).toBe('daily_wage');
    const m = await hr.call('POST', '/api/employees', emp('C-MW2', { employment_type: 'monthly', monthly_salary: 11000 }));
    expect(m.status).toBe(422);
    const ok = await hr.call('POST', '/api/employees', emp('C-MW3', { daily_wage: 400 }));
    expect(ok.status).toBe(201);
    expect((await hr.call('PATCH', `/api/employees/${ok.body.data.id}`, { daily_wage: 399 })).status).toBe(422);
  });

  it('payroll review is blocked when any wage is below minimum (legacy data)', async () => {
    const [e] = await q(
      `INSERT INTO employees (employee_code, first_name, last_name, employment_type, daily_wage, home_site_id, status)
       VALUES ('C-LEGACY', 'ค่าแรง', 'ต่ำ', 'daily', 300, $1, 'active') RETURNING id`,
      [sites.S04],
    );
    await q(
      `INSERT INTO attendance (employee_id, site_id, work_date, check_in_at, check_out_at, worked_minutes, late_minutes, status)
       VALUES ($1,$2,'2031-06-02','2031-06-02T08:00:00+07:00','2031-06-02T16:00:00+07:00',480,0,'closed')`,
      [e.id, sites.S04],
    );
    const run = await payroll.call('POST', '/api/payroll-runs', { site_id: sites.S04, period_start: '2031-06-01', period_end: '2031-06-30', pay_date: '2031-07-01' });
    expect((await payroll.call('POST', `/api/payroll-runs/${run.body.data.id}/calculate`)).status).toBe(200);
    const review = await payroll.call('POST', `/api/payroll-runs/${run.body.data.id}/review`);
    expect(review.status).toBe(422);
    expect(review.body.error.message).toContain('ค่าจ้างขั้นต่ำ');
    await payroll.call('POST', `/api/payroll-runs/${run.body.data.id}/cancel`, { reason: 'ทดสอบค่าแรงขั้นต่ำ' });
  });
});

describe('partial updates never reset omitted fields (zod 4 default regression)', () => {
  it('PATCH employee phone keeps wages, allowances, status, SSO flag', async () => {
    const r = await hr.call('POST', '/api/employees', emp('C-PATCH1', { daily_wage: 520, travel_allowance: 700, diligence_allowance: 500, sso_enrolled: false, status: 'suspended', status_reason: 'สอบสวน' }));
    expect(r.status).toBe(201);
    const p = await hr.call('PATCH', `/api/employees/${r.body.data.id}`, { phone: '0812345678' });
    expect(p.status).toBe(200);
    const [row] = await q(`SELECT daily_wage, travel_allowance, diligence_allowance, sso_enrolled, status, employment_type, phone FROM employees WHERE id = $1`, [r.body.data.id]);
    expect(row).toEqual({ daily_wage: '520.00', travel_allowance: '700.00', diligence_allowance: '500.00', sso_enrolled: false, status: 'suspended', employment_type: 'daily', phone: '0812345678' });
  });
  it('PATCH client phone keeps credit term and status', async () => {
    const admin = await as('admin');
    const c = await admin.call('POST', '/api/clients', { code: 'CPATCH', name: 'Patch Co', credit_term_days: 60, status: 'inactive' });
    await admin.call('PATCH', `/api/clients/${c.body.data.id}`, { phone: '021234567' });
    const [row] = await q(`SELECT credit_term_days, status FROM clients WHERE id = $1`, [c.body.data.id]);
    expect(row).toEqual({ credit_term_days: 60, status: 'inactive' });
  });
});

describe('C1 guard licence', () => {
  it('cannot schedule after licence expiry (not overridable)', async () => {
    const r = await hr.call('POST', '/api/employees', emp('C-LIC1', { license_no: 'ล.999', license_expiry: '2032-01-31' }));
    const id = r.body.data.id;
    expect((await schedule(id, '2032-01-31')).status).toBe(201);
    const after = await schedule(id, '2032-02-01');
    expect(after.status).toBe(422);
    expect(after.body.error.details.code).toBe('LICENSE_EXPIRED');
    const forced = await schedule(id, '2032-02-02', { override_hours_limit: true, override_reason: 'พยายาม override' });
    expect(forced.status).toBe(422);
  });

  it('mode 2 (from its effective date) also requires licence data', async () => {
    await q(`INSERT INTO settings_rates (key, value, effective_from, description) VALUES ('license_check_mode', 2, '2035-01-01', 'test')`);
    const r = await hr.call('POST', '/api/employees', emp('C-LIC2'));
    const missing = await schedule(r.body.data.id, '2035-01-03');
    expect(missing.status).toBe(422);
    expect(missing.body.error.details.code).toBe('LICENSE_MISSING');
    expect((await schedule(r.body.data.id, '2034-12-31')).status).toBe(201); // mode 1 still applies before 2035
  });
});

describe('C2 weekly rest day', () => {
  it('blocks the 7th consecutive working day unless overridden with a reason', async () => {
    const r = await hr.call('POST', '/api/employees', emp('C-REST1'));
    const id = r.body.data.id;
    const start = '2032-03-01';
    for (let i = 0; i < 6; i++) expect((await schedule(id, addDays(start, i))).status).toBe(201);
    const seventh = await schedule(id, addDays(start, 6));
    expect(seventh.status).toBe(422);
    expect(seventh.body.error.details.code).toBe('CONSECUTIVE_DAYS_EXCEEDED');
    const ok = await schedule(id, addDays(start, 6), { override_hours_limit: true, override_reason: 'ขาดกำลังพล จ่ายค่าทำงานวันหยุด' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.notes).toContain('OVERRIDE');
  });

  it('detects a gap being filled to create a 7-day run', async () => {
    const r = await hr.call('POST', '/api/employees', emp('C-REST2'));
    const id = r.body.data.id;
    for (const d of ['2032-04-01', '2032-04-02', '2032-04-03', '2032-04-05', '2032-04-06', '2032-04-07']) expect((await schedule(id, d)).status).toBe(201);
    const fill = await schedule(id, '2032-04-04');
    expect(fill.status).toBe(422);
    expect(fill.body.error.details.code).toBe('CONSECUTIVE_DAYS_EXCEEDED');
  });
});

describe('statutory rate schedule and floors (LEGAL L2, L6)', () => {
  const rateOn = async (key: string, d: string) =>
    Number((await q(`SELECT value FROM settings_rates WHERE key = $1 AND effective_from <= $2::date ORDER BY effective_from DESC LIMIT 1`, [key, d]))[0].value);

  it('SSO wage cap follows the 2568 ministerial regulation: 17,500 (2569–71) → 20,000 (2572–74) → 23,000 (2575→)', async () => {
    expect(await rateOn('sso_wage_cap', '2025-12-31')).toBe(15000);
    expect(await rateOn('sso_wage_cap', '2026-01-01')).toBe(17500);
    expect(await rateOn('sso_wage_cap', '2028-12-31')).toBe(17500);
    expect(await rateOn('sso_wage_cap', '2029-01-01')).toBe(20000);
    expect(await rateOn('sso_wage_cap', '2031-12-31')).toBe(20000);
    expect(await rateOn('sso_wage_cap', '2032-01-01')).toBe(23000);
  });

  it('OT multiplier cannot be set below the guard-work statutory floor of 1.25x', async () => {
    const admin = await as('admin');
    const body = (value: number) => ({ key: 'ot_multiplier', value, effective_from: '2099-01-01', reason: 'ทดสอบเพดานขั้นต่ำตามกฎหมาย' });
    try {
      const low = await admin.call('POST', '/api/settings/rates', body(1.2));
      expect(low.status).toBe(422);
      expect(low.body.error.message).toMatch(/1\.25/);
      expect((await admin.call('POST', '/api/settings/rates', body(1.25))).status).toBe(201);
    } finally {
      await q(`DELETE FROM settings_rates WHERE key = 'ot_multiplier' AND effective_from = '2099-01-01'`);
    }
  });
});
