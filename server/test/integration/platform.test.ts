import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { signWebhook } from '../../src/modules/ai.js';
import { as, getApp, q } from '../helpers.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = (await getApp()).app;
});

describe('audit log', () => {
  it('is append-only at database level', async () => {
    await expect(q(`UPDATE audit_logs SET action = 'x' WHERE id = (SELECT min(id) FROM audit_logs)`)).rejects.toThrow(/append|เพิ่มได้อย่างเดียว/);
    await expect(q(`DELETE FROM audit_logs WHERE id = (SELECT min(id) FROM audit_logs)`)).rejects.toThrow();
  });
  it('records delete/cancel/export with reason and redacts secrets', async () => {
    const admin = await as('admin');
    const c = await admin.call('POST', '/api/clients', { code: 'AUD1', name: 'Audit Test Co' });
    await admin.call('DELETE', `/api/clients/${c.body.data.id}`, { reason: 'ลูกค้ายกเลิก' });
    const [d] = await q(`SELECT actor_email, reason, old_values, ip FROM audit_logs WHERE entity_id = $1 AND action = 'delete'`, [c.body.data.id]);
    expect(d.actor_email).toBe('admin@demo.rsc.local');
    expect(d.reason).toBe('ลูกค้ายกเลิก');
    expect(d.old_values.name).toBe('Audit Test Co');
    const exp = await admin.call('GET', '/api/clients/export');
    expect(exp.status).toBe(200);
    expect(exp.raw.charCodeAt(0)).toBe(0xfeff);
    const [e] = await q(`SELECT 1 FROM audit_logs WHERE action = 'export' AND entity_type = 'clients' ORDER BY id DESC LIMIT 1`);
    expect(e).toBeTruthy();
    const pw = await q(`SELECT count(*)::int n FROM audit_logs WHERE new_values::text ILIKE '%scrypt$%' OR old_values::text ILIKE '%scrypt$%'`);
    expect(pw[0].n).toBe(0);
  });
  it('audit viewer requires permission', async () => {
    expect((await (await as('ops')).call('GET', '/api/audit-logs')).status).toBe(403);
    const r = await (await as('executive')).call('GET', '/api/audit-logs?action=approve');
    expect(r.status).toBe(200);
  });
});

describe('dashboard aggregation uses real data', () => {
  it('revenue equals SQL sum of issued invoices for the month; scope narrows results', async () => {
    const exec = await as('executive');
    const [m] = await q(`SELECT to_char(coalesce(period_start, issue_date),'YYYY-MM') m FROM invoices WHERE status <> 'draft' AND status <> 'cancelled' AND doc_type = 'tax_invoice' AND period_start IS NOT NULL ORDER BY period_start DESC LIMIT 1`);
    const r = await exec.call('GET', `/api/dashboard?month=${m.m}`);
    expect(r.status).toBe(200);
    const [db] = await q(
      `SELECT coalesce(sum(CASE WHEN doc_type='credit_note' THEN -subtotal ELSE subtotal END),0) s FROM invoices
        WHERE status NOT IN ('draft','cancelled') AND doc_type IN ('invoice','tax_invoice','credit_note') AND to_char(coalesce(period_start, issue_date),'YYYY-MM') = $1`,
      [m.m],
    );
    expect(r.body.data.kpis.revenue).toBeCloseTo(Number(db.s), 2);
    const [emps] = await q(`SELECT count(*)::int n FROM employees WHERE status = 'active' AND deleted_at IS NULL`);
    expect(r.body.data.kpis.active_employees).toBe(emps.n);
    // revenue month = service period month; seeded locked payroll exists for that month -> labour cost is final
    expect(r.body.data.kpis.labour_cost_final).toBe(true);
    expect(r.body.data.kpis.labour_cost).toBeGreaterThan(0);
    const area = await as('area');
    const a = await area.call('GET', `/api/dashboard?month=${m.m}`);
    expect(a.body.data.siteCount).toBe(2);
    expect(a.body.data.kpis.revenue).toBeLessThan(r.body.data.kpis.revenue);
  });
});

