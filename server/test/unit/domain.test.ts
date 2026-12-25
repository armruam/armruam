import { describe, expect, it } from 'vitest';
import { cctvAdapter, fireAdapter, genericAdapter, incidentCategoryFor, lprAdapter, panicAdapter } from '../../src/adapters/ai/index.js';
import { computeAttendanceMetrics } from '../../src/domain/attendance.js';
import { calculateCosting, priceFromCost } from '../../src/domain/costing.js';
import { annualTax, calculatePay, periodFraction, ssoContribution, type PayrollRates } from '../../src/domain/payroll-calc.js';
import { FieldCipher, hashPassword, isValidThaiNationalId, passwordPolicyError, verifyPassword } from '../../src/lib/crypto.js';
import { distanceMeters, round2, toCsv } from '../../src/lib/util.js';
import { agingBucket, arStatus, computeInvoiceTotals } from '../../src/modules/billing.js';
import { scoreChecklist } from '../../src/modules/quality.js';
import { loadConfig, resolveDeployEnv } from '../../src/config.js';
import { DEMO_PASSWORD, seedGuard } from '../../src/seed/seed-demo.js';

const rates: PayrollRates = {
  standard_hours_per_day: 8,
  ot_multiplier: 1.5,
  sso_rate: 0.05,
  sso_wage_floor: 1650,
  sso_wage_cap: 17500,
  pit_personal_allowance: 60000,
  pit_expense_rate: 0.5,
  pit_expense_cap: 100000,
  sso_include_ot: 0,
  min_daily_wage: 400,
};
const base = {
  employmentType: 'daily' as const,
  dailyWage: 400,
  monthlySalary: 0,
  positionAllowance: 0,
  travelAllowance: 0,
  diligenceAllowance: 500,
  ssoEnrolled: true,
  attendance: [] as { workedMinutes: number; lateMinutes: number }[],
  absenceDays: 0,
  approvedOt: [] as { hours: number; multiplier: number }[],
  advances: 0,
  adjustmentsIncome: 0,
  adjustmentsDeduction: 0,
  periodFraction: 1,
};

