import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { writeAudit } from '../lib/audit.js';
import { notFound, unprocessable } from '../lib/errors.js';
import { assertPerm, requireAuth } from '../lib/rbac.js';
import { scopeSql, zDate } from '../lib/resource.js';
import { isUuid } from '../lib/util.js';

/**
 * Statutory floors for rate settings: a value below the floor would make the system pay less than the law requires.
 * ot_multiplier: guard work as normal duty — Ministerial Regulation on OT/compensation for work over 8 h/day
 * in guarding premises or property B.E. 2568 (Royal Gazette vol.142 part 29 ก, in force 24 Apr 2569), clause 3: ≥ 1.25×.
 */
export const STATUTORY_FLOORS: Record<string, { min: number; message: string }> = {
  ot_multiplier: {
    min: 1.25,
    message: 'อัตรา OT วันทำงานต้องไม่ต่ำกว่า 1.25 เท่า (กฎกระทรวงค่าล่วงเวลางานเฝ้าดูแลสถานที่หรือทรัพย์สิน พ.ศ. 2568 ข้อ 3)',
  },
};

const startedAt = new Date();

export async function systemRoutes(app: FastifyInstance) {
  // Liveness: process is up (no dependencies)
  app.get('/api/health', async () => ({ status: 'ok', uptimeSeconds: Math.round(process.uptime()), startedAt }));

  // Readiness: DB reachable, migrations applied, storage writable
  app.get('/api/ready', async (_req, reply) => {
    const checks: Record<string, string> = {};
    let ok = true;
    try {
      const { rows } = await app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM schema_migrations`);
      checks.database = 'ok';
      checks.migrations = String(rows[0].n);
    } catch {
      checks.database = 'error';
      ok = false;
    }
    checks.storage = (await app.storage.healthy()) ? 'ok' : 'error';
    if (checks.storage !== 'ok') ok = false;
    return reply.status(ok ? 200 : 503).send({ status: ok ? 'ready' : 'not_ready', checks });
  });

  // ---------------- Notifications ----------------
  app.get('/api/notifications', async (req) => {
    const auth = requireAuth(req);
    const q = z.object({ unread: z.enum(['0', '1']).optional() }).parse(req.query);
    const { rows } = await app.db.query(
      `SELECT id, type, severity, title, body, entity_type, entity_id, created_at, read_at
         FROM notifications n
        WHERE (n.user_id = $1 OR (n.user_id IS NULL AND n.permission = ANY($2)
               AND (n.site_id IS NULL OR $3 OR n.site_id = ANY($4::uuid[]))))
          ${q.unread === '1' ? 'AND n.read_at IS NULL' : ''}
        ORDER BY n.created_at DESC LIMIT 100`,
      [auth.userId, [...auth.permissions], auth.scope.mode === 'all', auth.scope.siteIds],
    );
    return { data: rows };
  });

  app.post('/api/notifications/:id/read', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound();
    await app.db.query(
      `UPDATE notifications SET read_at = coalesce(read_at, now())
        WHERE id = $1 AND (user_id = $2 OR (user_id IS NULL AND permission = ANY($3)))`,
      [id, auth.userId, [...auth.permissions]],
    );
    return { ok: true };
  });

  // ---------------- Settings: rates with effective date ----------------
  app.get('/api/settings/rates', async (req) => {
    assertPerm(req, ['settings:manage', 'dashboard:view', 'payroll:prepare', 'quotations:write']);
    const { rows } = await app.db.query(
      `SELECT r.*, (r.effective_from = (SELECT max(effective_from) FROM settings_rates x WHERE x.key = r.key AND x.effective_from <= current_date)) AS is_current
         FROM settings_rates r ORDER BY r.key, r.effective_from DESC`,
    );
    return { data: rows };
  });

  app.post('/api/settings/rates', async (req, reply) => {
    const auth = assertPerm(req, 'settings:manage');
    const body = z
      .object({
        key: z.string().regex(/^[a-z0-9_]{2,60}$/, 'รหัสค่าตั้งไม่ถูกต้อง'),
        value: z.coerce.number().min(0).max(1e9),
        effective_from: zDate,
        description: z.string().trim().max(300).optional(),
        reason: z.string().trim().min(3, 'กรุณาระบุเหตุผล').max(300),
      })
      .parse(req.body ?? {});
    const { rows: known } = await app.db.query(`SELECT 1 FROM settings_rates WHERE key = $1 LIMIT 1`, [body.key]);
    if (!known[0]) throw notFound('ไม่พบรหัสค่าตั้งนี้');
    const floor = STATUTORY_FLOORS[body.key];
    if (floor && body.value < floor.min) throw unprocessable(floor.message);
    const { rows } = await app.db.query(
      `INSERT INTO settings_rates (key, value, effective_from, description, created_by)
       VALUES ($1,$2,$3,coalesce($4,(SELECT description FROM settings_rates WHERE key=$1 ORDER BY effective_from DESC LIMIT 1)),$5)
       ON CONFLICT (key, effective_from) DO UPDATE SET value = EXCLUDED.value, created_by = EXCLUDED.created_by
       RETURNING *`,
      [body.key, body.value, body.effective_from, body.description ?? null, auth.userId],
    );
    await writeAudit(app.db, req, { action: 'set_rate', entityType: 'settings_rates', entityId: rows[0].id, newValues: rows[0], reason: body.reason });
    return reply.status(201).send({ data: rows[0] });
  });

  // ---------------- KPI targets ----------------
  app.get('/api/settings/kpi-targets', async (req) => {
    assertPerm(req, ['settings:manage', 'dashboard:view']);
    const { rows } = await app.db.query(`SELECT * FROM kpi_targets ORDER BY period_month DESC, metric LIMIT 500`);
    return { data: rows };
  });

  app.post('/api/settings/kpi-targets', async (req, reply) => {
    const auth = assertPerm(req, 'settings:manage');
    const body = z
      .object({
        period_month: z.string().regex(/^\d{4}-\d{2}-01$/, 'ต้องเป็นวันที่ 1 ของเดือน (YYYY-MM-01)'),
        metric: z.enum(['revenue', 'gross_profit', 'net_margin', 'headcount', 'incidents', 'sla', 'turnover', 'overdue_ar', 'pipeline']),
        target_value: z.coerce.number(),
      })
      .parse(req.body ?? {});
    const { rows } = await app.db.query(
      `INSERT INTO kpi_targets (period_month, metric, target_value, created_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (period_month, metric) DO UPDATE SET target_value = EXCLUDED.target_value RETURNING *`,
      [body.period_month, body.metric, body.target_value, auth.userId],
    );
    await writeAudit(app.db, req, { action: 'set_kpi_target', entityType: 'kpi_targets', entityId: rows[0].id, newValues: rows[0] });
    return reply.status(201).send({ data: rows[0] });
  });

  // ---------------- Audit log viewer ----------------
  app.get('/api/audit-logs', async (req) => {
    assertPerm(req, 'audit:read');
    const q = z
      .object({
        entity_type: z.string().max(60).optional(),
        entity_id: z.string().max(60).optional(),
        actor: z.string().max(200).optional(),
        action: z.string().max(60).optional(),
        from: zDate.optional(),
        to: zDate.optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(200).default(50),
      })
      .parse(req.query);
    const conds: string[] = ['TRUE'];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      conds.push(sql.replace('?', `$${params.length}`));
    };
    if (q.entity_type) add('entity_type = ?', q.entity_type);
    if (q.entity_id) add('entity_id = ?', q.entity_id);
    if (q.actor) add('actor_email ILIKE ?', `%${q.actor}%`);
    if (q.action) add('action = ?', q.action);
    if (q.from) add('occurred_at >= ?::date', q.from);
    if (q.to) add('occurred_at < ?::date + 1', q.to);
    const where = conds.join(' AND ');
    const total = (await app.db.query<{ n: number }>(`SELECT count(*)::int n FROM audit_logs WHERE ${where}`, params)).rows[0].n;
    const { rows } = await app.db.query(
      `SELECT * FROM audit_logs WHERE ${where} ORDER BY occurred_at DESC, id DESC LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
      params,
    );
    return { data: rows, total, page: q.page, pageSize: q.pageSize };
  });

  // Entity history: approvals + audit for one record (visible to anyone who can read audit, or super admin)
  app.get('/api/history/:entityType/:entityId', async (req) => {
    assertPerm(req, 'audit:read');
    const { entityType, entityId } = req.params as { entityType: string; entityId: string };
    const { rows: audit } = await app.db.query(
      `SELECT id, occurred_at, actor_email, action, old_values, new_values, reason, ip FROM audit_logs
        WHERE entity_type = $1 AND entity_id = $2 ORDER BY occurred_at DESC LIMIT 200`,
      [entityType, entityId],
    );
    const { rows: approvals } = isUuid(entityId)
      ? await app.db.query(
          `SELECT a.*, u.full_name AS decided_by_name FROM approvals a JOIN users u ON u.id = a.decided_by
            WHERE a.entity_type = $1 AND a.entity_id = $2 ORDER BY decided_at DESC`,
          [entityType, entityId],
        )
      : { rows: [] };
    return { data: { audit, approvals } };
  });

  // Lookups used by forms (names only – no PII)
  app.get('/api/lookups/users', async (req) => {
    requireAuth(req);
    const q = z.object({ q: z.string().max(100).optional() }).parse(req.query);
    const { rows } = await app.db.query(
      `SELECT id, full_name FROM users WHERE deleted_at IS NULL AND is_active AND ($1::text IS NULL OR full_name ILIKE '%' || $1 || '%') ORDER BY full_name LIMIT 200`,
      [q.q ?? null],
    );
    return { data: rows, total: rows.length, page: 1, pageSize: 200 };
  });

  // Scoped option lists for dropdowns: minimal fields, always filtered by the caller's data scope
  app.get('/api/lookups/sites', async (req) => {
    const auth = requireAuth(req);
    const q = z.object({ client_id: z.string().uuid().optional(), q: z.string().max(100).optional() }).parse(req.query);
    const params: unknown[] = [];
    const scope = scopeSql({ site: 't.id' }, auth, params);
    params.push(q.client_id ?? null);
    const pClient = `$${params.length}`;
    params.push(q.q ?? null);
    const pQ = `$${params.length}`;
    const { rows } = await app.db.query(
      `SELECT t.id, t.code, t.name, t.client_id FROM sites t
        WHERE t.deleted_at IS NULL AND ${scope}
          AND (${pClient}::uuid IS NULL OR t.client_id = ${pClient}::uuid)
          AND (${pQ}::text IS NULL OR t.name ILIKE '%' || ${pQ}::text || '%' OR t.code ILIKE '%' || ${pQ}::text || '%')
        ORDER BY t.code LIMIT 500`,
      params,
    );
    return { data: rows, total: rows.length, page: 1, pageSize: 500 };
  });

  app.get('/api/lookups/employees', async (req) => {
    const auth = requireAuth(req);
    const q = z.object({ status: z.string().max(60).optional(), q: z.string().max(100).optional() }).parse(req.query);
    const params: unknown[] = [];
    const scope = scopeSql({ site: 't.home_site_id', employee: 't.id' }, auth, params);
    params.push(q.status ? q.status.split(',') : null);
    const pStatus = `$${params.length}`;
    params.push(q.q ?? null);
    const pQ = `$${params.length}`;
    const { rows } = await app.db.query(
      `SELECT t.id, t.employee_code, t.first_name || ' ' || t.last_name AS full_name, t.home_site_id, t.status FROM employees t
        WHERE t.deleted_at IS NULL AND ${scope}
          AND (${pStatus}::text[] IS NULL OR t.status = ANY(${pStatus}::text[]))
          AND (${pQ}::text IS NULL OR t.employee_code ILIKE '%' || ${pQ}::text || '%' OR t.first_name ILIKE '%' || ${pQ}::text || '%')
        ORDER BY t.employee_code LIMIT 1000`,
      params,
    );
    return { data: rows, total: rows.length, page: 1, pageSize: 1000 };
  });

  app.get('/api/lookups/roles', async (req) => {
    requireAuth(req);
    const { rows } = await app.db.query(`SELECT id, code, name_th, name_en, data_scope FROM roles ORDER BY sort_order`);
    return { data: rows };
  });
}
