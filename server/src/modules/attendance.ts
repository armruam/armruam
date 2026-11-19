import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import { computeAttendanceMetrics, geofenceStatus } from '../domain/attendance.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { validateUpload } from '../lib/files.js';
import { assertPerm, assertSiteAccess, hasPerm } from '../lib/rbac.js';
import { getRate } from '../lib/rates.js';
import { defineResource, registerResource, zDate, zDateTime, zOptUuid, zReq, zUuid } from '../lib/resource.js';
import { distanceMeters, todayIn } from '../lib/util.js';
import { registerTransition } from '../lib/workflow.js';
import type { AuthContext } from '../types.js';

type Row = Record<string, unknown>;

export const attendanceDef = defineResource({
  name: 'attendance',
  table: 'attendance',
  perms: { read: 'attendance:read', write: 'attendance:write', export: 'attendance:read' },
  createSchema: z.object({}),
  select: `e.employee_code, (e.first_name || ' ' || e.last_name) AS employee_name, s.name AS site_name,
           sc.start_at AS scheduled_start, sc.end_at AS scheduled_end, sh.code AS shift_code`,
  joins: `JOIN employees e ON e.id = t.employee_id JOIN sites s ON s.id = t.site_id
          LEFT JOIN schedules sc ON sc.id = t.schedule_id LEFT JOIN shifts sh ON sh.id = sc.shift_id`,
  search: ['e.employee_code', 'e.first_name', 'e.last_name'],
  sortable: ['work_date', 'check_in_at', 'late_minutes'],
  filters: { site_id: 'site_id', employee_id: 'employee_id', status: 'status', source: 'source', within_geofence_in: 'within_geofence_in' },
  dateFilter: 'work_date',
  defaultSort: 't.work_date DESC, t.check_in_at DESC',
  scope: { site: 't.site_id', employee: 't.employee_id' },
  exportColumns: [
    { key: 'work_date', label: 'วันที่' },
    { key: 'employee_code', label: 'รหัส' },
    { key: 'employee_name', label: 'ชื่อ' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'shift_code', label: 'ผลัด' },
    { key: 'check_in_at', label: 'เข้างาน' },
    { key: 'check_out_at', label: 'ออกงาน' },
    { key: 'late_minutes', label: 'สาย (นาที)' },
    { key: 'early_leave_minutes', label: 'ออกก่อน (นาที)' },
    { key: 'worked_minutes', label: 'ทำงาน (นาที)' },
    { key: 'within_geofence_in', label: 'อยู่ในพื้นที่' },
    { key: 'source', label: 'ที่มา' },
  ],
});

export const correctionsDef = defineResource({
  name: 'attendance-corrections',
  table: 'attendance_corrections',
  perms: { read: 'attendance:read', write: ['attendance:write', 'attendance:checkin'] },
  createSchema: z
    .object({
      attendance_id: zOptUuid,
      employee_id: zUuid.optional(),
      schedule_id: zOptUuid,
      site_id: zUuid.optional(),
      work_date: zDate.optional(),
      requested_check_in: zDateTime,
      requested_check_out: zDateTime.nullish(),
      reason: zReq(500),
    })
    .refine((v) => !v.requested_check_out || v.requested_check_out > v.requested_check_in, {
      message: 'เวลาออกต้องหลังเวลาเข้า',
      path: ['requested_check_out'],
    }),
  select: `e.employee_code, (e.first_name || ' ' || e.last_name) AS employee_name, s.name AS site_name`,
  joins: 'JOIN employees e ON e.id = t.employee_id JOIN sites s ON s.id = t.site_id',
  filters: { status: 'status', employee_id: 'employee_id', site_id: 'site_id' },
  dateFilter: 'work_date',
  defaultSort: 't.created_at DESC',
  scope: { site: 't.site_id', employee: 't.employee_id' },
  updateSchema: z.object({ reason: zReq(500) }).partial(),
  stamp: { created: 'requested_by' },
  canUpdate: () => 'คำขอแก้ไขเวลาแก้ไขไม่ได้ ให้ยกเลิกแล้วยื่นใหม่',
  beforeWrite: async (ctx, data) => {
    if (data.attendance_id) {
      const { rows } = await ctx.db.query(`SELECT * FROM attendance WHERE id = $1`, [data.attendance_id]);
      const a = rows[0];
      if (!a) throw badRequest('ไม่พบรายการลงเวลา', { field: 'attendance_id' });
      if (ctx.auth.scope.mode === 'self' && a.employee_id !== ctx.auth.scope.employeeId) throw forbidden();
      assertSiteAccessOrSelf(ctx.auth, a.site_id, a.employee_id);
      return { ...data, employee_id: a.employee_id, site_id: a.site_id, schedule_id: a.schedule_id, work_date: a.work_date, old_values: a };
    }
    if (!data.employee_id || !data.site_id || !data.work_date) throw badRequest('กรุณาระบุพนักงาน หน่วยงาน และวันที่');
    assertSiteAccessOrSelf(ctx.auth, String(data.site_id), String(data.employee_id));
    return data;
  },
});

