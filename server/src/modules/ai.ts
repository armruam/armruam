import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { getAdapter, incidentCategoryFor } from '../adapters/ai/index.js';
import { withTx } from '../db/pool.js';
import { writeAudit } from '../lib/audit.js';
import { hmac, randomToken, safeEqual } from '../lib/crypto.js';
import { AppError, notFound, unprocessable } from '../lib/errors.js';
import { assertPerm } from '../lib/rbac.js';
import { defineResource, fetchScoped, registerResource, zLat, zLng, zOptText, zReq, zUuid } from '../lib/resource.js';
import { registerTransition } from '../lib/workflow.js';

type Row = Record<string, unknown>;

export const vendorsDef = defineResource({
  name: 'ai-vendors',
  table: 'ai_vendors',
  perms: { read: 'ai:read', write: 'ai:manage' },
  createSchema: z.object({
    code: z.string().regex(/^[a-z0-9_-]{2,40}$/, 'ใช้ a-z 0-9 _ - (2-40 ตัว)'),
    name: zReq(),
    adapter: z.enum(['generic', 'cctv_ai', 'lpr', 'panic', 'fire']).default('generic'),
    is_active: z.boolean().default(true),
    notes: zOptText(1000),
  }),
  updateSchema: z.object({ name: zReq(), adapter: z.enum(['generic', 'cctv_ai', 'lpr', 'panic', 'fire']), is_active: z.boolean(), notes: zOptText(1000) }).partial(),
  select: `(SELECT count(*)::int FROM ai_devices d WHERE d.vendor_id = t.id) AS device_count, (t.webhook_secret_enc IS NOT NULL) AS has_secret`,
  search: ['code', 'name'],
  defaultSort: 't.name',
  scope: 'global',
});

export const devicesDef = defineResource({
  name: 'ai-devices',
  table: 'ai_devices',
  perms: { read: 'ai:read', write: 'ai:manage', delete: 'ai:manage' },
  createSchema: z.object({
    vendor_id: zUuid,
    site_id: zUuid,
    device_code: z.string().trim().min(1).max(80),
    device_type: z.enum(['ai_cctv', 'face_access', 'visitor_qr', 'patrol_gps', 'lpr', 'fire_detection', 'panic_button', 'incident_app', 'drone', 'command_center']),
    name: zReq(),
    location_text: zOptText(300),
    latitude: zLat,
    longitude: zLng,
    status: z.enum(['online', 'offline', 'maintenance', 'retired']).default('offline'),
  }),
  select: `v.name AS vendor_name, v.code AS vendor_code, s.name AS site_name,
           (SELECT count(*)::int FROM ai_events e WHERE e.device_id = t.id AND e.status IN ('new','acknowledged','escalated')) AS open_events`,
  joins: 'JOIN ai_vendors v ON v.id = t.vendor_id JOIN sites s ON s.id = t.site_id',
  search: ['device_code', 'name', 'location_text'],
  filters: { site_id: 'site_id', vendor_id: 'vendor_id', device_type: 'device_type', status: 'status' },
  defaultSort: 's.code, t.device_code',
  scope: { site: 't.site_id' },
  canDelete: (r) => (Number(r.open_events) > 0 ? 'อุปกรณ์มีเหตุการณ์ค้างอยู่' : null),
});

export const eventsDef = defineResource({
  name: 'ai-events',
  table: 'ai_events',
  perms: { read: 'ai:read', write: 'ai:operate', export: 'ai:read' },
  createSchema: z.object({}),
  select: `d.name AS device_name, d.device_code, d.device_type, v.name AS vendor_name, s.name AS site_name, inc.incident_no,
           au.full_name AS acknowledged_by_name, ru.full_name AS resolved_by_name`,
  joins: `JOIN ai_vendors v ON v.id = t.vendor_id LEFT JOIN ai_devices d ON d.id = t.device_id JOIN sites s ON s.id = t.site_id
          LEFT JOIN incidents inc ON inc.id = t.incident_id LEFT JOIN users au ON au.id = t.acknowledged_by LEFT JOIN users ru ON ru.id = t.resolved_by`,
  search: ['event_type', 'description', 'd.name', 'external_event_id'],
  sortable: ['occurred_at', 'severity', 'status'],
  filters: { site_id: 'site_id', status: 'status', severity: 'severity', device_id: 'device_id', vendor_id: 'vendor_id' },
  dateFilter: 'occurred_at',
  defaultSort: `CASE t.status WHEN 'new' THEN 0 WHEN 'escalated' THEN 1 WHEN 'acknowledged' THEN 2 ELSE 3 END, t.occurred_at DESC`,
  scope: { site: 't.site_id' },
  hidden: ['payload'],
});

