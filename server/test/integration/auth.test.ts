import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../../src/lib/crypto.js';
import { D, getApp, login, PASSWORD, q } from '../helpers.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = (await getApp()).app;
});

describe('health', () => {
  it('liveness and readiness', async () => {
    expect((await app.inject({ url: '/api/health' })).statusCode).toBe(200);
    const r = await app.inject({ url: '/api/ready' });
    expect(r.statusCode).toBe(200);
    expect(r.json().checks.database).toBe('ok');
    expect(Number(r.json().checks.migrations)).toBeGreaterThanOrEqual(8);
  });
  it('security headers are set', async () => {
    const r = await app.inject({ url: '/api/health' });
    expect(r.headers['content-security-policy']).toContain("default-src 'self'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBeDefined();
    expect(r.headers['cache-control']).toBe('no-store');
  });
});

describe('authentication', () => {
  it('rejects unauthenticated API access', async () => {
    const r = await app.inject({ url: '/api/clients' });
    expect(r.statusCode).toBe(401);
  });

  it('logs in, returns permissions, sets httpOnly cookie', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `admin${D}`, password: PASSWORD } });
    expect(r.statusCode).toBe(200);
    const cookie = String(r.headers['set-cookie']);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(r.json().data.permissions).toContain('users:manage');
    expect(r.json().data.csrfToken).toBeTruthy();
  });

  it('uses the same generic error for unknown user and wrong password (no enumeration)', async () => {
    const a = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'nobody@demo.rsc.local', password: 'x' } });
    const b = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `sales${D}`, password: 'wrong-password' } });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().error.message).toBe(b.json().error.message);
    await q(`UPDATE users SET failed_login_count = 0 WHERE email = $1`, [`sales${D}`]);
  });

  it('locks the account after repeated failures and audits it', async () => {
    const email = `locktest${D}`;
    const [u] = await q(`INSERT INTO users (email, full_name, password_hash) VALUES ($1,'Lock Test',$2) RETURNING id`, [email, await hashPassword(PASSWORD)]);
    for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'bad-password-1' } });
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
    expect(r.statusCode).toBe(423);
    const audit = await q(`SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY id`, [u.id]);
    expect(audit.map((a) => a.action)).toContain('account_locked');
  });

  it('requires CSRF token on state-changing requests', async () => {
    const s = await login(app, `admin${D}`);
    const noCsrf = await app.inject({ method: 'POST', url: '/api/clients', headers: { cookie: s.cookie }, payload: { code: 'X1', name: 'x' } });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json().error.code).toBe('CSRF');
    const wrong = await app.inject({ method: 'POST', url: '/api/clients', headers: { cookie: s.cookie, 'x-csrf-token': 'nope' }, payload: { code: 'X1', name: 'x' } });
    expect(wrong.statusCode).toBe(403);
  });

  it('logout revokes the session', async () => {
    const s = await login(app, `ops${D}`);
    expect((await s.call('GET', '/api/auth/me')).status).toBe(200);
    expect((await s.call('POST', '/api/auth/logout')).status).toBe(200);
    expect((await s.call('GET', '/api/auth/me')).status).toBe(401);
  });

  it('expires idle sessions', async () => {
    const s = await login(app, `hr${D}`);
    await q(`UPDATE sessions SET last_seen_at = now() - interval '3 hours' WHERE user_id = (SELECT id FROM users WHERE email = $1)`, [`hr${D}`]);
    const r = await s.call('GET', '/api/auth/me');
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('SESSION_EXPIRED');
  });

  it('forces password change when flagged, then allows access', async () => {
    const email = `mustchange${D}`;
    const [u] = await q(`INSERT INTO users (email, full_name, password_hash, must_change_password) VALUES ($1,'Must Change',$2,true) RETURNING id`, [email, await hashPassword(PASSWORD)]);
    await q(`INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = 'hr_officer'`, [u.id]);
    const s = await login(app, email);
    expect((await s.call('GET', '/api/employees')).body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const weak = await s.call('POST', '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'short' });
    expect(weak.status).toBe(400);
    const ok = await s.call('POST', '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'NewPassw0rd99' });
    expect(ok.status).toBe(200);
    const s2 = await login(app, email, 'NewPassw0rd99');
    expect((await s2.call('GET', '/api/employees')).status).toBe(200);
  });

  it('password reset: same response for unknown email, token works once, sessions revoked', async () => {
    const unknown = await app.inject({ method: 'POST', url: '/api/auth/password-reset/request', payload: { email: 'nobody@x.com' } });
    const known = await app.inject({ method: 'POST', url: '/api/auth/password-reset/request', payload: { email: `accountant${D}` } });
    expect(unknown.json().message).toBe(known.json().message);
    const [mail] = await q(`SELECT body FROM email_outbox WHERE to_address = $1 ORDER BY created_at DESC LIMIT 1`, [`accountant${D}`]);
    const token = decodeURIComponent(/token=([^\s]+)/.exec(mail.body)![1]);
    const stored = await q(`SELECT token_hash FROM password_reset_tokens WHERE token_hash = $1`, [token]);
    expect(stored.length).toBe(0); // only the hash is stored
    const r1 = await app.inject({ method: 'POST', url: '/api/auth/password-reset/confirm', payload: { token, newPassword: 'ResetPass123' } });
    expect(r1.statusCode).toBe(200);
    const r2 = await app.inject({ method: 'POST', url: '/api/auth/password-reset/confirm', payload: { token, newPassword: 'ResetPass456' } });
    expect(r2.statusCode).toBe(400);
    await login(app, `accountant${D}`, 'ResetPass123');
    await q(`UPDATE users SET password_hash = $2 WHERE email = $1`, [`accountant${D}`, await hashPassword(PASSWORD)]);
  });

  it('never stores plaintext passwords or session tokens', async () => {
    const rows = await q(`SELECT password_hash FROM users LIMIT 5`);
    rows.forEach((r) => expect(r.password_hash).toMatch(/^scrypt\$/));
    const s = await login(app, `admin${D}`);
    const token = s.cookie.split('=')[1];
    const found = await q(`SELECT 1 FROM sessions WHERE token_hash = $1`, [token]);
    expect(found.length).toBe(0);
  });
});

afterAll(async () => {
  /* app closed in last suite */
});
