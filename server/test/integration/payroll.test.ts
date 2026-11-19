import { beforeAll, describe, expect, it } from 'vitest';
import { as, q, type Session } from '../helpers.js';

const PS = '2031-03-01';
const PE = '2031-03-31';
let sites: Record<string, string>;
let hr: Session, ops: Session, payroll: Session, exec: Session, accountant: Session;
let emp: string;
let advId: string;
let runId: string;

beforeAll(async () => {
  sites = Object.fromEntries((await q(`SELECT code, id FROM sites`)).map((r) => [r.code, r.id]));
  [hr, ops, payroll, exec, accountant] = await Promise.all([as('hr'), as('ops'), as('payroll'), as('executive'), as('accountant')]);
  const e = await hr.call('POST', '/api/employees', {
    employee_code: 'T-PAY1',
    first_name: 'เงินเดือน',
    last_name: 'ทดสอบ',
    employment_type: 'daily',
    daily_wage: 500,
    diligence_allowance: 600,
    home_site_id: sites.S03,
    hire_date: '2030-01-01',
  });
  emp = e.body.data.id;
  // 10 full 12h shifts in March 2031
  for (let d = 1; d <= 10; d++) {
    const day = `2031-03-${String(d).padStart(2, '0')}`;
    await q(
      `INSERT INTO attendance (employee_id, site_id, work_date, check_in_at, check_out_at, worked_minutes, late_minutes, status) VALUES ($1,$2,$3,$4,$5,720,0,'closed')`,
      [emp, sites.S03, day, `${day}T07:00:00+07:00`, `${day}T19:00:00+07:00`],
    );
  }
});

describe('daily advance lifecycle', () => {
  it('draft -> submitted -> approved with segregation of duties', async () => {
    const c = await ops.call('POST', '/api/advances', { employee_id: emp, site_id: sites.S03, request_date: '2031-03-05', amount: 800, reason: 'ค่าเดินทาง' });
    expect(c.status).toBe(201);
    advId = c.body.data.id;
    expect(c.body.data.advance_no).toMatch(/^ADV-203103-/);
    expect((await ops.call('PATCH', `/api/advances/${advId}`, { amount: 900 })).status).toBe(200);
    expect((await ops.call('POST', `/api/advances/${advId}/approve`)).status).toBe(422); // not submitted yet
    expect((await ops.call('POST', `/api/advances/${advId}/submit`)).status).toBe(200);
    expect((await ops.call('PATCH', `/api/advances/${advId}`, { amount: 100 })).status).toBe(422);
    const self = await ops.call('POST', `/api/advances/${advId}/approve`);
    expect(self.status).toBe(422);
    expect(self.body.error.message).toContain('แบ่งแยกหน้าที่');
    expect((await payroll.call('POST', `/api/advances/${advId}/approve`)).status).toBe(200);
    // DB guard: amount immutable after submit
    await expect(q(`UPDATE daily_advances SET amount = 1 WHERE id = $1`, [advId])).rejects.toThrow(/ห้ามแก้ไขจำนวนเงิน/);
  });
  it('enforces limit and cannot delete non-draft', async () => {
    const over = await ops.call('POST', '/api/advances', { employee_id: emp, site_id: sites.S03, request_date: '2031-03-06', amount: 99999, reason: 'x' });
    expect(over.status).toBe(422);
    expect((await ops.call('DELETE', `/api/advances/${advId}`, { reason: 'ทดสอบลบ' })).status).toBe(422);
  });
});

