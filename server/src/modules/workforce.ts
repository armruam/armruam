import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound, unprocessable } from '../lib/errors.js';
import { assertPerm, assertSiteAccess } from '../lib/rbac.js';
import { getRates } from '../lib/rates.js';
import {
  type HookCtx,
  defineResource,
  fetchScoped,
  registerResource,
  scopeSql,
  zDate,
  zOptText,
  zOptUuid,
  zReq,
  zUuid,
} from '../lib/resource.js';
import { addDays, bangkokInstant, daysBetween } from '../lib/util.js';
import { registerTransition } from '../lib/workflow.js';

type Row = Record<string, unknown>;
const ACTIVE = `('planned','confirmed','completed')`;

export async function shiftWindow(db: pg.PoolClient | pg.Pool, shiftId: string, workDate: string) {
  const { rows } = await db.query<{ start_time: string; end_time: string; hours: string; is_active: boolean }>(
    `SELECT start_time::text, end_time::text, hours, is_active FROM shifts WHERE id = $1`,
    [shiftId],
  );
  const s = rows[0];
  if (!s) throw badRequest('ไม่พบผลัดที่เลือก', { field: 'shift_id' });
  const start = bangkokInstant(workDate, s.start_time);
  let end = bangkokInstant(workDate, s.end_time);
  if (end <= start) end = bangkokInstant(addDays(workDate, 1), s.end_time);
  return { start, end, hours: Number(s.hours) };
}

/** Enforces daily and weekly working-hour limits (configurable). */
export async function checkHourLimits(
  db: pg.PoolClient,
  p: { employeeId: string; workDate: string; start: Date; end: Date; excludeId?: string | null; override?: boolean },
) {
  const rates = await getRates(db, ['max_hours_per_day', 'max_hours_per_week', 'max_consecutive_work_days', 'license_check_mode'] as const, p.workDate);
  const hours = (p.end.getTime() - p.start.getTime()) / 3_600_000;

  // C1 — guard licence (Security Business Act B.E. 2558). Not overridable.
  if (rates.license_check_mode >= 1) {
    const { rows: lic } = await db.query<{ license_no: string | null; license_expiry: string | null }>(
      `SELECT license_no, license_expiry FROM employees WHERE id = $1`,
      [p.employeeId],
    );
    const l = lic[0];
    if (l?.license_expiry && l.license_expiry < p.workDate) {
      throw unprocessable(`ใบอนุญาต รปภ. หมดอายุวันที่ ${l.license_expiry} ก่อนวันปฏิบัติงาน ${p.workDate} ไม่สามารถจัดเวรได้`, { code: 'LICENSE_EXPIRED' });
    }
    if (rates.license_check_mode >= 2 && (!l?.license_no || !l?.license_expiry)) {
      throw unprocessable('พนักงานยังไม่มีข้อมูลใบอนุญาต รปภ. (เลขที่และวันหมดอายุ) ไม่สามารถจัดเวรได้', { code: 'LICENSE_MISSING' });
    }
  }

  // C2 — weekly rest day (LPA s.28): consecutive working days including this date
  const maxRun = Math.max(1, Math.round(rates.max_consecutive_work_days));
  const { rows: dayRows } = await db.query<{ d: string }>(
    `SELECT DISTINCT work_date::text AS d FROM schedules
      WHERE employee_id = $1 AND status IN ${ACTIVE} AND ($3::uuid IS NULL OR id <> $3)
        AND work_date BETWEEN $2::date - $4::int AND $2::date + $4::int`,
    [p.employeeId, p.workDate, p.excludeId ?? null, maxRun + 1],
  );
  const worked = new Set(dayRows.map((r) => r.d));
  let run = 1;
  for (let i = 1; worked.has(addDays(p.workDate, -i)); i++) run++;
  for (let i = 1; worked.has(addDays(p.workDate, i)); i++) run++;

  const { rows } = await db.query<{ day_h: string; week_h: string }>(
    `SELECT
       coalesce(sum(extract(epoch FROM (end_at - start_at)) / 3600) FILTER (WHERE work_date = $2::date), 0) AS day_h,
       coalesce(sum(extract(epoch FROM (end_at - start_at)) / 3600) FILTER (WHERE date_trunc('week', work_date) = date_trunc('week', $2::date)), 0) AS week_h
       FROM schedules WHERE employee_id = $1 AND status IN ${ACTIVE} AND ($3::uuid IS NULL OR id <> $3)
        AND work_date BETWEEN $2::date - 7 AND $2::date + 7`,
    [p.employeeId, p.workDate, p.excludeId ?? null],
  );
  const day = Number(rows[0].day_h) + hours;
  const week = Number(rows[0].week_h) + hours;
  if (p.override) return { day, week, run, overridden: day > rates.max_hours_per_day || week > rates.max_hours_per_week || run > maxRun };
  if (day > rates.max_hours_per_day) {
    throw unprocessable(`ชั่วโมงทำงานวันที่ ${p.workDate} รวม ${day} ชม. เกินกำหนด ${rates.max_hours_per_day} ชม.`, { code: 'DAILY_HOURS_EXCEEDED' });
  }
  if (week > rates.max_hours_per_week) {
    throw unprocessable(`ชั่วโมงทำงานในสัปดาห์รวม ${week} ชม. เกินกำหนด ${rates.max_hours_per_week} ชม.`, { code: 'WEEKLY_HOURS_EXCEEDED' });
  }
  if (run > maxRun) {
    throw unprocessable(`ทำงานติดต่อกัน ${run} วัน เกิน ${maxRun} วัน ต้องมีวันหยุดประจำสัปดาห์ (หากจำเป็นให้ override พร้อมเหตุผลและจ่ายค่าทำงานในวันหยุด)`, {
      code: 'CONSECUTIVE_DAYS_EXCEEDED',
    });
  }
  return { day, week, run, overridden: false };
}

