import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import { diff, recordApproval, writeAudit } from '../lib/audit.js';
import { notFound, unprocessable } from '../lib/errors.js';
import { assertPerm } from '../lib/rbac.js';
import {
  defineResource,
  fetchScoped,
  reasonSchema,
  registerResource,
  zDate,
  zEmailOpt,
  zLat,
  zLng,
  zMoney,
  zOptDate,
  zOptText,
  zOptUuid,
  zPhone,
  zReq,
  zUuid,
} from '../lib/resource.js';

const code = z
  .string()
  .trim()
  .min(1, 'จำเป็นต้องระบุ')
  .max(30)
  .regex(/^[A-Za-z0-9_-]+$/, 'ใช้ได้เฉพาะ A-Z 0-9 - _');

export const branchesDef = defineResource({
  name: 'branches',
  table: 'branches',
  perms: { read: ['branches:read', 'sites:read'], write: 'branches:write', delete: 'branches:write' },
  createSchema: z.object({ code, name: zReq(), address: zOptText(500), phone: zPhone, is_active: z.boolean().default(true) }),
  search: ['code', 'name'],
  sortable: ['code', 'name'],
  defaultSort: 't.code',
  scope: 'global',
});

export const clientsDef = defineResource({
  name: 'clients',
  table: 'clients',
  perms: { read: 'clients:read', write: 'clients:write', delete: 'clients:delete', export: 'clients:export' },
  createSchema: z.object({
    code,
    name: zReq(),
    tax_id: z
      .string()
      .trim()
      .regex(/^\d{13}$/, 'เลขประจำตัวผู้เสียภาษีต้องเป็นตัวเลข 13 หลัก')
      .nullish()
      .or(z.literal('').transform(() => null)),
    branch_label: zOptText(100),
    address: zOptText(500),
    phone: zPhone,
    email: zEmailOpt,
    industry: zOptText(100),
    credit_term_days: z.coerce.number().int().min(0).max(365).default(30),
    status: z.enum(['active', 'inactive']).default('active'),
    notes: zOptText(),
  }),
  select: `(SELECT count(*)::int FROM sites s WHERE s.client_id = t.id AND s.deleted_at IS NULL) AS site_count`,
  search: ['code', 'name', 'tax_id', 'phone'],
  sortable: ['code', 'name', 'status', 'created_at'],
  filters: { status: 'status' },
  defaultSort: 't.name',
  scope: { client: 't.id' },
  softDelete: true,
  stamp: { created: 'created_by', updated: 'updated_by' },
  canDelete: (r) => (Number(r.site_count) > 0 ? 'ลูกค้ามีหน่วยงานอยู่ ต้องปิด/ย้ายหน่วยงานก่อน' : null),
  exportColumns: [
    { key: 'code', label: 'รหัส' },
    { key: 'name', label: 'ชื่อลูกค้า' },
    { key: 'tax_id', label: 'เลขผู้เสียภาษี' },
    { key: 'phone', label: 'โทรศัพท์' },
    { key: 'email', label: 'อีเมล' },
    { key: 'credit_term_days', label: 'เครดิต (วัน)' },
    { key: 'status', label: 'สถานะ' },
    { key: 'site_count', label: 'จำนวนหน่วยงาน' },
  ],
});

export const contactsDef = defineResource({
  name: 'client-contacts',
  table: 'client_contacts',
  perms: { read: 'clients:read', write: 'clients:write', delete: 'clients:write' },
  createSchema: z.object({
    client_id: zUuid,
    name: zReq(),
    position: zOptText(100),
    phone: zPhone,
    email: zEmailOpt,
    is_primary: z.boolean().default(false),
  }),
  select: 'c.name AS client_name',
  joins: 'JOIN clients c ON c.id = t.client_id',
  search: ['name', 'phone', 'email'],
  filters: { client_id: 'client_id' },
  defaultSort: 't.is_primary DESC, t.name',
  scope: { client: 't.client_id' },
});

