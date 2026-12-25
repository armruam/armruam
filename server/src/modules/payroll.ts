import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import { type PayResult, type PayrollRates, calculatePay, periodFraction } from '../domain/payroll-calc.js';
import { recordApproval, writeAudit } from '../lib/audit.js';
import { badRequest, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { assertPerm, assertSiteAccess, hasPerm, isSuperAdmin } from '../lib/rbac.js';
import { getRate, getRates } from '../lib/rates.js';
import { cleanRow, defineResource, fetchScoped, reasonSchema, registerResource, scopeSql, zDate, zOptText, zOptUuid, zReq, zUuid } from '../lib/resource.js';
import { isUuid, toCsv } from '../lib/util.js';
import { registerTransition } from '../lib/workflow.js';
import type { AuthContext } from '../types.js';

type Row = Record<string, unknown>;

const RATE_KEYS = [
  'standard_hours_per_day',
  'ot_multiplier',
  'sso_rate',
  'sso_wage_floor',
  'sso_wage_cap',
  'pit_personal_allowance',
  'pit_expense_rate',
  'pit_expense_cap',
  'sso_include_ot',
  'min_daily_wage',
] as const;

const ITEM_COLS = [
  'days_worked',
  'hours_worked',
  'regular_pay',
  'ot_hours',
  'ot_pay',
  'position_allowance',
  'travel_allowance',
  'diligence_allowance',
  'other_income',
  'gross_income',
  'advance_deduction',
  'absence_days',
  'absence_deduction',
  'late_minutes',
  'late_deduction',
  'sso_employee',
  'sso_employer',
  'withholding_tax',
  'other_deduction',
  'total_deduction',
  'net_pay',
] as const;

// ------------------------------------------------------------------ Daily advances
export const advancesDef = defineResource({
  name: 'advances',
  table: 'daily_advances',
  perms: { read: 'advances:read', write: 'advances:request', delete: 'advances:request', export: 'advances:read' },
  createSchema: z.object({
    employee_id: zUuid.optional(),
    site_id: zUuid,
    request_date: zDate,
    amount: z.coerce.number().positive('จำนวนเงินต้องมากกว่า 0').max(100000),
    reason: zReq(500),
  }),
  select: `e.employee_code, (e.first_name || ' ' || e.last_name) AS employee_name, s.name AS site_name, pr.run_no AS payroll_run_no, pr.status AS payroll_run_status`,
  joins: 'JOIN employees e ON e.id = t.employee_id JOIN sites s ON s.id = t.site_id LEFT JOIN payroll_runs pr ON pr.id = t.payroll_run_id',
  search: ['advance_no', 'e.employee_code', 'e.first_name', 'e.last_name'],
  sortable: ['request_date', 'amount', 'status', 'advance_no'],
  filters: { status: 'status', employee_id: 'employee_id', site_id: 'site_id', payroll_run_id: 'payroll_run_id' },
  dateFilter: 'request_date',
  defaultSort: 't.request_date DESC, t.advance_no DESC',
  scope: { site: 't.site_id', employee: 't.employee_id' },
  stamp: { created: 'created_by' },
  canUpdate: (r) => (r.status !== 'draft' ? 'แก้ไขได้เฉพาะเงินเบิกสถานะ draft' : null),
  canDelete: (r) => (r.status !== 'draft' ? 'ลบได้เฉพาะเงินเบิกสถานะ draft (สถานะอื่นให้ยกเลิก)' : null),
  beforeWrite: async (ctx, data, existing) => {
    const merged = { ...(existing ?? {}), ...data };
    if (!merged.employee_id) throw badRequest('กรุณาเลือกพนักงาน', { field: 'employee_id' });
    const { rows } = await ctx.db.query(`SELECT status FROM employees WHERE id = $1 AND deleted_at IS NULL`, [merged.employee_id]);
    if (!rows[0]) throw badRequest('ไม่พบพนักงาน', { field: 'employee_id' });
    if (rows[0].status !== 'active') throw unprocessable('พนักงานไม่อยู่ในสถานะปฏิบัติงาน ไม่สามารถเบิกเงินได้');
    const max = await getRate(ctx.db, 'advance_max_per_request', String(merged.request_date));
    if (Number(merged.amount) > max) throw unprocessable(`จำนวนเงินเกินวงเงินเบิกต่อครั้ง ${max.toLocaleString()} บาท`, { field: 'amount' });
    if (!existing) {
      const period = String(merged.request_date).slice(0, 7).replace('-', '');
      const { rows: no } = await ctx.db.query(`SELECT next_doc_no('ADV','ADV',$1) AS no`, [period]);
      data.advance_no = no[0].no;
    }
    return data;
  },
  exportColumns: [
    { key: 'advance_no', label: 'เลขที่' },
    { key: 'request_date', label: 'วันที่' },
    { key: 'employee_code', label: 'รหัส' },
    { key: 'employee_name', label: 'ชื่อ' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'amount', label: 'จำนวนเงิน' },
    { key: 'status', label: 'สถานะ' },
    { key: 'payroll_run_no', label: 'รอบเงินเดือน' },
  ],
});

// ------------------------------------------------------------------ Payroll runs
export const runsDef = defineResource({
  name: 'payroll-runs',
  table: 'payroll_runs',
  perms: { read: ['payroll:prepare', 'payroll:approve', 'payroll:pay', 'payroll:lock', 'payroll:export'], write: 'payroll:prepare' },
  createSchema: z
    .object({
      run_type: z.enum(['regular', 'adjustment']).default('regular'),
      site_id: zOptUuid,
      period_start: zDate,
      period_end: zDate,
      pay_date: zDate,
      notes: zOptText(1000),
    })
    .refine((v) => v.period_end >= v.period_start, { message: 'วันสิ้นสุดงวดต้องไม่ก่อนวันเริ่ม', path: ['period_end'] }),
  updateSchema: z.object({ pay_date: zDate, notes: zOptText(1000) }).partial(),
  select: `s.name AS site_name, cu.full_name AS created_by_name, ru.full_name AS reviewed_by_name, au.full_name AS approved_by_name,
           rr.run_no AS reverses_run_no`,
  joins: `LEFT JOIN sites s ON s.id = t.site_id LEFT JOIN users cu ON cu.id = t.created_by LEFT JOIN users ru ON ru.id = t.reviewed_by
          LEFT JOIN users au ON au.id = t.approved_by LEFT JOIN payroll_runs rr ON rr.id = t.reverses_run_id`,
  search: ['run_no', 'notes'],
  sortable: ['period_start', 'run_no', 'status', 'total_net'],
  filters: { status: 'status', run_type: 'run_type', site_id: 'site_id' },
  dateFilter: 'period_start',
  defaultSort: 't.period_start DESC, t.run_no DESC',
  scope: { site: 't.site_id' },
  stamp: { created: 'created_by' },
  canUpdate: (r) => (r.status !== 'draft' ? 'แก้ไขได้เฉพาะรอบสถานะ draft' : null),
  beforeWrite: async (ctx, data, existing) => {
    if (!existing) {
      if (data.site_id) assertSiteAccess(ctx.auth, String(data.site_id));
      else if (ctx.auth.scope.mode !== 'all') throw forbidden('สร้างรอบทุกหน่วยงานได้เฉพาะผู้มีสิทธิ์ทุกหน่วยงาน');
      const period = String(data.period_start).slice(0, 7).replace('-', '');
      const { rows } = await ctx.db.query(`SELECT next_doc_no('PR','PR',$1) AS no`, [period]);
      data.run_no = rows[0].no;
    }
    return data;
  },
});

async function lockRun(db: pg.PoolClient, auth: AuthContext, id: string) {
  const run = await fetchScoped(db, runsDef, auth, id, true);
  if (!run) throw notFound('ไม่พบรอบเงินเดือน');
  return run;
}

/** (Re)calculates all items of a draft run. Returns summary. */
export async function calculateRun(db: pg.PoolClient, run: Row, userId: string) {
  if (run.status !== 'draft') throw unprocessable('คำนวณได้เฉพาะรอบสถานะ draft');
  const runId = String(run.id);
  const ps = String(run.period_start);
  const pe = String(run.period_end);
  const rates = (await getRates(db, RATE_KEYS, pe)) as PayrollRates;
  const fraction = periodFraction(ps, pe);
  const adjustmentOnly = run.run_type === 'adjustment';

  // Reset previous calculation for this run
  await db.query(`DELETE FROM payroll_items WHERE payroll_run_id = $1`, [runId]);
  await db.query(`UPDATE overtime SET payroll_run_id = NULL WHERE payroll_run_id = $1`, [runId]);

  // Eligible employees
  const params: unknown[] = [ps, pe, runId];
  let siteCond = '';
  if (run.site_id) {
    params.push(run.site_id);
    siteCond = `AND e.home_site_id = $${params.length}`;
  }
  const eligibleSql = adjustmentOnly
    ? `SELECT e.* FROM employees e WHERE e.deleted_at IS NULL
         AND (EXISTS (SELECT 1 FROM payroll_adjustments pa WHERE pa.payroll_run_id = $3 AND pa.employee_id = e.id)
              OR EXISTS (SELECT 1 FROM daily_advances d WHERE d.payroll_run_id = $3 AND d.employee_id = e.id))
         AND $1::date IS NOT NULL AND $2::date IS NOT NULL ${siteCond}`
    : `SELECT e.* FROM employees e WHERE e.deleted_at IS NULL ${siteCond}
         AND (e.hire_date IS NULL OR e.hire_date <= $2::date)
         AND (e.resign_date IS NULL OR e.resign_date >= $1::date)
         AND (e.status IN ('active','suspended','resigned')
              OR EXISTS (SELECT 1 FROM attendance a WHERE a.employee_id = e.id AND a.work_date BETWEEN $1::date AND $2::date))
         AND $3::uuid IS NOT NULL
       ORDER BY e.employee_code`;
  const { rows: employees } = await db.query(eligibleSql, params);

  // Already in another active regular run for an overlapping period -> skip (constraint would reject)
  const { rows: taken } = await db.query<{ employee_id: string; run_no: string }>(
    `SELECT pi.employee_id, pr.run_no FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.payroll_run_id
      WHERE pi.run_type = 'regular' AND NOT pi.is_void AND pi.payroll_run_id <> $3
        AND daterange(pi.period_start, pi.period_end, '[]') && daterange($1::date, $2::date, '[]')`,
    [ps, pe, runId],
  );
  const takenMap = new Map(taken.map((t) => [t.employee_id, t.run_no]));

  // Auto-attach approved advances — only for employees who actually earn in this period
  // (attendance closed in period, or monthly staff). Others keep their advance for a later run,
  // preventing negative net pay for people with no earnings.
  if (!adjustmentOnly) {
    await db.query(
      `UPDATE daily_advances d SET status = 'attached', payroll_run_id = $1, attached_by = $4, attached_at = now()
        WHERE d.status = 'approved' AND d.payroll_run_id IS NULL AND d.request_date <= $3::date
          AND d.employee_id = ANY($2::uuid[])
          AND (EXISTS (SELECT 1 FROM attendance a WHERE a.employee_id = d.employee_id AND a.work_date BETWEEN $5::date AND $3::date AND a.check_out_at IS NOT NULL)
               OR EXISTS (SELECT 1 FROM employees e WHERE e.id = d.employee_id AND e.employment_type = 'monthly'))`,
      [runId, employees.filter((e) => !takenMap.has(e.id)).map((e) => e.id), pe, userId, ps],
    );
  }

  const skipped: { employee_id: string; reason: string }[] = [];
  let count = 0;
  for (const e of employees) {
    if (!adjustmentOnly && takenMap.has(e.id)) {
      skipped.push({ employee_id: e.id, reason: `อยู่ในรอบ ${takenMap.get(e.id)} แล้ว` });
      continue;
    }
    // Sequential queries: a single transaction client must not run concurrent queries
    const att = await db.query<{ worked_minutes: number; late_minutes: number }>(
      `SELECT worked_minutes, late_minutes FROM attendance WHERE employee_id = $1 AND work_date BETWEEN $2 AND $3 AND check_out_at IS NOT NULL`,
      [e.id, ps, pe],
    );
    const abs = await db.query<{ n: number }>(
      `SELECT count(*)::int n FROM schedules WHERE employee_id = $1 AND work_date BETWEEN $2 AND $3 AND status IN ('absent','no_show')`,
      [e.id, ps, pe],
    );
    const ot = await db.query<{ id: string; hours: string; rate_multiplier: string }>(
      `SELECT id, hours, rate_multiplier FROM overtime WHERE employee_id = $1 AND status = 'approved' AND payroll_run_id IS NULL AND work_date BETWEEN $2 AND $3`,
      [e.id, ps, pe],
    );
    const adv = await db.query<{ s: string }>(
      `SELECT coalesce(sum(amount),0) s FROM daily_advances WHERE payroll_run_id = $1 AND employee_id = $2 AND status IN ('attached','deducted')`,
      [runId, e.id],
    );
    const adj = await db.query<{ inc: string; ded: string }>(
      `SELECT coalesce(sum(amount) FILTER (WHERE adj_type='income'),0) inc, coalesce(sum(amount) FILTER (WHERE adj_type='deduction'),0) ded
         FROM payroll_adjustments WHERE payroll_run_id = $1 AND employee_id = $2`,
      [runId, e.id],
    );
    const hasActivity =
      att.rows.length > 0 || e.employment_type === 'monthly' || Number(adv.rows[0].s) > 0 || Number(adj.rows[0].inc) > 0 || Number(adj.rows[0].ded) > 0 || ot.rows.length > 0;
    if (!hasActivity) continue;
    const res: PayResult = calculatePay(
      {
        employmentType: e.employment_type,
        dailyWage: Number(e.daily_wage),
        monthlySalary: Number(e.monthly_salary),
        positionAllowance: Number(e.position_allowance),
        travelAllowance: Number(e.travel_allowance),
        diligenceAllowance: Number(e.diligence_allowance),
        ssoEnrolled: e.sso_enrolled,
        attendance: att.rows.map((a) => ({ workedMinutes: a.worked_minutes, lateMinutes: a.late_minutes })),
        absenceDays: abs.rows[0].n,
        approvedOt: ot.rows.map((o) => ({ hours: Number(o.hours), multiplier: Number(o.rate_multiplier) })),
        advances: Number(adv.rows[0].s),
        adjustmentsIncome: Number(adj.rows[0].inc),
        adjustmentsDeduction: Number(adj.rows[0].ded),
        periodFraction: fraction,
        adjustmentOnly,
      },
      rates,
    );
    const cols = ['payroll_run_id', 'employee_id', 'site_id', 'run_type', 'period_start', 'period_end', ...ITEM_COLS, 'calc_detail'];
    const vals = [runId, e.id, e.home_site_id, run.run_type, ps, pe, ...ITEM_COLS.map((c) => res[c]), JSON.stringify(res.calc_detail)];
    await db.query(`INSERT INTO payroll_items (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')})`, vals);
    if (ot.rows.length) await db.query(`UPDATE overtime SET payroll_run_id = $1 WHERE id = ANY($2::uuid[])`, [runId, ot.rows.map((o) => o.id)]);
    count++;
  }
  const totals = await refreshTotals(db, runId, true);
  return { employees: count, skipped, totals };
}

async function refreshTotals(db: pg.PoolClient, runId: string, markCalculated: boolean) {
  const { rows } = await db.query(
    `UPDATE payroll_runs r SET
        employee_count = x.n, total_gross = x.g, total_deduction = x.d, total_net = x.net
        ${markCalculated ? ', calculated_at = now()' : ''}
       FROM (SELECT count(*)::int n, coalesce(sum(gross_income),0) g, coalesce(sum(total_deduction),0) d, coalesce(sum(net_pay),0) net
               FROM payroll_items WHERE payroll_run_id = $1 AND NOT is_void) x
      WHERE r.id = $1 RETURNING r.employee_count, r.total_gross, r.total_deduction, r.total_net`,
    [runId],
  );
  return rows[0];
}

async function auditRun(db: pg.PoolClient, req: FastifyRequest, action: string, run: Row, newValues: Row, reason?: string | null) {
  await writeAudit(db, req, {
    action,
    entityType: 'payroll-runs',
    entityId: String(run.id),
    oldValues: { status: run.status, total_net: run.total_net },
    newValues,
    reason: reason ?? null,
  });
  await recordApproval(db, {
    entityType: 'payroll-runs',
    entityId: String(run.id),
    action,
    fromStatus: String(run.status),
    toStatus: (newValues.status as string) ?? String(run.status),
    userId: req.auth!.userId,
    comment: reason ?? null,
  });
}

const reasonOpt = z.object({ reason: z.string().trim().max(1000).optional() });

export async function payrollRoutes(app: FastifyInstance) {
  // ---------- Advances ----------
  registerResource(app, advancesDef);
  registerTransition(app, advancesDef, 'submit', {
    perm: 'advances:request',
    action: 'submit',
    from: ['draft'],
    to: 'submitted',
    set: (_r, _b, auth) => ({ submitted_by: auth.userId, submitted_at: new Date() }),
  });
  registerTransition(app, advancesDef, 'approve', {
    perm: 'advances:approve',
    action: 'approve',
    from: ['submitted'],
    to: 'approved',
    segregateFrom: 'created_by',
    set: (_r, _b, auth) => ({ approved_by: auth.userId, approved_at: new Date() }),
  });
  registerTransition(app, advancesDef, 'reject', {
    perm: 'advances:approve',
    action: 'reject',
    from: ['submitted'],
    to: 'rejected',
    requireReason: true,
    set: (_r, b, auth) => ({ rejected_by: auth.userId, rejected_at: new Date(), reject_reason: (b as Row).reason }),
  });
  registerTransition(app, advancesDef, 'unapprove', {
    perm: 'advances:approve',
    action: 'unapprove',
    from: ['approved'],
    to: 'submitted',
    requireReason: true,
    set: () => ({ approved_by: null, approved_at: null }),
  });
  registerTransition(app, advancesDef, 'cancel', {
    perm: ['advances:request', 'advances:approve'],
    action: 'cancel',
    from: ['draft', 'submitted', 'approved'],
    to: 'cancelled',
    requireReason: true,
    set: (_r, b, auth) => ({ cancelled_by: auth.userId, cancelled_at: new Date(), cancel_reason: (b as Row).reason }),
  });
  registerTransition(app, advancesDef, 'attach', {
    perm: 'advances:manage',
    action: 'attach_to_payroll',
    from: ['approved'],
    to: 'attached',
    body: z.object({ payroll_run_id: zUuid, reason: z.string().optional() }),
    validate: async (row, body, auth, db) => {
      const run = await fetchScoped(db, runsDef, auth, body.payroll_run_id, true);
      if (!run) throw notFound('ไม่พบรอบเงินเดือน');
      if (run.status !== 'draft') throw unprocessable('ผูกเงินเบิกได้เฉพาะรอบสถานะ draft');
      if (run.run_type === 'reversal') throw unprocessable('ไม่สามารถผูกกับรอบ Reversal');
      if (String(row.request_date) > String(run.period_end)) throw unprocessable('วันที่เบิกอยู่หลังงวดเงินเดือน');
    },
    set: (_r, body, auth) => ({ payroll_run_id: body.payroll_run_id, attached_by: auth.userId, attached_at: new Date() }),
    after: async (db, row) => {
      await db.query(`UPDATE payroll_runs SET calculated_at = NULL WHERE id = $1`, [row.payroll_run_id]);
    },
  });
  registerTransition(app, advancesDef, 'detach', {
    perm: 'advances:manage',
    action: 'detach_from_payroll',
    from: ['attached'],
    to: 'approved',
    requireReason: true,
    validate: async (row, _b, _a, db) => {
      const { rows } = await db.query(`SELECT status FROM payroll_runs WHERE id = $1`, [row.payroll_run_id]);
      if (rows[0]?.status !== 'draft') throw unprocessable('ถอดเงินเบิกได้เฉพาะรอบเงินเดือนสถานะ draft');
      await db.query(`UPDATE payroll_runs SET calculated_at = NULL WHERE id = $1`, [row.payroll_run_id]);
    },
    set: () => ({ payroll_run_id: null, attached_by: null, attached_at: null }),
  });
  registerTransition(app, advancesDef, 'mark-deducted', {
    perm: 'advances:manage',
    action: 'mark_deducted',
    from: ['attached'],
    to: 'deducted',
    validate: async (row, _b, _a, db) => {
      const { rows } = await db.query(`SELECT status FROM payroll_runs WHERE id = $1`, [row.payroll_run_id]);
      if (!['paid', 'locked'].includes(rows[0]?.status)) throw unprocessable('บันทึกหักได้เมื่อรอบเงินเดือนจ่ายแล้วเท่านั้น');
    },
    set: (_r, _b, auth) => ({ deducted_by: auth.userId, deducted_at: new Date() }),
  });
  registerTransition(app, advancesDef, 'revert-deducted', {
    perm: 'advances:manage',
    action: 'revert_deducted',
    from: ['deducted'],
    to: 'attached',
    requireReason: true,
    validate: async (row, _b, _a, db) => {
      const { rows } = await db.query(`SELECT status FROM payroll_runs WHERE id = $1`, [row.payroll_run_id]);
      if (rows[0]?.status === 'locked') throw unprocessable('รอบเงินเดือนล็อกแล้ว ต้องใช้ Reversal');
    },
    set: () => ({ deducted_by: null, deducted_at: null }),
  });

  // ---------- Payroll runs ----------
  registerResource(app, runsDef);

  app.post('/api/payroll-runs/:id/calculate', async (req) => {
    const auth = assertPerm(req, 'payroll:prepare');
    const { id } = req.params as { id: string };
    return withTx(app.db, async (db) => {
      const run = await lockRun(db, auth, id);
      const res = await calculateRun(db, run, auth.userId);
      await writeAudit(db, req, { action: 'calculate', entityType: 'payroll-runs', entityId: id, newValues: res });
      return { data: res };
    });
  });

  const step = (
    verb: string,
    p: {
      perm: string;
      from: string[];
      to: string;
      reason?: boolean;
      set?: (auth: AuthContext) => Row;
      check?: (db: pg.PoolClient, run: Row, auth: AuthContext) => Promise<void>;
      after?: (db: pg.PoolClient, run: Row, auth: AuthContext) => Promise<void>;
    },
  ) => {
    app.post(`/api/payroll-runs/:id/${verb}`, async (req) => {
      const auth = assertPerm(req, p.perm);
      const { id } = req.params as { id: string };
      const { reason } = (p.reason ? reasonSchema : reasonOpt).parse(req.body ?? {});
      return withTx(app.db, async (db) => {
        const run = await lockRun(db, auth, id);
        if (!p.from.includes(String(run.status))) throw unprocessable(`ไม่สามารถดำเนินการจากสถานะ ${run.status}`);
        if (p.check) await p.check(db, run, auth);
        const extra = p.set ? p.set(auth) : {};
        const cols = { status: p.to, ...extra };
        const keys = Object.keys(cols);
        await db.query(`UPDATE payroll_runs SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => cols[k as keyof typeof cols])]);
        if (p.after) await p.after(db, run, auth);
        await auditRun(db, req, verb.replace('-', '_'), run, { status: p.to, ...extra }, reason);
        const after = await fetchScoped(db, runsDef, auth, id);
        return { data: cleanRow(runsDef, after!, auth, app) };
      });
    });
  };

  const assertCalculated = async (db: pg.PoolClient, run: Row) => {
    if (!run.calculated_at) throw unprocessable('ต้องคำนวณ Payroll ใหม่ก่อน (มีการเปลี่ยนแปลงเงินเบิก/Adjustment)');
    const { rows } = await db.query<{ n: number; neg: number; below_min: number }>(
      `SELECT count(*)::int n, count(*) FILTER (WHERE net_pay < 0)::int neg,
              count(*) FILTER (WHERE (calc_detail->>'below_min_wage')::boolean)::int below_min
         FROM payroll_items WHERE payroll_run_id = $1 AND NOT is_void`,
      [run.id],
    );
    if (rows[0].n === 0) throw unprocessable('รอบเงินเดือนไม่มีรายการพนักงาน');
    if (rows[0].neg > 0 && run.run_type !== 'reversal') throw unprocessable(`มีพนักงานยอดสุทธิติดลบ ${rows[0].neg} คน ต้องแก้ไขก่อน`);
    // Legal gate: never approve wages below the statutory minimum
    if (rows[0].below_min > 0 && run.run_type === 'regular') {
      throw unprocessable(`มีพนักงานค่าจ้างต่ำกว่าค่าจ้างขั้นต่ำ ${rows[0].below_min} คน ต้องแก้ไขอัตราค่าจ้างแล้วคำนวณใหม่`);
    }
  };
  const segregate = (field: string, msg: string) => async (_db: pg.PoolClient, run: Row, auth: AuthContext) => {
    if (run[field] === auth.userId && !isSuperAdmin(auth)) throw unprocessable(msg);
  };

  step('review', {
    perm: 'payroll:prepare',
    from: ['draft'],
    to: 'reviewed',
    check: assertCalculated,
    set: (a) => ({ reviewed_by: a.userId, reviewed_at: new Date() }),
  });
  step('unreview', { perm: 'payroll:prepare', from: ['reviewed'], to: 'draft', reason: true, set: () => ({ reviewed_by: null, reviewed_at: null }) });
  step('approve', {
    perm: 'payroll:approve',
    from: ['reviewed'],
    to: 'approved',
    check: async (db, run, auth) => {
      await segregate('created_by', 'ผู้จัดทำ Payroll ไม่สามารถอนุมัติรอบของตนเองได้')(db, run, auth);
      await segregate('reviewed_by', 'ผู้ตรวจทาน Payroll ไม่สามารถอนุมัติรอบเดียวกันได้')(db, run, auth);
    },
    set: (a) => ({ approved_by: a.userId, approved_at: new Date() }),
  });
  step('unapprove', { perm: 'payroll:approve', from: ['approved'], to: 'reviewed', reason: true, set: () => ({ approved_by: null, approved_at: null }) });
  step('mark-paid', {
    perm: 'payroll:pay',
    from: ['approved'],
    to: 'paid',
    set: (a) => ({ paid_by: a.userId, paid_at: new Date() }),
    after: async (db, run, auth) => {
      // Advances attached to this run are now deducted (exactly once)
      await db.query(
        `UPDATE daily_advances SET status = 'deducted', deducted_by = $2, deducted_at = now() WHERE payroll_run_id = $1 AND status = 'attached'`,
        [run.id, auth.userId],
      );
    },
  });
  step('lock', { perm: 'payroll:lock', from: ['paid'], to: 'locked', set: (a) => ({ locked_by: a.userId, locked_at: new Date() }) });
  step('cancel', {
    perm: 'payroll:prepare',
    from: ['draft', 'reviewed'],
    to: 'cancelled',
    reason: true,
    set: (a) => ({ cancelled_by: a.userId, cancelled_at: new Date() }),
    after: async (db, run) => {
      // Run is now 'cancelled': triggers permit void-only item changes and advance detachment
      await db.query(`UPDATE payroll_items SET is_void = true WHERE payroll_run_id = $1 AND NOT is_void`, [run.id]);
      await db.query(
        `UPDATE daily_advances SET status = 'approved', payroll_run_id = NULL, attached_by = NULL, attached_at = NULL WHERE payroll_run_id = $1 AND status = 'attached'`,
        [run.id],
      );
      await db.query(`UPDATE overtime SET payroll_run_id = NULL WHERE payroll_run_id = $1`, [run.id]);
    },
  });

  // Reversal: never edits history; creates a mirror run with negated amounts and voids original items.
  app.post('/api/payroll-runs/:id/reverse', async (req, reply) => {
    const auth = assertPerm(req, 'payroll:reverse');
    const { id } = req.params as { id: string };
    const { reason } = reasonSchema.parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const run = await lockRun(db, auth, id);
      if (!['approved', 'paid', 'locked'].includes(String(run.status))) throw unprocessable('Reverse ได้เฉพาะรอบที่อนุมัติ/จ่าย/ล็อกแล้ว');
      if (run.run_type === 'reversal') throw unprocessable('ไม่สามารถ Reverse รอบ Reversal');
      const { rows: noRows } = await db.query(`SELECT next_doc_no('PRV','PRV',$1) AS no`, [String(run.period_start).slice(0, 7).replace('-', '')]);
      const { rows: rev } = await db.query(
        `INSERT INTO payroll_runs (run_no, run_type, reverses_run_id, site_id, period_start, period_end, pay_date, status, notes, created_by)
         VALUES ($1,'reversal',$2,$3,$4,$5,current_date,'draft',$6,$7) RETURNING *`,
        [noRows[0].no, id, run.site_id, run.period_start, run.period_end, `Reversal of ${run.run_no}: ${reason}`, auth.userId],
      );
      const revId = rev[0].id;
      const negCols = ITEM_COLS.filter((c) => !['absence_days', 'late_minutes', 'days_worked', 'hours_worked', 'ot_hours'].includes(c));
      await db.query(
        `INSERT INTO payroll_items (payroll_run_id, employee_id, site_id, run_type, period_start, period_end,
                                    days_worked, hours_worked, ot_hours, absence_days, late_minutes, ${negCols.join(', ')}, calc_detail)
         SELECT $1, employee_id, site_id, 'reversal', period_start, period_end, -days_worked, -hours_worked, -ot_hours, -absence_days, -late_minutes,
                ${negCols.map((c) => `-${c}`).join(', ')}, jsonb_build_object('reverses_item', id)
           FROM payroll_items WHERE payroll_run_id = $2 AND NOT is_void`,
        [revId, id],
      );
      await refreshTotals(db, revId, true);
      // finalize reversal run directly to locked (it is an accounting mirror)
      await db.query(
        `UPDATE payroll_runs SET status = 'locked', approved_by = $2, approved_at = now(), paid_by = $2, paid_at = now(), locked_by = $2, locked_at = now() WHERE id = $1`,
        [revId, auth.userId],
      );
      await db.query(`UPDATE payroll_items SET is_void = true WHERE payroll_run_id = $1 AND NOT is_void`, [id]);
      await db.query(`UPDATE payroll_runs SET status = 'reversed', reversed_by = $2, reversed_at = now(), reversal_reason = $3 WHERE id = $1`, [id, auth.userId, reason]);
      // Release advances and OT so they can be processed exactly once in the corrected run
      const { rows: released } = await db.query(
        `UPDATE daily_advances SET status = 'approved', payroll_run_id = NULL, attached_by = NULL, attached_at = NULL, deducted_by = NULL, deducted_at = NULL
          WHERE payroll_run_id = $1 AND status IN ('attached','deducted') RETURNING id, advance_no`,
        [id],
      );
      await db.query(`UPDATE overtime SET payroll_run_id = NULL WHERE payroll_run_id = $1`, [id]);
      await auditRun(db, req, 'reverse', run, { status: 'reversed', reversal_run_id: revId, released_advances: released.map((r) => r.advance_no) }, reason);
      reply.status(201); // sent by Fastify after withTx() has committed (R-17)
      return { data: { reversed_run_id: id, reversal_run: rev[0], released_advances: released.length } };
    });
  });

  // Adjustments on draft runs (trigger blocks non-draft)
  app.post('/api/payroll-runs/:id/adjustments', async (req, reply) => {
    const auth = assertPerm(req, 'payroll:prepare');
    const { id } = req.params as { id: string };
    const body = z
      .object({
        employee_id: zUuid,
        adj_type: z.enum(['income', 'deduction']),
        amount: z.coerce.number().positive('จำนวนเงินต้องมากกว่า 0').max(1_000_000),
        reason: zReq(500),
        source_run_id: zOptUuid,
      })
      .parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const run = await lockRun(db, auth, id);
      if (run.status !== 'draft') throw unprocessable('เพิ่ม Adjustment ได้เฉพาะรอบสถานะ draft');
      const { rows } = await db.query(
        `INSERT INTO payroll_adjustments (payroll_run_id, employee_id, adj_type, amount, reason, source_run_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [id, body.employee_id, body.adj_type, body.amount, body.reason, body.source_run_id ?? null, auth.userId],
      );
      await db.query(`UPDATE payroll_runs SET calculated_at = NULL WHERE id = $1`, [id]);
      await writeAudit(db, req, { action: 'create', entityType: 'payroll-adjustments', entityId: rows[0].id, newValues: rows[0], reason: body.reason });
      reply.status(201); // sent by Fastify after withTx() has committed (R-17)
      return { data: rows[0] };
    });
  });

  app.delete('/api/payroll-runs/:id/adjustments/:adjId', async (req, reply) => {
    const auth = assertPerm(req, 'payroll:prepare');
    const { id, adjId } = req.params as { id: string; adjId: string };
    const { reason } = reasonSchema.parse(req.body ?? {});
    if (!isUuid(adjId)) throw notFound();
    await withTx(app.db, async (db) => {
      await lockRun(db, auth, id);
      const { rows } = await db.query(`DELETE FROM payroll_adjustments WHERE id = $1 AND payroll_run_id = $2 RETURNING *`, [adjId, id]);
      if (!rows[0]) throw notFound();
      await db.query(`UPDATE payroll_runs SET calculated_at = NULL WHERE id = $1`, [id]);
      await writeAudit(db, req, { action: 'delete', entityType: 'payroll-adjustments', entityId: adjId, oldValues: rows[0], reason });
    });
    return reply.status(204).send();
  });

  app.get('/api/payroll-runs/:id/adjustments', async (req) => {
    const auth = assertPerm(req, runsDef.perms.read);
    const { id } = req.params as { id: string };
    if (!(await fetchScoped(app.db, runsDef, auth, id))) throw notFound();
    const { rows } = await app.db.query(
      `SELECT pa.*, e.employee_code, e.first_name || ' ' || e.last_name AS employee_name FROM payroll_adjustments pa JOIN employees e ON e.id = pa.employee_id
        WHERE pa.payroll_run_id = $1 ORDER BY pa.created_at`,
      [id],
    );
    return { data: rows };
  });

  app.get('/api/payroll-runs/:id/items', async (req) => {
    const auth = assertPerm(req, runsDef.perms.read);
    const { id } = req.params as { id: string };
    if (!(await fetchScoped(app.db, runsDef, auth, id))) throw notFound();
    const params: unknown[] = [id];
    const scope = scopeSql({ site: 'pi.site_id', employee: 'pi.employee_id' }, auth, params);
    const { rows } = await app.db.query(
      `SELECT pi.*, e.employee_code, e.first_name || ' ' || e.last_name AS employee_name, s.name AS site_name
         FROM payroll_items pi JOIN employees e ON e.id = pi.employee_id LEFT JOIN sites s ON s.id = pi.site_id
        WHERE pi.payroll_run_id = $1 AND ${scope} ORDER BY e.employee_code`,
      params,
    );
    return { data: rows };
  });

  // Bank transfer / payroll export (audit logged). Full account numbers only with employees:read_sensitive.
  app.get('/api/payroll-runs/:id/export', async (req, reply) => {
    const auth = assertPerm(req, 'payroll:export');
    const { id } = req.params as { id: string };
    const run = await fetchScoped(app.db, runsDef, auth, id);
    if (!run) throw notFound();
    if (!['approved', 'paid', 'locked'].includes(String(run.status))) throw unprocessable('ส่งออกได้เฉพาะรอบที่อนุมัติแล้ว');
    const full = hasPerm(auth, 'employees:read_sensitive');
    const { rows } = await app.db.query(
      `SELECT pi.*, e.employee_code, e.first_name || ' ' || e.last_name AS employee_name, e.bank_name, e.bank_account_enc, e.bank_account_last4, e.bank_account_name
         FROM payroll_items pi JOIN employees e ON e.id = pi.employee_id WHERE pi.payroll_run_id = $1 AND NOT pi.is_void ORDER BY e.employee_code`,
      [id],
    );
    const data = rows.map((r) => ({
      ...r,
      bank_account: full && r.bank_account_enc ? app.cipher.decrypt(r.bank_account_enc) : r.bank_account_last4 ? `******${r.bank_account_last4}` : '',
    }));
    await writeAudit(app.db, req, { action: 'export', entityType: 'payroll-runs', entityId: id, newValues: { rows: data.length, full_account_numbers: full } });
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${run.run_no}.csv"`);
    return toCsv(data, [
      { key: 'employee_code', label: 'รหัสพนักงาน' },
      { key: 'employee_name', label: 'ชื่อ-นามสกุล' },
      { key: 'bank_name', label: 'ธนาคาร' },
      { key: 'bank_account', label: 'เลขบัญชี' },
      { key: 'bank_account_name', label: 'ชื่อบัญชี' },
      { key: 'gross_income', label: 'รายได้รวม' },
      { key: 'advance_deduction', label: 'หักเงินเบิก' },
      { key: 'sso_employee', label: 'ประกันสังคม' },
      { key: 'withholding_tax', label: 'ภาษี' },
      { key: 'total_deduction', label: 'รายการหักรวม' },
      { key: 'net_pay', label: 'รับสุทธิ' },
    ]);
  });

  // Employee self-service payslips (approved/paid/locked runs only)
  app.get('/api/me/payslips', async (req) => {
    const auth = assertPerm(req, 'payroll:read');
    if (!auth.scope.employeeId) return { data: [] };
    const { rows } = await app.db.query(
      `SELECT pi.*, pr.run_no, pr.pay_date, pr.status AS run_status FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.payroll_run_id
        WHERE pi.employee_id = $1 AND NOT pi.is_void AND pr.status IN ('approved','paid','locked') AND pr.run_type <> 'reversal'
        ORDER BY pr.period_start DESC LIMIT 24`,
      [auth.scope.employeeId],
    );
    return { data: rows };
  });
}
