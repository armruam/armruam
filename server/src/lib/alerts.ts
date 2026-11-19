import type pg from 'pg';
import { getRate } from './rates.js';
import { todayIn } from './util.js';

/**
 * Periodic scan producing de-duplicated notifications:
 *  - employee documents / guard licenses nearing expiry
 *  - AI devices without heartbeat for 15 minutes -> offline
 *  - corrective actions overdue
 *  - understaffed slots for today
 * Safe to run repeatedly (dedupe_key unique).
 */
export async function runAlertScan(db: pg.Pool): Promise<Record<string, number>> {
  const today = todayIn();
  const days = await getRate(db, 'doc_expiry_alert_days', today);
  const out: Record<string, number> = {};

  const lic = await db.query(
    `INSERT INTO notifications (permission, site_id, type, severity, title, body, entity_type, entity_id, dedupe_key)
     SELECT 'employees:write', e.home_site_id, 'license_expiry',
            CASE WHEN e.license_expiry < current_date THEN 'critical' ELSE 'warning' END,
            'ใบอนุญาต รปภ. ใกล้หมดอายุ: ' || e.employee_code || ' ' || e.first_name || ' ' || e.last_name,
            'หมดอายุ ' || to_char(e.license_expiry, 'YYYY-MM-DD'), 'employees', e.id,
            'lic:' || e.id || ':' || e.license_expiry
       FROM employees e
      WHERE e.deleted_at IS NULL AND e.status = 'active' AND e.license_expiry IS NOT NULL AND e.license_expiry <= current_date + $1::int
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [days],
  );
  out.license = lic.rowCount ?? 0;

  const docs = await db.query(
    `INSERT INTO notifications (permission, site_id, type, severity, title, body, entity_type, entity_id, dedupe_key)
     SELECT 'employees:write', e.home_site_id, 'document_expiry', 'warning',
            'เอกสารพนักงานใกล้หมดอายุ: ' || e.employee_code || ' (' || d.doc_type || ')',
            'หมดอายุ ' || to_char(d.expiry_date, 'YYYY-MM-DD'), 'employees', e.id, 'doc:' || d.id || ':' || d.expiry_date
       FROM employee_documents d JOIN employees e ON e.id = d.employee_id
      WHERE e.deleted_at IS NULL AND e.status = 'active' AND d.expiry_date IS NOT NULL AND d.expiry_date <= current_date + $1::int
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [days],
  );
  out.documents = docs.rowCount ?? 0;

  const offline = await db.query(
    `WITH x AS (
       UPDATE ai_devices SET status = 'offline'
        WHERE status = 'online' AND (last_heartbeat_at IS NULL OR last_heartbeat_at < now() - interval '15 minutes')
        RETURNING id, site_id, name, device_code)
     INSERT INTO notifications (permission, site_id, type, severity, title, body, entity_type, entity_id, dedupe_key)
     SELECT 'ai:operate', x.site_id, 'device_offline', 'warning', 'อุปกรณ์ AI ออฟไลน์: ' || x.name, x.device_code, 'ai-devices', x.id,
            'offline:' || x.id || ':' || to_char(now(), 'YYYYMMDDHH24')
       FROM x ON CONFLICT (dedupe_key) DO NOTHING`,
  );
  out.devices_offline = offline.rowCount ?? 0;

  const ca = await db.query(
    `INSERT INTO notifications (permission, site_id, type, severity, title, body, entity_type, entity_id, dedupe_key)
     SELECT 'corrective:write', c.site_id, 'ca_overdue', 'warning', 'Corrective Action เกินกำหนด: ' || c.ca_no, c.title, 'corrective-actions', c.id,
            'ca:' || c.id || ':' || current_date
       FROM corrective_actions c WHERE c.status IN ('open','in_progress') AND c.due_date < current_date
     ON CONFLICT (dedupe_key) DO NOTHING`,
  );
  out.ca_overdue = ca.rowCount ?? 0;

  const short = await db.query(
    `INSERT INTO notifications (permission, site_id, type, severity, title, body, entity_type, entity_id, dedupe_key)
     SELECT 'schedules:write', p.site_id, 'understaffed', 'critical',
            'กำลังพลไม่ครบ: ' || s.name || ' / ' || p.name || ' / ' || sh.code,
            'ต้องการ ' || r.headcount || ' จัดแล้ว ' || x.n, 'sites', p.site_id,
            'short:' || p.id || ':' || sh.id || ':' || current_date
       FROM post_shift_requirements r JOIN posts p ON p.id = r.post_id AND p.is_active
       JOIN sites s ON s.id = p.site_id AND s.status = 'active' AND s.deleted_at IS NULL
       JOIN shifts sh ON sh.id = r.shift_id
       CROSS JOIN LATERAL (SELECT count(*)::int n FROM schedules sc WHERE sc.post_id = p.id AND sc.shift_id = sh.id
                            AND sc.work_date = current_date AND sc.status IN ('planned','confirmed','completed')) x
      WHERE x.n < r.headcount
     ON CONFLICT (dedupe_key) DO NOTHING`,
  );
  out.understaffed = short.rowCount ?? 0;
  return out;
}