export const sitesDef = defineResource({
  name: 'sites',
  table: 'sites',
  perms: { read: 'sites:read', write: 'sites:write', delete: 'sites:delete', export: 'sites:read' },
  createSchema: z.object({
    code,
    client_id: zUuid,
    branch_id: zOptUuid,
    name: zReq(),
    address: zOptText(500),
    area: zOptText(100),
    latitude: zLat,
    longitude: zLng,
    geofence_radius_m: z.coerce.number().int().min(20).max(5000).default(200),
    required_headcount: z.coerce.number().int().min(0).max(1000).default(0),
    area_manager_user_id: zOptUuid,
    supervisor_user_id: zOptUuid,
    start_date: zOptDate,
    status: z.enum(['preparing', 'active', 'suspended', 'closed']).default('active'),
    notes: zOptText(),
  }),
  select: `c.name AS client_name, b.name AS branch_name, am.full_name AS area_manager_name, sv.full_name AS supervisor_name,
           (SELECT count(*)::int FROM employees e WHERE e.home_site_id = t.id AND e.status = 'active' AND e.deleted_at IS NULL) AS active_guards`,
  joins: `JOIN clients c ON c.id = t.client_id LEFT JOIN branches b ON b.id = t.branch_id
          LEFT JOIN users am ON am.id = t.area_manager_user_id LEFT JOIN users sv ON sv.id = t.supervisor_user_id`,
  search: ['code', 'name', 'c.name', 'area'],
  sortable: ['code', 'name', 'status', 'area', 'created_at'],
  filters: { client_id: 'client_id', status: 'status', area: 'area', branch_id: 'branch_id' },
  defaultSort: 't.code',
  scope: { site: 't.id' },
  softDelete: true,
  stamp: { created: 'created_by', updated: 'updated_by' },
  exportColumns: [
    { key: 'code', label: 'รหัส' },
    { key: 'name', label: 'หน่วยงาน' },
    { key: 'client_name', label: 'ลูกค้า' },
    { key: 'area', label: 'พื้นที่' },
    { key: 'required_headcount', label: 'อัตรากำลังที่ต้องการ' },
    { key: 'active_guards', label: 'พนักงานประจำ' },
    { key: 'status', label: 'สถานะ' },
  ],
});

export const postsDef = defineResource({
  name: 'posts',
  table: 'posts',
  perms: { read: 'sites:read', write: 'sites:write', delete: 'sites:write' },
  createSchema: z.object({
    site_id: zUuid,
    code,
    name: zReq(),
    description: zOptText(500),
    latitude: zLat,
    longitude: zLng,
    is_active: z.boolean().default(true),
  }),
  select: 's.name AS site_name',
  joins: 'JOIN sites s ON s.id = t.site_id',
  search: ['code', 'name'],
  filters: { site_id: 'site_id' },
  defaultSort: 's.code, t.code',
  scope: { site: 't.site_id' },
});

export const shiftsDef = defineResource({
  name: 'shifts',
  table: 'shifts',
  perms: { read: ['schedules:read', 'sites:read', 'reports:read'], write: 'sites:write', delete: 'sites:write' },
  createSchema: z.object({
    code,
    name: zReq(),
    shift_type: z.enum(['day', 'night', 'other']),
    start_time: z.string().regex(/^\d{2}:\d{2}$/, 'รูปแบบเวลา HH:MM'),
    end_time: z.string().regex(/^\d{2}:\d{2}$/, 'รูปแบบเวลา HH:MM'),
    hours: z.coerce.number().min(1).max(24),
    is_active: z.boolean().default(true),
  }),
  search: ['code', 'name'],
  defaultSort: 't.start_time',
  scope: 'global',
});

export const requirementsDef = defineResource({
  name: 'post-requirements',
  table: 'post_shift_requirements',
  perms: { read: ['sites:read', 'schedules:read'], write: 'sites:write', delete: 'sites:write' },
  createSchema: z.object({ post_id: zUuid, shift_id: zUuid, headcount: z.coerce.number().int().min(1).max(50).default(1) }),
  select: 'p.name AS post_name, p.site_id, sh.name AS shift_name',
  joins: 'JOIN posts p ON p.id = t.post_id JOIN shifts sh ON sh.id = t.shift_id',
  filters: { post_id: 'post_id', site_id: 'p.site_id' },
  defaultSort: 'p.code, sh.start_time',
  scope: { site: 'p.site_id' },
});

const contractFields = z.object({
  contract_no: zReq(40),
  client_id: zUuid,
  site_id: zOptUuid,
  title: zReq(),
  start_date: zDate,
  end_date: zDate,
  monthly_value: zMoney,
  guards_count: z.coerce.number().int().min(0).max(1000).default(0),
  billing_day: z.coerce.number().int().min(1).max(31).default(25),
  payment_term_days: z.coerce.number().int().min(0).max(365).default(30),
  penalty_terms: zOptText(2000),
  notes: zOptText(),
});

export const contractsDef = defineResource({
  name: 'contracts',
  table: 'contracts',
  perms: { read: 'contracts:read', write: 'contracts:write', delete: 'contracts:write' },
  createSchema: contractFields.refine((v) => v.end_date >= v.start_date, { message: 'วันสิ้นสุดต้องไม่ก่อนวันเริ่ม', path: ['end_date'] }),
  updateSchema: contractFields.partial(),
  select: 'c.name AS client_name, s.name AS site_name',
  joins: 'JOIN clients c ON c.id = t.client_id LEFT JOIN sites s ON s.id = t.site_id',
  search: ['contract_no', 'title', 'c.name'],
  sortable: ['contract_no', 'start_date', 'end_date', 'status', 'monthly_value'],
  filters: { client_id: 'client_id', site_id: 'site_id', status: 'status' },
  dateFilter: 'start_date',
  defaultSort: 't.start_date DESC',
  scope: { site: 't.site_id', client: 't.client_id' },
  stamp: { created: 'created_by', updated: 'updated_by' },
  canUpdate: (r) => (r.locked_at ? 'สัญญาถูกล็อกแล้ว ให้สร้างเวอร์ชันใหม่' : null),
  canDelete: (r) => (r.status !== 'draft' ? 'ลบได้เฉพาะสัญญาฉบับร่าง' : null),
});