async function assertEmployeeSchedulable(db: pg.PoolClient, employeeId: string) {
  const { rows } = await db.query<{ status: string; license_expiry: string | null }>(
    `SELECT status, license_expiry FROM employees WHERE id = $1 AND deleted_at IS NULL`,
    [employeeId],
  );
  if (!rows[0]) throw badRequest('ไม่พบพนักงาน', { field: 'employee_id' });
  if (rows[0].status !== 'active') throw unprocessable(`พนักงานสถานะ ${rows[0].status} ไม่สามารถจัดเวรได้`);
}

async function assertPostInSite(db: pg.PoolClient, postId: string | null | undefined, siteId: string) {
  if (!postId) return;
  const { rows } = await db.query(`SELECT 1 FROM posts WHERE id = $1 AND site_id = $2`, [postId, siteId]);
  if (!rows[0]) throw badRequest('จุดปฏิบัติงานไม่อยู่ในหน่วยงานที่เลือก', { field: 'post_id' });
}

const scheduleCreate = z.object({
  site_id: zUuid,
  post_id: zOptUuid,
  shift_id: zUuid,
  employee_id: zUuid,
  work_date: zDate,
  assignment_type: z.enum(['regular', 'relief', 'replacement', 'overtime']).default('regular'),
  notes: zOptText(500),
  override_hours_limit: z.boolean().optional(),
  override_reason: zOptText(300),
});