describe('payroll calculation', () => {
  it('daily guard, 26 x 12h shifts: 8h regular + 4h auto OT @1.5, diligence when perfect, SSO, advances', () => {
    const r = calculatePay({ ...base, attendance: Array.from({ length: 26 }, () => ({ workedMinutes: 720, lateMinutes: 0 })), advances: 1000 }, rates);
    expect(r.days_worked).toBe(26);
    expect(r.regular_pay).toBe(10400); // 26*400
    expect(r.ot_hours).toBe(104); // 26*4
    expect(r.ot_pay).toBe(7800); // 104 * 50 * 1.5
    expect(r.diligence_allowance).toBe(500);
    expect(r.gross_income).toBe(18700);
    expect(r.sso_employee).toBe(520); // 5% of 10400
    expect(r.withholding_tax).toBe(0); // below taxable threshold
    expect(r.advance_deduction).toBe(1000);
    expect(r.net_pay).toBe(round2(18700 - 1000 - 520));
  });

  it('loses diligence allowance when late or absent', () => {
    const late = calculatePay({ ...base, attendance: [{ workedMinutes: 470, lateMinutes: 10 }] }, rates);
    expect(late.diligence_allowance).toBe(0);
    expect(late.late_minutes).toBe(10);
    const absent = calculatePay({ ...base, attendance: [{ workedMinutes: 480, lateMinutes: 0 }], absenceDays: 1 }, rates);
    expect(absent.diligence_allowance).toBe(0);
  });

  it('monthly employee: absence and late deductions; SSO capped at 875 (cap 17,500)', () => {
    const r = calculatePay(
      { ...base, employmentType: 'monthly', monthlySalary: 30000, diligenceAllowance: 0, attendance: [{ workedMinutes: 480, lateMinutes: 60 }], absenceDays: 2 },
      rates,
    );
    expect(r.regular_pay).toBe(30000);
    expect(r.absence_deduction).toBe(2000); // 2 * 30000/30
    expect(r.late_deduction).toBe(125); // 60 min * (125/60)
    expect(r.sso_employee).toBe(875);
  });

  it('approved OT uses its own multiplier', () => {
    const r = calculatePay({ ...base, diligenceAllowance: 0, attendance: [{ workedMinutes: 480, lateMinutes: 0 }], approvedOt: [{ hours: 2, multiplier: 3 }] }, rates);
    expect(r.ot_pay).toBe(300); // 2h * 50 * 3
  });

  it('adjustment-only run ignores wages but applies adjustments', () => {
    const r = calculatePay({ ...base, attendance: [{ workedMinutes: 720, lateMinutes: 0 }], adjustmentsIncome: 500, adjustmentsDeduction: 200, adjustmentOnly: true }, rates);
    expect(r.regular_pay).toBe(0);
    expect(r.sso_employee).toBe(0);
    expect(r.net_pay).toBe(300);
  });

  it('flags negative net pay', () => {
    const r = calculatePay({ ...base, attendance: [{ workedMinutes: 480, lateMinutes: 0 }], advances: 5000 }, rates);
    expect(r.net_pay).toBeLessThan(0);
    expect((r.calc_detail.warnings as string[]).join()).toContain('ติดลบ');
  });

  it('SSO base optionally includes OT (configurable interpretation)', () => {
    const att = Array.from({ length: 26 }, () => ({ workedMinutes: 720, lateMinutes: 0 }));
    const without = calculatePay({ ...base, attendance: att }, rates);
    const withOt = calculatePay({ ...base, attendance: att }, { ...rates, sso_include_ot: 1 });
    expect(without.sso_employee).toBe(520); // 10,400 regular only
    expect(withOt.sso_employee).toBe(875); // 10,400 + 7,800 OT capped at 17,500
    expect(withOt.calc_detail.sso_includes_ot).toBe(true);
  });

  it('flags wages below the statutory minimum', () => {
    const low = calculatePay({ ...base, dailyWage: 350, attendance: [{ workedMinutes: 480, lateMinutes: 0 }] }, rates);
    expect(low.calc_detail.below_min_wage).toBe(true);
    const ok = calculatePay({ ...base, attendance: [{ workedMinutes: 480, lateMinutes: 0 }] }, rates);
    expect(ok.calc_detail.below_min_wage).toBe(false);
    const monthlyLow = calculatePay({ ...base, employmentType: 'monthly', monthlySalary: 11000, attendance: [] }, rates);
    expect(monthlyLow.calc_detail.below_min_wage).toBe(true); // 11,000/30 = 366.67 < 400
  });

  it('progressive PIT brackets and SSO rounding', () => {
    expect(annualTax(150000)).toBe(0);
    expect(annualTax(300000)).toBe(7500);
    expect(annualTax(500000)).toBe(27500);
    expect(ssoContribution(10010, rates, 1)).toBe(501); // 500.5 -> 501 (round half up)
    expect(ssoContribution(1000, rates, 1)).toBe(83); // floor base 1650
    expect(periodFraction('2026-10-01', '2026-10-31')).toBe(1);
    expect(periodFraction('2026-11-01', '2026-11-15')).toBe(0.5);
  });
});