export async function orgRoutes(app: FastifyInstance) {
  registerResource(app, branchesDef);
  registerResource(app, clientsDef);
  registerResource(app, contactsDef);
  registerResource(app, sitesDef);
  registerResource(app, postsDef);
  registerResource(app, shiftsDef);
  registerResource(app, requirementsDef);
  registerResource(app, contractsDef);

  // Activate (approve + lock) a draft contract. Previous active version of same contract_no becomes superseded.
  app.post('/api/contracts/:id/activate', async (req) => {
    const auth = assertPerm(req, 'contracts:approve');
    const { id } = req.params as { id: string };
    const { reason } = reasonSchema.parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const c = await fetchScoped(db, contractsDef, auth, id, true);
      if (!c) throw notFound();
      if (c.status !== 'draft') throw unprocessable('อนุมัติได้เฉพาะสัญญาฉบับร่าง');
      await db.query(`UPDATE contracts SET status = 'superseded' WHERE contract_no = $1 AND status = 'active' AND id <> $2`, [c.contract_no, id]);
      await db.query(`UPDATE contracts SET status = 'active', locked_at = now(), locked_by = $2 WHERE id = $1`, [id, auth.userId]);
      await recordApproval(db, { entityType: 'contracts', entityId: id, action: 'approve', fromStatus: 'draft', toStatus: 'active', userId: auth.userId, comment: reason });
      const after = (await db.query(`SELECT * FROM contracts WHERE id = $1`, [id])).rows[0];
      const d = diff(c, after);
      await writeAudit(db, req, { action: 'approve', entityType: 'contracts', entityId: id, oldValues: d.old, newValues: d.new, reason });
      return { data: after };
    });
  });

  app.post('/api/contracts/:id/terminate', async (req) => {
    const auth = assertPerm(req, 'contracts:approve');
    const { id } = req.params as { id: string };
    const { reason } = reasonSchema.parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const c = await fetchScoped(db, contractsDef, auth, id, true);
      if (!c) throw notFound();
      if (c.status !== 'active') throw unprocessable('ยกเลิกได้เฉพาะสัญญาที่มีผล');
      await db.query(`UPDATE contracts SET status = 'terminated' WHERE id = $1`, [id]);
      await recordApproval(db, { entityType: 'contracts', entityId: id, action: 'terminate', fromStatus: 'active', toStatus: 'terminated', userId: auth.userId, comment: reason });
      await writeAudit(db, req, { action: 'cancel', entityType: 'contracts', entityId: id, oldValues: { status: 'active' }, newValues: { status: 'terminated' }, reason });
      return { data: (await db.query(`SELECT * FROM contracts WHERE id = $1`, [id])).rows[0] };
    });
  });

  // New version from a locked contract (amendment) — history preserved, never overwritten.
  app.post('/api/contracts/:id/new-version', async (req, reply) => {
    const auth = assertPerm(req, 'contracts:write');
    const { id } = req.params as { id: string };
    const { reason } = reasonSchema.parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const c = await fetchScoped(db, contractsDef, auth, id);
      if (!c) throw notFound();
      if (!c.locked_at) throw unprocessable('สัญญาฉบับร่างแก้ไขได้โดยตรง ไม่ต้องสร้างเวอร์ชันใหม่');
      const { rows: maxv } = await db.query<{ v: number }>(`SELECT max(version) v FROM contracts WHERE contract_no = $1`, [c.contract_no]);
      const { rows } = await db.query(
        `INSERT INTO contracts (contract_no, version, parent_contract_id, client_id, site_id, title, start_date, end_date, monthly_value, guards_count,
                                billing_day, payment_term_days, penalty_terms, notes, created_by, updated_by)
         SELECT contract_no, $2, id, client_id, site_id, title, start_date, end_date, monthly_value, guards_count,
                billing_day, payment_term_days, penalty_terms, notes, $3, $3 FROM contracts WHERE id = $1 RETURNING *`,
        [id, Number(maxv[0].v) + 1, auth.userId],
      );
      await writeAudit(db, req, { action: 'create_version', entityType: 'contracts', entityId: rows[0].id, newValues: rows[0], reason });
      reply.status(201); // sent by Fastify after withTx() has committed (R-17)
      return { data: rows[0] };
    });
  });
}
