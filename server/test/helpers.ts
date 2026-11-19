import type { FastifyInstance, InjectOptions } from 'fastify';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { FileStorage } from '../src/lib/files.js';
import { Readable } from 'node:stream';

export const PASSWORD = 'Demo@12345';
export const D = '@demo.rsc.local';

/** In-memory storage so tests never touch disk */
export class MemoryStorage implements FileStorage {
  files = new Map<string, Buffer>();
  async put(buf: Buffer, ext: string) {
    const name = `${Math.random().toString(36).slice(2)}${Date.now()}.${ext}`;
    this.files.set(name, buf);
    return name;
  }
  async get(name: string) {
    const b = this.files.get(name);
    if (!b) throw new Error('missing');
    return Readable.from(b);
  }
  async remove(name: string) {
    this.files.delete(name);
  }
  async healthy() {
    return true;
  }
}

let shared: { app: FastifyInstance; pool: pg.Pool } | null = null;

export async function getApp() {
  if (shared) return shared;
  const url = process.env.TEST_DATABASE_URL!;
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: url,
    SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789',
    PII_ENCRYPTION_KEY: process.env.TEST_PII_KEY!,
    APP_BASE_URL: 'http://localhost:3000',
    RATE_LIMIT_MAX: '100000',
    RATE_LIMIT_LOGIN_MAX: '100000',
    LOG_LEVEL: 'silent',
  } as NodeJS.ProcessEnv);
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const app = await buildApp({ config, pool, storage: new MemoryStorage(), logger: false });
  await app.ready();
  shared = { app, pool };
  return shared;
}

export interface Session {
  cookie: string;
  csrf: string;
  me: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  call: (method: InjectOptions['method'], url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any; raw: string; headers: Record<string, unknown> }>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export async function login(app: FastifyInstance, email: string, password = PASSWORD): Promise<Session> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  if (res.statusCode !== 200) throw new Error(`login failed ${email}: ${res.statusCode} ${res.body}`);
  const setCookie = res.headers['set-cookie'];
  const cookie = (Array.isArray(setCookie) ? setCookie[0] : String(setCookie)).split(';')[0];
  const me = res.json().data;
  const call: Session['call'] = async (method, url, body, headers = {}) => {
    const r = await app.inject({
      method,
      url,
      headers: { cookie, 'x-csrf-token': me.csrfToken, ...headers },
      payload: body === undefined ? (method === 'GET' ? undefined : {}) : (body as InjectOptions['payload']),
    });
    let parsed: unknown = null;
    try {
      parsed = r.body ? JSON.parse(r.body) : null;
    } catch {
      parsed = null;
    }
    return { status: r.statusCode, body: parsed, raw: r.body, headers: r.headers };
  };
  return { cookie, csrf: me.csrfToken, me, call };
}

export const as = async (role: string) => {
  const { app } = await getApp();
  return login(app, `${role}${D}`);
};

export async function q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const { pool } = await getApp();
  return (await pool.query(sql, params)).rows as T[];
}

export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
export const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
