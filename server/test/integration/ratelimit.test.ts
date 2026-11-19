import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { MemoryStorage, login } from '../helpers.js';

const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 4 });
afterAll(async () => pool.end());

describe('rate limiting', () => {
  it('limits per session (users behind one NAT IP do not throttle each other) and per IP for anonymous', async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789',
      PII_ENCRYPTION_KEY: process.env.TEST_PII_KEY,
      RATE_LIMIT_MAX: '12',
      RATE_LIMIT_LOGIN_MAX: '100',
      LOG_LEVEL: 'silent',
    } as NodeJS.ProcessEnv);
    const app = await buildApp({ config, pool, storage: new MemoryStorage(), logger: false });
    await app.ready();
    const a = await login(app, 'hr@demo.rsc.local');
    const b = await login(app, 'ops@demo.rsc.local');
    const codes: number[] = [];
    for (let i = 0; i < 14; i++) codes.push((await a.call('GET', '/api/auth/me')).status);
    expect(codes).toContain(429);
    expect((await b.call('GET', '/api/auth/me')).status).toBe(200);
    const anon: number[] = [];
    for (let i = 0; i < 14; i++) anon.push((await app.inject({ url: '/api/clients' })).statusCode);
    expect(anon).toContain(429);
    const limited = await a.call('GET', '/api/auth/me');
    expect(limited.body.error.message).toContain('บ่อยเกินไป');
    await app.close();
  });
});