export const schedulesDef = defineResource({
  name: 'schedules',
  table: 'schedules',
  perms: { read: 'schedules:read', write: 'schedules:write', delete: 'schedules:write', export: 'schedules:read' },
  createSchema: scheduleCreate,
  updateSchema: scheduleCreate.partial().extend({ status: z.enum(['planned', 'confirmed', 'completed', 'absent', 'no_show']).optional() }),
  select: `s.name AS site_name, p.name AS post_name, sh.code AS shift_code, sh.name AS shift_name,
           e.employee_code, (e.first_name || ' ' || e.last_name) AS employee_name,
           (re.first_name || ' ' || re.last_name) AS replaced_employee_name`,
  joins: `JOIN sites s ON s.id = t.site_id LEFT JOIN posts p ON p.id = t.post_id JOIN shifts sh ON sh.id = t.shift_id
          JOIN employees e ON e.id = t.employee_id LEFT JOIN employees re ON re.id = t.replaced_employee_id`,
  search: ['e.employee_code', 'e.first_name', 'e.last_name', 's.name'],
  sortable: ['work_date', 'start_at', 'status'],
  filters: { site_id: 'site_id', employee_id: 'employee_id', status: 'status', shift_id: 'shift_id', post_id: 'post_id' },
  dateFilter: 'work_date',
  defaultSort: 't.work_date, t.start_at, e.employee_code',
  scope: { site: 't.site_id', employee: 't.employee_id' },
  stamp: { created: 'created_by', updated: 'updated_by' },
  canUpdate: (r) => (['cancelled', 'swapped'].includes(String(r.status)) ? 'เวรที่ยกเลิก/สลับแล้วแก้ไขไม่ได้' : null),
  canDelete: (r) => (r.status !== 'planned' ? 'ลบได้เฉพาะเวรสถานะ planned (สถานะอื่นให้ใช้ยกเลิก)' : null),
  beforeWrite: async (ctx: HookCtx, data: Row, existing: Row | null) => {
    const merged = { ...(existing ?? {}), ...data } as Row;
    const { override_hours_limit, override_reason, ...rest } = data;
    if (override_hours_limit && !override_reason) throw badRequest('กรุณาระบุเหตุผลการจัดเวรเกินชั่วโมงกำหนด', { field: 'override_reason' });
    const timingChanged = !existing || ['shift_id', 'work_date', 'employee_id'].some((k) => data[k] !== undefined && data[k] !== existing[k]);
    if (data.employee_id) await assertEmployeeSchedulable(ctx.db, String(data.employee_id));
    await assertPostInSite(ctx.db, merged.post_id as string | null, String(merged.site_id));
    if (timingChanged) {
      const w = await shiftWindow(ctx.db, String(merged.shift_id), String(merged.work_date));
      rest.start_at = w.start;
      rest.end_at = w.end;
      const r = await checkHourLimits(ctx.db, {
        employeeId: String(merged.employee_id),
        workDate: String(merged.work_date),
        start: w.start,
        end: w.end,
        excludeId: (existing?.id as string) ?? null,
        override: !!override_hours_limit,
      });
      if (r.overridden) {
        rest.notes = `${merged.notes ? `${merged.notes} | ` : ''}[OVERRIDE ชั่วโมงเกิน: ${override_reason}]`;
      }
    }
    return rest;
  },
});

export const swapsDef = defineResource({
  name: 'shift-swaps',
  table: 'shift_swap_requests',
  perms: { read: 'schedules:read', write: 'schedules:write' },
  createSchema: z.object({ schedule_id: zUuid, to_employee_id: zUuid, reason: zReq(500) }),
  select: `sc.site_id, sc.work_date, sh.code AS shift_code, (fe.first_name || ' ' || fe.last_name) AS from_employee_name,
           (te.first_name || ' ' || te.last_name) AS to_employee_name, s.name AS site_name`,
  joins: `JOIN schedules sc ON sc.id = t.schedule_id JOIN shifts sh ON sh.id = sc.shift_id JOIN sites s ON s.id = sc.site_id
          JOIN employees fe ON fe.id = t.from_employee_id JOIN employees te ON te.id = t.to_employee_id`,
  filters: { status: 'status', site_id: 'sc.site_id' },
  defaultSort: 't.created_at DESC',
  scope: { site: 'sc.site_id' },
  stamp: { created: 'requested_by' },
  beforeWrite: async (ctx, data) => {
    const { rows } = await ctx.db.query(`SELECT * FROM schedules WHERE id = $1`, [data.schedule_id]);
    const sc = rows[0];
    if (!sc) throw badRequest('ไม่พบเวร', { field: 'schedule_id' });
    assertSiteAccess(ctx.auth, sc.site_id);
    if (!['planned', 'confirmed'].includes(sc.status)) throw unprocessable('สลับได้เฉพาะเวรที่ยังไม่เริ่ม');
    if (sc.employee_id === data.to_employee_id) throw badRequest('ต้องเลือกพนักงานคนอื่น');
    await assertEmployeeSchedulable(ctx.db, String(data.to_employee_id));
    return { ...data, from_employee_id: sc.employee_id };
  },
});

const leaveFields = z.object({
  employee_id: zUuid.optional(),
  site_id: zOptUuid,
  leave_type: z.enum(['sick', 'personal', 'annual', 'maternity', 'ordination', 'military', 'other']),
  start_date: zDate,
  end_date: zDate,
  days: z.coerce.number().min(0.5).max(120).optional(),
  reason: zReq(500),
  is_paid: z.boolean().default(false),
});

