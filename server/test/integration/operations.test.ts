import type { FastifyInstance } from 'fastify';
import { beforeAll, describe, expect, it } from 'vitest';
import { as, getApp, q, type Session } from '../helpers.js';

let app: FastifyInstance;
let sites: Record<string, string>;
let sup: Session, area: Session, ops: Session;
beforeAll(async () => {
  app = (await getApp()).app;
  sites = Object.fromEntries((await q(`SELECT code, id FROM sites`)).map((r) => [r.code, r.id]));
  [sup, area, ops] = await Promise.all([as('supervisor'), as('area'), as('ops')]);
});

// Minimal valid PNG (1x1)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function multipart(fields: Record<string, string>, file: { name: string; content: Buffer; type: string }) {
  const boundary = '----rsc' + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`));
  parts.push(file.content);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}
async function upload(s: Session, fields: Record<string, string>, file: { name: string; content: Buffer; type: string }) {
  const m = multipart(fields, file);
  const r = await app.inject({ method: 'POST', url: '/api/files', headers: { cookie: s.cookie, 'x-csrf-token': s.csrf, 'content-type': m.contentType }, payload: m.payload });
  return { status: r.statusCode, body: r.json() };
}

describe('incident lifecycle', () => {
  let id: string;
  it('guard/supervisor reports; critical creates notification', async () => {
    const r = await sup.call('POST', '/api/incidents', { site_id: sites.S01, title: 'ทดสอบบุกรุก', category: 'intrusion', severity: 'critical', occurred_at: new Date().toISOString(), description: 'พบบุคคล' });
    expect(r.status).toBe(201);
    id = r.body.data.id;
    expect(r.body.data.incident_no).toMatch(/^INC-/);
    const n = await q(`SELECT 1 FROM notifications WHERE entity_id = $1`, [id]);
    expect(n.length).toBe(1);
  });
  it('rejects future occurred_at', async () => {
    const r = await sup.call('POST', '/api/incidents', { site_id: sites.S01, title: 'x', category: 'other', severity: 'low', occurred_at: new Date(Date.now() + 86400_000).toISOString(), description: 'x' });
    expect(r.status).toBe(400);
  });
  it('status moves forward only; closing needs root cause, corrective action and close permission', async () => {
    expect((await sup.call('POST', `/api/incidents/${id}/status`, { to_status: 'acknowledged', note: 'รับทราบ' })).status).toBe(200);
    expect((await sup.call('POST', `/api/incidents/${id}/status`, { to_status: 'reported', note: 'ย้อน' })).status).toBe(422);
    expect((await sup.call('POST', `/api/incidents/${id}/status`, { to_status: 'closed', note: 'ปิด', root_cause: 'x', corrective_action: 'y' })).status).toBe(403);
    expect((await area.call('POST', `/api/incidents/${id}/status`, { to_status: 'closed', note: 'ปิด' })).status).toBe(422);
    const ok = await area.call('POST', `/api/incidents/${id}/status`, { to_status: 'closed', note: 'ปิดเหตุการณ์', root_cause: 'รั้วชำรุด', corrective_action: 'ซ่อมรั้ว' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.closed_by).toBe(area.me.user.id);
    const tl = await area.call('GET', `/api/incidents/${id}/timeline`);
    expect(tl.body.data.map((t: { to_status: string }) => t.to_status)).toEqual(['reported', 'acknowledged', 'closed']);
  });
  it('closed incident is immutable', async () => {
    expect((await area.call('PATCH', `/api/incidents/${id}`, { title: 'แก้' })).status).toBe(422);
    await expect(q(`UPDATE incidents SET title = 'x' WHERE id = $1`, [id])).rejects.toThrow(/ปิดแล้ว/);
  });
});

describe('file upload security & private access', () => {
  let incidentId: string;
  let fileId: string;
  beforeAll(async () => {
    const r = await sup.call('POST', '/api/incidents', { site_id: sites.S01, title: 'หลักฐาน', category: 'theft', severity: 'low', occurred_at: new Date().toISOString(), description: 'x' });
    incidentId = r.body.data.id;
  });
  it('rejects dangerous or disguised files', async () => {
    const exe = await upload(sup, { entity_type: 'incidents', entity_id: incidentId }, { name: 'photo.jpg', content: Buffer.from('MZ\x90\x00 fake exe payload'), type: 'image/jpeg' });
    expect(exe.status).toBe(400);
    const svg = await upload(sup, { entity_type: 'incidents', entity_id: incidentId }, { name: 'x.svg', content: Buffer.from('<svg onload="alert(1)"></svg>'), type: 'image/svg+xml' });
    expect(svg.status).toBe(400);
    const html = await upload(sup, { entity_type: 'incidents', entity_id: incidentId }, { name: 'x.html', content: Buffer.from('<html><script>alert(1)</script></html>'), type: 'text/html' });
    expect(html.status).toBe(400);
    const mismatch = await upload(sup, { entity_type: 'incidents', entity_id: incidentId }, { name: 'x.pdf', content: PNG, type: 'application/pdf' });
    expect(mismatch.status).toBe(400);
  });
  it('accepts a real PNG and stores metadata (hash, private)', async () => {
    const ok = await upload(sup, { entity_type: 'incidents', entity_id: incidentId }, { name: 'evidence.png', content: PNG, type: 'image/png' });
    expect(ok.status).toBe(201);
    fileId = ok.body.data.id;
    const [a] = await q(`SELECT sha256, stored_name, site_id FROM attachments WHERE id = $1`, [fileId]);
    expect(a.sha256).toHaveLength(64);
    expect(a.stored_name).not.toContain('evidence');
    expect(a.site_id).toBe(sites.S01);
  });
  it('download requires session + short-lived signed URL bound to the user; other-site users get 404', async () => {
    const u = await sup.call('GET', `/api/files/${fileId}/url`);
    expect(u.status).toBe(200);
    const url = u.body.data.url as string;
    const ok = await sup.call('GET', url);
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect(String(ok.headers['content-security-policy'])).toContain('sandbox');
    // no session
    expect((await app.inject({ url })).statusCode).toBe(401);
    // another user with same URL (signature bound to user)
    expect((await ops.call('GET', url)).status).toBe(403);
    // tampered expiry
    expect((await sup.call('GET', url.replace(/exp=\d+/, 'exp=9999999999'))).status).toBe(403);
    // expired
    const expired = url.replace(/exp=\d+/, `exp=${Math.floor(Date.now() / 1000) - 10}`);
    expect((await sup.call('GET', expired)).status).toBe(403);
    // user without access to site S01
    const ai = await as('inspector'); // S01-S03 -> has access; use client of other company instead
    expect((await ai.call('GET', `/api/files?entity_type=incidents&entity_id=${incidentId}`)).status).toBe(200);
    const [c3user] = await q(`SELECT id FROM clients WHERE code = 'C003'`);
    await q(`UPDATE users SET client_id = $1 WHERE email = 'client@demo.rsc.local'`, [c3user.id]);
    const otherClient = await as('client');
    expect((await otherClient.call('GET', `/api/files?entity_type=incidents&entity_id=${incidentId}`)).status).toBe(404);
    expect((await otherClient.call('GET', `/api/files/${fileId}/url`)).status).toBe(404);
    const [c1] = await q(`SELECT id FROM clients WHERE code = 'C001'`);
    await q(`UPDATE users SET client_id = $1 WHERE email = 'client@demo.rsc.local'`, [c1.id]);
  });
});

describe('corrective action cannot close without evidence', () => {
  it('blocks close until evidence file + note exist (app and DB trigger)', async () => {
    const c = await area.call('POST', '/api/corrective-actions', { site_id: sites.S01, title: 'ซ่อมไฟ', due_date: '2031-01-01' });
    const id = c.body.data.id;
    await q(`UPDATE corrective_actions SET status = 'pending_verification', evidence_note = 'ดำเนินการแล้ว' WHERE id = $1`, [id]);
    expect((await area.call('POST', `/api/corrective-actions/${id}/close`)).status).toBe(422);
    await expect(q(`UPDATE corrective_actions SET status = 'closed' WHERE id = $1`, [id])).rejects.toThrow(/หลักฐาน/);
    const up = await upload(area, { entity_type: 'corrective-actions', entity_id: id }, { name: 'after.png', content: PNG, type: 'image/png' });
    expect(up.status).toBe(201);
    expect((await area.call('POST', `/api/corrective-actions/${id}/close`)).status).toBe(200);
    expect((await area.call('PATCH', `/api/corrective-actions/${id}`, { title: 'x' })).status).toBe(422);
  });
});

describe('equipment assign/return', () => {
  it('one open assignment per item; return updates status', async () => {
    const [eq] = await q(`SELECT id FROM equipment WHERE status = 'in_stock' LIMIT 1`);
    const [emp] = await q(`SELECT id FROM employees WHERE status = 'active' LIMIT 1`);
    expect((await ops.call('POST', `/api/equipment/${eq.id}/assign`, { employee_id: emp.id })).status).toBe(201);
    expect((await ops.call('POST', `/api/equipment/${eq.id}/assign`, { employee_id: emp.id })).status).toBe(422);
    const ret = await ops.call('POST', `/api/equipment/${eq.id}/return`, { condition: 'damaged' });
    expect(ret.body.data.status).toBe('repair');
  });
});

describe('patrol scan', () => {
  it('scans valid QR at own site, idempotent, rejects unknown QR', async () => {
    const guard = await as('guard');
    const [pt] = await q(`SELECT qr_code FROM patrol_points WHERE site_id = $1 LIMIT 1`, [sites.S01]);
    const ref = crypto.randomUUID();
    const r = await guard.call('POST', '/api/patrol/scan', { qr_code: pt.qr_code, client_ref: ref });
    expect(r.status).toBe(201);
    expect((await guard.call('POST', '/api/patrol/scan', { qr_code: pt.qr_code, client_ref: ref })).body.duplicate).toBe(true);
    expect((await guard.call('POST', '/api/patrol/scan', { qr_code: 'RSC-PP-NOPE' })).status).toBe(404);
    const [other] = await q(`SELECT qr_code FROM patrol_points WHERE site_id = $1 LIMIT 1`, [sites.S04]);
    expect((await guard.call('POST', '/api/patrol/scan', { qr_code: other.qr_code })).status).toBe(403);
    expect((await guard.call('POST', '/api/patrol/scan', { qr_code: pt.qr_code, result: 'issue' })).status).toBe(400);
  });
});
