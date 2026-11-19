import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import type { AuthContext } from '../types.js';
import { diff, recordApproval, writeAudit } from './audit.js';
import { notFound, unprocessable } from './errors.js';
import { assertPerm, isSuperAdmin } from './rbac.js';
import { type ResourceDef, cleanRow, fetchScoped } from './resource.js';

type Row = Record<string, unknown>;

export interface TransitionOpts<B extends z.ZodTypeAny = z.ZodTypeAny> {
  perm: string | string[];
  action: string; // audit action name (approve, reject, cancel, ...)
  from: string[];
  to: string | ((row: Row, body: z.infer<B>) => string);
  statusColumn?: string;
  body?: B;
  requireReason?: boolean;
  /** extra column updates */
  set?: (row: Row, body: z.infer<B>, auth: AuthContext) => Row;
  validate?: (row: Row, body: z.infer<B>, auth: AuthContext, db: pg.PoolClient) => Promise<void> | void;
  after?: (db: pg.PoolClient, row: Row, body: z.infer<B>, auth: AuthContext, req: FastifyRequest) => Promise<void>;
  /** Segregation of duties: the user who created the record cannot perform this action */
  segregateFrom?: string;
  recordApproval?: boolean;
}

const reasonOpt = z.object({ reason: z.string().trim().max(1000).optional() });

export function registerTransition<B extends z.ZodTypeAny>(app: FastifyInstance, def: ResourceDef, verb: string, opts: TransitionOpts<B>) {
  app.post(`/api/${def.name}/:id/${verb}`, async (req) => {
    const auth = assertPerm(req, opts.perm);
    const { id } = req.params as { id: string };
    const raw = (req.body ?? {}) as Row;
    const { reason } = reasonOpt.parse({ reason: raw.reason });
    if (opts.requireReason && (!reason || reason.length < 3)) {
      throw unprocessable('กรุณาระบุเหตุผลอย่างน้อย 3 ตัวอักษร', { field: 'reason' });
    }
    const body = (opts.body ? opts.body.parse(raw) : raw) as z.infer<B>;
    const statusCol = opts.statusColumn ?? 'status';
    return withTx(app.db, async (db) => {
      const row = await fetchScoped(db, def, auth, id, true);
      if (!row) throw notFound();
      const current = String(row[statusCol]);
      if (!opts.from.includes(current)) {
        throw unprocessable(`ไม่สามารถ${verbTh(verb)}ได้ จากสถานะปัจจุบัน "${current}"`, { status: current, allowedFrom: opts.from });
      }
      if (opts.segregateFrom && row[opts.segregateFrom] === auth.userId && !isSuperAdmin(auth)) {
        throw unprocessable('หลักการแบ่งแยกหน้าที่: ผู้สร้างรายการไม่สามารถอนุมัติรายการของตนเองได้');
      }
      if (opts.validate) await opts.validate(row, body, auth, db);
      const to = typeof opts.to === 'function' ? opts.to(row, body) : opts.to;
      const extra = opts.set ? opts.set(row, body, auth) : {};
      const cols = { [statusCol]: to, ...extra };
      const keys = Object.keys(cols);
      await db.query(`UPDATE ${def.table} SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => cols[k])]);
      const after = (await db.query(`SELECT t.*${def.select ? `, ${def.select}` : ''} FROM ${def.table} t ${def.joins ?? ''} WHERE t.id = $1`, [id])).rows[0];
      if (opts.after) await opts.after(db, after, body, auth, req);
      if (opts.recordApproval !== false) {
        await recordApproval(db, { entityType: def.name, entityId: id, action: opts.action, fromStatus: current, toStatus: to, userId: auth.userId, comment: reason ?? null });
      }
      const d = diff(row, after);
      await writeAudit(db, req, { action: opts.action, entityType: def.name, entityId: id, oldValues: d.old, newValues: d.new, reason: reason ?? null });
      return { data: cleanRow(def, after, auth, app) };
    });
  });
}

function verbTh(v: string) {
  const m: Record<string, string> = {
    approve: 'อนุมัติ',
    reject: 'ปฏิเสธ',
    cancel: 'ยกเลิก',
    submit: 'ส่ง',
    close: 'ปิด',
    acknowledge: 'รับทราบ',
    unapprove: 'ยกเลิกอนุมัติ',
  };
  return m[v] ?? v;
}
