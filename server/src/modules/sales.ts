import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import { type CostingParams, calculateCosting } from '../domain/costing.js';
import { writeAudit } from '../lib/audit.js';
import { notFound, unprocessable } from '../lib/errors.js';
import { assertPerm } from '../lib/rbac.js';
import { getRates } from '../lib/rates.js';
import { defineResource, fetchScoped, reasonSchema, registerResource, zDate, zEmailOpt, zMoney, zOptDate, zOptText, zOptUuid, zPhone, zReq } from '../lib/resource.js';
import { addDays, todayIn } from '../lib/util.js';
import { registerTransition } from '../lib/workflow.js';

type Row = Record<string, unknown>;

export const STAGES = ['lead', 'qualified', 'survey', 'costing', 'proposal', 'negotiation', 'won', 'lost', 'mobilization'] as const;
const DEFAULT_PROB: Record<string, number> = { lead: 10, qualified: 20, survey: 30, costing: 40, proposal: 50, negotiation: 70, won: 100, lost: 0, mobilization: 100 };

const docNo = async (db: pg.PoolClient, type: string) => {
  const { rows } = await db.query(`SELECT next_doc_no($1,$1,to_char(now(),'YYYYMM')) AS no`, [type]);
  return rows[0].no as string;
};

export const opportunitiesDef = defineResource({
  name: 'opportunities',
  table: 'sales_opportunities',
  perms: { read: 'crm:read', write: 'crm:write', export: 'crm:read' },
  createSchema: z.object({
    client_id: zOptUuid,
    prospect_name: zReq(),
    contact_name: zOptText(200),
    contact_phone: zPhone,
    contact_email: zEmailOpt,
    requirement: zOptText(5000),
    num_posts: z.coerce.number().int().min(0).max(1000).nullish(),
    num_shifts: z.coerce.number().int().min(0).max(10).nullish(),
    survey_date: zOptDate,
    competitors: zOptText(1000),
    budget: zMoney.nullish(),
    expected_monthly_value: zMoney.nullish(),
    probability: z.coerce.number().int().min(0).max(100).optional(),
    next_action: zOptText(500),
    next_action_date: zOptDate,
    owner_user_id: zOptUuid,
  }),
  select: `c.name AS client_name, u.full_name AS owner_name,
           (t.next_action_date < current_date AND t.stage NOT IN ('won','lost','mobilization')) AS action_overdue`,
  joins: 'LEFT JOIN clients c ON c.id = t.client_id LEFT JOIN users u ON u.id = t.owner_user_id',
  search: ['opp_no', 'prospect_name', 'contact_name', 'c.name'],
  sortable: ['created_at', 'stage', 'expected_monthly_value', 'probability', 'next_action_date'],
  filters: { stage: 'stage', owner_user_id: 'owner_user_id', client_id: 'client_id' },
  dateFilter: 'created_at',
  defaultSort: 't.updated_at DESC',
  scope: 'global',
  stamp: { created: 'created_by' },
  canUpdate: (r) => (['won', 'lost'].includes(String(r.stage)) ? 'โอกาสขายที่ปิดแล้ว (Won/Lost) แก้ไขไม่ได้' : null),
  beforeWrite: async (ctx, data, existing) => {
    if (!existing) {
      data.opp_no = await docNo(ctx.db, 'OPP');
      data.probability = data.probability ?? DEFAULT_PROB.lead;
      data.owner_user_id = data.owner_user_id ?? ctx.auth.userId;
    }
    return data;
  },
  afterWrite: async (ctx, row, existing) => {
    if (!existing) {
      await ctx.db.query(`INSERT INTO opportunity_stage_history (opportunity_id, from_stage, to_stage, changed_by) VALUES ($1, NULL, 'lead', $2)`, [row.id, ctx.auth.userId]);
    }
  },
});

