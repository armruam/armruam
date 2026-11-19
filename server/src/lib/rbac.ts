import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { AuthContext, DataScope } from '../types.js';
import { forbidden, unauthorized } from './errors.js';

export interface UserAccess {
  roles: string[];
  permissions: Set<string>;
  scope: DataScope;
}

export async function loadUserAccess(db: pg.Pool | pg.PoolClient, userId: string): Promise<UserAccess> {
  const { rows: roleRows } = await db.query<{ code: string; data_scope: string }>(
    `SELECT r.code, r.data_scope FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1`,
    [userId],
  );
  const { rows: permRows } = await db.query<{ code: string }>(
    `SELECT DISTINCT p.code FROM user_roles ur
       JOIN role_permissions rp ON rp.role_id = ur.role_id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE ur.user_id = $1`,
    [userId],
  );
  const { rows: userRows } = await db.query<{ employee_id: string | null; client_id: string | null }>(
    `SELECT employee_id, client_id FROM users WHERE id = $1`,
    [userId],
  );
  const u = userRows[0] ?? { employee_id: null, client_id: null };
  const scopes = new Set(roleRows.map((r) => r.data_scope));
  const scope: DataScope = { mode: 'none', siteIds: [], employeeId: u.employee_id, clientId: u.client_id };

  if (scopes.has('all')) {
    scope.mode = 'all';
  } else {
    const siteIds = new Set<string>();
    if (scopes.has('assigned_sites') || scopes.has('self')) {
      const { rows } = await db.query<{ site_id: string }>(`SELECT site_id FROM user_site_access WHERE user_id = $1`, [userId]);
      rows.forEach((r) => siteIds.add(r.site_id));
    }
    if (scopes.has('client') && u.client_id) {
      const { rows } = await db.query<{ id: string }>(`SELECT id FROM sites WHERE client_id = $1 AND deleted_at IS NULL`, [u.client_id]);
      rows.forEach((r) => siteIds.add(r.id));
    }
    if (scopes.has('self') && u.employee_id) {
      const { rows } = await db.query<{ home_site_id: string | null }>(`SELECT home_site_id FROM employees WHERE id = $1`, [u.employee_id]);
      if (rows[0]?.home_site_id) siteIds.add(rows[0].home_site_id);
    }
    scope.siteIds = [...siteIds];
    if (scopes.has('assigned_sites') || scopes.has('client')) scope.mode = 'sites';
    else if (scopes.has('self')) scope.mode = 'self';
  }
  return { roles: roleRows.map((r) => r.code), permissions: new Set(permRows.map((p) => p.code)), scope };
}

export function requireAuth(req: FastifyRequest): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

export function hasPerm(auth: AuthContext | null, perm: string): boolean {
  return !!auth && auth.permissions.has(perm);
}

export function assertPerm(req: FastifyRequest, perm: string | string[]): AuthContext {
  const auth = requireAuth(req);
  const list = Array.isArray(perm) ? perm : [perm];
  if (!list.some((p) => auth.permissions.has(p))) throw forbidden();
  return auth;
}

/** Fastify preHandler factory */
export const perm =
  (...perms: string[]) =>
  async (req: FastifyRequest, _reply: FastifyReply) => {
    assertPerm(req, perms);
  };

export function canAccessSite(auth: AuthContext, siteId: string | null | undefined): boolean {
  if (auth.scope.mode === 'all') return true;
  if (!siteId) return false;
  return auth.scope.siteIds.includes(siteId);
}

export function assertSiteAccess(auth: AuthContext, siteId: string | null | undefined) {
  if (!canAccessSite(auth, siteId)) throw forbidden('คุณไม่มีสิทธิ์เข้าถึงข้อมูลของหน่วยงานนี้');
}

export function isSuperAdmin(auth: AuthContext) {
  return auth.roles.includes('super_admin');
}