describe('AI integration webhook (HMAC, replay protection, idempotency)', () => {
  const secret = 'demo-webhook-secret-not-for-production';
  const send = (vendor: string, body: unknown, opts: { secret?: string; ts?: number } = {}) => {
    const raw = JSON.stringify(body);
    const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
    return app.inject({
      method: 'POST',
      url: `/api/integrations/ai/${vendor}/events`,
      headers: { 'content-type': 'application/json', 'x-rsc-timestamp': ts, 'x-rsc-signature': `sha256=${signWebhook(opts.secret ?? secret, ts, raw)}` },
      payload: raw,
    });
  };
  it('rejects bad signature, stale timestamp and unknown vendor', async () => {
    const ev = { alarmId: 'T-1', cameraId: 'CAM-S01-01', alarmType: 'intrusion', level: 4, time: new Date().toISOString() };
    expect((await send('demo-cctv', ev, { secret: 'wrong' })).statusCode).toBe(401);
    expect((await send('demo-cctv', ev, { ts: Math.floor(Date.now() / 1000) - 1000 })).statusCode).toBe(401);
    expect((await send('nope', ev)).statusCode).toBe(401);
  });
  it('ingests via vendor adapter, is idempotent, notifies on critical', async () => {
    const ev = { alarmId: 'T-2', cameraId: 'CAM-S01-01', alarmType: 'intrusion', level: 4, time: new Date().toISOString(), snapshotUrl: 'https://cdn.example.com/x.jpg' };
    const r1 = await send('demo-cctv', ev);
    expect(r1.statusCode).toBe(201);
    expect(r1.json().data[0].status).toBe('created');
    const r2 = await send('demo-cctv', ev);
    expect(r2.statusCode).toBe(200);
    expect(r2.json().data[0].status).toBe('duplicate');
    const unknown = await send('demo-cctv', { ...ev, alarmId: 'T-3', cameraId: 'NOPE' });
    expect(unknown.json().data[0].status).toBe('unknown_device');
    const bad = await send('demo-cctv', { foo: 'bar' });
    expect(bad.statusCode).toBe(422);
    const id = r1.json().data[0].id;
    const [n] = await q(`SELECT severity FROM notifications WHERE entity_id = $1`, [id]);
    expect(n.severity).toBe('critical');
  });
  it('operator acknowledges, escalates and converts to incident', async () => {
    const ai = await as('ai');
    const [ev] = await q(`SELECT id FROM ai_events WHERE external_event_id = 'T-2'`);
    expect((await ai.call('POST', `/api/ai-events/${ev.id}/acknowledge`)).status).toBe(200);
    expect((await ai.call('POST', `/api/ai-events/${ev.id}/escalate`, { reason: 'ต้องการกำลังเสริม' })).status).toBe(200);
    const inc = await ai.call('POST', `/api/ai-events/${ev.id}/create-incident`);
    expect(inc.status).toBe(201);
    expect(inc.body.data.category).toBe('intrusion');
    expect((await ai.call('POST', `/api/ai-events/${ev.id}/create-incident`)).status).toBe(422);
    expect((await ai.call('GET', '/api/employees')).status).toBe(403);
  });
});

describe('migrations', () => {
  it('re-running is a no-op and edited migrations are detected', async () => {
    const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const res = await runMigrations(pool);
    expect(res.applied.length).toBe(0);
    const [{ checksum }] = (await pool.query(`SELECT checksum FROM schema_migrations WHERE version = '0001_foundation.sql'`)).rows;
    await pool.query(`UPDATE schema_migrations SET checksum = 'tampered' WHERE version = '0001_foundation.sql'`);
    await expect(runMigrations(pool)).rejects.toThrow(/checksum mismatch/);
    await pool.query(`UPDATE schema_migrations SET checksum = $1 WHERE version = '0001_foundation.sql'`, [checksum]);
    await pool.end();
  });
});

describe('API hygiene', () => {
  it('unknown API path returns JSON 404; errors do not leak stack traces', async () => {
    const admin = await as('admin');
    const r = await admin.call('GET', '/api/does-not-exist');
    expect(r.status).toBe(404);
    const bad = await admin.call('POST', '/api/clients', { code: 'bad code!', name: '' });
    expect(bad.status).toBe(400);
    expect(bad.raw).not.toMatch(/at .*\.ts:\d+/);
  });
  it('rejects malformed JSON on webhook with 400', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/integrations/ai/demo-cctv/events', headers: { 'content-type': 'application/json' }, payload: '{bad' });
    expect(r.statusCode).toBe(400);
  });
});

afterAll(async () => {
  const s = await getApp();
  await s.app.close();
  await s.pool.end();
});