describe('costing', () => {
  it('price before VAT = total cost / (1 - margin)', () => {
    expect(priceFromCost(80000, 0.2)).toBe(100000);
    expect(() => priceFromCost(1, 1)).toThrow();
  });
  it('computes full costing with margin, VAT and per-unit metrics', () => {
    const r = calculateCosting([{ name: 'A', day_guards: 1, night_guards: 1, hours_per_shift: 12, days_per_month: 30, daily_wage: 400 }], {
      standard_hours: 8,
      ot_multiplier: 1.5,
      relief_ratio: 0.2,
      sso_rate: 0.05,
      sso_wage_cap: 17500,
      welfare_per_guard: 300,
      uniform_per_guard: 250,
      equipment_per_post: 400,
      patrol_per_site: 3000,
      guard_scan_per_site: 1500,
      include_patrol: true,
      include_guard_scan: true,
      admin_rate: 0.08,
      risk_reserve_rate: 0.03,
      target_margin: 0.2,
      vat_rate: 0.07,
      working_days_per_guard: 26,
    });
    const t = r.totals;
    expect(r.lines[0].regular_cost).toBe(24000); // 60 mandays * 400
    expect(r.lines[0].ot_cost).toBe(18000); // 60*4h*50*1.5
    expect(t.price_before_vat).toBeCloseTo(t.total_cost / 0.8, 1);
    expect(t.vat_amount).toBeCloseTo(t.price_before_vat * 0.07, 1);
    expect(t.margin).toBeCloseTo(0.2, 3);
    expect(t.headcount).toBe(3);
    expect(t.break_even_price).toBe(t.total_cost);
  });
});

describe('attendance metrics', () => {
  const s = new Date('2026-11-01T07:00:00+07:00');
  const e = new Date('2026-11-01T19:00:00+07:00');
  it('late beyond grace, worked clamped to schedule', () => {
    const m = computeAttendanceMetrics({ checkIn: new Date('2026-11-01T07:12:00+07:00'), checkOut: new Date('2026-11-01T19:30:00+07:00'), scheduledStart: s, scheduledEnd: e, graceMinutes: 5 });
    expect(m.lateMinutes).toBe(12);
    expect(m.workedMinutes).toBe(708);
    expect(m.earlyLeaveMinutes).toBe(0);
  });
  it('within grace is not late; early leave counted', () => {
    const m = computeAttendanceMetrics({ checkIn: new Date('2026-11-01T07:04:00+07:00'), checkOut: new Date('2026-11-01T18:00:00+07:00'), scheduledStart: s, scheduledEnd: e, graceMinutes: 5 });
    expect(m.lateMinutes).toBe(0);
    expect(m.earlyLeaveMinutes).toBe(60);
  });
  it('haversine distance', () => {
    expect(distanceMeters(13.7563, 100.5018, 13.7563, 100.5018)).toBe(0);
    expect(distanceMeters(13.7563, 100.5018, 13.7653, 100.5018)).toBeGreaterThan(990);
  });
});

describe('billing helpers', () => {
  it('invoice totals & VAT rounding', () => {
    expect(computeInvoiceTotals([{ quantity: 1, unit_price: 245000 }], 0.07)).toEqual({ lines: [245000], subtotal: 245000, vat: 17150, total: 262150 });
    expect(computeInvoiceTotals([{ quantity: 3, unit_price: 33.33 }], 0.07).vat).toBe(7);
  });
  it('AR status and aging buckets', () => {
    const t = '2026-11-19';
    expect(agingBucket('2026-11-20', t)).toBe('not_due');
    expect(agingBucket('2026-11-01', t)).toBe('0-30');
    expect(agingBucket('2026-10-01', t)).toBe('31-60');
    expect(agingBucket('2026-09-01', t)).toBe('61-90');
    expect(agingBucket('2026-01-01', t)).toBe('90+');
    expect(arStatus({ status: 'issued', is_disputed: false, due_date: '2026-11-22', outstanding: 10 }, t, 7)).toBe('due_soon');
    expect(arStatus({ status: 'issued', is_disputed: true, due_date: '2026-10-01', outstanding: 10 }, t, 7)).toBe('disputed');
    expect(arStatus({ status: 'issued', is_disputed: false, due_date: '2026-10-01', outstanding: 10 }, t, 7)).toBe('overdue');
    expect(arStatus({ status: 'paid', is_disputed: false, due_date: '2026-10-01', outstanding: 0 }, t, 7)).toBe('paid');
  });
});