export const periodsDef = defineResource({
  name: 'attendance-periods',
  table: 'attendance_periods',
  perms: { read: 'attendance:read', write: 'attendance:approve' },
  createSchema: z
    .object({ period_start: zDate, period_end: zDate })
    .refine((v) => v.period_end >= v.period_start, { message: 'วันสิ้นสุดต้องไม่ก่อนวันเริ่ม', path: ['period_end'] }),
  defaultSort: 't.period_start DESC',
  scope: 'global',
  canUpdate: () => 'แก้ไขงวดโดยตรงไม่ได้ ใช้ปิด/เปิดงวด',
});

function assertSiteAccessOrSelf(auth: AuthContext, siteId: string, employeeId: string) {
  if (auth.scope.mode === 'self') {
    if (employeeId !== auth.scope.employeeId) throw forbidden('บันทึกได้เฉพาะข้อมูลของตนเอง');
    return;
  }
  assertSiteAccess(auth, siteId);
}

const geo = {
  latitude: z.coerce.number().min(-90).max(90).nullish(),
  longitude: z.coerce.number().min(-180).max(180).nullish(),
  accuracy_m: z.coerce.number().min(0).max(10000).nullish(),
  client_ref: z.string().uuid().optional(),
  captured_at: zDateTime.optional(), // offline queue original timestamp
  device_info: z.string().max(300).optional(),
  photo_base64: z.string().max(8_000_000).optional(),
  employee_id: zUuid.optional(), // supervisors recording on behalf of guard
};
const checkInSchema = z.object({ ...geo, schedule_id: zOptUuid, site_id: zOptUuid });
const checkOutSchema = z.object({ ...geo, attendance_id: zUuid });

function resolveTimestamp(capturedAt: string | undefined): { at: Date; source: 'online' | 'offline' } {
  if (!capturedAt) return { at: new Date(), source: 'online' };
  const at = new Date(capturedAt);
  const now = Date.now();
  if (at.getTime() > now + 2 * 60_000) throw badRequest('เวลาที่บันทึกอยู่ในอนาคต');
  if (now - at.getTime() > 72 * 3600_000) throw unprocessable('ข้อมูลออฟไลน์เก่าเกิน 72 ชั่วโมง กรุณายื่นคำขอแก้ไขเวลา');
  return { at, source: now - at.getTime() > 2 * 60_000 ? 'offline' : 'online' };
}

async function savePhoto(app: FastifyInstance, db: pg.PoolClient, req: FastifyRequest, b64: string | undefined, attendanceId: string, siteId: string) {
  if (!b64) return null;
  const m = /^data:([a-z/]+);base64,(.+)$/.exec(b64);
  const buf = Buffer.from(m ? m[2] : b64, 'base64');
  const { mime, ext, sha } = await validateUpload(buf, `checkin.${m?.[1] === 'image/png' ? 'png' : m?.[1] === 'image/webp' ? 'webp' : 'jpg'}`, 5 * 1024 * 1024);
  if (!mime.startsWith('image/')) throw badRequest('รูปลงเวลาต้องเป็นไฟล์รูปภาพ');
  const stored = await app.storage.put(buf, ext);
  const { rows } = await db.query(
    `INSERT INTO attachments (entity_type, entity_id, site_id, category, original_name, stored_name, mime_type, size_bytes, sha256, uploaded_by)
     VALUES ('attendance', $1, $2, 'checkin_photo', $3, $4, $5, $6, $7, $8) RETURNING id`,
    [attendanceId, siteId, `attendance-${attendanceId}.${ext}`, stored, mime, buf.length, sha, req.auth!.userId],
  );
  return rows[0].id as string;
}

async function resolveEmployee(auth: AuthContext, requested: string | undefined): Promise<string> {
  if (requested && requested !== auth.scope.employeeId) {
    if (!hasPerm(auth, 'attendance:write')) throw forbidden('ลงเวลาแทนผู้อื่นต้องมีสิทธิ์บันทึกแทน');
    return requested;
  }
  if (!auth.scope.employeeId) throw unprocessable('บัญชีนี้ไม่ได้ผูกกับพนักงาน ไม่สามารถลงเวลาได้');
  return auth.scope.employeeId;
}