export const surveysDef = defineResource({
  name: 'site-surveys',
  table: 'site_surveys',
  perms: { read: 'crm:read', write: 'crm:write' },
  createSchema: z.object({
    opportunity_id: zOptUuid,
    client_id: zOptUuid,
    site_name: zReq(),
    address: zOptText(500),
    survey_date: zDate,
    risk_points: zOptText(5000),
    num_posts: z.coerce.number().int().min(0).max(500).default(1),
    day_shift_guards: z.coerce.number().int().min(0).max(500).default(1),
    night_shift_guards: z.coerce.number().int().min(0).max(500).default(1),
    hours_per_shift: z.coerce.number().min(1).max(24).default(12),
    recommendations: zOptText(5000),
  }),
  select: 'o.opp_no, o.prospect_name, u.full_name AS surveyed_by_name',
  joins: 'LEFT JOIN sales_opportunities o ON o.id = t.opportunity_id LEFT JOIN users u ON u.id = t.surveyed_by',
  search: ['site_name', 'o.prospect_name'],
  filters: { opportunity_id: 'opportunity_id' },
  dateFilter: 'survey_date',
  defaultSort: 't.survey_date DESC',
  scope: 'global',
  beforeWrite: (ctx, data, existing) => {
    if (!existing) data.surveyed_by = ctx.auth.userId;
    return data;
  },
});

const costingPost = z.object({
  name: zReq(200),
  day_guards: z.coerce.number().int().min(0).max(200),
  night_guards: z.coerce.number().int().min(0).max(200),
  hours_per_shift: z.coerce.number().min(1).max(24).default(12),
  days_per_month: z.coerce.number().int().min(1).max(31).default(30),
  daily_wage: z.coerce.number().min(1).max(10000),
});
const costingOverrides = z
  .object({
    relief_ratio: z.coerce.number().min(0).max(1),
    welfare_per_guard: zMoney,
    uniform_per_guard: zMoney,
    equipment_per_post: zMoney,
    patrol_per_site: zMoney,
    guard_scan_per_site: zMoney,
    include_patrol: z.boolean(),
    include_guard_scan: z.boolean(),
    admin_rate: z.coerce.number().min(0).max(1),
    risk_reserve_rate: z.coerce.number().min(0).max(1),
  })
  .partial();
const costingInputSchema = z.object({
  posts: z.array(costingPost).min(1, 'ต้องมีจุดปฏิบัติงานอย่างน้อย 1 จุด').max(100),
  target_margin: z.coerce.number().min(0).max(0.9).optional(),
  overrides: costingOverrides.default({}),
});

export async function resolveCostingParams(db: pg.PoolClient | pg.Pool, onDate: string, targetMargin: number | undefined, o: z.infer<typeof costingOverrides>): Promise<CostingParams> {
  const r = await getRates(
    db,
    [
      'standard_hours_per_day',
      'ot_multiplier',
      'costing_relief_ratio',
      'sso_rate',
      'sso_wage_cap',
      'costing_welfare_per_guard',
      'costing_uniform_per_guard',
      'costing_equipment_per_post',
      'costing_patrol_per_site',
      'costing_guard_scan_per_site',
      'costing_admin_rate',
      'costing_risk_reserve_rate',
      'costing_target_margin',
      'vat_rate',
    ] as const,
    onDate,
  );
  return {
    standard_hours: r.standard_hours_per_day,
    ot_multiplier: r.ot_multiplier,
    relief_ratio: o.relief_ratio ?? r.costing_relief_ratio,
    sso_rate: r.sso_rate,
    sso_wage_cap: r.sso_wage_cap,
    welfare_per_guard: o.welfare_per_guard ?? r.costing_welfare_per_guard,
    uniform_per_guard: o.uniform_per_guard ?? r.costing_uniform_per_guard,
    equipment_per_post: o.equipment_per_post ?? r.costing_equipment_per_post,
    patrol_per_site: o.patrol_per_site ?? r.costing_patrol_per_site,
    guard_scan_per_site: o.guard_scan_per_site ?? r.costing_guard_scan_per_site,
    include_patrol: o.include_patrol ?? true,
    include_guard_scan: o.include_guard_scan ?? true,
    admin_rate: o.admin_rate ?? r.costing_admin_rate,
    risk_reserve_rate: o.risk_reserve_rate ?? r.costing_risk_reserve_rate,
    target_margin: targetMargin ?? r.costing_target_margin,
    vat_rate: r.vat_rate,
    working_days_per_guard: 26,
  };
}

