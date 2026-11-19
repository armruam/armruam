/**
 * Creates the first Super Admin (idempotent: refuses if the email exists).
 *
 * Usage:
 *   ADMIN_EMAIL=admin@raumpol.com ADMIN_NAME="ผู้ดูแลระบบ" npm run create-admin
 * The password is read from ADMIN_PASSWORD, or generated and printed ONCE.
 * The account must change password at first login.
 */
import { createPool } from '../db/pool.js';
import { hashPassword, passwordPolicyError, randomToken } from '../lib/crypto.js';

const url = process.env.DATABASE_URL;
const email = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
const name = (process.env.ADMIN_NAME ?? 'ผู้ดูแลระบบ').trim();
if (!url || !email) {
  console.error('DATABASE_URL and ADMIN_EMAIL are required');
  process.exit(1);
}
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('ADMIN_EMAIL is not a valid email');
  process.exit(1);
}
const generated = !process.env.ADMIN_PASSWORD;
const password = process.env.ADMIN_PASSWORD ?? `Rsc${randomToken(12)}7`;
const policy = passwordPolicyError(password);
if (policy) {
  console.error(`Password policy: ${policy}`);
  process.exit(1);
}

const pool = createPool(url, { ssl: ['1', 'true'].includes(String(process.env.DATABASE_SSL)) });
try {
  const exists = await pool.query(`SELECT 1 FROM users WHERE email = $1 AND deleted_at IS NULL`, [email]);
  if (exists.rows[0]) {
    console.error(`User ${email} already exists. Nothing changed.`);
    process.exitCode = 2;
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO users (email, full_name, password_hash, must_change_password) VALUES ($1,$2,$3,true) RETURNING id`,
        [email, name, await hashPassword(password)],
      );
      await client.query(`INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = 'super_admin'`, [rows[0].id]);
      await client.query(
        `INSERT INTO audit_logs (actor_email, action, entity_type, entity_id, new_values) VALUES ('cli:create-admin', 'create', 'users', $1, $2)`,
        [rows[0].id, JSON.stringify({ email, role: 'super_admin' })],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    console.log(`Super Admin created: ${email}`);
    if (generated) console.log(`Temporary password (shown once, change at first login): ${password}`);
  }
} finally {
  await pool.end();
}