export const leaveDef = defineResource({
  name: 'leave-requests',
  table: 'leave_requests',
  perms: { read: 'leave:read', write: 'leave:request' },
  createSchema: leaveFields.refine((v) => v.end_date >= v.start_date, { message: 'วันสิ้นสุดต้องไม่ก่อนวันเริ่ม', path: ['end_date'] }),
  updateSchema: leaveFields.omit({ employee_id: true }).partial(),
  select: `e.employee_code, (e.first_name || ' ' || e.last_name) AS employee_name, s.name AS site_name`,
  joins: 'JOIN employees e ON e.id = t.employee_id LEFT JOIN sites s ON s.id = coalesce(t.site_id, e.home_site_id)',
  search: ['e.employee_code', 'e.first_name', 'e.last_name'],
  filters: { status: 'status', employee_id: 'employee_id', leave_type: 'leave_type' },
  dateFilter: 'start_date',
  defaultSort: 't.created_at DESC',
  scope: { site: 'coalesce(t.site_id, e.home_site_id)', employee: 't.employee_id' },
  stamp: { created: 'requested_by' },
  canUpdate: (r) => (r.status !== 'pending' ? 'แก้ไขได้เฉพาะใบลาที่รออนุมัติ' : null),
  beforeWrite: async (ctx, data, existing) => {
    const merged = { ...(existing ?? {}), ...data };
    if (!merged.employee_id) throw badRequest('กรุณาเลือกพนักงาน', { field: 'employee_id' });
    if (!merged.site_id) {
      const { rows } = await ctx.db.query(`SELECT home_site_id FROM employees WHERE id = $1`, [merged.employee_id]);
      data.site_id = rows[0]?.home_site_id ?? null;
    }
    if (ctx.auth.scope.mode === 'sites') assertSiteAccess(ctx.auth, (data.site_id ?? merged.site_id) as string);
    if (data.start_date || data.end_date) {
      data.days = data.days ?? daysBetween(String(merged.start_date), String(merged.end_date)) + 1;
    }
    return data;
  },
});

export const overtimeDef = defineResource({
  name: 'overtime',
  table: 'overtime',
  perms: { read: 'overtime:read', write: 'overtime:request' },
  createSchema: z.object({
    employee_id: zUuid,
    site_id: zUuid,
    schedule_id: zOptUuid,
    work_date: zDate,
    hours: z.coerce.number().min(0.5, 'อย่างน้อย 0.5 ชม.').max(12),
    rate_multiplier: z.coerce.number().min(1).max(3).default(1.5),
    reason: zReq(500),
  }),
  select: `e.employee_code, (e.first_name || ' ' || e.last_name) AS employee_name, s.name AS site_name`,
  joins: 'JOIN employees e ON e.id = t.employee_id JOIN sites s ON s.id = t.site_id',
  search: ['e.employee_code', 'e.first_name', 'e.last_name'],
  filters: { status: 'status', employee_id: 'employee_id', site_id: 'site_id' },
  dateFilter: 'work_date',
  defaultSort: 't.work_date DESC',
  scope: { site: 't.site_id', employee: 't.employee_id' },
  stamp: { created: 'requested_by' },
  canUpdate: (r) => (r.status !== 'pending' ? 'แก้ไขได้เฉพาะ OT ที่รออนุมัติ' : null),
});