async function applyCosting(db: pg.PoolClient, input: z.infer<typeof costingInputSchema>, onDate: string) {
  const params = await resolveCostingParams(db, onDate, input.target_margin, input.overrides);
  const result = calculateCosting(input.posts, params);
  return { params, result };
}

const quotationCreate = z.object({
  client_id: zOptUuid,
  opportunity_id: zOptUuid,
  survey_id: zOptUuid,
  customer_name: zReq(),
  title: zReq(),
  issue_date: zDate.optional(),
  valid_until: zDate.optional(),
  notes: zOptText(3000),
  costing: costingInputSchema,
});

export const quotationsDef = defineResource({
  name: 'quotations',
  table: 'quotations',
  perms: { read: 'quotations:read', write: 'quotations:write', export: 'quotations:read' },
  createSchema: quotationCreate,
  updateSchema: quotationCreate.partial(),
  select: `c.name AS client_name, o.opp_no, u.full_name AS created_by_name`,
  joins: 'LEFT JOIN clients c ON c.id = t.client_id LEFT JOIN sales_opportunities o ON o.id = t.opportunity_id LEFT JOIN users u ON u.id = t.created_by',
  search: ['quotation_no', 'customer_name', 'title'],
  sortable: ['issue_date', 'grand_total', 'status', 'quotation_no'],
  filters: { status: 'status', client_id: 'client_id', opportunity_id: 'opportunity_id' },
  dateFilter: 'issue_date',
  defaultSort: 't.issue_date DESC, t.quotation_no DESC',
  scope: 'global',
  stamp: { created: 'created_by' },
  canUpdate: (r) => (r.status !== 'draft' ? 'ใบเสนอราคาที่ส่งแล้วแก้ไขไม่ได้ ให้สร้างเวอร์ชันใหม่' : null),
  beforeWrite: async (ctx, data, existing) => {
    const out: Row = { ...data };
    const issue = String(data.issue_date ?? existing?.issue_date ?? todayIn());
    if (!existing) {
      out.quotation_no = await docNo(ctx.db, 'QT');
      out.issue_date = issue;
      out.valid_until = data.valid_until ?? addDays(issue, 30);
    }
    if (data.costing) {
      const input = data.costing as z.infer<typeof costingInputSchema>;
      const { params, result } = await applyCosting(ctx.db, input, issue);
      delete out.costing;
      out.costing_inputs = JSON.stringify(input);
      out.costing_result = JSON.stringify(result);
      out.total_cost = result.totals.total_cost;
      out.target_margin = params.target_margin;
      out.subtotal = result.totals.price_before_vat;
      out.vat_rate = params.vat_rate;
      out.vat_amount = result.totals.vat_amount;
      out.grand_total = result.totals.net_price;
      out.profit = result.totals.profit;
    }
    return out;
  },
  afterWrite: async (ctx, row) => {
    const result = row.costing_result as { lines?: { name: string; positions: number; direct_cost: number }[]; totals?: { total_cost: number } };
    if (!result?.lines) return;
    await ctx.db.query(`DELETE FROM quotation_items WHERE quotation_id = $1`, [row.id]);
    const totalDirect = result.lines.reduce((a, l) => a + l.direct_cost, 0) || 1;
    let n = 1;
    for (const l of result.lines) {
      // allocate price proportionally to direct cost of each post
      const share = l.direct_cost / totalDirect;
      const amount = Math.round(Number(row.subtotal) * share * 100) / 100;
      const qty = Math.max(1, l.positions);
      await ctx.db.query(
        `INSERT INTO quotation_items (quotation_id, line_no, description, quantity, unit, unit_cost, unit_price, amount, cost_breakdown)
         VALUES ($1,$2,$3,$4,'อัตรา/เดือน',$5,$6,$7,$8)`,
        [row.id, n++, `บริการรักษาความปลอดภัย - ${l.name}`, qty, Math.round((l.direct_cost / qty) * 100) / 100, Math.round((amount / qty) * 100) / 100, amount, JSON.stringify(l)],
      );
    }
  },
});

