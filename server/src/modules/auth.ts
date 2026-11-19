import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import { writeAudit } from '../lib/audit.js';
import { hashPassword, passwordPolicyError, randomToken, sha256, verifyPassword } from '../lib/crypto.js';
import { AppError, badRequest } from '../lib/errors.js';
import { loadUserAccess, requireAuth } from '../lib/rbac.js';
import { clearSessionCookie, createSession, setSessionCookie } from '../lib/session.js';

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('อีเมลไม่ถูกต้อง').max(200),
  password: z.string().min(1, 'กรุณากรอกรหัสผ่าน').max(200),
});

// Constant dummy hash used to equalise timing when the user does not exist
let dummyHash: string | null = null;

export async function authRoutes(app: FastifyInstance) {
  dummyHash ??= await hashPassword(randomToken(16));
  const loginLimit = {
    config: { rateLimit: { max: app.config.RATE_LIMIT_LOGIN_MAX, timeWindow: '1 minute' } },
  };

  app.post('/api/auth/login', loginLimit, async (req, reply) => {
    const { email, password } = loginSchema.parse(req.body ?? {});
    const { rows } = await app.db.query<{
      id: string;
      email: string;
      full_name: string;
      password_hash: string;
      is_active: boolean;
      failed_login_count: number;
      locked_until: Date | null;
    }>(`SELECT id, email, full_name, password_hash, is_active, failed_login_count, locked_until FROM users WHERE email = $1 AND deleted_at IS NULL`, [email]);
    const user = rows[0];
    const generic = new AppError(401, 'INVALID_CREDENTIALS', 'อีเมลหรือรหัสผ่านไม่ถูกต้อง');
    if (!user) {
      await verifyPassword(password, dummyHash!);
      await writeAudit(app.db, req, { action: 'login_failed', entityType: 'auth', newValues: { reason: 'unknown_user' } }, { id: null as unknown as string, email });
      throw generic;
    }
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      await writeAudit(app.db, req, { action: 'login_blocked_locked', entityType: 'users', entityId: user.id }, { id: user.id, email: user.email });
      throw new AppError(423, 'ACCOUNT_LOCKED', 'บัญชีถูกล็อกชั่วคราวเนื่องจากเข้าสู่ระบบผิดหลายครั้ง กรุณาลองใหม่ภายหลัง');
    }
    const ok = await verifyPassword(password, user.password_hash);
    if (!ok || !user.is_active) {
      const count = user.failed_login_count + 1;
      const lock = count >= app.config.LOGIN_MAX_ATTEMPTS;
      await app.db.query(
        `UPDATE users SET failed_login_count = $2, locked_until = CASE WHEN $3 THEN now() + make_interval(mins => $4) ELSE locked_until END WHERE id = $1`,
        [user.id, lock ? 0 : count, lock, app.config.LOGIN_LOCK_MINUTES],
      );
      await writeAudit(
        app.db,
        req,
        { action: lock ? 'account_locked' : 'login_failed', entityType: 'users', entityId: user.id, newValues: { attempts: count, inactive: !user.is_active } },
        { id: user.id, email: user.email },
      );
      throw generic;
    }
    const session = await withTx(app.db, async (db) => {
      await db.query(`UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1`, [user.id]);
      const s = await createSession(app, db, user.id, req);
      await writeAudit(db, req, { action: 'login', entityType: 'users', entityId: user.id }, { id: user.id, email: user.email });
      return s;
    });
    setSessionCookie(app, reply, session.token, session.expires);
    return { data: await mePayload(app, user.id, session.csrf) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const auth = req.auth;
    if (auth) {
      await app.db.query(`UPDATE sessions SET revoked_at = now() WHERE id = $1`, [auth.sessionId]);
      await writeAudit(app.db, req, { action: 'logout', entityType: 'users', entityId: auth.userId });
    }
    clearSessionCookie(app, reply);
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const auth = requireAuth(req);
    return { data: await mePayload(app, auth.userId, auth.csrfToken) };
  });

  app.post('/api/auth/change-password', async (req, reply) => {
    const auth = requireAuth(req);
    const body = z
      .object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().max(200) })
      .parse(req.body ?? {});
    const policy = passwordPolicyError(body.newPassword);
    if (policy) throw badRequest(policy, { field: 'newPassword' });
    if (body.newPassword === body.currentPassword) throw badRequest('รหัสผ่านใหม่ต้องไม่ซ้ำรหัสผ่านเดิม');
    const { rows } = await app.db.query<{ password_hash: string }>(`SELECT password_hash FROM users WHERE id = $1`, [auth.userId]);
    if (!rows[0] || !(await verifyPassword(body.currentPassword, rows[0].password_hash))) {
      throw badRequest('รหัสผ่านปัจจุบันไม่ถูกต้อง', { field: 'currentPassword' });
    }
    const hash = await hashPassword(body.newPassword);
    const session = await withTx(app.db, async (db) => {
      await db.query(`UPDATE users SET password_hash = $2, password_changed_at = now(), must_change_password = false WHERE id = $1`, [auth.userId, hash]);
      await db.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [auth.userId]);
      const s = await createSession(app, db, auth.userId, req);
      await writeAudit(db, req, { action: 'change_password', entityType: 'users', entityId: auth.userId });
      return s;
    });
    setSessionCookie(app, reply, session.token, session.expires);
    return { data: await mePayload(app, auth.userId, session.csrf) };
  });

  app.post('/api/auth/password-reset/request', loginLimit, async (req) => {
    const { email } = z.object({ email: z.string().trim().toLowerCase().email('อีเมลไม่ถูกต้อง') }).parse(req.body ?? {});
    const { rows } = await app.db.query<{ id: string; full_name: string }>(
      `SELECT id, full_name FROM users WHERE email = $1 AND is_active AND deleted_at IS NULL`,
      [email],
    );
    if (rows[0]) {
      const token = randomToken(32);
      await withTx(app.db, async (db) => {
        await db.query(`UPDATE password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [rows[0].id]);
        await db.query(`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 minutes')`, [
          rows[0].id,
          sha256(token),
        ]);
        const link = `${app.config.APP_BASE_URL}/reset-password?token=${encodeURIComponent(token)}`;
        await db.query(`INSERT INTO email_outbox (to_address, subject, body, template) VALUES ($1, $2, $3, 'password_reset')`, [
          email,
          'รีเซ็ตรหัสผ่าน RSC Security Management System',
          `เรียนคุณ ${rows[0].full_name}\n\nคลิกลิงก์เพื่อตั้งรหัสผ่านใหม่ (หมดอายุใน 30 นาที):\n${link}\n\nหากคุณไม่ได้ร้องขอ กรุณาเพิกเฉยอีเมลนี้`,
        ]);
        await writeAudit(db, req, { action: 'password_reset_requested', entityType: 'users', entityId: rows[0].id }, { id: rows[0].id, email });
      });
    }
    // Always same response (no user enumeration)
    return { ok: true, message: 'หากอีเมลนี้มีอยู่ในระบบ เราได้ส่งลิงก์รีเซ็ตรหัสผ่านให้แล้ว' };
  });

  app.post('/api/auth/password-reset/confirm', loginLimit, async (req) => {
    const body = z.object({ token: z.string().min(20).max(200), newPassword: z.string().max(200) }).parse(req.body ?? {});
    const policy = passwordPolicyError(body.newPassword);
    if (policy) throw badRequest(policy, { field: 'newPassword' });
    await withTx(app.db, async (db) => {
      const { rows } = await db.query<{ id: string; user_id: string }>(
        `SELECT id, user_id FROM password_reset_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE`,
        [sha256(body.token)],
      );
      if (!rows[0]) throw badRequest('ลิงก์รีเซ็ตรหัสผ่านไม่ถูกต้องหรือหมดอายุ');
      const hash = await hashPassword(body.newPassword);
      await db.query(`UPDATE password_reset_tokens SET used_at = now() WHERE id = $1`, [rows[0].id]);
      await db.query(
        `UPDATE users SET password_hash = $2, password_changed_at = now(), must_change_password = false, failed_login_count = 0, locked_until = NULL WHERE id = $1`,
        [rows[0].user_id, hash],
      );
      await db.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [rows[0].user_id]);
      await writeAudit(db, req, { action: 'password_reset_completed', entityType: 'users', entityId: rows[0].user_id }, { id: rows[0].user_id, email: '' });
    });
    return { ok: true };
  });

  app.get('/api/auth/sessions', async (req) => {
    const auth = requireAuth(req);
    const { rows } = await app.db.query(
      `SELECT id, ip, user_agent, created_at, last_seen_at, expires_at, (id = $2) AS current
         FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`,
      [auth.userId, auth.sessionId],
    );
    return { data: rows };
  });
}

export async function mePayload(app: FastifyInstance, userId: string, csrfToken: string) {
  const { rows } = await app.db.query(
    `SELECT u.id, u.email, u.full_name, u.phone, u.employee_id, u.client_id, u.must_change_password,
            e.employee_code, e.first_name || ' ' || e.last_name AS employee_name
       FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = $1`,
    [userId],
  );
  const access = await loadUserAccess(app.db, userId);
  return {
    user: rows[0],
    roles: access.roles,
    permissions: [...access.permissions].sort(),
    scope: access.scope,
    csrfToken,
  };
}
