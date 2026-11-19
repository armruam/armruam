import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import { diff, writeAudit } from '../lib/audit.js';
import { hashPassword, passwordPolicyError, randomToken } from '../lib/crypto.js';
import { badRequest, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { assertPerm, isSuperAdmin } from '../lib/rbac.js';
import { reasonSchema, zOptUuid, zPhone } from '../lib/resource.js';
import { isUuid } from '../lib/util.js';

const userBase = {
  full_name: z.string().trim().min(2, 'กรุณาระบุชื่อ-นามสกุล').max(200),
  phone: zPhone,
  role_codes: z.array(z.string().max(40)).min(1, 'ต้องเลือกอย่างน้อย 1 บทบาท').max(5),
  site_ids: z.array(z.string().uuid()).max(500).default([]),
  employee_id: zOptUuid,
  client_id: zOptUuid,
};
const createSchema = z.object({
  email: z.string().trim().toLowerCase().email('อีเมลไม่ถูกต้อง').max(200),
  password: z.string().max(200).optional(),
  ...userBase,
});
const updateSchema = z.object({
  full_name: userBase.full_name.optional(),
  phone: userBase.phone,
  role_codes: userBase.role_codes.optional(),
  site_ids: z.array(z.string().uuid()).max(500).optional(),
  employee_id: zOptUuid,
  client_id: zOptUuid,
  is_active: z.boolean().optional(),
  reason: z.string().trim().min(3, 'กรุณาระบุเหตุผล').max(500),
});

const tempPassword = () => `Rsc${randomToken(9)}9`;

async function loadUser(db: pg.Pool | pg.PoolClient, id: string) {
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.full_name, u.phone, u.is_active, u.must_change_password, u.failed_login_count, u.locked_until,
            u.last_login_at, u.employee_id, u.client_id, u.created_at,
            coalesce((SELECT array_agg(r.code ORDER BY r.sort_order) FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id), '{}') AS role_codes,
            coalesce((SELECT array_agg(site_id) FROM user_site_access WHERE user_id = u.id), '{}') AS site_ids,
            e.employee_code, c.name AS client_name
       FROM users u LEFT JOIN employees e ON e.id = u.employee_id LEFT JOIN clients c ON c.id = u.client_id
      WHERE u.id = $1 AND u.deleted_at IS NULL`,
    [id],
  );
  return rows[0] ?? null;
}

async function setRolesAndSites(db: pg.PoolClient, userId: string, roleCodes: string[] | undefined, siteIds: string[] | undefined, actorIsSuper: boolean) {
  if (roleCodes) {
    const { rows } = await db.query<{ id: string; code: string; data_scope: string }>(`SELECT id, code, data_scope FROM roles WHERE code = ANY($1)`, [roleCodes]);
    if (rows.length !== new Set(roleCodes).size) throw badRequest('มีบทบาทที่ไม่รู้จัก');
    if (rows.some((r) => r.code === 'super_admin') && !actorIsSuper) throw forbidden('เฉพาะ Super Admin เท่านั้นที่กำหนดบทบาท Super Admin ได้');
    await db.query(`DELETE FROM user_roles WHERE user_id = $1`, [userId]);
    for (const r of rows) await db.query(`INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)`, [userId, r.id]);
  }
  if (siteIds) {
    await db.query(`DELETE FROM user_site_access WHERE user_id = $1`, [userId]);
    if (siteIds.length) {
      await db.query(`INSERT INTO user_site_access (user_id, site_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`, [userId, siteIds]);
    }
  }
}

async function validateRoleLinks(db: pg.PoolClient, userId: string) {
  const u = await loadUser(db, userId);
  const roles: string[] = u.role_codes;
  if (roles.includes('client_viewer') && !u.client_id) throw unprocessable('บทบาทลูกค้าต้องผูกกับลูกค้า (client_id)');
  if (roles.includes('security_guard') && !u.employee_id) throw unprocessable('บทบาทพนักงานรักษาความปลอดภัยต้องผูกกับพนักงาน (employee_id)');
  return u;
}

async function assertNotLastSuperAdmin(db: pg.PoolClient, userId: string) {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int n FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE r.code = 'super_admin' AND u.is_active AND u.deleted_at IS NULL AND u.id <> $1`,
    [userId],
  );
  if (rows[0].n === 0) throw unprocessable('ไม่สามารถดำเนินการได้ ระบบต้องมี Super Admin ที่ใช้งานได้อย่างน้อย 1 คน');
}

