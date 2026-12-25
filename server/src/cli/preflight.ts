/**
 * Pre-deployment checks for a target environment. Read-only except a probe file in STORAGE_DIR.
 * Never prints secret values (only variable names and PASS/WARN/FAIL).
 *
 *   node server/dist/cli/preflight.js            # uses process.env (e.g. --env-file staging.env)
 *   node server/dist/cli/preflight.js --strict   # WARN also fails (use before production)
 *
 * Exit code: 0 = ready, 1 = blocking problem.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { loadConfig } from '../config.js';
import { defaultMigrationsDir } from '../db/migrate.js';
import { FieldCipher } from '../lib/crypto.js';

type Level = 'PASS' | 'WARN' | 'FAIL';
const results: { level: Level; name: string; detail: string }[] = [];
const report = (level: Level, name: string, detail = '') => {
  results.push({ level, name, detail });
  console.log(`${level.padEnd(4)}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const strict = process.argv.includes('--strict');

async function main() {
  // 1) configuration
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig();
    report('PASS', 'environment variables valid');
  } catch (err) {
    // loadConfig lists variable names and rules only (no values)
    report('FAIL', 'environment variables', (err as Error).message.replace(/\n/g, ' '));
    return;
  }
  if (config.NODE_ENV !== 'production') report('WARN', 'NODE_ENV', `is "${config.NODE_ENV}" (staging/production should run "production")`);
  else report('PASS', 'NODE_ENV=production (secure cookies, HSTS)');
  report('PASS', 'DEPLOY_ENV', `${config.deployEnv}${config.deployEnv === 'production' ? ' (demo/test seed refused)' : ''}`);
  if (!config.TRUST_PROXY) report('WARN', 'TRUST_PROXY', 'false — client IPs in audit log will be the proxy IP when behind a reverse proxy');
  if (config.CORS_ORIGINS) report('WARN', 'CORS_ORIGINS', 'extra origins configured — confirm each is trusted');

  // 2) database
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL, ssl: config.DATABASE_SSL ? { rejectUnauthorized: true } : undefined, max: 2, connectionTimeoutMillis: 10_000 });
  try {
    const { rows: v } = await pool.query<{ server_version_num: string }>(`SHOW server_version_num`);
    const major = Math.floor(Number(v[0].server_version_num) / 10000);
    report(major >= 14 ? 'PASS' : 'FAIL', 'PostgreSQL version', `${major} (need >= 14, 16 recommended)`);

    const { rows: ssl } = await pool.query<{ ssl: boolean | null }>(`SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()`);
    if (ssl[0]?.ssl) report('PASS', 'database connection uses TLS');
    else report(config.isProd ? 'WARN' : 'PASS', 'database connection TLS', 'not encrypted (acceptable only on a private network)');

    const { rows: role } = await pool.query<{ rolsuper: boolean; can_create: boolean; db: string }>(
      `SELECT r.rolsuper, has_database_privilege(current_database(), 'CREATE') AS can_create, current_database() AS db FROM pg_roles r WHERE r.rolname = current_user`,
    );
    report(role[0].rolsuper ? (config.isProd ? 'FAIL' : 'WARN') : 'PASS', 'app role is not superuser', role[0].rolsuper ? 'use a dedicated owner role without SUPERUSER' : '');

    const { rows: ext } = await pool.query<{ name: string; installed: string | null }>(
      `SELECT name, installed_version AS installed FROM pg_available_extensions WHERE name IN ('pgcrypto','citext','btree_gist')`,
    );
    const missing = ['pgcrypto', 'citext', 'btree_gist'].filter((e) => !ext.find((x) => x.name === e));
    report(missing.length ? 'FAIL' : 'PASS', 'required extensions available', missing.length ? `missing: ${missing.join(', ')}` : 'pgcrypto, citext, btree_gist');

    // 3) migrations
    const dir = defaultMigrationsDir();
    const files = (await readdir(dir)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
    const { rows: hasTable } = await pool.query(`SELECT to_regclass('public.schema_migrations') AS t`);
    const applied = new Map<string, string>();
    if (hasTable[0].t) {
      const { rows } = await pool.query<{ version: string; checksum: string }>(`SELECT version, checksum FROM schema_migrations`);
      rows.forEach((r) => applied.set(r.version, r.checksum));
    }
    let mismatch = 0;
    for (const f of files) {
      const sum = createHash('sha256').update(await readFile(path.join(dir, f), 'utf8')).digest('hex');
      if (applied.has(f) && applied.get(f) !== sum) mismatch++;
    }
    const pending = files.filter((f) => !applied.has(f));
    if (mismatch) report('FAIL', 'migration checksums', `${mismatch} applied migration(s) differ from files`);
    else if (applied.size === 0 && !role[0].can_create) report('FAIL', 'migrations', 'fresh database but role lacks CREATE privilege');
    else report('PASS', 'migrations', pending.length ? `${pending.length} pending: ${pending.join(', ')} (run migrate step)` : `up to date (${files.length})`);

    if (hasTable[0].t && applied.has('0001_foundation.sql')) {
      // 4) data safety checks (only once schema exists)
      const { rows: demo } = await pool.query<{ n: number }>(`SELECT count(*)::int n FROM users WHERE email LIKE '%@demo.rsc.local'`);
      if (demo[0].n > 0)
        report(
          config.deployEnv === 'production' ? 'FAIL' : 'WARN',
          'demo accounts present',
          config.deployEnv === 'production'
            ? `${demo[0].n} @demo.rsc.local users — test data must never exist in production`
            : `${demo[0].n} @demo.rsc.local users — synthetic test data (allowed on ${config.deployEnv} only; never copy this database to production)`,
        );
      else report('PASS', 'no demo accounts');

      const { rows: admins } = await pool.query<{ n: number }>(
        `SELECT count(*)::int n FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
          WHERE r.code = 'super_admin' AND u.is_active AND u.deleted_at IS NULL`,
      );
      report(admins[0].n >= 2 ? 'PASS' : 'WARN', 'active Super Admins', `${admins[0].n} (create-admin for the first; keep 2 for break-glass)`);

      const { rows: enc } = await pool.query<{ v: string }>(
        `SELECT national_id_enc AS v FROM employees WHERE national_id_enc IS NOT NULL
         UNION ALL SELECT bank_account_enc FROM employees WHERE bank_account_enc IS NOT NULL LIMIT 3`,
      );
      if (enc.length) {
        const cipher = new FieldCipher(config.PII_ENCRYPTION_KEY);
        try {
          enc.forEach((e) => cipher.decrypt(e.v));
          report('PASS', 'PII_ENCRYPTION_KEY decrypts existing data');
        } catch {
          report('FAIL', 'PII_ENCRYPTION_KEY', 'cannot decrypt existing employee data — WRONG KEY (do not start the app)');
        }
      } else report('PASS', 'PII_ENCRYPTION_KEY', 'no encrypted data yet (store the key in the offline vault now)');

      const { rows: clock } = await pool.query<{ drift: number }>(`SELECT abs(extract(epoch FROM (now() - $1::timestamptz)))::int AS drift`, [new Date()]);
      report(clock[0].drift > 60 ? 'WARN' : 'PASS', 'clock drift app↔db', `${clock[0].drift}s`);
    }
  } catch (err) {
    report('FAIL', 'database connection', (err as { code?: string; message: string }).code ?? 'connection failed (check host, firewall allowlist, credentials, DATABASE_SSL)');
  } finally {
    await pool.end().catch(() => undefined);
  }

  // 5) storage
  try {
    const dir = path.resolve(config.STORAGE_DIR);
    await mkdir(dir, { recursive: true, mode: 0o750 });
    const probe = path.join(dir, `.preflight-${process.pid}`);
    await writeFile(probe, 'ok');
    await unlink(probe);
    report('PASS', 'STORAGE_DIR writable', dir);
  } catch {
    report('FAIL', 'STORAGE_DIR writable', 'cannot write (mount a persistent volume owned by the app user)');
  }

  // 6) email
  if (!config.SMTP_URL) report('WARN', 'SMTP_URL', 'not set — password-reset emails stay queued (admin reset still works)');
  else {
    try {
      await nodemailer.createTransport(config.SMTP_URL).verify();
      report('PASS', 'SMTP connection & auth');
    } catch (err) {
      report('FAIL', 'SMTP connection', (err as { code?: string }).code ?? 'verify failed');
    }
  }
}

await main();
const fails = results.filter((r) => r.level === 'FAIL').length;
const warns = results.filter((r) => r.level === 'WARN').length;
console.log(`\nPREFLIGHT: ${fails} fail, ${warns} warn, ${results.length - fails - warns} pass${strict ? ' (strict)' : ''}`);
process.exitCode = fails || (strict && warns) ? 1 : 0;
