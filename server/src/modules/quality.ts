import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound, unprocessable } from '../lib/errors.js';
import { assertPerm, assertSiteAccess } from '../lib/rbac.js';
import { defineResource, fetchScoped, registerResource, reasonSchema, zDate, zDateTime, zMoney, zOptDate, zOptText, zOptUuid, zReq, zUuid } from '../lib/resource.js';
import { registerTransition } from '../lib/workflow.js';

const docNo = async (db: pg.PoolClient, type: string) => {
  const { rows } = await db.query(`SELECT next_doc_no($1,$1,to_char(now(),'YYYYMM')) AS no`, [type]);
  return rows[0].no as string;
};

const checklistItem = z.object({
  item: z.string().trim().min(1).max(300),
  passed: z.boolean(),
  score: z.coerce.number().min(0).max(100).optional(),
  note: z.string().max(1000).optional(),
});

/** Score = % of passed checklist items unless explicit scores provided (average). */
export function scoreChecklist(items: z.infer<typeof checklistItem>[]): number | null {
  if (!items.length) return null;
  if (items.every((i) => i.score !== undefined)) return Math.round((items.reduce((a, i) => a + (i.score ?? 0), 0) / items.length) * 100) / 100;
  return Math.round((items.filter((i) => i.passed).length / items.length) * 10000) / 100;
}

export const inspectionsDef = defineResource({
  name: 'inspections',
  table: 'inspections',
  perms: { read: 'inspections:read', write: 'inspections:write' },
  createSchema: z.object({
    site_id: zUuid,
    inspection_type: z.enum(['site_audit', 'surprise', 'uniform', 'attendance', 'patrol', 'report_accuracy', 'client_complaint']),
    inspected_at: zDateTime.optional(),
    checklist: z.array(checklistItem).max(100).default([]),
    score: z.coerce.number().min(0).max(100).nullish(),
    findings: zOptText(5000),
  }),
  select: 's.name AS site_name, u.full_name AS inspector_name, (SELECT count(*)::int FROM corrective_actions c WHERE c.inspection_id = t.id) AS ca_count',
  joins: 'JOIN sites s ON s.id = t.site_id LEFT JOIN users u ON u.id = t.inspector_user_id',
  search: ['inspection_no', 'findings', 's.name'],
  sortable: ['inspected_at', 'score', 'status'],
  filters: { site_id: 'site_id', status: 'status', inspection_type: 'inspection_type' },
  dateFilter: 'inspected_at',
  defaultSort: 't.inspected_at DESC',
  scope: { site: 't.site_id' },
  stamp: { created: 'created_by' },
  canUpdate: (r) => (r.status !== 'draft' ? 'ผลตรวจที่ส่งแล้วแก้ไขไม่ได้' : null),
  beforeWrite: async (ctx, data, existing) => {
    if (!existing) {
      data.inspection_no = await docNo(ctx.db, 'QC');
      data.inspector_user_id = ctx.auth.userId;
    }
    if (Array.isArray(data.checklist)) {
      if (data.score === undefined || data.score === null) data.score = scoreChecklist(data.checklist as z.infer<typeof checklistItem>[]);
      data.checklist = JSON.stringify(data.checklist);
    }
    return data;
  },
});

export const correctiveDef = defineResource({
  name: 'corrective-actions',
  table: 'corrective_actions',
  perms: { read: 'corrective:read', write: 'corrective:write' },
  createSchema: z.object({
    site_id: zUuid,
    inspection_id: zOptUuid,
    incident_id: zOptUuid,
    title: zReq(),
    description: zOptText(5000),
    owner_user_id: zOptUuid,
    due_date: zDate,
    follow_up_date: zOptDate,
  }),
  updateSchema: z
    .object({
      title: zReq(),
      description: zOptText(5000),
      owner_user_id: zOptUuid,
      due_date: zDate,
      follow_up_date: zOptDate,
      evidence_note: zOptText(5000),
    })
    .partial(),
  select: `s.name AS site_name, u.full_name AS owner_name, i.inspection_no, inc.incident_no,
           (SELECT count(*)::int FROM attachments a WHERE a.entity_type = 'corrective-actions' AND a.entity_id = t.id AND a.deleted_at IS NULL) AS evidence_count,
           (t.due_date < current_date AND t.status NOT IN ('closed','cancelled')) AS is_overdue`,
  joins: `JOIN sites s ON s.id = t.site_id LEFT JOIN users u ON u.id = t.owner_user_id LEFT JOIN inspections i ON i.id = t.inspection_id
          LEFT JOIN incidents inc ON inc.id = t.incident_id`,
  search: ['ca_no', 'title', 's.name'],
  sortable: ['due_date', 'status', 'created_at'],
  filters: { site_id: 'site_id', status: 'status', inspection_id: 'inspection_id', incident_id: 'incident_id' },
  dateFilter: 'due_date',
  defaultSort: 't.due_date',
  scope: { site: 't.site_id' },
  stamp: { created: 'created_by' },
  canUpdate: (r) => (['closed', 'cancelled'].includes(String(r.status)) ? 'Corrective Action ปิด/ยกเลิกแล้ว' : null),
  beforeWrite: async (ctx, data, existing) => {
    if (!existing) data.ca_no = await docNo(ctx.db, 'CA');
    return data;
  },
});