export async function adminRoutes(app: FastifyInstance) {
  app.get('/api/admin/users', async (req) => {
    assertPerm(req, 'users:manage');
    const q = z.object({ q: z.string().max(100).optional(), role: z.string().max(40).optional() }).parse(req.query);
    const params: unknown[] = [];
    const conds = ['u.deleted_at IS NULL'];
    if (q.q) {
      params.push(`%${q.q}%`);
      conds.push(`(u.email ILIKE $${params.length} OR u.full_name ILIKE $${params.length})`);
    }
    if (q.role) {
      params.push(q.role);
      conds.push(`EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.code = $${params.length})`);
    }
    const { rows } = await app.db.query(
      `SELECT u.id, u.email, u.full_name, u.phone, u.is_active, u.locked_until, u.last_login_at, u.must_change_password,
              coalesce((SELECT array_agg(r.code ORDER BY r.sort_order) FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id), '{}') AS role_codes,
              (SELECT count(*)::int FROM user_site_access s WHERE s.user_id = u.id) AS site_count
         FROM users u WHERE ${conds.join(' AND ')} ORDER BY u.full_name LIMIT 500`,
      params,
    );
    return { data: rows, total: rows.length };
  });

  app.get('/api/admin/users/:id', async (req) => {
    assertPerm(req, 'users:manage');
    const { id } = req.params as { id: string };
    const u = isUuid(id) ? await loadUser(app.db, id) : null;
    if (!u) throw notFound();
    return { data: u };
  });

  app.post('/api/admin/users', async (req, reply) => {
    const auth = assertPerm(req, 'users:manage');
    const body = createSchema.parse(req.body ?? {});
    const generated = !body.password;
    const password = body.password || tempPassword();
    const policy = passwordPolicyError(password);
    if (policy) throw badRequest(policy, { field: 'password' });
    const hash = await hashPassword(password);
    const user = await withTx(app.db, async (db) => {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO users (email, full_name, phone, password_hash, must_change_password, employee_id, client_id)
         VALUES ($1,$2,$3,$4,true,$5,$6) RETURNING id`,
        [body.email, body.full_name, body.phone ?? null, hash, body.employee_id ?? null, body.client_id ?? null],
      );
      await setRolesAndSites(db, rows[0].id, body.role_codes, body.site_ids, isSuperAdmin(auth));
      const u = await validateRoleLinks(db, rows[0].id);
      await writeAudit(db, req, { action: 'create', entityType: 'users', entityId: rows[0].id, newValues: u });
      return u;
    });
    return reply.status(201).send({ data: user, temporaryPassword: generated ? password : undefined });
  });

  app.patch('/api/admin/users/:id', async (req) => {
    const auth = assertPerm(req, 'users:manage');
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound();
    const body = updateSchema.parse(req.body ?? {});
    const updated = await withTx(app.db, async (db) => {
      const before = await loadUser(db, id);
      if (!before) throw notFound();
      if (before.role_codes.includes('super_admin') && !isSuperAdmin(auth)) throw forbidden('แก้ไขบัญชี Super Admin ได้เฉพาะ Super Admin');
      if ((body.is_active === false || (body.role_codes && !body.role_codes.includes('super_admin'))) && before.role_codes.includes('super_admin')) {
        await assertNotLastSuperAdmin(db, id);
      }
      if (body.is_active === false && id === auth.userId) throw unprocessable('ไม่สามารถปิดการใช้งานบัญชีของตนเองได้');
      await db.query(
        `UPDATE users SET full_name = coalesce($2, full_name), phone = CASE WHEN $3::boolean THEN $4 ELSE phone END,
                is_active = coalesce($5, is_active),
                employee_id = CASE WHEN $6::boolean THEN $7::uuid ELSE employee_id END,
                client_id = CASE WHEN $8::boolean THEN $9::uuid ELSE client_id END
          WHERE id = $1`,
        [
          id,
          body.full_name ?? null,
          body.phone !== undefined,
          body.phone ?? null,
          body.is_active ?? null,
          body.employee_id !== undefined,
          body.employee_id ?? null,
          body.client_id !== undefined,
          body.client_id ?? null,
        ],
      );
      await setRolesAndSites(db, id, body.role_codes, body.site_ids, isSuperAdmin(auth));
      if (body.is_active === false) await db.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [id]);
      const after = await validateRoleLinks(db, id);
      const d = diff(before, after);
      await writeAudit(db, req, { action: 'update', entityType: 'users', entityId: id, oldValues: d.old, newValues: d.new, reason: body.reason });
      return after;
    });
    return { data: updated };
  });

  app.post('/api/admin/users/:id/reset-password', async (req) => {
    const auth = assertPerm(req, 'users:manage');
    const { id } = req.params as { id: string };
    const { reason } = reasonSchema.parse(req.body ?? {});
    const u = isUuid(id) ? await loadUser(app.db, id) : null;
    if (!u) throw notFound();
    if (u.role_codes.includes('super_admin') && !isSuperAdmin(auth)) throw forbidden();
    const pw = tempPassword();
    const hash = await hashPassword(pw);
    await withTx(app.db, async (db) => {
      await db.query(`UPDATE users SET password_hash = $2, must_change_password = true, failed_login_count = 0, locked_until = NULL WHERE id = $1`, [id, hash]);
      await db.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [id]);
      await writeAudit(db, req, { action: 'admin_reset_password', entityType: 'users', entityId: id, reason });
    });
    return { ok: true, temporaryPassword: pw };
  });

  app.post('/api/admin/users/:id/unlock', async (req) => {
    assertPerm(req, 'users:manage');
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound();
    const { reason } = reasonSchema.parse(req.body ?? {});
    const { rowCount } = await app.db.query(`UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!rowCount) throw notFound();
    await writeAudit(app.db, req, { action: 'unlock', entityType: 'users', entityId: id, reason });
    return { ok: true };
  });

  app.delete('/api/admin/users/:id', async (req, reply) => {
    const auth = assertPerm(req, 'users:manage');
    const { id } = req.params as { id: string };
    const { reason } = reasonSchema.parse(req.body ?? {});
    if (id === auth.userId) throw unprocessable('ไม่สามารถลบบัญชีของตนเองได้');
    await withTx(app.db, async (db) => {
      const u = isUuid(id) ? await loadUser(db, id) : null;
      if (!u) throw notFound();
      if (u.role_codes.includes('super_admin')) {
        if (!isSuperAdmin(auth)) throw forbidden();
        await assertNotLastSuperAdmin(db, id);
      }
      await db.query(`UPDATE users SET deleted_at = now(), is_active = false WHERE id = $1`, [id]);
      await db.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [id]);
      await writeAudit(db, req, { action: 'delete', entityType: 'users', entityId: id, oldValues: u, reason });
    });
    return reply.status(204).send();
  });

  app.get('/api/admin/permission-matrix', async (req) => {
    assertPerm(req, ['users:manage', 'audit:read']);
    const { rows: roles } = await app.db.query(`SELECT id, code, name_th, data_scope FROM roles ORDER BY sort_order`);
    const { rows: perms } = await app.db.query(`SELECT code, module, description FROM permissions ORDER BY module, code`);
    const { rows: links } = await app.db.query(
      `SELECT r.code AS role, p.code AS perm FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id`,
    );
    const matrix: Record<string, string[]> = {};
    for (const l of links) (matrix[l.role] ??= []).push(l.perm);
    return { data: { roles, permissions: perms, matrix } };
  });
}
