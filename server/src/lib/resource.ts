import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import type { AuthContext } from '../types.js';
import { diff, writeAudit } from './audit.js';
import { badRequest, forbidden, notFound, unprocessable } from './errors.js';
import { assertPerm } from './rbac.js';
import { isUuid, toCsv } from './util.js';

export interface ScopeDef {
  /** SQL column expression for site, e.g. 't.site_id' */
  site?: string;
  /** SQL column expression for employee, e.g. 't.employee_id' */
  employee?: string;
  /** SQL column expression for client, e.g. 't.client_id' */
  client?: string;
}

export interface HookCtx {
  db: pg.PoolClient;
  req: FastifyRequest;
  auth: AuthContext;
  app: FastifyInstance;
}

type Row = Record<string, unknown>;

export interface ResourceDef {
  name: string;
  table: string;
  perms: { read: string | string[]; write: string | string[]; delete?: string; export?: string };
  /** may contain refinements (zod 4); then `updateSchema` must be given because refined objects cannot be `.partial()`-ed */
  createSchema: z.ZodObject<z.ZodRawShape>;
  updateSchema?: z.ZodObject<z.ZodRawShape>;
  select?: string;
  joins?: string;
  search?: string[];
  sortable?: string[];
  defaultSort?: string;
  filters?: Record<string, string>;
  dateFilter?: string;
  scope?: ScopeDef | 'global';
  softDelete?: boolean;
  allowDelete?: boolean;
  stamp?: { created?: string; updated?: string };
  /** columns never returned to clients */
  hidden?: string[];
  canUpdate?: (existing: Row) => string | null;
  canDelete?: (existing: Row) => string | null;
  beforeWrite?: (ctx: HookCtx, data: Row, existing: Row | null) => Promise<Row> | Row;
  afterWrite?: (ctx: HookCtx, row: Row, existing: Row | null) => Promise<void> | void;
  transformOut?: (row: Row, auth: AuthContext, app: FastifyInstance) => Row;
  exportColumns?: { key: string; label: string }[];
}

const IDENT = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/;
const col = (c: string) => {
  if (!IDENT.test(c)) throw new Error(`bad identifier ${c}`);
  return c.includes('.') ? c : `t.${c}`;
};
const bare = (c: string) => c.replace(/^t\./, '');

/** Returns SQL condition restricting rows to the user's data scope. Pushes params. */
export function scopeSql(scope: ScopeDef | 'global' | undefined, auth: AuthContext, params: unknown[]): string {
  if (!scope || scope === 'global' || auth.scope.mode === 'all') return 'TRUE';
  const s = auth.scope;
  if (s.mode === 'none') return 'FALSE';
  if (s.mode === 'self' && scope.employee) {
    if (!s.employeeId) return 'FALSE';
    params.push(s.employeeId);
    return `${scope.employee} = $${params.length}`;
  }
  params.push(s.siteIds);
  const p = `$${params.length}::uuid[]`;
  if (scope.site && scope.client) {
    return `(${scope.site} = ANY(${p}) OR (${scope.site} IS NULL AND ${scope.client} IN (SELECT client_id FROM sites WHERE id = ANY(${p}))))`;
  }
  if (scope.site) return `${scope.site} = ANY(${p})`;
  if (scope.client) return `${scope.client} IN (SELECT client_id FROM sites WHERE id = ANY(${p}))`;
  if (scope.employee) return `${scope.employee} IN (SELECT id FROM employees WHERE home_site_id = ANY(${p}))`;
  return 'FALSE';
}

/** Validates that data being written stays inside the user's scope. Mutates data for self-scoped defaults. */
export function enforceWriteScope(def: ResourceDef, auth: AuthContext, data: Row, isCreate: boolean) {
  const scope = def.scope;
  if (!scope || scope === 'global' || auth.scope.mode === 'all') return;
  const s = auth.scope;
  if (s.mode === 'none') throw forbidden();
  if (s.mode === 'self' && scope.employee) {
    const f = bare(scope.employee);
    if (f === 'id') throw forbidden();
    if (isCreate && data[f] === undefined) data[f] = s.employeeId;
    if (data[f] !== undefined && data[f] !== s.employeeId) throw forbidden('บันทึกได้เฉพาะข้อมูลของตนเอง');
  }
  if (scope.site && IDENT.test(bare(scope.site)) && !bare(scope.site).includes('.')) {
    const f = bare(scope.site);
    if (s.mode === 'self' && scope.employee && (data[f] === undefined || data[f] === null)) return;
    const v = data[f];
    if (v !== undefined && v !== null && !s.siteIds.includes(String(v))) throw forbidden('คุณไม่มีสิทธิ์บันทึกข้อมูลของหน่วยงานนี้');
    if (isCreate && (v === undefined || v === null) && !scope.client) throw forbidden('ต้องระบุหน่วยงานที่คุณมีสิทธิ์');
  }
}

