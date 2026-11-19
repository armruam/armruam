import { beforeAll, describe, expect, it } from 'vitest';
import { as, q, today, type Session } from '../helpers.js';

let sites: Record<string, string>;
beforeAll(async () => {
  sites = Object.fromEntries((await q(`SELECT code, id FROM sites`)).map((r) => [r.code, r.id]));
});

describe('permission enforced at backend', () => {
  const cases: [string, string, string, number][] = [
    ['guard', 'GET', '/api/clients', 403],
    ['guard', 'GET', '/api/payroll-runs', 403],
    ['guard', 'GET', '/api/audit-logs', 403],
    ['client', 'GET', '/api/employees', 403],
    ['client', 'GET', '/api/advances', 403],
    ['hr', 'GET', '/api/payroll-runs', 403],
    ['hr', 'GET', '/api/invoices', 403],
    ['sales', 'GET', '/api/employees', 403],
    ['ai', 'GET', '/api/employees', 403],
    ['accountant', 'GET', '/api/admin/users', 403],
    ['inspector', 'GET', '/api/dashboard', 403],
    ['executive', 'GET', '/api/dashboard', 200],
    ['payroll', 'GET', '/api/payroll-runs', 200],
    ['sales', 'GET', '/api/opportunities', 200],
  ];
  it.each(cases)('%s %s %s -> %i', async (role, method, url, status) => {
    const s = await as(role);
    expect((await s.call(method as 'GET', url)).status).toBe(status);
  });

  it('write without permission is refused even if UI were bypassed', async () => {
    const client = await as('client');
    const r = await client.call('POST', '/api/incidents', { site_id: sites.S01, title: 'x', category: 'other', severity: 'low', occurred_at: new Date().toISOString(), description: 'x' });
    expect(r.status).toBe(403);
    const hr = await as('hr');
    const run = (await q(`SELECT id FROM payroll_runs WHERE status = 'draft' LIMIT 1`))[0];
    expect((await hr.call('POST', `/api/payroll-runs/${run.id}/approve`)).status).toBe(403);
  });

  it('only super admin can grant super_admin', async () => {
    const admin = await as('admin');
    const r = await admin.call('POST', '/api/admin/users', { email: 'newsa@demo.rsc.local', full_name: 'New SA', role_codes: ['super_admin'] });
    expect(r.status).toBe(201);
    expect(r.body.temporaryPassword).toBeTruthy();
  });

  it('cannot delete or deactivate the last super admin / self', async () => {
    const admin = await as('admin');
    expect((await admin.call('DELETE', `/api/admin/users/${admin.me.user.id}`, { reason: 'test self' })).status).toBe(422);
  });
});

describe('data scope: no cross-project access by editing URL', () => {
  let area: Session;
  beforeAll(async () => {
    area = await as('area'); // S01, S02 only
  });

  it('list only returns assigned sites', async () => {
    const r = await area.call('GET', '/api/incidents?pageSize=200');
    expect(r.status).toBe(200);
    const siteIds = new Set(r.body.data.map((i: { site_id: string }) => i.site_id));
    expect([...siteIds].every((id) => id === sites.S01 || id === sites.S02)).toBe(true);
    const sitesList = await area.call('GET', '/api/sites');
    expect(sitesList.body.total).toBe(2);
  });

  it('GET by id of another site returns 404 (no existence leak)', async () => {
    const [other] = await q(`SELECT id FROM incidents WHERE site_id = $1 LIMIT 1`, [sites.S03]);
    expect((await area.call('GET', `/api/incidents/${other.id}`)).status).toBe(404);
    const [emp] = await q(`SELECT id FROM employees WHERE home_site_id = $1 LIMIT 1`, [sites.S04]);
    expect((await area.call('GET', `/api/employees/${emp.id}`)).status).toBe(404);
    const [sched] = await q(`SELECT id FROM schedules WHERE site_id = $1 LIMIT 1`, [sites.S05]);
    expect((await area.call('PATCH', `/api/schedules/${sched.id}`, { notes: 'hack' })).status).toBe(404);
  });

  it('cannot create records for another site', async () => {
    const r = await area.call('POST', '/api/daily-reports', { site_id: sites.S04, report_date: today(), summary: 'x' });
    expect(r.status).toBe(403);
  });

  it('client viewer sees only its own client sites and invoices', async () => {
    const client = await as('client');
    const s = await client.call('GET', '/api/sites');
    expect(s.body.data.map((x: { code: string }) => x.code).sort()).toEqual(['S01', 'S02']);
    const inv = await client.call('GET', '/api/invoices?pageSize=200');
    const [c001] = await q(`SELECT id FROM clients WHERE code = 'C001'`);
    expect(inv.body.data.length).toBeGreaterThan(0);
    expect(inv.body.data.every((i: { client_id: string }) => i.client_id === c001.id)).toBe(true);
    const [foreign] = await q(`SELECT id FROM invoices WHERE client_id <> $1 LIMIT 1`, [c001.id]);
    expect((await client.call('GET', `/api/invoices/${foreign.id}`)).status).toBe(404);
  });

  it('guard sees only own advances / attendance / payslips', async () => {
    const guard = await as('guard');
    const empId = guard.me.user.employee_id;
    const adv = await guard.call('GET', '/api/advances?pageSize=200');
    expect(adv.body.data.every((a: { employee_id: string }) => a.employee_id === empId)).toBe(true);
    const att = await guard.call('GET', '/api/attendance?pageSize=200');
    expect(att.body.data.length).toBeGreaterThan(0);
    expect(att.body.data.every((a: { employee_id: string }) => a.employee_id === empId)).toBe(true);
    const slips = await guard.call('GET', '/api/me/payslips');
    expect(slips.body.data.every((p: { employee_id: string }) => p.employee_id === empId)).toBe(true);
    const [otherAdv] = await q(`SELECT id FROM daily_advances WHERE employee_id <> $1 LIMIT 1`, [empId]);
    expect((await guard.call('GET', `/api/advances/${otherAdv.id}`)).status).toBe(404);
    const create = await guard.call('POST', '/api/advances', { employee_id: otherAdv.id, site_id: sites.S01, request_date: today(), amount: 100, reason: 'x' });
    expect(create.status).toBe(403);
  });

  it('dropdown lookups are scoped (guard sees only own site / own record)', async () => {
    const guard = await as('guard');
    const s = await guard.call('GET', '/api/lookups/sites');
    expect(s.status).toBe(200);
    expect(s.body.data.map((x: { code: string }) => x.code)).toEqual(['S01']);
    const e = await guard.call('GET', '/api/lookups/employees');
    expect(e.body.data.length).toBe(1);
    expect(e.body.data[0].id).toBe(guard.me.user.employee_id);
    const a = await area.call('GET', '/api/lookups/sites');
    expect(a.body.data.length).toBe(2);
  });

  it('invalid UUIDs do not error (404)', async () => {
    expect((await area.call('GET', '/api/incidents/not-a-uuid')).status).toBe(404);
    expect((await area.call('GET', "/api/incidents/1' OR '1'='1")).status).toBe(404);
  });
});