export const equipmentDef = defineResource({
  name: 'equipment',
  table: 'equipment',
  perms: { read: 'equipment:read', write: 'equipment:write', delete: 'equipment:write', export: 'equipment:read' },
  createSchema: z.object({
    asset_code: zReq(40),
    category: z.enum(['radio', 'phone', 'flashlight', 'baton_light', 'reflective_vest', 'uniform', 'guard_scan', 'access_card', 'key', 'first_aid', 'other']),
    name: zReq(),
    serial_no: zOptText(80),
    size: zOptText(20),
    site_id: zOptUuid,
    purchase_date: zOptDate,
    cost: zMoney.nullish(),
    notes: zOptText(1000),
  }),
  updateSchema: z
    .object({
      name: zReq(),
      serial_no: zOptText(80),
      size: zOptText(20),
      site_id: zOptUuid,
      purchase_date: zOptDate,
      cost: zMoney.nullish(),
      notes: zOptText(1000),
    })
    .partial(),
  select: `s.name AS site_name, ea.id AS open_assignment_id, ea.assigned_at, (e.first_name || ' ' || e.last_name) AS holder_name, e.employee_code AS holder_code`,
  joins: `LEFT JOIN sites s ON s.id = t.site_id LEFT JOIN equipment_assignments ea ON ea.equipment_id = t.id AND ea.returned_at IS NULL
          LEFT JOIN employees e ON e.id = ea.employee_id`,
  search: ['asset_code', 'name', 'serial_no'],
  sortable: ['asset_code', 'category', 'status'],
  filters: { status: 'status', category: 'category', site_id: 'site_id' },
  defaultSort: 't.asset_code',
  scope: 'global',
  stamp: { created: 'created_by' },
  canDelete: (r) => (r.status !== 'in_stock' && r.status !== 'retired' ? 'ลบได้เฉพาะอุปกรณ์ที่อยู่ในคลังหรือปลดระวางแล้ว' : null),
});

export const assignmentsDef = defineResource({
  name: 'equipment-assignments',
  table: 'equipment_assignments',
  perms: { read: 'equipment:read', write: 'equipment:write' },
  createSchema: z.object({}),
  select: `q.asset_code, q.name AS equipment_name, q.category, (e.first_name || ' ' || e.last_name) AS employee_name, e.employee_code, s.name AS site_name,
           au.full_name AS assigned_by_name, ru.full_name AS received_by_name`,
  joins: `JOIN equipment q ON q.id = t.equipment_id LEFT JOIN employees e ON e.id = t.employee_id LEFT JOIN sites s ON s.id = t.site_id
          LEFT JOIN users au ON au.id = t.assigned_by LEFT JOIN users ru ON ru.id = t.received_by`,
  filters: { equipment_id: 'equipment_id', employee_id: 'employee_id', site_id: 'site_id' },
  dateFilter: 'assigned_at',
  defaultSort: 't.assigned_at DESC',
  scope: 'global',
});

