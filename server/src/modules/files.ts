import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { writeAudit } from '../lib/audit.js';
import { hmac, safeEqual } from '../lib/crypto.js';
import { badRequest, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { safeDisplayName, validateUpload } from '../lib/files.js';
import { assertPerm, hasPerm, requireAuth } from '../lib/rbac.js';
import { fetchScoped, reasonSchema, resourceRegistry } from '../lib/resource.js';
import { isUuid } from '../lib/util.js';
import type { AuthContext } from '../types.js';

const asList = (p: string | string[]) => (Array.isArray(p) ? p : [p]);

async function loadEntity(app: FastifyInstance, auth: AuthContext, entityType: string, entityId: string, mode: 'read' | 'write') {
  const def = resourceRegistry.get(entityType);
  if (!def) throw badRequest('ประเภทเอกสารแนบไม่รองรับ');
  const perms = mode === 'read' ? asList(def.perms.read) : asList(def.perms.write);
  if (!perms.some((p) => hasPerm(auth, p))) throw forbidden();
  const row = await fetchScoped(app.db, def, auth, entityId);
  if (!row) throw notFound('ไม่พบรายการที่ต้องการแนบไฟล์');
  return row;
}

function signPath(secret: string, id: string, userId: string, exp: number) {
  return hmac(secret, `file:${id}:${userId}:${exp}`);
}

export async function fileRoutes(app: FastifyInstance) {
  app.post('/api/files', async (req, reply) => {
    const auth = assertPerm(req, 'files:upload');
    if (!req.isMultipart()) throw badRequest('ต้องส่งแบบ multipart/form-data');
    const part = await req.file();
    if (!part) throw badRequest('ไม่พบไฟล์');
    const fields = Object.fromEntries(
      Object.entries(part.fields)
        .filter(([, v]) => v && typeof v === 'object' && 'value' in (v as object))
        .map(([k, v]) => [k, String((v as { value: unknown }).value)]),
    );
    const meta = z
      .object({ entity_type: z.string().max(60), entity_id: z.string().uuid(), category: z.string().regex(/^[a-z_]{1,40}$/).default('general') })
      .parse(fields);
    const buf = await part.toBuffer();
    if (part.file.truncated) throw badRequest(`ไฟล์ใหญ่เกิน ${app.config.UPLOAD_MAX_MB} MB`);
    const row = await loadEntity(app, auth, meta.entity_type, meta.entity_id, 'write');
    if (['closed', 'cancelled', 'locked'].includes(String(row.status))) throw unprocessable('รายการนี้ปิดแล้ว ไม่สามารถแนบไฟล์เพิ่ม');
    const { mime, ext, sha } = await validateUpload(buf, part.filename, app.config.UPLOAD_MAX_MB * 1024 * 1024);
    const stored = await app.storage.put(buf, ext);
    const siteId = (row.site_id ?? row.home_site_id ?? null) as string | null;
    const { rows } = await app.db.query(
      `INSERT INTO attachments (entity_type, entity_id, site_id, category, original_name, stored_name, mime_type, size_bytes, sha256, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, entity_type, entity_id, category, original_name, mime_type, size_bytes, created_at`,
      [meta.entity_type, meta.entity_id, siteId, meta.category, safeDisplayName(part.filename), stored, mime, buf.length, sha, auth.userId],
    );
    await writeAudit(app.db, req, { action: 'upload', entityType: meta.entity_type, entityId: meta.entity_id, newValues: { attachment_id: rows[0].id, name: rows[0].original_name, mime, size: buf.length } });
    return reply.status(201).send({ data: rows[0] });
  });

  app.get('/api/files', async (req) => {
    const auth = requireAuth(req);
    const q = z.object({ entity_type: z.string().max(60), entity_id: z.string().uuid() }).parse(req.query);
    await loadEntity(app, auth, q.entity_type, q.entity_id, 'read');
    const { rows } = await app.db.query(
      `SELECT a.id, a.category, a.original_name, a.mime_type, a.size_bytes, a.created_at, u.full_name AS uploaded_by_name
         FROM attachments a LEFT JOIN users u ON u.id = a.uploaded_by
        WHERE a.entity_type = $1 AND a.entity_id = $2 AND a.deleted_at IS NULL ORDER BY a.created_at`,
      [q.entity_type, q.entity_id],
    );
    return { data: rows };
  });

  // Short-lived signed URL bound to the current user (no permanent public URLs)
  app.get('/api/files/:id/url', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    if (!isUuid(id)) throw notFound();
    const { rows } = await app.db.query(`SELECT * FROM attachments WHERE id = $1 AND deleted_at IS NULL`, [id]);
    const a = rows[0];
    if (!a) throw notFound();
    await loadEntity(app, auth, a.entity_type, a.entity_id, 'read');
    const exp = Math.floor(Date.now() / 1000) + app.config.SIGNED_URL_TTL_SECONDS;
    const sig = signPath(app.config.SESSION_SECRET, id, auth.userId, exp);
    return { data: { url: `/api/files/${id}/content?exp=${exp}&sig=${sig}`, expires_at: new Date(exp * 1000).toISOString() } };
  });

  app.get('/api/files/:id/content', async (req, reply) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const q = z.object({ exp: z.coerce.number().int(), sig: z.string().regex(/^[0-9a-f]{64}$/), download: z.enum(['0', '1']).optional() }).parse(req.query);
    if (!isUuid(id)) throw notFound();
    if (q.exp < Date.now() / 1000) throw forbidden('ลิงก์ไฟล์หมดอายุ กรุณาเปิดใหม่');
    if (!safeEqual(q.sig, signPath(app.config.SESSION_SECRET, id, auth.userId, q.exp))) throw forbidden('ลิงก์ไฟล์ไม่ถูกต้อง');
    const { rows } = await app.db.query(`SELECT * FROM attachments WHERE id = $1 AND deleted_at IS NULL`, [id]);
    const a = rows[0];
    if (!a) throw notFound();
    await loadEntity(app, auth, a.entity_type, a.entity_id, 'read');
    const stream = await app.storage.get(a.stored_name);
    const inline = q.download !== '1' && (a.mime_type.startsWith('image/') || a.mime_type === 'application/pdf' || a.mime_type.startsWith('video/'));
    reply.header('content-type', a.mime_type);
    reply.header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.original_name)}`);
    reply.header('content-security-policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
    reply.header('cache-control', 'private, no-store');
    reply.header('x-content-type-options', 'nosniff');
    return reply.send(stream);
  });

  app.delete('/api/files/:id', async (req, reply) => {
    const auth = assertPerm(req, 'files:upload');
    const { id } = req.params as { id: string };
    const { reason } = reasonSchema.parse(req.body ?? {});
    if (!isUuid(id)) throw notFound();
    const { rows } = await app.db.query(`SELECT * FROM attachments WHERE id = $1 AND deleted_at IS NULL`, [id]);
    const a = rows[0];
    if (!a) throw notFound();
    const row = await loadEntity(app, auth, a.entity_type, a.entity_id, 'write');
    if (['closed', 'locked', 'paid', 'acknowledged'].includes(String(row.status))) throw unprocessable('ไฟล์หลักฐานของรายการที่ปิดแล้วลบไม่ได้');
    if (a.uploaded_by !== auth.userId && !hasPerm(auth, 'users:manage')) throw forbidden('ลบได้เฉพาะไฟล์ที่ตนเองอัปโหลด');
    await app.db.query(`UPDATE attachments SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [id, auth.userId]);
    await writeAudit(app.db, req, { action: 'delete_file', entityType: a.entity_type, entityId: a.entity_id, oldValues: { attachment_id: id, name: a.original_name }, reason });
    return reply.status(204).send();
  });
}
