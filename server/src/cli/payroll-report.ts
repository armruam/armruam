/**
 * Read-only payroll reconciliation report for the pilot parallel run.
 * Prints a CSV (UTF-8 BOM, Excel friendly) with every input and intermediate value used per employee,
 * so HR/Accounting can compare line-by-line with the existing (Excel) payroll.
 *
 *   DATABASE_URL=... node server/dist/cli/payroll-report.js PR-203103-000001 > reconcile.csv
 *
 * Contains no bank account or national ID numbers.
 */
import { createPool } from '../db/pool.js';
import { toCsv } from '../lib/util.js';

const url = process.env.DATABASE_URL;
const runNo = process.argv[2];
if (!url || !runNo) {
  console.error('usage: DATABASE_URL=... payroll-report <run_no>');
  process.exit(1);
}

const pool = createPool(url, { ssl: ['1', 'true'].includes(String(process.env.DATABASE_SSL)) });
try {
  const { rows: runs } = await pool.query(`SELECT * FROM payroll_runs WHERE run_no = $1`, [runNo]);
  if (!runs[0]) {
    console.error(`payroll run ${runNo} not found`);
    process.exitCode = 2;
  } else {
    const run = runs[0];
    const { rows } = await pool.query(
      `SELECT e.employee_code, e.first_name || ' ' || e.last_name AS employee_name, e.employment_type, e.daily_wage, e.monthly_salary,
              s.code AS site_code, pi.*,
              (SELECT count(*) FROM attendance a WHERE a.employee_id = pi.employee_id AND a.work_date BETWEEN pi.period_start AND pi.period_end AND a.check_out_at IS NULL) AS open_attendance,
              (SELECT count(*) FROM attendance a WHERE a.employee_id = pi.employee_id AND a.work_date BETWEEN pi.period_start AND pi.period_end AND a.within_geofence_in = false) AS outside_geofence,
              (SELECT string_agg(d.advance_no || '=' || d.amount, ' ') FROM daily_advances d WHERE d.payroll_run_id = pi.payroll_run_id AND d.employee_id = pi.employee_id) AS advances,
              (SELECT string_agg(o.work_date || ':' || o.hours || 'h@' || o.rate_multiplier, ' ') FROM overtime o WHERE o.payroll_run_id = pi.payroll_run_id AND o.employee_id = pi.employee_id) AS ot_requests,
              (SELECT string_agg(pa.adj_type || '=' || pa.amount || ' (' || pa.reason || ')', ' ') FROM payroll_adjustments pa WHERE pa.payroll_run_id = pi.payroll_run_id AND pa.employee_id = pi.employee_id) AS adjustments
         FROM payroll_items pi JOIN employees e ON e.id = pi.employee_id LEFT JOIN sites s ON s.id = pi.site_id
        WHERE pi.payroll_run_id = $1 ORDER BY e.employee_code`,
      [run.id],
    );
    const data = rows.map((r) => ({
      ...r,
      hourly_rate: r.calc_detail?.hourly_rate,
      daily_rate: r.calc_detail?.daily_rate,
      regular_hours: r.calc_detail?.regular_hours,
      auto_ot_hours: r.calc_detail?.auto_ot_hours,
      requested_ot_hours: r.calc_detail?.requested_ot_hours,
      period_fraction: r.calc_detail?.period_fraction,
      sso_base: r.calc_detail?.sso_base,
      sso_includes_ot: r.calc_detail?.sso_includes_ot,
      below_min_wage: r.calc_detail?.below_min_wage,
      perfect_attendance: r.calc_detail?.perfect_attendance,
      warnings: (r.calc_detail?.warnings ?? []).join(' | '),
    }));
    const cols = [
      'employee_code', 'employee_name', 'site_code', 'employment_type', 'daily_wage', 'monthly_salary', 'daily_rate', 'hourly_rate',
      'days_worked', 'regular_hours', 'auto_ot_hours', 'requested_ot_hours', 'ot_requests', 'late_minutes', 'absence_days', 'period_fraction',
      'regular_pay', 'ot_pay', 'position_allowance', 'travel_allowance', 'diligence_allowance', 'perfect_attendance', 'other_income', 'gross_income',
      'advances', 'advance_deduction', 'absence_deduction', 'late_deduction', 'sso_base', 'sso_includes_ot', 'sso_employee', 'sso_employer',
      'withholding_tax', 'adjustments', 'other_deduction', 'total_deduction', 'net_pay', 'below_min_wage', 'open_attendance', 'outside_geofence',
      'is_void', 'warnings',
    ].map((k) => ({ key: k, label: k }));
    process.stdout.write(toCsv(data, cols));
    process.stderr.write(`\n${run.run_no} status=${run.status} period=${run.period_start}..${run.period_end} employees=${rows.length} gross=${run.total_gross} net=${run.total_net}\n`);
  }
} finally {
  await pool.end();
}