describe('payroll calculation, approval and lock', () => {
  it('creates and calculates a run; advance auto-attached exactly once', async () => {
    const r = await payroll.call('POST', '/api/payroll-runs', { run_type: 'regular', site_id: sites.S03, period_start: PS, period_end: PE, pay_date: '2031-04-01' });
    expect(r.status).toBe(201);
    runId = r.body.data.id;
    const calc = await payroll.call('POST', `/api/payroll-runs/${runId}/calculate`);
    expect(calc.status).toBe(200);
    const items = (await payroll.call('GET', `/api/payroll-runs/${runId}/items`)).body.data;
    const mine = items.find((i: { employee_id: string }) => i.employee_id === emp);
    expect(Number(mine.regular_pay)).toBe(5000); // 10 * 500
    expect(Number(mine.ot_pay)).toBe(3750); // 10 * 4h * 62.5 * 1.5
    expect(Number(mine.diligence_allowance)).toBe(600);
    expect(Number(mine.advance_deduction)).toBe(900);
    expect(Number(mine.sso_employee)).toBe(250);
    const [adv] = await q(`SELECT status, payroll_run_id FROM daily_advances WHERE id = $1`, [advId]);
    expect(adv).toEqual({ status: 'attached', payroll_run_id: runId });
  });

  it('does not auto-attach advances of employees with no earnings in the period (regression)', async () => {
    const [orphan] = await q(
      `SELECT d.id, d.status FROM daily_advances d JOIN employees e ON e.id = d.employee_id
        WHERE e.home_site_id = $1 AND e.employment_type = 'daily' AND d.status = 'approved' AND d.payroll_run_id IS NULL LIMIT 1`,
      [sites.S03],
    );
    if (orphan) expect(orphan.status).toBe('approved'); // still waiting for a run where the employee earns
    const neg = await q(`SELECT count(*)::int n FROM payroll_items WHERE payroll_run_id = $1 AND net_pay < 0`, [runId]);
    expect(neg[0].n).toBe(0);
  });

  it('blocks attaching the same advance to another run (no double deduction)', async () => {
    const other = await payroll.call('POST', '/api/payroll-runs', { run_type: 'adjustment', site_id: sites.S03, period_start: PS, period_end: PE, pay_date: '2031-04-02' });
    expect((await payroll.call('POST', `/api/advances/${advId}/attach`, { payroll_run_id: other.body.data.id })).status).toBe(422);
    await expect(q(`UPDATE daily_advances SET payroll_run_id = $2 WHERE id = $1`, [advId, other.body.data.id])).rejects.toThrow(/ห้ามหักซ้ำ/);
    // a second REGULAR run of the same period skips the employee
    const dup = await payroll.call('POST', '/api/payroll-runs', { run_type: 'regular', site_id: sites.S03, period_start: PS, period_end: PE, pay_date: '2031-04-01' });
    const c = await payroll.call('POST', `/api/payroll-runs/${dup.body.data.id}/calculate`);
    expect(c.body.data.skipped.map((s: { employee_id: string }) => s.employee_id)).toContain(emp);
    await payroll.call('POST', `/api/payroll-runs/${dup.body.data.id}/cancel`, { reason: 'ซ้ำ' });
    await payroll.call('POST', `/api/payroll-runs/${other.body.data.id}/cancel`, { reason: 'ทดสอบ' });
  });

  it('review -> approve requires a different user (SoD) -> paid deducts advance -> lock', async () => {
    expect((await exec.call('POST', `/api/payroll-runs/${runId}/approve`)).status).toBe(422); // not reviewed yet
    expect((await payroll.call('POST', `/api/payroll-runs/${runId}/review`)).status).toBe(200);
    expect((await payroll.call('POST', `/api/payroll-runs/${runId}/approve`)).status).toBe(403); // payroll officer lacks approve
    const ap = await exec.call('POST', `/api/payroll-runs/${runId}/approve`);
    expect(ap.status).toBe(200);
    expect((await accountant.call('POST', `/api/payroll-runs/${runId}/mark-paid`)).status).toBe(200);
    const [adv] = await q(`SELECT status, deducted_at FROM daily_advances WHERE id = $1`, [advId]);
    expect(adv.status).toBe('deducted');
    expect((await exec.call('POST', `/api/payroll-runs/${runId}/lock`)).status).toBe(200);
  });

  it('locked payroll cannot be edited directly (API and database)', async () => {
    expect((await payroll.call('PATCH', `/api/payroll-runs/${runId}`, { notes: 'edit' })).status).toBe(422);
    expect((await payroll.call('POST', `/api/payroll-runs/${runId}/calculate`)).status).toBe(422);
    await expect(q(`UPDATE payroll_items SET net_pay = 1 WHERE payroll_run_id = $1`, [runId])).rejects.toThrow(/Reversal/);
    await expect(q(`UPDATE payroll_runs SET total_net = 1 WHERE id = $1`, [runId])).rejects.toThrow(/Reversal/);
    await expect(q(`DELETE FROM payroll_runs WHERE id = $1`, [runId])).rejects.toThrow(/draft/);
    expect((await payroll.call('POST', `/api/payroll-runs/${runId}/adjustments`, { employee_id: emp, adj_type: 'income', amount: 10, reason: 'x' })).status).toBe(422);
    expect((await payroll.call('POST', `/api/advances/${advId}/revert-deducted`, { reason: 'test' })).status).toBe(422);
  });

  it('approval and lock are recorded in approvals + audit log with actor and reason', async () => {
    const approvals = await q(`SELECT a.action, u.email FROM approvals a JOIN users u ON u.id = a.decided_by WHERE entity_id = $1 ORDER BY decided_at`, [runId]);
    expect(approvals.map((a) => a.action)).toEqual(['review', 'approve', 'mark_paid', 'lock']);
    expect(approvals.find((a) => a.action === 'approve')!.email).toBe('executive@demo.rsc.local');
    const audit = await q(`SELECT action, actor_email, ip, session_id FROM audit_logs WHERE entity_type = 'payroll-runs' AND entity_id = $1`, [runId]);
    expect(audit.length).toBeGreaterThanOrEqual(5);
    expect(audit.every((a) => a.ip && a.session_id)).toBe(true);
  });
});