export async function attendanceRoutes(app: FastifyInstance) {
  registerResource(app, attendanceDef, { create: false, update: false });
  registerResource(app, correctionsDef);
  registerResource(app, periodsDef, { update: false });

  const bigBody = { bodyLimit: 10 * 1024 * 1024 };

  app.post('/api/attendance/check-in', bigBody, async (req, reply) => {
    const auth = assertPerm(req, ['attendance:checkin', 'attendance:write']);
    const body = checkInSchema.parse(req.body ?? {});
    const employeeId = await resolveEmployee(auth, body.employee_id);
    const { at, source } = resolveTimestamp(body.captured_at);

    if (body.client_ref) {
      const { rows } = await app.db.query(`SELECT * FROM attendance WHERE client_ref = $1`, [body.client_ref]);
      if (rows[0]) {
        if (rows[0].employee_id !== employeeId) throw forbidden();
        return reply.status(200).send({ data: rows[0], duplicate: true });
      }
    }

    const result = await withTx(app.db, async (db) => {
      // Locate schedule: explicit or the one covering this instant (allow early arrival up to 2h)
      const { rows: sch } = await db.query(
        body.schedule_id
          ? `SELECT * FROM schedules WHERE id = $1 AND employee_id = $2`
          : `SELECT * FROM schedules WHERE employee_id = $2 AND status IN ('planned','confirmed')
               AND $3::timestamptz BETWEEN start_at - interval '2 hours' AND end_at ORDER BY start_at LIMIT 1`,
        body.schedule_id ? [body.schedule_id, employeeId] : [null, employeeId, at],
      );
      const schedule = sch[0] ?? null;
      if (body.schedule_id && !schedule) throw notFound('ไม่พบเวรของพนักงาน');
      if (schedule && !['planned', 'confirmed'].includes(schedule.status)) throw unprocessable(`เวรนี้อยู่ในสถานะ ${schedule.status}`);
      const siteId = schedule?.site_id ?? body.site_id;
      if (!siteId) throw unprocessable('ไม่พบเวรในช่วงเวลานี้ กรุณาเลือกหน่วยงาน', { code: 'NO_SCHEDULE' });
      assertSiteAccessOrSelf(auth, siteId, employeeId);

      if (schedule) {
        const { rows: existing } = await db.query(`SELECT * FROM attendance WHERE schedule_id = $1`, [schedule.id]);
        if (existing[0]) throw unprocessable('ลงเวลาเข้างานของเวรนี้แล้ว', { attendance_id: existing[0].id });
      } else {
        const { rows: open } = await db.query(
          `SELECT id FROM attendance WHERE employee_id = $1 AND check_out_at IS NULL AND check_in_at > now() - interval '20 hours'`,
          [employeeId],
        );
        if (open[0]) throw unprocessable('มีการลงเวลาเข้างานที่ยังไม่ได้ลงเวลาออก', { attendance_id: open[0].id });
      }

      const { rows: siteRows } = await db.query(`SELECT latitude, longitude, geofence_radius_m FROM sites WHERE id = $1`, [siteId]);
      const site = siteRows[0];
      const dist =
        body.latitude != null && body.longitude != null && site?.latitude != null
          ? distanceMeters(body.latitude, body.longitude, Number(site.latitude), Number(site.longitude))
          : null;
      const grace = await getRate(db, 'late_grace_minutes', todayIn());
      const m = computeAttendanceMetrics({ checkIn: at, checkOut: null, scheduledStart: schedule?.start_at ?? null, scheduledEnd: schedule?.end_at ?? null, graceMinutes: grace });
      const workDate = schedule?.work_date ?? todayIn(app.config.TZ_BUSINESS, at);
      const { rows } = await db.query(
        `INSERT INTO attendance (employee_id, site_id, schedule_id, work_date, check_in_at, check_in_lat, check_in_lng, check_in_accuracy_m,
                                 check_in_distance_m, within_geofence_in, device_info, source, client_ref, late_minutes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
        [
          employeeId,
          siteId,
          schedule?.id ?? null,
          workDate,
          at,
          body.latitude ?? null,
          body.longitude ?? null,
          body.accuracy_m ?? null,
          dist,
          geofenceStatus(dist, Number(site?.geofence_radius_m ?? 200)),
          body.device_info ?? String(req.headers['user-agent'] ?? '').slice(0, 300),
          employeeId !== auth.scope.employeeId ? 'manual' : source,
          body.client_ref ?? null,
          m.lateMinutes,
          auth.userId,
        ],
      );
      const att = rows[0];
      const photoId = await savePhoto(app, db, req, body.photo_base64, att.id, siteId);
      if (photoId) await db.query(`UPDATE attendance SET check_in_photo_id = $2 WHERE id = $1`, [att.id, photoId]);
      if (schedule) await db.query(`UPDATE schedules SET status = 'confirmed' WHERE id = $1 AND status = 'planned'`, [schedule.id]);
      if (att.within_geofence_in === false) {
        await db.query(
          `INSERT INTO notifications (permission, site_id, type, severity, title, body, entity_type, entity_id, dedupe_key)
           VALUES ('attendance:approve', $1, 'geofence', 'warning', 'ลงเวลานอกพื้นที่', $2, 'attendance', $3, $4) ON CONFLICT DO NOTHING`,
          [siteId, `ระยะห่าง ${dist} ม. จากหน่วยงาน`, att.id, `geofence:${att.id}`],
        );
      }
      await writeAudit(db, req, { action: 'check_in', entityType: 'attendance', entityId: att.id, newValues: { ...att, check_in_photo_id: photoId } });
      return { ...att, check_in_photo_id: photoId };
    });
    return reply.status(201).send({ data: result });
  });

  app.post('/api/attendance/check-out', bigBody, async (req) => {
    const auth = assertPerm(req, ['attendance:checkin', 'attendance:write']);
    const body = checkOutSchema.parse(req.body ?? {});
    const { at } = resolveTimestamp(body.captured_at);
    return withTx(app.db, async (db) => {
      const { rows } = await db.query(
        `SELECT a.*, sc.start_at AS sched_start, sc.end_at AS sched_end, s.latitude AS site_lat, s.longitude AS site_lng, s.geofence_radius_m
           FROM attendance a JOIN sites s ON s.id = a.site_id LEFT JOIN schedules sc ON sc.id = a.schedule_id WHERE a.id = $1 FOR UPDATE OF a`,
        [body.attendance_id],
      );
      const a = rows[0];
      if (!a) throw notFound();
      if (a.employee_id !== auth.scope.employeeId) {
        if (!hasPerm(auth, 'attendance:write')) throw forbidden();
        assertSiteAccess(auth, a.site_id);
      }
      if (a.check_out_at) return { data: a, duplicate: true };
      if (at <= new Date(a.check_in_at)) throw badRequest('เวลาออกต้องหลังเวลาเข้า');
      const dist =
        body.latitude != null && body.longitude != null && a.site_lat != null
          ? distanceMeters(body.latitude, body.longitude, Number(a.site_lat), Number(a.site_lng))
          : null;
      const grace = await getRate(db, 'late_grace_minutes', todayIn());
      const m = computeAttendanceMetrics({ checkIn: a.check_in_at, checkOut: at, scheduledStart: a.sched_start, scheduledEnd: a.sched_end, graceMinutes: grace });
      await db.query(
        `UPDATE attendance SET check_out_at = $2, check_out_lat = $3, check_out_lng = $4, check_out_distance_m = $5, within_geofence_out = $6,
                early_leave_minutes = $7, worked_minutes = $8, status = 'closed' WHERE id = $1`,
        [a.id, at, body.latitude ?? null, body.longitude ?? null, dist, geofenceStatus(dist, Number(a.geofence_radius_m)), m.earlyLeaveMinutes, m.workedMinutes],
      );
      const photoId = await savePhoto(app, db, req, body.photo_base64, a.id, a.site_id);
      if (photoId) await db.query(`UPDATE attendance SET check_out_photo_id = $2 WHERE id = $1`, [a.id, photoId]);
      if (a.schedule_id) await db.query(`UPDATE schedules SET status = 'completed' WHERE id = $1 AND status IN ('planned','confirmed')`, [a.schedule_id]);
      const after = (await db.query(`SELECT * FROM attendance WHERE id = $1`, [a.id])).rows[0];
      await writeAudit(db, req, { action: 'check_out', entityType: 'attendance', entityId: a.id, newValues: after });
      return { data: after };
    });
  });

  registerTransition(app, correctionsDef, 'approve', {
    perm: 'attendance:approve',
    action: 'approve',
    from: ['pending'],
    to: 'approved',
    segregateFrom: 'requested_by',
    set: (_r, b, auth) => ({ decided_by: auth.userId, decided_at: new Date(), decision_note: (b as Row).reason ?? null }),
    after: async (db, row) => {
      let sched: Row | null = null;
      if (row.schedule_id) sched = (await db.query(`SELECT * FROM schedules WHERE id = $1`, [row.schedule_id])).rows[0] ?? null;
      const grace = await getRate(db, 'late_grace_minutes', String(row.work_date));
      const ci = new Date(row.requested_check_in as string);
      const co = row.requested_check_out ? new Date(row.requested_check_out as string) : null;
      const m = computeAttendanceMetrics({
        checkIn: ci,
        checkOut: co,
        scheduledStart: (sched?.start_at as Date) ?? null,
        scheduledEnd: (sched?.end_at as Date) ?? null,
        graceMinutes: grace,
      });
      if (row.attendance_id) {
        await db.query(
          `UPDATE attendance SET check_in_at = $2, check_out_at = $3, late_minutes = $4, early_leave_minutes = $5, worked_minutes = $6,
                  status = 'corrected', notes = coalesce(notes || ' | ', '') || $7 WHERE id = $1`,
          [row.attendance_id, ci, co, m.lateMinutes, m.earlyLeaveMinutes, m.workedMinutes, `แก้ไขเวลา: ${row.reason}`],
        );
      } else {
        const ins = await db.query(
          `INSERT INTO attendance (employee_id, site_id, schedule_id, work_date, check_in_at, check_out_at, source, late_minutes, early_leave_minutes,
                                   worked_minutes, status, notes, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,'manual',$7,$8,$9,'corrected',$10,$11) RETURNING id`,
          [row.employee_id, row.site_id, row.schedule_id ?? null, row.work_date, ci, co, m.lateMinutes, m.earlyLeaveMinutes, m.workedMinutes, `บันทึกแทน: ${row.reason}`, row.decided_by],
        );
        await db.query(`UPDATE attendance_corrections SET attendance_id = $2 WHERE id = $1`, [row.id, ins.rows[0].id]);
      }
      if (row.schedule_id && co) await db.query(`UPDATE schedules SET status = 'completed' WHERE id = $1 AND status IN ('planned','confirmed','no_show','absent')`, [row.schedule_id]);
    },
  });
  registerTransition(app, correctionsDef, 'reject', {
    perm: 'attendance:approve',
    action: 'reject',
    from: ['pending'],
    to: 'rejected',
    requireReason: true,
    set: (_r, b, auth) => ({ decided_by: auth.userId, decided_at: new Date(), decision_note: (b as Row).reason }),
  });
  registerTransition(app, correctionsDef, 'cancel', {
    perm: ['attendance:checkin', 'attendance:write'],
    action: 'cancel',
    from: ['pending'],
    to: 'cancelled',
    validate: (row, _b, auth) => {
      if (row.requested_by !== auth.userId) throw forbidden('ยกเลิกได้เฉพาะคำขอของตนเอง');
    },
  });

  registerTransition(app, periodsDef, 'close', {
    perm: 'attendance:approve',
    action: 'close_period',
    from: ['open'],
    to: 'closed',
    requireReason: true,
    validate: async (row, _b, _a, db) => {
      const { rows } = await db.query<{ n: number }>(
        `SELECT count(*)::int n FROM attendance_corrections WHERE status = 'pending' AND work_date BETWEEN $1 AND $2`,
        [row.period_start, row.period_end],
      );
      if (rows[0].n > 0) throw unprocessable(`ยังมีคำขอแก้ไขเวลารออนุมัติ ${rows[0].n} รายการในงวดนี้`);
    },
    set: (_r, _b, auth) => ({ closed_by: auth.userId, closed_at: new Date() }),
  });
  registerTransition(app, periodsDef, 'reopen', {
    perm: 'attendance:approve',
    action: 'reopen_period',
    from: ['closed'],
    to: 'open',
    requireReason: true,
    validate: async (row, _b, _a, db) => {
      const { rows } = await db.query(
        `SELECT run_no FROM payroll_runs WHERE status IN ('approved','paid','locked') AND period_start <= $2 AND period_end >= $1 LIMIT 1`,
        [row.period_start, row.period_end],
      );
      if (rows[0]) throw unprocessable(`งวดนี้ถูกใช้ใน Payroll ${rows[0].run_no} ที่อนุมัติแล้ว ไม่สามารถเปิดงวดใหม่ได้`);
    },
    set: () => ({ closed_by: null, closed_at: null }),
  });
}