/** Webhook signature: hex(HMAC_SHA256(secret, `${timestamp}.${rawBody}`)), timestamp within ±5 min */
export function signWebhook(secret: string, timestamp: string, rawBody: string) {
  return hmac(secret, `${timestamp}.${rawBody}`);
}

async function verifyVendor(app: FastifyInstance, req: FastifyRequest) {
  const { vendor } = req.params as { vendor: string };
  const { rows } = await app.db.query(`SELECT * FROM ai_vendors WHERE code = $1 AND is_active`, [vendor]);
  const v = rows[0];
  const ts = String(req.headers['x-rsc-timestamp'] ?? '');
  const sig = String(req.headers['x-rsc-signature'] ?? '').replace(/^sha256=/, '');
  const fail = new AppError(401, 'INVALID_SIGNATURE', 'ลายเซ็น webhook ไม่ถูกต้อง');
  if (!v || !v.webhook_secret_enc || !ts || !sig) throw fail;
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > 300) throw new AppError(401, 'STALE_REQUEST', 'timestamp หมดอายุ (replay protection)');
  const secret = app.cipher.decrypt(v.webhook_secret_enc);
  const raw = (req as FastifyRequest & { rawBody?: string }).rawBody ?? '';
  if (!safeEqual(sig, signWebhook(secret, ts, raw))) throw fail;
  return v;
}