const listQuery = z.object({
  q: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  sort: z.string().max(60).optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  includeDeleted: z.enum(['0', '1']).optional(),
});

export function buildWhere(def: ResourceDef, auth: AuthContext, query: Record<string, unknown>, params: unknown[]): string {
  const q = listQuery.parse(query);
  const conds: string[] = [scopeSql(def.scope, auth, params)];
  if (def.softDelete && q.includeDeleted !== '1') conds.push('t.deleted_at IS NULL');
  if (q.q && def.search?.length) {
    params.push(`%${q.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
    conds.push(`(${def.search.map((c) => `${col(c)}::text ILIKE $${params.length}`).join(' OR ')})`);
  }
  for (const [param, column] of Object.entries(def.filters ?? {})) {
    const v = query[param];
    if (v === undefined || v === '') continue;
    const values = String(v).split(',').filter(Boolean).slice(0, 20);
    if (column.endsWith('_id') && values.some((x) => !isUuid(x))) throw badRequest(`ตัวกรอง ${param} ไม่ถูกต้อง`);
    if (values.length === 1) {
      params.push(values[0]);
      conds.push(`${col(column)}::text = $${params.length}`);
    } else {
      params.push(values);
      conds.push(`${col(column)}::text = ANY($${params.length})`);
    }
  }
  if (def.dateFilter) {
    if (q.from) {
      params.push(q.from);
      conds.push(`${col(def.dateFilter)} >= $${params.length}::date`);
    }
    if (q.to) {
      params.push(q.to);
      conds.push(`${col(def.dateFilter)} < ($${params.length}::date + 1)`);
    }
  }
  return conds.join(' AND ');
}

function orderBy(def: ResourceDef, query: Record<string, unknown>): string {
  const q = listQuery.parse(query);
  if (q.sort && def.sortable?.includes(q.sort)) return `${col(q.sort)} ${q.order === 'asc' ? 'ASC' : 'DESC'} NULLS LAST, t.id`;
  return def.defaultSort ?? 't.created_at DESC, t.id';
}

function selectSql(def: ResourceDef) {
  return `SELECT t.*${def.select ? `, ${def.select}` : ''} FROM ${def.table} t ${def.joins ?? ''}`;
}

export function cleanRow(def: ResourceDef, row: Row, auth: AuthContext, app: FastifyInstance): Row {
  const out: Row = { ...row };
  for (const k of Object.keys(out)) {
    if (k.endsWith('_enc') || k.endsWith('_hash') || def.hidden?.includes(k)) delete out[k];
  }
  return def.transformOut ? def.transformOut(out, auth, app) : out;
}

export async function fetchScoped(db: pg.Pool | pg.PoolClient, def: ResourceDef, auth: AuthContext, id: string, forUpdate = false): Promise<Row | null> {
  if (!isUuid(id)) return null;
  const params: unknown[] = [id];
  const scope = scopeSql(def.scope, auth, params);
  const lock = forUpdate ? ` FOR UPDATE OF t` : '';
  const { rows } = await db.query(`${selectSql(def)} WHERE t.id = $1 AND ${scope}${def.softDelete ? ' AND t.deleted_at IS NULL' : ''}${lock}`, params);
  return rows[0] ?? null;
}

function insertSql(table: string, data: Row): { sql: string; values: unknown[] } {
  const keys = Object.keys(data).filter((k) => data[k] !== undefined);
  keys.forEach((k) => {
    if (!IDENT.test(k)) throw new Error(`bad column ${k}`);
  });
  const values = keys.map((k) => data[k]);
  return {
    sql: `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    values,
  };
}

function updateSql(table: string, id: string, data: Row): { sql: string; values: unknown[] } | null {
  const keys = Object.keys(data).filter((k) => data[k] !== undefined);
  if (!keys.length) return null;
  keys.forEach((k) => {
    if (!IDENT.test(k)) throw new Error(`bad column ${k}`);
  });
  const values = keys.map((k) => data[k]);
  values.push(id);
  return { sql: `UPDATE ${table} SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')} WHERE id = $${values.length}`, values };
}

export const reasonSchema = z.object({ reason: z.string().trim().min(3, 'กรุณาระบุเหตุผลอย่างน้อย 3 ตัวอักษร').max(500) });
const optionalReason = z.object({ _reason: z.string().trim().max(500).optional() });

export async function createRow(app: FastifyInstance, def: ResourceDef, req: FastifyRequest, auth: AuthContext, body: unknown): Promise<Row> {
  const parsed = def.createSchema.parse(body ?? {}) as Row;
  return withTx(app.db, async (db) => {
    const ctx: HookCtx = { db, req, auth, app };
    let data: Row = { ...parsed };
    enforceWriteScope(def, auth, data, true);
    if (def.beforeWrite) data = await def.beforeWrite(ctx, data, null);
    if (def.stamp?.created) data[def.stamp.created] = auth.userId;
    if (def.stamp?.updated) data[def.stamp.updated] = auth.userId;
    const { sql, values } = insertSql(def.table, data);
    const { rows } = await db.query<{ id: string }>(sql, values);
    const row = (await fetchScoped(db, def, auth, rows[0].id)) ?? (await db.query(`${selectSql(def)} WHERE t.id = $1`, [rows[0].id])).rows[0];
    if (def.afterWrite) await def.afterWrite(ctx, row, null);
    await writeAudit(db, req, { action: 'create', entityType: def.name, entityId: rows[0].id, newValues: row });
    return cleanRow(def, row, auth, app);
  });
}

export async function updateRow(app: FastifyInstance, def: ResourceDef, req: FastifyRequest, auth: AuthContext, id: string, body: unknown): Promise<Row> {
  const schema = updateSchemaOf(def).extend(optionalReason.shape);
  const raw = (body && typeof body === 'object' ? body : {}) as Row;
  const { _reason, ...allParsed } = schema.parse(raw) as Row & { _reason?: string };
  // zod 4 applies `.default()` values even inside `.partial()`; an update must only touch fields the client actually sent,
  // otherwise omitted fields (status, wages, allowances…) would be silently reset to their defaults.
  const parsed: Row = Object.fromEntries(Object.entries(allParsed).filter(([k]) => Object.prototype.hasOwnProperty.call(raw, k)));
  return withTx(app.db, async (db) => {
    const existing = await fetchScoped(db, def, auth, id, true);
    if (!existing) throw notFound();
    const block = def.canUpdate?.(existing);
    if (block) throw unprocessable(block);
    const ctx: HookCtx = { db, req, auth, app };
    let data: Row = { ...parsed };
    enforceWriteScope(def, auth, data, false);
    if (def.beforeWrite) data = await def.beforeWrite(ctx, data, existing);
    if (def.stamp?.updated) data[def.stamp.updated] = auth.userId;
    const q = updateSql(def.table, id, data);
    if (q) await db.query(q.sql, q.values);
    const row = (await db.query(`${selectSql(def)} WHERE t.id = $1`, [id])).rows[0];
    if (def.afterWrite) await def.afterWrite(ctx, row, existing);
    const d = diff(existing, row);
    await writeAudit(db, req, { action: 'update', entityType: def.name, entityId: id, oldValues: d.old, newValues: d.new, reason: _reason ?? null });
    return cleanRow(def, row, auth, app);
  });
}

export async function deleteRow(app: FastifyInstance, def: ResourceDef, req: FastifyRequest, auth: AuthContext, id: string, body: unknown) {
  const { reason } = reasonSchema.parse(body ?? {});
  await withTx(app.db, async (db) => {
    const existing = await fetchScoped(db, def, auth, id, true);
    if (!existing) throw notFound();
    const block = def.canDelete?.(existing);
    if (block) throw unprocessable(block);
    if (def.softDelete) {
      await db.query(`UPDATE ${def.table} SET deleted_at = now() WHERE id = $1`, [id]);
    } else {
      await db.query(`DELETE FROM ${def.table} WHERE id = $1`, [id]);
    }
    await writeAudit(db, req, { action: 'delete', entityType: def.name, entityId: id, oldValues: existing, reason });
  });
}

export async function listRows(app: FastifyInstance, def: ResourceDef, auth: AuthContext, query: Record<string, unknown>, limitOverride?: number) {
  const q = listQuery.parse(query);
  const params: unknown[] = [];
  const where = buildWhere(def, auth, query, params);
  const pageSize = limitOverride ?? q.pageSize;
  const offset = limitOverride ? 0 : (q.page - 1) * q.pageSize;
  const countRes = await app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${def.table} t ${def.joins ?? ''} WHERE ${where}`, params);
  const { rows } = await app.db.query(`${selectSql(def)} WHERE ${where} ORDER BY ${orderBy(def, query)} LIMIT ${pageSize} OFFSET ${offset}`, params);
  return { data: rows.map((r) => cleanRow(def, r, auth, app)), total: countRes.rows[0].n, page: q.page, pageSize };
}

/** Registers GET list, GET :id, POST, PATCH :id, DELETE :id, GET export for a resource. */
function updateSchemaOf(def: ResourceDef): z.ZodObject<z.ZodRawShape> {
  if (def.updateSchema) return def.updateSchema;
  try {
    return def.createSchema.partial() as unknown as z.ZodObject<z.ZodRawShape>;
  } catch {
    throw new Error(`resource "${def.name}": createSchema has refinements, provide an explicit updateSchema`);
  }
}

export function registerResource(app: FastifyInstance, def: ResourceDef, opts: { create?: boolean; update?: boolean } = {}) {
  const base = `/api/${def.name}`;
  if (opts.update !== false) updateSchemaOf(def); // fail fast at startup, not at request time

  app.get(base, async (req) => {
    const auth = assertPerm(req, def.perms.read);
    return listRows(app, def, auth, req.query as Record<string, unknown>);
  });

  if (def.perms.export) {
    app.get(`${base}/export`, async (req, reply) => {
      const auth = assertPerm(req, def.perms.export!);
      const res = await listRows(app, def, auth, req.query as Record<string, unknown>, 10_000);
      const cols = def.exportColumns ?? Object.keys(res.data[0] ?? {}).map((k) => ({ key: k, label: k }));
      await writeAudit(app.db, req, { action: 'export', entityType: def.name, newValues: { count: res.data.length, query: req.query } });
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', `attachment; filename="${def.name}-${new Date().toISOString().slice(0, 10)}.csv"`);
      return toCsv(res.data, cols);
    });
  }

  app.get(`${base}/:id`, async (req) => {
    const auth = assertPerm(req, def.perms.read);
    const { id } = req.params as { id: string };
    const row = await fetchScoped(app.db, def, auth, id);
    if (!row) throw notFound();
    return { data: cleanRow(def, row, auth, app) };
  });

  if (opts.create !== false) {
    app.post(base, async (req, reply) => {
      const auth = assertPerm(req, def.perms.write);
      const data = await createRow(app, def, req, auth, req.body);
      return reply.status(201).send({ data });
    });
  }

  if (opts.update !== false) {
    app.patch(`${base}/:id`, async (req) => {
      const auth = assertPerm(req, def.perms.write);
      const { id } = req.params as { id: string };
      return { data: await updateRow(app, def, req, auth, id, req.body) };
    });
  }

  if (def.allowDelete !== false && def.perms.delete) {
    app.delete(`${base}/:id`, async (req, reply) => {
      const auth = assertPerm(req, def.perms.delete!);
      const { id } = req.params as { id: string };
      await deleteRow(app, def, req, auth, id, req.body);
      return reply.status(204).send();
    });
  }
}

/** Registry so attachments/audit can resolve entity access rules by entity type. */
export const resourceRegistry = new Map<string, ResourceDef>();
export function defineResource(def: ResourceDef): ResourceDef {
  resourceRegistry.set(def.name, def);
  return def;
}

// ---------- shared zod helpers ----------
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'รูปแบบวันที่ต้องเป็น YYYY-MM-DD');
export const zUuid = z.string().uuid('รหัสอ้างอิงไม่ถูกต้อง');
export const zText = (max = 500) => z.string().trim().max(max);
export const zReq = (max = 200) => z.string().trim().min(1, 'จำเป็นต้องระบุ').max(max);
export const zOptText = (max = 2000) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v === '' ? null : v));
export const zOptUuid = z
  .union([z.string().uuid('รหัสอ้างอิงไม่ถูกต้อง'), z.literal(''), z.null()])
  .optional()
  .transform((v) => (v === '' ? null : v));
export const zOptDate = z
  .union([zDate, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v === '' ? null : v));
export const zMoney = z.coerce.number({ error: 'ต้องเป็นตัวเลข' }).min(0, 'ต้องไม่ติดลบ').max(1e11);
export const zPhone = z
  .string()
  .trim()
  .regex(/^[0-9+\-\s()]{6,20}$/, 'เบอร์โทรไม่ถูกต้อง')
  .nullish()
  .or(z.literal('').transform(() => null));
export const zEmailOpt = z.string().trim().email('อีเมลไม่ถูกต้อง').nullish().or(z.literal('').transform(() => null));
export const zLat = z.coerce.number().min(-90).max(90).nullish();
export const zLng = z.coerce.number().min(-180).max(180).nullish();
export const zDateTime = z.string().datetime({ offset: true, message: 'รูปแบบวันเวลาไม่ถูกต้อง' });
