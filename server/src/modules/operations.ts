import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import { diff, recordApproval, writeAudit } from '../lib/audit.js';
import { badRequest, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { assertPerm, assertSiteAccess, hasPerm } from '../lib/rbac.js';
import {
  type HookCtx,
  cleanRow,
  defineResource,
  fetchScoped,
  registerResource,
  zDate,
  zDateTime,
  zLat,
  zLng,
  zOptText,
  zOptUuid,
  zReq,
  zUuid,
} from '../lib/resource.js';
import { randomToken } from '../lib/crypto.js';
import { registerTransition } from '../lib/workflow.js';

type Row = Record<string, unknown>;

const docNo = async (db: pg.PoolClient, type: string, date: string) => {
  const { rows } = await db.query(`SELECT next_doc_no($1,$1,$2) AS no`, [type, date.slice(0, 7).replace('-', '')]);
  return rows[0].no as string;
};

export const routesDef = defineResource({
  name: 'patrol-routes',
  table: 'patrol_routes',
  perms: { read: 'patrol:read', write: 'patrol:write', delete: 'patrol:write' },
  createSchema: z.object({
    site_id: zUuid,
    name: zReq(),
    description: zOptText(500),
    frequency_minutes: z.coerce.number().int().min(10).max(1440).default(120),
    is_active: z.boolean().default(true),
  }),
  select: `s.name AS site_name, (SELECT count(*)::int FROM patrol_points p WHERE p.route_id = t.id AND p.is_active) AS point_count`,
  joins: 'JOIN sites s ON s.id = t.site_id',
  search: ['name', 's.name'],
  filters: { site_id: 'site_id', is_active: 'is_active' },
  defaultSort: 's.code, t.name',
  scope: { site: 't.site_id' },
});

export const pointsDef = defineResource({
  name: 'patrol-points',
  table: 'patrol_points',
  perms: { read: 'patrol:read', write: 'patrol:write', delete: 'patrol:write' },
  createSchema: z.object({
    route_id: zUuid,
    code: zReq(30),
    name: zReq(),
    latitude: zLat,
    longitude: zLng,
    sequence: z.coerce.number().int().min(1).max(500).default(1),
    is_active: z.boolean().default(true),
  }),
  select: 'r.name AS route_name, s.name AS site_name',
  joins: 'JOIN patrol_routes r ON r.id = t.route_id JOIN sites s ON s.id = t.site_id',
  filters: { route_id: 'route_id', site_id: 'site_id' },
  defaultSort: 't.route_id, t.sequence',
  scope: { site: 't.site_id' },
  beforeWrite: async (ctx: HookCtx, data, existing) => {
    if (!existing) {
      const { rows } = await ctx.db.query(`SELECT site_id FROM patrol_routes WHERE id = $1`, [data.route_id]);
      if (!rows[0]) throw badRequest('ไม่พบเส้นทาง', { field: 'route_id' });
      assertSiteAccess(ctx.auth, rows[0].site_id);
      data.site_id = rows[0].site_id;
      data.qr_code = `RSC-PP-${randomToken(9)}`;
    }
    delete data.route_id_override;
    return data;
  },
});

export const patrolLogsDef = defineResource({
  name: 'patrol-logs',
  table: 'patrol_logs',
  perms: { read: 'patrol:read', write: 'patrol:scan' },
  createSchema: z.object({}),
  select: `p.code AS point_code, p.name AS point_name, r.name AS route_name, s.name AS site_name,
           (e.first_name || ' ' || e.last_name) AS employee_name`,
  joins: `JOIN patrol_points p ON p.id = t.point_id JOIN patrol_routes r ON r.id = t.route_id JOIN sites s ON s.id = t.site_id
          LEFT JOIN employees e ON e.id = t.employee_id`,
  filters: { site_id: 'site_id', route_id: 'route_id', result: 'result', employee_id: 'employee_id' },
  dateFilter: 'scanned_at',
  defaultSort: 't.scanned_at DESC',
  scope: { site: 't.site_id' },
});

export const dailyReportsDef = defineResource({
  name: 'daily-reports',
  table: 'daily_reports',
  perms: { read: 'reports:read', write: 'reports:write' },
  createSchema: z.object({
    site_id: zUuid,
    report_date: zDate,
    shift_id: zOptUuid,
    manpower_planned: z.coerce.number().int().min(0).max(1000).default(0),
    manpower_actual: z.coerce.number().int().min(0).max(1000).default(0),
    summary: zReq(5000),
    issues: zOptText(5000),
    weather: zOptText(100),
  }),
  select: 's.name AS site_name, sh.name AS shift_name, u.full_name AS submitted_by_name',
  joins: 'JOIN sites s ON s.id = t.site_id LEFT JOIN shifts sh ON sh.id = t.shift_id LEFT JOIN users u ON u.id = t.submitted_by',
  search: ['report_no', 'summary', 's.name'],
  sortable: ['report_date', 'status'],
  filters: { site_id: 'site_id', status: 'status' },
  dateFilter: 'report_date',
  defaultSort: 't.report_date DESC',
  scope: { site: 't.site_id' },
  stamp: { created: 'created_by' },
  canUpdate: (r) => (r.status !== 'draft' ? 'รายงานที่ส่งแล้วแก้ไขไม่ได้' : null),
  beforeWrite: async (ctx, data, existing) => {
    if (!existing) data.report_no = await docNo(ctx.db, 'DR', String(data.report_date));
    return data;
  },
});

const INCIDENT_FLOW = ['reported', 'acknowledged', 'responding', 'controlled', 'investigating', 'closed'] as const;

const incidentFields = {
  site_id: zUuid,
  title: zReq(),
  category: z.enum(['theft', 'intrusion', 'fire', 'accident', 'medical', 'vandalism', 'dispute', 'suspicious', 'equipment', 'alarm', 'other']),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  occurred_at: zDateTime,
  location_text: zOptText(300),
  latitude: zLat,
  longitude: zLng,
  description: zReq(5000),
  people_involved: zOptText(2000),
  response_taken: zOptText(5000),
  root_cause: zOptText(5000),
  corrective_action: zOptText(5000),
  police_report_no: zOptText(60),
};

export const incidentsDef = defineResource({
  name: 'incidents',
  table: 'incidents',
  perms: { read: 'incidents:read', write: 'incidents:report', export: 'incidents:read' },
  createSchema: z.object(incidentFields).refine((v) => new Date(v.occurred_at).getTime() <= Date.now() + 5 * 60_000, {
    message: 'เวลาเกิดเหตุต้องไม่อยู่ในอนาคต',
    path: ['occurred_at'],
  }),
  updateSchema: z.object(incidentFields).omit({ site_id: true }).partial(),
  select: `s.name AS site_name, s.code AS site_code, ru.full_name AS reported_by_name, cu.full_name AS closed_by_name`,
  joins: 'JOIN sites s ON s.id = t.site_id LEFT JOIN users ru ON ru.id = t.reported_by LEFT JOIN users cu ON cu.id = t.closed_by',
  search: ['incident_no', 'title', 'description', 's.name'],
  sortable: ['occurred_at', 'severity', 'status', 'incident_no'],
  filters: { site_id: 'site_id', status: 'status', severity: 'severity', category: 'category' },
  dateFilter: 'occurred_at',
  defaultSort: 't.occurred_at DESC',
  scope: { site: 't.site_id' },
  stamp: { created: 'reported_by' },
  canUpdate: (r) => (r.status === 'closed' ? 'เหตุการณ์ปิดแล้ว ห้ามแก้ไข' : null),
  beforeWrite: async (ctx, data, existing) => {
    if (existing && !hasPerm(ctx.auth, 'incidents:manage') && existing.reported_by !== ctx.auth.userId) {
      throw forbidden('แก้ไขได้เฉพาะผู้แจ้งหรือผู้มีสิทธิ์จัดการเหตุการณ์');
    }
    if (!existing) data.incident_no = await docNo(ctx.db, 'INC', new Date().toISOString().slice(0, 10));
    return data;
  },
  afterWrite: async (ctx, row, existing) => {
    if (!existing) {
      await ctx.db.query(`INSERT INTO incident_actions (incident_id, action_type, to_status, note, created_by) VALUES ($1,'status_change','reported',$2,$3)`, [
        row.id,
        'แจ้งเหตุ',
        ctx.auth.userId,
      ]);
      if (row.severity === 'critical' || row.severity === 'high') {
        await ctx.db.query(
          `INSERT INTO notifications (permission, site_id, type, severity, title, body, entity_type, entity_id, dedupe_key)
           VALUES ('incidents:manage', $1, 'incident', 'critical', $2, $3, 'incidents', $4, $5) ON CONFLICT DO NOTHING`,
          [row.site_id, `เหตุการณ์ระดับ ${row.severity}: ${row.title}`, `${row.site_name} • ${row.incident_no}`, row.id, `incident:${row.id}`],
        );
      }
    }
  },
});

export const handoversDef = defineResource({
  name: 'handovers',
  table: 'handovers',
  perms: { read: 'reports:read', write: 'reports:write' },
  createSchema: z.object({
    site_id: zUuid,
    handover_at: zDateTime.optional(),
    from_shift_id: zOptUuid,
    to_shift_id: zOptUuid,
    from_employee_id: zOptUuid,
    to_employee_id: zOptUuid,
    summary: zReq(5000),
    pending_issues: zOptText(5000),
    equipment_ok: z.boolean().default(true),
    keys_ok: z.boolean().default(true),
  }),
  select: `s.name AS site_name, (fe.first_name || ' ' || fe.last_name) AS from_employee_name, (te.first_name || ' ' || te.last_name) AS to_employee_name,
           fs.code AS from_shift_code, ts.code AS to_shift_code`,
  joins: `JOIN sites s ON s.id = t.site_id LEFT JOIN employees fe ON fe.id = t.from_employee_id LEFT JOIN employees te ON te.id = t.to_employee_id
          LEFT JOIN shifts fs ON fs.id = t.from_shift_id LEFT JOIN shifts ts ON ts.id = t.to_shift_id`,
  filters: { site_id: 'site_id', status: 'status' },
  dateFilter: 'handover_at',
  defaultSort: 't.handover_at DESC',
  scope: { site: 't.site_id' },
  stamp: { created: 'created_by' },
  canUpdate: (r) => (r.status !== 'pending' ? 'ส่งมอบเวรที่รับแล้วแก้ไขไม่ได้' : null),
});

export const siteLogsDef = defineResource({
  name: 'site-logs',
  table: 'site_logs',
  perms: { read: 'reports:read', write: 'reports:write' },
  createSchema: z.object({
    site_id: zUuid,
    log_type: z.enum(['visitor', 'vehicle', 'contractor', 'key', 'parcel', 'lost_found', 'drill']),
    logged_at: zDateTime.optional(),
    subject_name: zReq(),
    company: zOptText(200),
    id_card_last4: z
      .string()
      .regex(/^\d{4}$/, 'ระบุเลขบัตร 4 หลักท้ายเท่านั้น')
      .nullish()
      .or(z.literal('').transform(() => null)),
    vehicle_plate: zOptText(30),
    purpose: zOptText(500),
    host_name: zOptText(200),
    item_description: zOptText(1000),
    time_in: zDateTime.nullish(),
    time_out: zDateTime.nullish(),
    notes: zOptText(1000),
  }),
  select: 's.name AS site_name, u.full_name AS recorded_by_name',
  joins: 'JOIN sites s ON s.id = t.site_id LEFT JOIN users u ON u.id = t.recorded_by',
  search: ['subject_name', 'company', 'vehicle_plate', 'item_description'],
  filters: { site_id: 'site_id', log_type: 'log_type', status: 'status' },
  dateFilter: 'logged_at',
  defaultSort: 't.logged_at DESC',
  scope: { site: 't.site_id' },
  stamp: { created: 'recorded_by' },
  canUpdate: (r) => (r.status === 'closed' ? 'รายการที่ปิดแล้วแก้ไขไม่ได้' : null),
});

export async function operationsRoutes(app: FastifyInstance) {
  registerResource(app, routesDef);
  registerResource(app, pointsDef);
  registerResource(app, patrolLogsDef, { create: false, update: false });
  registerResource(app, dailyReportsDef);
  registerResource(app, incidentsDef);
  registerResource(app, handoversDef);
  registerResource(app, siteLogsDef);

  // ---------- Patrol scan ----------
  app.post('/api/patrol/scan', async (req, reply) => {
    const auth = assertPerm(req, 'patrol:scan');
    const body = z
      .object({
        qr_code: z.string().trim().min(4).max(80),
        latitude: zLat,
        longitude: zLng,
        result: z.enum(['normal', 'issue']).default('normal'),
        note: zOptText(1000),
        client_ref: z.string().uuid().optional(),
        captured_at: zDateTime.optional(),
      })
      .refine((v) => v.result === 'normal' || !!v.note, { message: 'กรุณาระบุรายละเอียดเมื่อพบปัญหา', path: ['note'] })
      .parse(req.body ?? {});
    if (body.client_ref) {
      const { rows } = await app.db.query(`SELECT * FROM patrol_logs WHERE client_ref = $1`, [body.client_ref]);
      if (rows[0]) return reply.status(200).send({ data: rows[0], duplicate: true });
    }
    const { rows: pts } = await app.db.query(`SELECT p.*, r.name AS route_name FROM patrol_points p JOIN patrol_routes r ON r.id = p.route_id WHERE p.qr_code = $1 AND p.is_active`, [
      body.qr_code,
    ]);
    const pt = pts[0];
    if (!pt) throw notFound('ไม่พบจุดตรวจจาก QR นี้');
    assertSiteAccess(auth, pt.site_id);
    const scannedAt = body.captured_at ? new Date(body.captured_at) : new Date();
    if (scannedAt.getTime() > Date.now() + 120_000 || Date.now() - scannedAt.getTime() > 72 * 3600_000) throw badRequest('เวลาการสแกนไม่ถูกต้อง');
    const { rows } = await app.db.query(
      `INSERT INTO patrol_logs (route_id, point_id, site_id, employee_id, scanned_at, latitude, longitude, method, result, note, client_ref, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'qr',$8,$9,$10,$11) RETURNING *`,
      [pt.route_id, pt.id, pt.site_id, auth.scope.employeeId, scannedAt, body.latitude ?? null, body.longitude ?? null, body.result, body.note ?? null, body.client_ref ?? null, auth.userId],
    );
    await writeAudit(app.db, req, { action: 'patrol_scan', entityType: 'patrol-logs', entityId: rows[0].id, newValues: rows[0] });
    return reply.status(201).send({ data: { ...rows[0], point_name: pt.name, route_name: pt.route_name } });
  });

  // Patrol compliance per route for a day: expected rounds vs completed
  app.get('/api/patrol/compliance', async (req) => {
    const auth = assertPerm(req, 'patrol:read');
    const q = z.object({ site_id: zUuid, date: zDate }).parse(req.query);
    assertSiteAccess(auth, q.site_id);
    const { rows } = await app.db.query(
      `SELECT r.id, r.name, r.frequency_minutes,
              (SELECT count(*)::int FROM patrol_points p WHERE p.route_id = r.id AND p.is_active) AS points,
              (1440 / r.frequency_minutes)::int AS expected_rounds,
              (SELECT count(*)::int FROM patrol_logs l WHERE l.route_id = r.id AND l.scanned_at >= $2::date AND l.scanned_at < $2::date + 1) AS scans,
              (SELECT count(*)::int FROM patrol_logs l WHERE l.route_id = r.id AND l.result = 'issue' AND l.scanned_at >= $2::date AND l.scanned_at < $2::date + 1) AS issues
         FROM patrol_routes r WHERE r.site_id = $1 AND r.is_active ORDER BY r.name`,
      [q.site_id, q.date],
    );
    return {
      data: rows.map((r) => ({
        ...r,
        expected_scans: r.expected_rounds * r.points,
        compliance_pct: r.points ? Math.min(100, Math.round((r.scans / (r.expected_rounds * r.points)) * 100)) : 0,
      })),
    };
  });

  // ---------- Daily report workflow ----------
  registerTransition(app, dailyReportsDef, 'submit', {
    perm: 'reports:write',
    action: 'submit',
    from: ['draft'],
    to: 'submitted',
    set: (_r, _b, auth) => ({ submitted_by: auth.userId, submitted_at: new Date() }),
  });
  registerTransition(app, dailyReportsDef, 'acknowledge', {
    perm: 'reports:acknowledge',
    action: 'acknowledge',
    from: ['submitted'],
    to: 'acknowledged',
    set: (_r, _b, auth) => ({ acknowledged_by: auth.userId, acknowledged_at: new Date() }),
  });

  // ---------- Incident lifecycle ----------
  app.post('/api/incidents/:id/status', async (req) => {
    const auth = assertPerm(req, 'incidents:manage');
    const { id } = req.params as { id: string };
    const body = z
      .object({
        to_status: z.enum(INCIDENT_FLOW),
        note: z.string().trim().min(3, 'กรุณาระบุรายละเอียดอย่างน้อย 3 ตัวอักษร').max(2000),
        root_cause: zOptText(5000),
        corrective_action: zOptText(5000),
        response_taken: zOptText(5000),
      })
      .parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const inc = await fetchScoped(db, incidentsDef, auth, id, true);
      if (!inc) throw notFound();
      const fromIdx = INCIDENT_FLOW.indexOf(inc.status as (typeof INCIDENT_FLOW)[number]);
      const toIdx = INCIDENT_FLOW.indexOf(body.to_status);
      if (toIdx <= fromIdx) throw unprocessable('เปลี่ยนสถานะได้เฉพาะไปข้างหน้าเท่านั้น');
      const updates: Row = { status: body.to_status };
      if (body.response_taken) updates.response_taken = body.response_taken;
      if (body.root_cause) updates.root_cause = body.root_cause;
      if (body.corrective_action) updates.corrective_action = body.corrective_action;
      if (inc.status === 'reported') {
        updates.acknowledged_by = auth.userId;
        updates.acknowledged_at = new Date();
      }
      if (body.to_status === 'closed') {
        if (!hasPerm(auth, 'incidents:close')) throw forbidden('การปิดเหตุการณ์ต้องได้รับอนุมัติจากผู้มีสิทธิ์ปิดเหตุการณ์');
        if (!(updates.root_cause ?? inc.root_cause) || !(updates.corrective_action ?? inc.corrective_action)) {
          throw unprocessable('ต้องระบุสาเหตุ (Root Cause) และการแก้ไข (Corrective Action) ก่อนปิดเหตุการณ์');
        }
        updates.closed_by = auth.userId;
        updates.closed_at = new Date();
        updates.close_note = body.note;
      }
      const keys = Object.keys(updates);
      await db.query(`UPDATE incidents SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => updates[k])]);
      await db.query(
        `INSERT INTO incident_actions (incident_id, action_type, from_status, to_status, note, created_by) VALUES ($1,'status_change',$2,$3,$4,$5)`,
        [id, inc.status, body.to_status, body.note, auth.userId],
      );
      if (body.to_status === 'closed') {
        await recordApproval(db, { entityType: 'incidents', entityId: id, action: 'close', fromStatus: String(inc.status), toStatus: 'closed', userId: auth.userId, comment: body.note });
      }
      const after = await fetchScoped(db, incidentsDef, auth, id);
      const d = diff(inc, after);
      await writeAudit(db, req, { action: body.to_status === 'closed' ? 'close' : 'status_change', entityType: 'incidents', entityId: id, oldValues: d.old, newValues: d.new, reason: body.note });
      return { data: cleanRow(incidentsDef, after!, auth, app) };
    });
  });

  app.post('/api/incidents/:id/actions', async (req, reply) => {
    const auth = assertPerm(req, ['incidents:report', 'incidents:manage']);
    const { id } = req.params as { id: string };
    const body = z
      .object({ action_type: z.enum(['note', 'response', 'evidence', 'escalation']), note: z.string().trim().min(2).max(5000) })
      .parse(req.body ?? {});
    const inc = await fetchScoped(app.db, incidentsDef, auth, id);
    if (!inc) throw notFound();
    if (inc.status === 'closed') throw unprocessable('เหตุการณ์ปิดแล้ว');
    const { rows } = await app.db.query(
      `INSERT INTO incident_actions (incident_id, action_type, note, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [id, body.action_type, body.note, auth.userId],
    );
    await writeAudit(app.db, req, { action: 'add_action', entityType: 'incidents', entityId: id, newValues: rows[0] });
    return reply.status(201).send({ data: rows[0] });
  });

  app.get('/api/incidents/:id/timeline', async (req) => {
    const auth = assertPerm(req, 'incidents:read');
    const { id } = req.params as { id: string };
    if (!(await fetchScoped(app.db, incidentsDef, auth, id))) throw notFound();
    const { rows } = await app.db.query(
      `SELECT a.*, u.full_name AS created_by_name FROM incident_actions a LEFT JOIN users u ON u.id = a.created_by WHERE a.incident_id = $1 ORDER BY a.created_at`,
      [id],
    );
    return { data: rows };
  });

  // ---------- Handover & site log workflow ----------
  registerTransition(app, handoversDef, 'accept', {
    perm: 'reports:write',
    action: 'accept',
    from: ['pending'],
    to: 'accepted',
    validate: (row, _b, auth) => {
      if (row.created_by === auth.userId && !hasPerm(auth, 'reports:acknowledge')) throw unprocessable('ผู้ส่งมอบไม่สามารถรับมอบเวรของตนเองได้');
    },
    set: (_r, _b, auth) => ({ accepted_by: auth.userId, accepted_at: new Date() }),
  });
  registerTransition(app, siteLogsDef, 'close', {
    perm: 'reports:write',
    action: 'close',
    from: ['open'],
    to: 'closed',
    set: (r) => ({ time_out: r.time_out ?? new Date() }),
    recordApproval: false,
  });
}