export async function aiRoutes(app: FastifyInstance) {
  // Keep raw body for HMAC verification on integration routes only
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const text = String(body);
    if (req.url.startsWith('/api/integrations/')) (req as FastifyRequest & { rawBody?: string }).rawBody = text;
    if (!text.length) return done(null, {});
    try {
      done(null, JSON.parse(text));
    } catch {
      done(new AppError(400, 'BAD_JSON', 'รูปแบบ JSON ไม่ถูกต้อง'), undefined);
    }
  });

  registerResource(app, vendorsDef);
  registerResource(app, devicesDef);
  registerResource(app, eventsDef, { create: false, update: false });

  // Generate / rotate webhook secret – returned ONCE, stored encrypted
  app.post('/api/ai-vendors/:id/rotate-secret', async (req) => {
    const auth = assertPerm(req, 'ai:manage');
    const { id } = req.params as { id: string };
    const v = await fetchScoped(app.db, vendorsDef, auth, id);
    if (!v) throw notFound();
    const secret = randomToken(32);
    await app.db.query(`UPDATE ai_vendors SET webhook_secret_enc = $2 WHERE id = $1`, [id, app.cipher.encrypt(secret)]);
    await writeAudit(app.db, req, { action: 'rotate_secret', entityType: 'ai-vendors', entityId: id });
    return { data: { webhook_secret: secret, webhook_url: `${app.config.APP_BASE_URL}/api/integrations/ai/${v.code}/events`, note: 'แสดงครั้งเดียว กรุณาบันทึกไว้ในระบบของผู้ให้บริการ' } };
  });

  // ---------- Inbound webhook (HMAC-signed, idempotent) ----------
  app.post('/api/integrations/ai/:vendor/events', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const vendor = await verifyVendor(app, req);
    let events;
    try {
      events = getAdapter(vendor.adapter).normalize(req.body);
    } catch (err) {
      throw unprocessable('payload ไม่ตรงกับรูปแบบของ adapter', { adapter: vendor.adapter, error: (err as Error).message.slice(0, 500) });
    }
    const results: { external_event_id: string; status: 'created' | 'duplicate' | 'unknown_device'; id?: string }[] = [];
    await withTx(app.db, async (db) => {
      for (const e of events) {
        const { rows: devs } = await db.query(`SELECT id, site_id, name FROM ai_devices WHERE vendor_id = $1 AND device_code = $2 AND status <> 'retired'`, [vendor.id, e.deviceCode]);
        const dev = devs[0];
        if (!dev) {
          results.push({ external_event_id: e.externalEventId, status: 'unknown_device' });
          continue;
        }
        const ins = await db.query(
          `INSERT INTO ai_events (vendor_id, device_id, site_id, external_event_id, event_type, severity, occurred_at, description, evidence_url, payload)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (vendor_id, external_event_id) DO NOTHING RETURNING id`,
          [vendor.id, dev.id, dev.site_id, e.externalEventId, e.eventType, e.severity, e.occurredAt, e.description ?? null, e.evidenceUrl ?? null, JSON.stringify(e.raw)],
        );
        if (!ins.rows[0]) {
          results.push({ external_event_id: e.externalEventId, status: 'duplicate' });
          continue;
        }
        const eventId = ins.rows[0].id;
        await db.query(`UPDATE ai_devices SET last_heartbeat_at = now(), status = CASE WHEN status = 'offline' THEN 'online' ELSE status END WHERE id = $1`, [dev.id]);
        if (e.severity === 'high' || e.severity === 'critical') {
          await db.query(
            `INSERT INTO notifications (permission, site_id, type, severity, title, body, entity_type, entity_id, dedupe_key)
             VALUES ('ai:operate', $1, 'ai_event', 'critical', $2, $3, 'ai-events', $4, $5) ON CONFLICT DO NOTHING`,
            [dev.site_id, `AI แจ้งเตือน ${e.severity}: ${e.eventType}`, `${dev.name} ${e.description ?? ''}`.trim(), eventId, `ai:${eventId}`],
          );
        }
        results.push({ external_event_id: e.externalEventId, status: 'created', id: eventId });
      }
      await writeAudit(db, req, { action: 'webhook_ingest', entityType: 'ai-vendors', entityId: vendor.id, newValues: { results } }, { id: null as unknown as string, email: `vendor:${vendor.code}` });
    });
    const created = results.filter((r) => r.status === 'created').length;
    return reply.status(created ? 201 : 200).send({ data: results });
  });

  app.post('/api/integrations/ai/:vendor/heartbeat', async (req) => {
    const vendor = await verifyVendor(app, req);
    const body = z.object({ device_code: z.string().min(1).max(80) }).parse(req.body ?? {});
    const { rowCount } = await app.db.query(
      `UPDATE ai_devices SET last_heartbeat_at = now(), status = CASE WHEN status IN ('offline','online') THEN 'online' ELSE status END
        WHERE vendor_id = $1 AND device_code = $2 AND status <> 'retired'`,
      [vendor.id, body.device_code],
    );
    if (!rowCount) throw notFound('ไม่พบอุปกรณ์');
    return { ok: true };
  });

  // ---------- Operator workflow ----------
  const reasonBody = z.object({ reason: z.string().trim().max(2000).optional() });
  registerTransition(app, eventsDef, 'acknowledge', {
    perm: 'ai:operate',
    action: 'acknowledge',
    from: ['new', 'escalated'],
    to: 'acknowledged',
    body: reasonBody,
    set: (_r, _b, auth) => ({ acknowledged_by: auth.userId, acknowledged_at: new Date() }),
    recordApproval: false,
  });
  registerTransition(app, eventsDef, 'escalate', {
    perm: 'ai:operate',
    action: 'escalate',
    from: ['new', 'acknowledged', 'escalated'],
    to: 'escalated',
    requireReason: true,
    set: (r, _b, auth) => ({ escalated_by: auth.userId, escalated_at: new Date(), escalation_level: Math.min(5, Number(r.escalation_level) + 1) }),
    after: async (db, row) => {
      await db.query(
        `INSERT INTO notifications (permission, site_id, type, severity, title, body, entity_type, entity_id, dedupe_key)
         VALUES ('incidents:manage', $1, 'ai_escalation', 'critical', $2, $3, 'ai-events', $4, $5) ON CONFLICT DO NOTHING`,
        [row.site_id, `ยกระดับเหตุการณ์ AI (ระดับ ${row.escalation_level})`, `${row.event_type} @ ${row.site_name}`, row.id, `ai-esc:${row.id}:${row.escalation_level}`],
      );
    },
  });
  registerTransition(app, eventsDef, 'resolve', {
    perm: 'ai:operate',
    action: 'resolve',
    from: ['new', 'acknowledged', 'escalated'],
    to: 'resolved',
    requireReason: true,
    set: (_r, b, auth) => ({ resolved_by: auth.userId, resolved_at: new Date(), resolution_note: (b as Row).reason }),
  });
  registerTransition(app, eventsDef, 'false-alarm', {
    perm: 'ai:operate',
    action: 'false_alarm',
    from: ['new', 'acknowledged', 'escalated'],
    to: 'false_alarm',
    requireReason: true,
    set: (_r, b, auth) => ({ resolved_by: auth.userId, resolved_at: new Date(), resolution_note: (b as Row).reason }),
  });

  // Convert AI event into a security incident (linked both ways)
  app.post('/api/ai-events/:id/create-incident', async (req, reply) => {
    const auth = assertPerm(req, 'ai:operate');
    assertPerm(req, 'incidents:report');
    const { id } = req.params as { id: string };
    return withTx(app.db, async (db) => {
      const ev = await fetchScoped(db, eventsDef, auth, id, true);
      if (!ev) throw notFound();
      if (ev.incident_id) throw unprocessable(`เหตุการณ์นี้สร้าง Incident แล้ว (${ev.incident_no})`);
      const { rows: no } = await db.query(`SELECT next_doc_no('INC','INC',to_char(now(),'YYYYMM')) AS no`);
      const { rows } = await db.query(
        `INSERT INTO incidents (incident_no, site_id, title, category, severity, occurred_at, location_text, description, ai_event_id, reported_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [
          no[0].no,
          ev.site_id,
          `[AI] ${ev.event_type} - ${ev.device_name ?? ''}`.trim(),
          incidentCategoryFor(String(ev.event_type)),
          ev.severity,
          ev.occurred_at,
          ev.device_name,
          `สร้างจากเหตุการณ์ AI ${ev.external_event_id}: ${ev.description ?? ''}${ev.evidence_url ? `\nหลักฐาน: ${ev.evidence_url}` : ''}`,
          id,
          auth.userId,
        ],
      );
      await db.query(`INSERT INTO incident_actions (incident_id, action_type, to_status, note, created_by) VALUES ($1,'status_change','reported',$2,$3)`, [
        rows[0].id,
        `สร้างจาก AI event ${ev.external_event_id}`,
        auth.userId,
      ]);
      await db.query(
        `UPDATE ai_events SET incident_id = $2, status = CASE WHEN status = 'new' THEN 'acknowledged' ELSE status END,
                acknowledged_by = coalesce(acknowledged_by, $3), acknowledged_at = coalesce(acknowledged_at, now()) WHERE id = $1`,
        [id, rows[0].id, auth.userId],
      );
      await writeAudit(db, req, { action: 'create_incident', entityType: 'ai-events', entityId: id, newValues: { incident_id: rows[0].id, incident_no: rows[0].incident_no } });
      reply.status(201); // sent by Fastify after withTx() has committed (R-17)
      return { data: rows[0] };
    });
  });

  app.get('/api/ai/command-center', async (req) => {
    const auth = assertPerm(req, 'ai:read');
    const params: unknown[] = [];
    const { scopeSql } = await import('../lib/resource.js');
    const scope = scopeSql({ site: 'd.site_id' }, auth, params);
    const { rows } = await app.db.query(
      `SELECT s.id AS site_id, s.name AS site_name,
              count(d.*)::int AS devices,
              count(d.*) FILTER (WHERE d.status = 'online')::int AS online,
              count(d.*) FILTER (WHERE d.status = 'offline')::int AS offline,
              (SELECT count(*)::int FROM ai_events e WHERE e.site_id = s.id AND e.status IN ('new','escalated')) AS pending_events
         FROM ai_devices d JOIN sites s ON s.id = d.site_id
        WHERE d.status <> 'retired' AND ${scope}
        GROUP BY s.id, s.name ORDER BY pending_events DESC, s.name`,
      params,
    );
    return { data: rows };
  });
}
