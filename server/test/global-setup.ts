/**
 * Creates a brand-new PostgreSQL database for the test run, applies ALL migrations from scratch
 * (proves migrations work on a fresh DB), seeds demo data, and drops the DB afterwards.
 * Requires TEST_DATABASE_ADMIN_URL (a PostgreSQL role with CREATEDB) — see TEST_REPORT.md.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { runMigrations } from '../src/db/migrate.js';
import { FieldCipher } from '../src/lib/crypto.js';
import { seedDemo } from '../src/seed/seed-demo.js';

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? '';
if (!ADMIN_URL) {
  throw new Error('Set TEST_DATABASE_ADMIN_URL (a PostgreSQL role with CREATEDB), e.g. postgres://user:pass@localhost:5432/postgres');
}
export const TEST_PII_KEY = 'a'.repeat(64);

export default async function setup() {
  const dbName = `rsc_test_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const u = new URL(ADMIN_URL);
  u.pathname = `/${dbName}`;
  const url = u.toString();
  process.env.TEST_DATABASE_URL = url;
  process.env.TEST_PII_KEY = TEST_PII_KEY;

  const pool = new pg.Pool({ connectionString: url });
  const res = await runMigrations(pool);
  if (res.applied.length < 8) throw new Error('migrations did not apply');
  process.env.ALLOW_DEMO_SEED = 'true';
  await seedDemo(pool, new FieldCipher(TEST_PII_KEY), () => undefined);
  await pool.end();

  return async () => {
    if (process.env.KEEP_TEST_DB === 'true') return;
    const a = new pg.Client({ connectionString: ADMIN_URL });
    await a.connect();
    await a.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [dbName]);
    await a.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await a.end();
  };
}
