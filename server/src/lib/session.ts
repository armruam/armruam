import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { randomToken, safeEqual, sha256 } from './crypto.js';
import { AppError, unauthorized } from './errors.js';
import { loadUserAccess } from './rbac.js';

export function cookieName(isProd: boolean) {
  return isProd ? '__Host-rsc_sid' : 'rsc_sid';
}

export async function createSession(app: FastifyInstance, db: pg.Pool | pg.PoolClient, userId: string, req: FastifyRequest) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const expires = new Date(Date.now() + app.config.SESSION_ABSOLUTE_HOURS * 3600_000);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO sessions (token_hash, csrf_token, user_id, ip, user_agent, expires_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [sha256(token), csrf, userId, req.ip, String(req.headers['user-agent'] ?? '').slice(0, 300), expires],
  );
  return { token, csrf, sessionId: rows[0].id, expires };
}

export function setSessionCookie(app: FastifyInstance, reply: FastifyReply, token: string, expires: Date) {
  reply.setCookie(cookieName(app.config.isProd), token, {
    path: '/',
    httpOnly: true,
    secure: app.config.isProd,
    sameSite: 'lax',
    expires,
  });
}

export function clearSessionCookie(app: FastifyInstance, reply: FastifyReply) {
  reply.clearCookie(cookieName(app.config.isProd), { path: '/', secure: app.config.isProd, httpOnly: true, sameSite: 'lax' });
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Routes callable without a session (or with their own auth, e.g. HMAC webhooks). */
const PUBLIC_ROUTES = [
  /^\/api\/health$/,
  /^\/api\/ready$/,
  /^\/api\/auth\/login$/,
  /^\/api\/auth\/password-reset\/(request|confirm)$/,
  /^\/api\/integrations\/ai\/[a-z0-9_-]+\/events$/,
  /^\/api\/integrations\/ai\/[a-z0-9_-]+\/heartbeat$/,
];

export function registerSessionHook(app: FastifyInstance) {
  app.decorateRequest('auth', null);

  // preValidation: runs after route-level onRequest hooks (rate limiting), so throttling happens before any DB lookup
  app.addHook('preValidation', async (req) => {
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/')) return;
    const isPublic = PUBLIC_ROUTES.some((r) => r.test(url));
    const token = req.cookies?.[cookieName(app.config.isProd)];
    if (!token) {
      if (isPublic) return;
      throw unauthorized();
    }
    const { rows } = await app.db.query<{
      id: string;
      csrf_token: string;
      user_id: string;
      last_seen_at: Date;
      expires_at: Date;
      email: string;
      full_name: string;
      must_change_password: boolean;
    }>(
      `SELECT s.id, s.csrf_token, s.user_id, s.last_seen_at, s.expires_at, u.email, u.full_name, u.must_change_password
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
          AND u.is_active AND u.deleted_at IS NULL`,
      [sha256(token)],
    );
    const s = rows[0];
    const idleMs = app.config.SESSION_IDLE_MINUTES * 60_000;
    if (!s || Date.now() - new Date(s.last_seen_at).getTime() > idleMs) {
      if (s) await app.db.query(`UPDATE sessions SET revoked_at = now() WHERE id = $1`, [s.id]);
      if (isPublic) return;
      throw new AppError(401, 'SESSION_EXPIRED', 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
    }
    if (!SAFE_METHODS.has(req.method) && !isPublic) {
      const header = String(req.headers['x-csrf-token'] ?? '');
      if (!header || !safeEqual(header, s.csrf_token)) {
        throw new AppError(403, 'CSRF', 'คำขอไม่ผ่านการตรวจสอบความปลอดภัย (CSRF) กรุณารีเฟรชหน้า');
      }
    }
    if (Date.now() - new Date(s.last_seen_at).getTime() > 60_000) {
      await app.db.query(`UPDATE sessions SET last_seen_at = now() WHERE id = $1`, [s.id]);
    }
    const access = await loadUserAccess(app.db, s.user_id);
    req.auth = {
      userId: s.user_id,
      email: s.email,
      fullName: s.full_name,
      sessionId: s.id,
      csrfToken: s.csrf_token,
      roles: access.roles,
      permissions: access.permissions,
      scope: access.scope,
      mustChangePassword: s.must_change_password,
    };
    // Force password change: block everything except auth endpoints
    if (s.must_change_password && !/^\/api\/auth\//.test(url)) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'กรุณาเปลี่ยนรหัสผ่านก่อนใช้งาน');
    }
  });
}