export async function qualityRoutes(app: FastifyInstance) {
  registerResource(app, inspectionsDef);
  registerResource(app, correctiveDef);
  registerResource(app, equipmentDef);
  registerResource(app, assignmentsDef, { create: false, update: false });

  registerTransition(app, inspectionsDef, 'submit', { perm: 'inspections:write', action: 'submit', from: ['draft'], to: 'submitted' });
  registerTransition(app, inspectionsDef, 'close', { perm: 'inspections:write', action: 'close', from: ['submitted'], to: 'closed' });

  registerTransition(app, correctiveDef, 'start', { perm: 'corrective:write', action: 'start', from: ['open'], to: 'in_progress', recordApproval: false });
  registerTransition(app, correctiveDef, 'request-verification', {
    perm: 'corrective:write',
    action: 'request_verification',
    from: ['open', 'in_progress'],
    to: 'pending_verification',
    body: z.object({ evidence_note: z.string().trim().min(3, 'กรุณาบันทึกหลักฐาน').max(5000), reason: z.string().optional() }),
    set: (_r, b) => ({ evidence_note: b.evidence_note }),
  });
  registerTransition(app, correctiveDef, 'reopen', {
    perm: 'corrective:close',
    action: 'reopen',
    from: ['pending_verification'],
    to: 'in_progress',
    requireReason: true,
  });
  // DB trigger additionally refuses closing without evidence attachment + evidence note
  registerTransition(app, correctiveDef, 'close', {
    perm: 'corrective:close',
    action: 'close',
    from: ['pending_verification'],
    to: 'closed',
    validate: (row) => {
      if (!(Number(row.evidence_count) > 0) || !row.evidence_note) {
        throw unprocessable('ไม่สามารถปิดได้ ต้องแนบไฟล์หลักฐานและบันทึกหลักฐานก่อน');
      }
    },
    set: (_r, _b, auth) => ({ closed_by: auth.userId, closed_at: new Date() }),
  });
  registerTransition(app, correctiveDef, 'cancel', {
    perm: 'corrective:close',
    action: 'cancel',
    from: ['open', 'in_progress', 'pending_verification'],
    to: 'cancelled',
    requireReason: true,
  });

  // ---------- Equipment issue / return / status ----------
  app.post('/api/equipment/:id/assign', async (req, reply) => {
    const auth = assertPerm(req, 'equipment:write');
    const { id } = req.params as { id: string };
    const body = z
      .object({ employee_id: zOptUuid, site_id: zOptUuid, expected_return: zOptDate, notes: zOptText(1000) })
      .refine((v) => v.employee_id || v.site_id, { message: 'ต้องระบุพนักงานหรือหน่วยงาน', path: ['employee_id'] })
      .parse(req.body ?? {});
    if (body.site_id) assertSiteAccess(auth, body.site_id);
    return withTx(app.db, async (db) => {
      const eq = await fetchScoped(db, equipmentDef, auth, id, true);
      if (!eq) throw notFound();
      if (eq.status !== 'in_stock') throw unprocessable(`อุปกรณ์สถานะ ${eq.status} ไม่สามารถเบิกจ่ายได้`);
      if (body.employee_id) {
        const { rows } = await db.query(`SELECT status FROM employees WHERE id = $1 AND deleted_at IS NULL`, [body.employee_id]);
        if (rows[0]?.status !== 'active') throw badRequest('พนักงานไม่อยู่ในสถานะปฏิบัติงาน');
      }
      const { rows } = await db.query(
        `INSERT INTO equipment_assignments (equipment_id, employee_id, site_id, assigned_by, expected_return, notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [id, body.employee_id ?? null, body.site_id ?? null, auth.userId, body.expected_return ?? null, body.notes ?? null],
      );
      await db.query(`UPDATE equipment SET status = 'assigned', site_id = coalesce($2, site_id) WHERE id = $1`, [id, body.site_id ?? null]);
      await writeAudit(db, req, { action: 'assign', entityType: 'equipment', entityId: id, oldValues: { status: eq.status }, newValues: rows[0] });
      reply.status(201); // sent by Fastify after withTx() has committed (R-17)
      return { data: rows[0] };
    });
  });

  app.post('/api/equipment/:id/return', async (req) => {
    const auth = assertPerm(req, 'equipment:write');
    const { id } = req.params as { id: string };
    const body = z.object({ condition: z.enum(['good', 'damaged', 'lost']), notes: zOptText(1000) }).parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const eq = await fetchScoped(db, equipmentDef, auth, id, true);
      if (!eq) throw notFound();
      const { rows } = await db.query(`SELECT * FROM equipment_assignments WHERE equipment_id = $1 AND returned_at IS NULL FOR UPDATE`, [id]);
      if (!rows[0]) throw unprocessable('อุปกรณ์นี้ไม่ได้ถูกเบิกจ่ายอยู่');
      await db.query(
        `UPDATE equipment_assignments SET returned_at = now(), returned_condition = $2, received_by = $3, notes = coalesce(notes || ' | ', '') || coalesce($4, '') WHERE id = $1`,
        [rows[0].id, body.condition, auth.userId, body.notes ?? null],
      );
      const next = body.condition === 'good' ? 'in_stock' : body.condition === 'damaged' ? 'repair' : 'lost';
      await db.query(`UPDATE equipment SET status = $2 WHERE id = $1`, [id, next]);
      await writeAudit(db, req, { action: 'return', entityType: 'equipment', entityId: id, oldValues: { status: eq.status }, newValues: { status: next, condition: body.condition } });
      return { data: { status: next } };
    });
  });

  app.post('/api/equipment/:id/status', async (req) => {
    const auth = assertPerm(req, 'equipment:write');
    const { id } = req.params as { id: string };
    const body = z.object({ status: z.enum(['in_stock', 'repair', 'lost', 'retired']) }).merge(reasonSchema).parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const eq = await fetchScoped(db, equipmentDef, auth, id, true);
      if (!eq) throw notFound();
      if (eq.status === 'assigned') throw unprocessable('อุปกรณ์ถูกเบิกจ่ายอยู่ ต้องรับคืนก่อน');
      if (eq.status === 'retired') throw unprocessable('อุปกรณ์ปลดระวางแล้ว');
      await db.query(`UPDATE equipment SET status = $2 WHERE id = $1`, [id, body.status]);
      await writeAudit(db, req, { action: 'status_change', entityType: 'equipment', entityId: id, oldValues: { status: eq.status }, newValues: { status: body.status }, reason: body.reason });
      return { data: { status: body.status } };
    });
  });
}