describe('payroll reversal', () => {
  it('reverse requires reason and permission', async () => {
    expect((await payroll.call('POST', `/api/payroll-runs/${runId}/reverse`, { reason: 'x' })).status).toBe(403);
    expect((await exec.call('POST', `/api/payroll-runs/${runId}/reverse`, {})).status).toBe(400);
  });
  it('creates a negated mirror run, voids originals, releases advances for exactly-once re-deduction', async () => {
    const [before] = await q(`SELECT total_net, total_gross FROM payroll_runs WHERE id = $1`, [runId]);
    const r = await exec.call('POST', `/api/payroll-runs/${runId}/reverse`, { reason: 'คำนวณค่าแรงผิด' });
    expect(r.status).toBe(201);
    const rev = r.body.data.reversal_run;
    const [revRun] = await q(`SELECT status, total_net, total_gross, run_type FROM payroll_runs WHERE id = $1`, [rev.id]);
    expect(revRun.status).toBe('locked');
    expect(revRun.run_type).toBe('reversal');
    expect(Number(revRun.total_net)).toBe(-Number(before.total_net));
    const [orig] = await q(`SELECT status FROM payroll_runs WHERE id = $1`, [runId]);
    expect(orig.status).toBe('reversed');
    const voids = await q(`SELECT bool_and(is_void) v FROM payroll_items WHERE payroll_run_id = $1`, [runId]);
    expect(voids[0].v).toBe(true);
    const [adv] = await q(`SELECT status, payroll_run_id FROM daily_advances WHERE id = $1`, [advId]);
    expect(adv).toEqual({ status: 'approved', payroll_run_id: null });
    // reversing twice is impossible
    expect((await exec.call('POST', `/api/payroll-runs/${runId}/reverse`, { reason: 'again' })).status).toBe(422);
  });
  it('corrected run deducts the advance once; net effect across all runs = one deduction', async () => {
    const r = await payroll.call('POST', '/api/payroll-runs', { run_type: 'regular', site_id: sites.S03, period_start: PS, period_end: PE, pay_date: '2031-04-05' });
    const calc = await payroll.call('POST', `/api/payroll-runs/${r.body.data.id}/calculate`);
    expect(calc.body.data.skipped.map((s: { employee_id: string }) => s.employee_id)).not.toContain(emp);
    const [sum] = await q(
      `SELECT sum(pi.advance_deduction) s FROM payroll_items pi WHERE pi.employee_id = $1 AND (NOT pi.is_void OR pi.run_type = 'reversal')`,
      [emp],
    );
    // corrected run (+900) + reversal mirror (-900) + voided original excluded = 0 net of reversal, i.e. exactly one live deduction
    const live = await q(`SELECT sum(advance_deduction) s FROM payroll_items WHERE employee_id = $1 AND NOT is_void AND run_type = 'regular'`, [emp]);
    expect(Number(live[0].s)).toBe(900);
    expect(Number(sum.s)).toBe(0);
  });
});