export async function workforceRoutes(app: FastifyInstance) {
  registerResource(app, schedulesDef);
  registerResource(app, swapsDef, { update: false });
  registerResource(app, leaveDef);
  registerResource(app, overtimeDef);

  registerTransition(app, schedulesDef, 'cancel', {
    perm: 'schedules:write',
    action: 'cancel',
    from: ['planned', 'confirmed'],
    to: 'cancelled',
    requireReason: true,
    validate: async (row, _b, _a, db) => {
      const { rows } = await db.query(`SELECT 1 FROM attendance WHERE schedule_id = $1`, [row.id]);
      if (rows[0]) throw unprocessable('เวรนี้มีการลงเวลาแล้ว ไม่สามารถยกเลิกได้');
    },
  });

  // Mark absent / no-show and optionally assign a replacement in one transaction
  app.post('/api/schedules/:id/replace', async (req, reply) => {
    const auth = assertPerm(req, 'schedules:write');
    const { id } = req.params as { id: string };
    const body = z
      .object({
        replacement_employee_id: zUuid,
        mark_as: z.enum(['absent', 'no_show', 'leave']).default('no_show'),
        reason: z.string().trim().min(3, 'กรุณาระบุเหตุผล').max(500),
      })
      .parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const sc = await fetchScoped(db, schedulesDef, auth, id, true);
      if (!sc) throw notFound();
      if (!['planned', 'confirmed'].includes(String(sc.status))) throw unprocessable('ทดแทนได้เฉพาะเวรที่ยังไม่ปิด');
      await assertEmployeeSchedulable(db, body.replacement_employee_id);
      await db.query(`UPDATE schedules SET status = $2, updated_by = $3 WHERE id = $1`, [id, body.mark_as, auth.userId]);
      await checkHourLimits(db, {
        employeeId: body.replacement_employee_id,
        workDate: String(sc.work_date),
        start: new Date(sc.start_at as string),
        end: new Date(sc.end_at as string),
      });
      const { rows } = await db.query(
        `INSERT INTO schedules (site_id, post_id, shift_id, employee_id, work_date, start_at, end_at, assignment_type, replaced_employee_id, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'replacement',$8,$9,$10,$10) RETURNING *`,
        [sc.site_id, sc.post_id, sc.shift_id, body.replacement_employee_id, sc.work_date, sc.start_at, sc.end_at, sc.employee_id, body.reason, auth.userId],
      );
      await writeAudit(db, req, {
        action: 'replace',
        entityType: 'schedules',
        entityId: id,
        oldValues: { status: sc.status },
        newValues: { status: body.mark_as, replacement_schedule_id: rows[0].id },
        reason: body.reason,
      });
      reply.status(201); // sent by Fastify after withTx() has committed (R-17)
      return { data: rows[0] };
    });
  });

  // Bulk generate schedules for a date range (skips + reports conflicts instead of failing all)
  app.post('/api/schedules/generate', async (req) => {
    const auth = assertPerm(req, 'schedules:write');
    const body = z
      .object({
        site_id: zUuid,
        from: zDate,
        to: zDate,
        assignments: z
          .array(
            z.object({
              employee_id: zUuid,
              shift_id: zUuid,
              post_id: zOptUuid,
              days_of_week: z.array(z.number().int().min(0).max(6)).max(7).optional(), // 0=Sunday
            }),
          )
          .min(1)
          .max(200),
      })
      .refine((v) => v.to >= v.from && daysBetween(v.from, v.to) <= 62, { message: 'ช่วงวันที่ต้องไม่เกิน 62 วัน', path: ['to'] })
      .parse(req.body ?? {});
    assertSiteAccess(auth, body.site_id);
    return withTx(app.db, async (db) => {
      let created = 0;
      const conflicts: { employee_id: string; work_date: string; reason: string }[] = [];
      const days = daysBetween(body.from, body.to);
      for (const a of body.assignments) {
        await assertEmployeeSchedulable(db, a.employee_id);
        await assertPostInSite(db, a.post_id, body.site_id);
        for (let i = 0; i <= days; i++) {
          const d = addDays(body.from, i);
          const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
          if (a.days_of_week && !a.days_of_week.includes(dow)) continue;
          const w = await shiftWindow(db, a.shift_id, d);
          await db.query('SAVEPOINT gen');
          try {
            await checkHourLimits(db, { employeeId: a.employee_id, workDate: d, start: w.start, end: w.end });
            await db.query(
              `INSERT INTO schedules (site_id, post_id, shift_id, employee_id, work_date, start_at, end_at, created_by, updated_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
              [body.site_id, a.post_id ?? null, a.shift_id, a.employee_id, d, w.start, w.end, auth.userId],
            );
            await db.query('RELEASE SAVEPOINT gen');
            created++;
          } catch (err) {
            await db.query('ROLLBACK TO SAVEPOINT gen');
            const e = err as { code?: string; message: string };
            conflicts.push({ employee_id: a.employee_id, work_date: d, reason: e.code === '23P01' ? 'เวรซ้อน' : e.message });
          }
        }
      }
      await writeAudit(db, req, { action: 'generate', entityType: 'schedules', newValues: { site_id: body.site_id, from: body.from, to: body.to, created, conflicts: conflicts.length } });
      return { data: { created, conflicts } };
    });
  });

  // Coverage: required headcount (post × shift) vs scheduled active guards per day
  app.get('/api/schedules/coverage', async (req) => {
    const auth = assertPerm(req, 'schedules:read');
    const q = z.object({ site_id: zUuid.optional(), from: zDate, to: zDate }).parse(req.query);
    if (daysBetween(q.from, q.to) > 62 || q.to < q.from) throw badRequest('ช่วงวันที่ไม่ถูกต้อง (ไม่เกิน 62 วัน)');
    if (q.site_id) assertSiteAccess(auth, q.site_id);
    const params: unknown[] = [q.from, q.to];
    const scope = scopeSql({ site: 'p.site_id' }, auth, params);
    let siteCond = '';
    if (q.site_id) {
      params.push(q.site_id);
      siteCond = `AND p.site_id = $${params.length}`;
    }
    const { rows } = await app.db.query(
      `SELECT d::date AS work_date, p.site_id, s.name AS site_name, p.id AS post_id, p.name AS post_name, sh.id AS shift_id, sh.code AS shift_code,
              r.headcount AS required,
              (SELECT count(*)::int FROM schedules sc WHERE sc.post_id = p.id AND sc.shift_id = sh.id AND sc.work_date = d::date
                 AND sc.status IN ${ACTIVE}) AS scheduled
         FROM generate_series($1::date, $2::date, interval '1 day') d
         CROSS JOIN post_shift_requirements r
         JOIN posts p ON p.id = r.post_id AND p.is_active
         JOIN sites s ON s.id = p.site_id AND s.status = 'active' AND s.deleted_at IS NULL
         JOIN shifts sh ON sh.id = r.shift_id
        WHERE ${scope} ${siteCond}
        ORDER BY d, s.code, p.code, sh.start_time`,
      params,
    );
    const shortages = rows.filter((r) => r.scheduled < r.required);
    return { data: { rows, shortages, summary: { slots: rows.length, short: shortages.length, missing: shortages.reduce((a, r) => a + (r.required - r.scheduled), 0) } } };
  });

  // Shift swap approval: original -> swapped, new schedule for target employee
  registerTransition(app, swapsDef, 'approve', {
    perm: 'schedules:write',
    action: 'approve',
    from: ['pending'],
    to: 'approved',
    set: (_r, _b, auth) => ({ decided_by: auth.userId, decided_at: new Date() }),
    after: async (db, row, _b, auth) => {
      const { rows } = await db.query(`SELECT * FROM schedules WHERE id = $1 FOR UPDATE`, [row.schedule_id]);
      const sc = rows[0];
      if (!['planned', 'confirmed'].includes(sc.status)) throw unprocessable('เวรต้นทางไม่อยู่ในสถานะที่สลับได้');
      await db.query(`UPDATE schedules SET status = 'swapped', updated_by = $2 WHERE id = $1`, [sc.id, auth.userId]);
      await checkHourLimits(db, { employeeId: String(row.to_employee_id), workDate: sc.work_date, start: sc.start_at, end: sc.end_at });
      const ins = await db.query(
        `INSERT INTO schedules (site_id, post_id, shift_id, employee_id, work_date, start_at, end_at, assignment_type, replaced_employee_id, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'สลับเวร',$10,$10) RETURNING id`,
        [sc.site_id, sc.post_id, sc.shift_id, row.to_employee_id, sc.work_date, sc.start_at, sc.end_at, sc.assignment_type, sc.employee_id, auth.userId],
      );
      await db.query(`UPDATE shift_swap_requests SET new_schedule_id = $2 WHERE id = $1`, [row.id, ins.rows[0].id]);
    },
  });
  registerTransition(app, swapsDef, 'reject', {
    perm: 'schedules:write',
    action: 'reject',
    from: ['pending'],
    to: 'rejected',
    requireReason: true,
    set: (_r, b, auth) => ({ decided_by: auth.userId, decided_at: new Date(), decision_note: (b as Row).reason }),
  });

  // Leave lifecycle
  registerTransition(app, leaveDef, 'approve', {
    perm: 'leave:approve',
    action: 'approve',
    from: ['pending'],
    to: 'approved',
    segregateFrom: 'requested_by',
    set: (_r, b, auth) => ({ decided_by: auth.userId, decided_at: new Date(), decision_note: (b as Row).reason ?? null }),
    after: async (db, row, _b, auth) => {
      // Schedules in leave period become 'leave' so coverage shows the gap
      await db.query(
        `UPDATE schedules SET status = 'leave', updated_by = $4 WHERE employee_id = $1 AND work_date BETWEEN $2 AND $3 AND status IN ('planned','confirmed')`,
        [row.employee_id, row.start_date, row.end_date, auth.userId],
      );
    },
  });
  registerTransition(app, leaveDef, 'reject', {
    perm: 'leave:approve',
    action: 'reject',
    from: ['pending'],
    to: 'rejected',
    requireReason: true,
    set: (_r, b, auth) => ({ decided_by: auth.userId, decided_at: new Date(), decision_note: (b as Row).reason }),
  });
  registerTransition(app, leaveDef, 'cancel', {
    perm: ['leave:request', 'leave:approve'],
    action: 'cancel',
    from: ['pending', 'approved'],
    to: 'cancelled',
    requireReason: true,
    after: async (db, row, _b, auth) => {
      await db.query(
        `UPDATE schedules SET status = 'planned', updated_by = $4 WHERE employee_id = $1 AND work_date BETWEEN $2 AND $3 AND status = 'leave' AND work_date >= current_date`,
        [row.employee_id, row.start_date, row.end_date, auth.userId],
      );
    },
  });

  // Overtime lifecycle
  registerTransition(app, overtimeDef, 'approve', {
    perm: 'overtime:approve',
    action: 'approve',
    from: ['pending'],
    to: 'approved',
    segregateFrom: 'requested_by',
    set: (_r, b, auth) => ({ decided_by: auth.userId, decided_at: new Date(), decision_note: (b as Row).reason ?? null }),
  });
  registerTransition(app, overtimeDef, 'reject', {
    perm: 'overtime:approve',
    action: 'reject',
    from: ['pending'],
    to: 'rejected',
    requireReason: true,
    set: (_r, b, auth) => ({ decided_by: auth.userId, decided_at: new Date(), decision_note: (b as Row).reason }),
  });
  registerTransition(app, overtimeDef, 'unapprove', {
    perm: 'overtime:approve',
    action: 'unapprove',
    from: ['approved'],
    to: 'pending',
    requireReason: true,
    validate: (row) => {
      if (row.payroll_run_id) throw unprocessable('OT นี้ถูกนำไปคำนวณใน Payroll แล้ว ไม่สามารถยกเลิกอนุมัติได้');
    },
    set: () => ({ decided_by: null, decided_at: null }),
  });

  // My schedule (guard self-service) – scope engine already restricts to self for guards
  app.get('/api/me/schedule', async (req) => {
    const auth = assertPerm(req, 'schedules:read');
    if (!auth.scope.employeeId) return { data: [] };
    const q = z.object({ from: zDate.optional(), to: zDate.optional() }).parse(req.query);
    const { rows } = await app.db.query(
      `SELECT t.id, t.work_date, t.start_at, t.end_at, t.status, t.assignment_type, s.id AS site_id, s.name AS site_name, p.name AS post_name, sh.name AS shift_name,
              a.id AS attendance_id, a.check_in_at, a.check_out_at
         FROM schedules t JOIN sites s ON s.id = t.site_id LEFT JOIN posts p ON p.id = t.post_id JOIN shifts sh ON sh.id = t.shift_id
         LEFT JOIN attendance a ON a.schedule_id = t.id
        WHERE t.employee_id = $1 AND t.work_date BETWEEN coalesce($2::date, current_date - 1) AND coalesce($3::date, current_date + 14)
          AND t.status NOT IN ('cancelled','swapped')
        ORDER BY t.start_at`,
      [auth.scope.employeeId, q.from ?? null, q.to ?? null],
    );
    return { data: rows };
  });
}