export async function salesRoutes(app: FastifyInstance) {
  registerResource(app, opportunitiesDef);
  registerResource(app, surveysDef);
  registerResource(app, quotationsDef);

  // Stage change with history; Won/Lost require reason
  app.post('/api/opportunities/:id/stage', async (req) => {
    const auth = assertPerm(req, 'crm:write');
    const { id } = req.params as { id: string };
    const body = z
      .object({ to_stage: z.enum(STAGES), note: zOptText(1000), win_loss_reason: zOptText(1000), probability: z.coerce.number().int().min(0).max(100).optional() })
      .parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const o = await fetchScoped(db, opportunitiesDef, auth, id, true);
      if (!o) throw notFound();
      if (o.stage === body.to_stage) throw unprocessable('สถานะเดิมเหมือนกัน');
      if (o.stage === 'lost') throw unprocessable('โอกาสขายที่แพ้แล้วเปลี่ยนสถานะไม่ได้');
      if (body.to_stage === 'mobilization' && o.stage !== 'won') throw unprocessable('Mobilization ได้หลังจาก Won เท่านั้น');
      if (['won', 'lost'].includes(body.to_stage) && !body.win_loss_reason) throw unprocessable('กรุณาระบุเหตุผลที่ชนะ/แพ้', { field: 'win_loss_reason' });
      await db.query(
        `UPDATE sales_opportunities SET stage = $2, probability = $3, win_loss_reason = coalesce($4, win_loss_reason),
                closed_at = CASE WHEN $2 IN ('won','lost') THEN now() ELSE closed_at END WHERE id = $1`,
        [id, body.to_stage, body.probability ?? DEFAULT_PROB[body.to_stage], body.win_loss_reason ?? null],
      );
      await db.query(`INSERT INTO opportunity_stage_history (opportunity_id, from_stage, to_stage, note, changed_by) VALUES ($1,$2,$3,$4,$5)`, [
        id,
        o.stage,
        body.to_stage,
        body.note ?? body.win_loss_reason ?? null,
        auth.userId,
      ]);
      await writeAudit(db, req, { action: 'stage_change', entityType: 'opportunities', entityId: id, oldValues: { stage: o.stage }, newValues: { stage: body.to_stage }, reason: body.note ?? body.win_loss_reason });
      return { data: (await fetchScoped(db, opportunitiesDef, auth, id))! };
    });
  });

  app.get('/api/opportunities/:id/history', async (req) => {
    const auth = assertPerm(req, 'crm:read');
    const { id } = req.params as { id: string };
    if (!(await fetchScoped(app.db, opportunitiesDef, auth, id))) throw notFound();
    const { rows } = await app.db.query(
      `SELECT h.*, u.full_name AS changed_by_name FROM opportunity_stage_history h LEFT JOIN users u ON u.id = h.changed_by WHERE h.opportunity_id = $1 ORDER BY changed_at`,
      [id],
    );
    return { data: rows };
  });

  app.get('/api/crm/pipeline', async (req) => {
    assertPerm(req, 'crm:read');
    const { rows } = await app.db.query(
      `SELECT stage, count(*)::int AS count, coalesce(sum(expected_monthly_value),0) AS value,
              coalesce(sum(expected_monthly_value * probability / 100.0),0) AS weighted_value
         FROM sales_opportunities GROUP BY stage`,
    );
    return { data: STAGES.map((s) => rows.find((r) => r.stage === s) ?? { stage: s, count: 0, value: 0, weighted_value: 0 }) };
  });

  // Stateless costing preview (no save)
  app.post('/api/costing/preview', async (req) => {
    assertPerm(req, ['quotations:write', 'quotations:read']);
    const input = costingInputSchema.parse(req.body ?? {});
    const params = await resolveCostingParams(app.db, todayIn(), input.target_margin, input.overrides);
    return { data: { params, result: calculateCosting(input.posts, params) } };
  });

  app.get('/api/quotations/:id/items', async (req) => {
    const auth = assertPerm(req, 'quotations:read');
    const { id } = req.params as { id: string };
    if (!(await fetchScoped(app.db, quotationsDef, auth, id))) throw notFound();
    const { rows } = await app.db.query(`SELECT * FROM quotation_items WHERE quotation_id = $1 ORDER BY line_no`, [id]);
    return { data: rows };
  });

  registerTransition(app, quotationsDef, 'send', {
    perm: 'quotations:approve',
    action: 'send',
    from: ['draft'],
    to: 'sent',
    validate: (row) => {
      if (!(Number(row.subtotal) > 0)) throw unprocessable('ใบเสนอราคายังไม่มีราคา');
    },
    set: () => ({ sent_at: new Date() }),
    after: async (db, row) => {
      if (row.opportunity_id) {
        await db.query(`UPDATE sales_opportunities SET stage = 'proposal', probability = greatest(probability, 50) WHERE id = $1 AND stage IN ('lead','qualified','survey','costing')`, [
          row.opportunity_id,
        ]);
      }
    },
  });
  registerTransition(app, quotationsDef, 'accept', {
    perm: 'quotations:approve',
    action: 'accept',
    from: ['sent'],
    to: 'accepted',
    set: () => ({ decided_at: new Date() }),
    after: async (db, row, _b, auth) => {
      if (row.opportunity_id) {
        const { rows } = await db.query(
          `UPDATE sales_opportunities SET stage = 'won', probability = 100, closed_at = now(), win_loss_reason = coalesce(win_loss_reason, $2)
            WHERE id = $1 AND stage NOT IN ('won','lost','mobilization') RETURNING stage`,
          [row.opportunity_id, `ลูกค้ายอมรับใบเสนอราคา ${row.quotation_no}`],
        );
        if (rows[0]) {
          await db.query(`INSERT INTO opportunity_stage_history (opportunity_id, from_stage, to_stage, note, changed_by) VALUES ($1,NULL,'won',$2,$3)`, [
            row.opportunity_id,
            `ยอมรับใบเสนอราคา ${row.quotation_no}`,
            auth.userId,
          ]);
        }
      }
    },
  });
  registerTransition(app, quotationsDef, 'reject', {
    perm: 'quotations:approve',
    action: 'reject',
    from: ['sent'],
    to: 'rejected',
    requireReason: true,
    set: () => ({ decided_at: new Date() }),
  });
  registerTransition(app, quotationsDef, 'cancel', {
    perm: 'quotations:write',
    action: 'cancel',
    from: ['draft', 'sent'],
    to: 'cancelled',
    requireReason: true,
  });

  app.post('/api/quotations/:id/new-version', async (req, reply) => {
    const auth = assertPerm(req, 'quotations:write');
    const { id } = req.params as { id: string };
    const { reason } = reasonSchema.parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const q = await fetchScoped(db, quotationsDef, auth, id);
      if (!q) throw notFound();
      if (q.status === 'draft') throw unprocessable('ฉบับร่างแก้ไขได้โดยตรง');
      const base = String(q.quotation_no).replace(/-R\d+$/, '');
      const version = Number(q.version) + 1;
      const today = todayIn();
      const { rows } = await db.query(
        `INSERT INTO quotations (quotation_no, version, client_id, opportunity_id, survey_id, customer_name, title, issue_date, valid_until, status,
                                 costing_inputs, costing_result, total_cost, target_margin, subtotal, vat_rate, vat_amount, grand_total, profit, notes, created_by)
         SELECT $2, $3, client_id, opportunity_id, survey_id, customer_name, title, $4::date, $4::date + 30, 'draft',
                costing_inputs, costing_result, total_cost, target_margin, subtotal, vat_rate, vat_amount, grand_total, profit, notes, $5
           FROM quotations WHERE id = $1 RETURNING *`,
        [id, `${base}-R${version}`, version, today, auth.userId],
      );
      await db.query(
        `INSERT INTO quotation_items (quotation_id, line_no, description, quantity, unit, unit_cost, unit_price, amount, cost_breakdown)
         SELECT $2, line_no, description, quantity, unit, unit_cost, unit_price, amount, cost_breakdown FROM quotation_items WHERE quotation_id = $1`,
        [id, rows[0].id],
      );
      await writeAudit(db, req, { action: 'create_version', entityType: 'quotations', entityId: rows[0].id, newValues: { from: q.quotation_no, to: rows[0].quotation_no }, reason });
      reply.status(201); // sent by Fastify after withTx() has committed (R-17)
      return { data: rows[0] };
    });
  });
}