describe('security primitives', () => {
  it('password hashing & policy', async () => {
    const h = await hashPassword('Abcdef12345');
    expect(h).not.toContain('Abcdef12345');
    expect(await verifyPassword('Abcdef12345', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
    expect(passwordPolicyError('short1')).not.toBeNull();
    expect(passwordPolicyError('onlyletterslong')).not.toBeNull();
    expect(passwordPolicyError('Good1234567')).toBeNull();
  });
  it('AES-GCM PII encryption roundtrip and tamper detection', () => {
    const c = new FieldCipher('b'.repeat(64));
    const enc = c.encrypt('1101700203451');
    expect(enc).not.toContain('1101700203451');
    expect(c.decrypt(enc)).toBe('1101700203451');
    const parts = enc.split(':');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => c.decrypt(parts.join(':'))).toThrow();
    expect(c.blindIndex('x')).toBe(c.blindIndex('x'));
  });
  it('Thai national ID checksum', () => {
    expect(isValidThaiNationalId('1101700203450')).toBe(true);
    expect(isValidThaiNationalId('1101700203451')).toBe(false);
    expect(isValidThaiNationalId('123')).toBe(false);
  });
  it('CSV export neutralises formula injection', () => {
    const csv = toCsv([{ a: '=HYPERLINK("x")', b: 'ok, "q"' }], [
      { key: 'a', label: 'A' },
      { key: 'b', label: 'B' },
    ]);
    expect(csv).toContain(`'=HYPERLINK`);
    expect(csv).toContain('"ok, ""q"""');
  });
});

describe('AI adapters (vendor-agnostic normalisation)', () => {
  it('normalises each vendor format', () => {
    expect(genericAdapter.normalize({ event_id: 'e1', device_code: 'D1', event_type: 'x', severity: 'high', occurred_at: '2026-11-19T01:00:00Z' })[0].severity).toBe('high');
    expect(cctvAdapter.normalize({ alarmId: 7, cameraId: 'CAM', alarmType: 'intrusion', level: 4, time: '2026-11-19T01:00:00Z' })[0]).toMatchObject({ externalEventId: '7', severity: 'critical', eventType: 'cctv.intrusion' });
    expect(lprAdapter.normalize({ id: 'l1', camera: 'LPR', plate: 'กข1234', list: 'blacklist', ts: '2026-11-19T01:00:00Z' })[0].severity).toBe('high');
    expect(panicAdapter.normalize({ eventId: 'p1', deviceId: 'P', pressedAt: '2026-11-19T01:00:00Z' })[0].severity).toBe('critical');
    expect(fireAdapter.normalize({ uid: 'f1', sensor: 'F', kind: 'smoke', confidence: 0.6, at: '2026-11-19T01:00:00Z' })[0].severity).toBe('high');
    expect(incidentCategoryFor('fire.smoke')).toBe('fire');
  });
  it('rejects invalid payloads and non-https evidence', () => {
    expect(() => genericAdapter.normalize({ foo: 1 })).toThrow();
    expect(() => cctvAdapter.normalize({ alarmId: 1, cameraId: 'C', alarmType: 'intrusion', level: 4, time: '2026-11-19T01:00:00Z', snapshotUrl: 'http://x' })).toThrow();
  });
  it('quality checklist scoring', () => {
    expect(scoreChecklist([{ item: 'a', passed: true }, { item: 'b', passed: false }])).toBe(50);
    expect(scoreChecklist([])).toBeNull();
  });
});

describe('guard-work OT regulation B.E. 2568 (LEGAL L6)', () => {
  const shift12 = [{ workedMinutes: 720, lateMinutes: 0 }];
  it('statutory minimum 1.25x on a working day is representable (hourly 50, 4h OT)', () => {
    const r = calculatePay({ ...base, attendance: shift12 }, { ...rates, ot_multiplier: 1.25 });
    expect(r.regular_pay).toBe(400);
    expect(r.ot_pay).toBe(250);
  });

  it('holiday top-up (ot_multiplier 1.5): one +1.0x request for all hours = 2x normal hours (s.62) + 2.5x OT hours (cl.3)', () => {
    const r = calculatePay({ ...base, attendance: shift12, approvedOt: [{ hours: 12, multiplier: 1 }] }, rates);
    expect(round2(r.regular_pay + r.ot_pay)).toBe(8 * 50 * 2 + 4 * 50 * 2.5); // 1300
  });

  it('holiday top-up (ot_multiplier 1.25): +1.0x for normal hours and +1.25x for OT hours', () => {
    const r = calculatePay(
      { ...base, attendance: shift12, approvedOt: [{ hours: 8, multiplier: 1 }, { hours: 4, multiplier: 1.25 }] },
      { ...rates, ot_multiplier: 1.25 },
    );
    expect(round2(r.regular_pay + r.ot_pay)).toBe(1300);
  });
});

describe('test-data seed guard (staging only, never production)', () => {
  const ok = { ALLOW_DEMO_SEED: 'true', DATABASE_URL: 'postgres://x', PII_ENCRYPTION_KEY: 'a'.repeat(64) };
  const strong = 'Stg-Seed-Passw0rd-2026';

  it('resolves DEPLOY_ENV fail-safe', () => {
    expect(resolveDeployEnv({ NODE_ENV: 'production' })).toBe('production');
    expect(resolveDeployEnv({ NODE_ENV: 'production', DEPLOY_ENV: 'local' })).toBe('production');
    expect(resolveDeployEnv({ NODE_ENV: 'production', DEPLOY_ENV: 'staging' })).toBe('staging');
    expect(resolveDeployEnv({ NODE_ENV: 'test' })).toBe('local');
    expect(resolveDeployEnv({ NODE_ENV: 'development', DEPLOY_ENV: 'bogus' })).toBe('local');
  });

  it('refuses production (explicit or implied)', () => {
    expect(() => seedGuard({ ...ok, NODE_ENV: 'production' })).toThrow(/production/);
    expect(() => seedGuard({ ...ok, NODE_ENV: 'production', DEPLOY_ENV: 'local' })).toThrow(/production/);
    expect(() => seedGuard({ ...ok, NODE_ENV: 'development', DEPLOY_ENV: 'production' })).toThrow(/production/);
  });

  it('staging requires a strong secret password, never the public demo password', () => {
    const stg = { ...ok, NODE_ENV: 'production', DEPLOY_ENV: 'staging' };
    expect(() => seedGuard(stg)).toThrow(/SEED_DEMO_PASSWORD/);
    expect(() => seedGuard({ ...stg, SEED_DEMO_PASSWORD: DEMO_PASSWORD })).toThrow(/SEED_DEMO_PASSWORD/);
    expect(() => seedGuard({ ...stg, SEED_DEMO_PASSWORD: 'alllowercase-but-long-1' })).toThrow(/SEED_DEMO_PASSWORD/);
    expect(seedGuard({ ...stg, SEED_DEMO_PASSWORD: strong })).toEqual({ password: strong, deployEnv: 'staging' });
    expect(() => seedGuard({ ...stg, ALLOW_DEMO_SEED: 'false', SEED_DEMO_PASSWORD: strong })).toThrow(/ALLOW_DEMO_SEED/);
  });

  it('local development keeps the public demo password', () => {
    expect(seedGuard({ ...ok, NODE_ENV: 'development' })).toEqual({ password: DEMO_PASSWORD, deployEnv: 'local' });
  });

  it('app config rejects DEPLOY_ENV=local on a production build', () => {
    const env = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://x',
      SESSION_SECRET: 'Q'.repeat(16) + 'z'.repeat(16), // fixture only — not a real secret
      PII_ENCRYPTION_KEY: 'a'.repeat(64),
      APP_BASE_URL: 'https://staging.example.org',
    };
    expect(loadConfig({ ...env, DEPLOY_ENV: 'staging' }).deployEnv).toBe('staging');
    expect(loadConfig(env).deployEnv).toBe('production');
    expect(() => loadConfig({ ...env, DEPLOY_ENV: 'local' })).toThrow(/DEPLOY_ENV/);
  });
});
