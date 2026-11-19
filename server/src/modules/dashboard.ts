import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { assertPerm } from '../lib/rbac.js';
import { scopeSql, zUuid } from '../lib/resource.js';
import { round2, todayIn } from '../lib/util.js';

const q = z.object({
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/, 'รูปแบบเดือน YYYY-MM')
    .optional(),
  client_id: zUuid.optional(),
  site_id: zUuid.optional(),
  area: z.string().max(100).optional(),
  owner_user_id: zUuid.optional(),
});

const n = (v: unknown) => Number(v ?? 0);

export async function computeDashboard(db: pg.Pool, auth: Parameters<typeof scopeSql>[1], filters: z.infer<typeof q>) {
  const month = filters.month ?? todayIn().slice(0, 7);
  const start = `${month}-01`;
  const params: unknown[] = [];
  const conds = ['s.deleted_at IS NULL', scopeSql({ site: 's.id' }, auth, params)];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    conds.push(sql.replace('?', `$${params.length}`));
  };
  if (filters.client_id) add('s.client_id = ?', filters.client_id);
  if (filters.site_id) add('s.id = ?', filters.site_id);
  if (filters.area) add('s.area = ?', filters.area);
  if (filters.owner_user_id) add('(s.area_manager_user_id = ? OR s.supervisor_user_id = ?)'.replace('?', `$${params.length + 1}`), filters.owner_user_id);
  const { rows: siteRows } = await db.query<{ id: string; client_id: string; status: string; required_headcount: number }>(
    `SELECT s.id, s.client_id, s.status, s.required_headcount FROM sites s WHERE ${conds.join(' AND ')}`,
    params,
  );
  const siteIds = siteRows.map((s) => s.id);
  const clientIds = [...new Set(siteRows.map((s) => s.client_id))];
  const P = [siteIds, start]; // $1 sites, $2 month start
  const filtered = !!(filters.client_id || filters.site_id || filters.area || filters.owner_user_id) || auth.scope.mode !== 'all';

  const [rev, cost, emp, ops, inc, ar, pipe, ai, trend, targets, ot, sla, turnover, shortage] = await Promise.all([
    db.query(
      `SELECT coalesce(sum(CASE WHEN doc_type = 'credit_note' THEN -subtotal ELSE subtotal END),0) AS revenue,
              count(*) FILTER (WHERE doc_type IN ('invoice','tax_invoice'))::int AS invoices
         FROM invoices WHERE status NOT IN ('draft','cancelled') AND doc_type IN ('invoice','tax_invoice','credit_note')
          AND coalesce(period_start, issue_date) >= $2::date AND coalesce(period_start, issue_date) < ($2::date + interval '1 month')
          AND (site_id = ANY($1::uuid[]) OR (site_id IS NULL AND client_id = ANY($3::uuid[])))`,
      [...P, clientIds],
    ),
    db.query(
      `SELECT coalesce(sum(pi.gross_income),0) AS payroll_gross, coalesce(sum(pi.sso_employer),0) AS sso_employer,
              (SELECT count(*)::int FROM payroll_runs r2 WHERE r2.run_type = 'regular' AND r2.status IN ('approved','paid','locked')
                 AND r2.period_start >= $2::date AND r2.period_start < ($2::date + interval '1 month')) AS approved_runs
         FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.payroll_run_id
        WHERE pr.status IN ('approved','paid','locked','reversed') AND pr.period_start >= $2::date AND pr.period_start < ($2::date + interval '1 month')
          AND (pi.site_id = ANY($1::uuid[]) ${filtered ? '' : 'OR pi.site_id IS NULL'})`,
      P,
    ),
    db.query(
      `SELECT count(*) FILTER (WHERE status = 'active')::int AS active,
              count(*) FILTER (WHERE status = 'active' AND license_expiry < current_date + 30)::int AS license_expiring
         FROM employees WHERE deleted_at IS NULL AND (home_site_id = ANY($1::uuid[]) ${filtered ? '' : 'OR home_site_id IS NULL'}) AND $2::date IS NOT NULL`,
      P,
    ),
    db.query(
      `SELECT (SELECT count(DISTINCT client_id)::int FROM sites WHERE id = ANY($1::uuid[]) AND status = 'active') AS clients,
              (SELECT count(*)::int FROM sites WHERE id = ANY($1::uuid[]) AND status = 'active') AS sites,
              (SELECT coalesce(sum(required_headcount),0)::int FROM sites WHERE id = ANY($1::uuid[]) AND status = 'active') AS required_headcount,
              (SELECT count(*)::int FROM employees e WHERE e.home_site_id = ANY($1::uuid[]) AND e.status = 'active' AND e.deleted_at IS NULL) AS assigned_guards,
              $2::date AS m`,
      P,
    ),
    db.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE severity = 'critical')::int AS critical,
              count(*) FILTER (WHERE severity = 'high')::int AS high,
              count(*) FILTER (WHERE severity = 'medium')::int AS medium,
              count(*) FILTER (WHERE severity = 'low')::int AS low,
              (SELECT count(*)::int FROM incidents i2 WHERE i2.site_id = ANY($1::uuid[]) AND i2.status <> 'closed') AS open,
              coalesce(avg(extract(epoch FROM (acknowledged_at - occurred_at)) / 60) FILTER (WHERE acknowledged_at IS NOT NULL), 0) AS avg_ack_minutes
         FROM incidents WHERE site_id = ANY($1::uuid[]) AND occurred_at >= $2::date AND occurred_at < ($2::date + interval '1 month')`,
      P,
    ),
    db.query(
      `SELECT coalesce(sum(total - paid_amount - credited_amount),0) AS outstanding,
              coalesce(sum(total - paid_amount - credited_amount) FILTER (WHERE due_date < current_date AND NOT is_disputed),0) AS overdue,
              coalesce(sum(total - paid_amount - credited_amount) FILTER (WHERE is_disputed),0) AS disputed,
              count(*) FILTER (WHERE due_date < current_date)::int AS overdue_count
         FROM invoices WHERE doc_type IN ('invoice','tax_invoice') AND status IN ('issued','partially_paid')
          AND (site_id = ANY($1::uuid[]) OR (site_id IS NULL AND client_id = ANY($3::uuid[]))) AND $2::date IS NOT NULL`,
      [...P, clientIds],
    ),
    auth.permissions.has('crm:read') || auth.scope.mode === 'all'
      ? db.query(
          `SELECT count(*) FILTER (WHERE stage NOT IN ('won','lost','mobilization'))::int AS open,
                  coalesce(sum(expected_monthly_value) FILTER (WHERE stage NOT IN ('won','lost','mobilization')),0) AS value,
                  coalesce(sum(expected_monthly_value * probability / 100.0) FILTER (WHERE stage NOT IN ('won','lost','mobilization')),0) AS weighted,
                  count(*) FILTER (WHERE stage = 'won' AND closed_at >= $1::date AND closed_at < ($1::date + interval '1 month'))::int AS won_month,
                  count(*) FILTER (WHERE stage = 'lost' AND closed_at >= $1::date AND closed_at < ($1::date + interval '1 month'))::int AS lost_month
             FROM sales_opportunities`,
          [start],
        )
      : Promise.resolve({ rows: [{}] }),
    db.query(
      `SELECT (SELECT count(*)::int FROM ai_devices WHERE site_id = ANY($1::uuid[]) AND status = 'online') AS devices_online,
              (SELECT count(*)::int FROM ai_devices WHERE site_id = ANY($1::uuid[]) AND status = 'offline') AS devices_offline,
              (SELECT count(*)::int FROM ai_devices WHERE site_id = ANY($1::uuid[]) AND status <> 'retired') AS devices_total,
              (SELECT count(*)::int FROM ai_events WHERE site_id = ANY($1::uuid[]) AND status IN ('new','acknowledged','escalated')) AS events_open,
              (SELECT count(*)::int FROM ai_events WHERE site_id = ANY($1::uuid[]) AND status IN ('new','escalated') AND severity IN ('high','critical')) AS events_urgent,
              (SELECT count(*)::int FROM ai_events WHERE site_id = ANY($1::uuid[]) AND occurred_at >= $2::date AND occurred_at < ($2::date + interval '1 month')) AS events_month`,
      P,
    ),
    db.query(
      `WITH months AS (SELECT generate_series($2::date - interval '5 months', $2::date, interval '1 month')::date AS m)
       SELECT to_char(m, 'YYYY-MM') AS month,
              (SELECT coalesce(sum(CASE WHEN doc_type = 'credit_note' THEN -subtotal ELSE subtotal END),0) FROM invoices
                WHERE status NOT IN ('draft','cancelled') AND doc_type IN ('invoice','tax_invoice','credit_note')
                  AND coalesce(period_start, issue_date) >= m AND coalesce(period_start, issue_date) < m + interval '1 month'
                  AND (site_id = ANY($1::uuid[]) OR (site_id IS NULL AND client_id = ANY($3::uuid[])))) AS revenue,
              (SELECT coalesce(sum(pi.gross_income + pi.sso_employer),0) FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.payroll_run_id
                WHERE pr.status IN ('approved','paid','locked','reversed') AND pr.period_start >= m AND pr.period_start < m + interval '1 month'
                  AND (pi.site_id = ANY($1::uuid[]) ${filtered ? '' : 'OR pi.site_id IS NULL'})) AS cost,
              (SELECT count(*)::int FROM incidents WHERE site_id = ANY($1::uuid[]) AND occurred_at >= m AND occurred_at < m + interval '1 month') AS incidents
         FROM months ORDER BY m`,
      [...P, clientIds],
    ),
    db.query(`SELECT metric, target_value FROM kpi_targets WHERE period_month = $1::date`, [start]),
    db.query(
      `SELECT coalesce((SELECT sum(hours) FROM overtime WHERE status = 'approved' AND site_id = ANY($1::uuid[]) AND work_date >= $2::date AND work_date < ($2::date + interval '1 month')),0)
            + coalesce((SELECT sum(greatest(worked_minutes - 480, 0)) / 60.0 FROM attendance WHERE site_id = ANY($1::uuid[]) AND work_date >= $2::date AND work_date < ($2::date + interval '1 month')),0) AS ot_hours`,
      P,
    ),
    db.query(
      `SELECT count(*)::int AS scheduled,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM attendance a WHERE a.schedule_id = sc.id))::int AS attended,
              count(*) FILTER (WHERE sc.status IN ('absent','no_show'))::int AS no_show
         FROM schedules sc WHERE sc.site_id = ANY($1::uuid[]) AND sc.status NOT IN ('cancelled','swapped')
          AND sc.work_date >= $2::date AND sc.work_date < least(($2::date + interval '1 month')::date, current_date + 1)`,
      P,
    ),
    db.query(
      `SELECT count(*) FILTER (WHERE resign_date >= $2::date AND resign_date < ($2::date + interval '1 month'))::int AS resigned,
              count(*) FILTER (WHERE (hire_date IS NULL OR hire_date < ($2::date + interval '1 month')) AND (resign_date IS NULL OR resign_date >= $2::date))::int AS headcount
         FROM employees WHERE deleted_at IS NULL AND home_site_id = ANY($1::uuid[])`,
      P,
    ),
    db.query(
      `SELECT coalesce(sum(r.headcount),0)::int AS required,
              coalesce(sum(LEAST(r.headcount, (SELECT count(*) FROM schedules sc WHERE sc.post_id = p.id AND sc.shift_id = r.shift_id
                   AND sc.work_date = current_date AND sc.status IN ('planned','confirmed','completed')))),0)::int AS filled
         FROM post_shift_requirements r JOIN posts p ON p.id = r.post_id AND p.is_active
        WHERE p.site_id = ANY($1::uuid[]) AND $2::date IS NOT NULL`,
      P,
    ),
  ]);

  const revenue = n(rev.rows[0].revenue);
  const labour = n(cost.rows[0].payroll_gross) + n(cost.rows[0].sso_employer);
  const equipment = n(
    (
      await db.query(
        `SELECT coalesce(sum(cost),0) AS c FROM equipment WHERE purchase_date >= $2::date AND purchase_date < ($2::date + interval '1 month')
           AND (site_id = ANY($1::uuid[]) ${filtered ? '' : 'OR site_id IS NULL'})`,
        P,
      )
    ).rows[0].c,
  );
  const totalCost = labour + equipment;
  const grossProfit = revenue - labour;
  const s = sla.rows[0];
  const tv = turnover.rows[0];
  const sh = shortage.rows[0];
  const o = ops.rows[0];
  const t: Record<string, number> = Object.fromEntries(targets.rows.map((r) => [String(r.metric), n(r.target_value)]));
  const kpis = {
    revenue: round2(revenue),
    total_cost: round2(totalCost),
    // false = no approved regular payroll for this month yet -> profit figures exclude labour cost
    labour_cost_final: cost.rows[0].approved_runs > 0,
    labour_cost: round2(labour),
    gross_profit: round2(grossProfit),
    gross_margin: revenue ? round2((grossProfit / revenue) * 100) : 0,
    net_margin: revenue ? round2(((revenue - totalCost) / revenue) * 100) : 0,
    clients: o.clients,
    sites: o.sites,
    active_employees: emp.rows[0].active,
    license_expiring: emp.rows[0].license_expiring,
    required_headcount: o.required_headcount,
    assigned_guards: o.assigned_guards,
    headcount_gap: Math.max(0, o.required_headcount - o.assigned_guards),
    today_required_slots: sh.required,
    today_filled_slots: sh.filled,
    today_shortage: Math.max(0, sh.required - sh.filled),
    ot_hours: round2(n(ot.rows[0].ot_hours)),
    turnover_pct: tv.headcount ? round2((tv.resigned / tv.headcount) * 100) : 0,
    resigned: tv.resigned,
    incidents: inc.rows[0],
    sla_fulfillment_pct: s.scheduled ? round2((s.attended / s.scheduled) * 100) : null,
    no_show: s.no_show,
    ar: ar.rows[0],
    pipeline: pipe.rows[0],
    ai: ai.rows[0],
  };
  const vsTarget = Object.entries(t).map(([metric, target]) => {
    const actual: Record<string, number | null> = {
      revenue: kpis.revenue,
      gross_profit: kpis.gross_profit,
      net_margin: kpis.net_margin,
      headcount: kpis.active_employees,
      incidents: n(kpis.incidents.total),
      sla: kpis.sla_fulfillment_pct,
      turnover: kpis.turnover_pct,
      overdue_ar: n(kpis.ar.overdue),
      pipeline: n((kpis.pipeline as Record<string, unknown>).weighted),
    };
    const a = actual[metric] ?? null;
    return { metric, target, actual: a, achievement_pct: a !== null && target ? round2((a / target) * 100) : null };
  });
  return { month, filters, kpis, trend: trend.rows, vsTarget, siteCount: siteIds.length };
}

export async function dashboardRoutes(app: FastifyInstance) {
  app.get('/api/dashboard', async (req) => {
    const auth = assertPerm(req, 'dashboard:view');
    const filters = q.parse(req.query);
    return { data: await computeDashboard(app.db, auth, filters) };
  });

  app.get('/api/dashboard/filters', async (req) => {
    const auth = assertPerm(req, 'dashboard:view');
    const params: unknown[] = [];
    const scope = scopeSql({ site: 's.id' }, auth, params);
    const { rows: sites } = await app.db.query(
      `SELECT s.id, s.code, s.name, s.area, s.client_id, c.name AS client_name FROM sites s JOIN clients c ON c.id = s.client_id
        WHERE s.deleted_at IS NULL AND ${scope} ORDER BY s.code`,
      params,
    );
    const clients = [...new Map(sites.map((s) => [s.client_id, { id: s.client_id, name: s.client_name }])).values()];
    const areas = [...new Set(sites.map((s) => s.area).filter(Boolean))];
    const { rows: owners } = await app.db.query(
      `SELECT DISTINCT u.id, u.full_name FROM sites s JOIN users u ON u.id IN (s.area_manager_user_id, s.supervisor_user_id) WHERE s.id = ANY($1::uuid[]) ORDER BY u.full_name`,
      [sites.map((s) => s.id)],
    );
    return { data: { sites, clients, areas, owners } };
  });
}
