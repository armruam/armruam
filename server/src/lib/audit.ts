import type { FastifyRequest } from 'fastify';
import type pg from 'pg';

const SENSITIVE_KEYS = /(password|_enc$|_hash$|token|csrf|secret)/i;

/** Remove secrets and encrypted blobs from audit payloads. */
export function sanitizeForAudit(v: unknown): unknown {
  if (v === null || v === undefined) return v ?? null;
  if (Array.isArray(v)) return v.map(sanitizeForAudit);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.test(k)) {
        out[k] = val == null ? null : '[REDACTED]';
        continue;
      }
      out[k] = sanitizeForAudit(val);
    }
    return out;
  }
  return v;
}

/** Only keep keys whose value actually changed (for compact old/new diff). */
export function diff(oldRow: Record<string, unknown> | null, newRow: Record<string, unknown> | null) {
  if (!oldRow || !newRow) return { old: oldRow, new: newRow };
  const o: Record<string, unknown> = {};
  const n: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(oldRow), ...Object.keys(newRow)])) {
    if (k === 'updated_at') continue;
    const a = JSON.stringify(oldRow[k] ?? null);
    const b = JSON.stringify(newRow[k] ?? null);
    if (a !== b) {
      o[k] = oldRow[k] ?? null;
      n[k] = newRow[k] ?? null;
    }
  }
  return { old: o, new: n };
}

export interface AuditEntry {
  action: string; // create | update | delete | approve | unapprove | reject | cancel | export | login ...
  entityType: string;
  entityId?: string | null;
  oldValues?: unknown;
  newValues?: unknown;
  reason?: string | null;
}

export async function writeAudit(db: pg.Pool | pg.PoolClient, req: FastifyRequest | null, e: AuditEntry, actor?: { id: string; email: string }) {
  const auth = req?.auth;
  await db.query(
    `INSERT INTO audit_logs (actor_user_id, actor_email, action, entity_type, entity_id, old_values, new_values, reason, ip, user_agent, session_id, request_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      actor?.id ?? auth?.userId ?? null,
      actor?.email ?? auth?.email ?? null,
      e.action,
      e.entityType,
      e.entityId ?? null,
      e.oldValues === undefined ? null : JSON.stringify(sanitizeForAudit(e.oldValues)),
      e.newValues === undefined ? null : JSON.stringify(sanitizeForAudit(e.newValues)),
      e.reason ?? null,
      req?.ip ?? null,
      req ? String(req.headers['user-agent'] ?? '').slice(0, 300) : null,
      auth?.sessionId ?? null,
      req?.id ?? null,
    ],
  );
}

export async function recordApproval(
  db: pg.PoolClient | pg.Pool,
  p: { entityType: string; entityId: string; action: string; fromStatus?: string | null; toStatus?: string | null; userId: string; comment?: string | null },
) {
  await db.query(
    `INSERT INTO approvals (entity_type, entity_id, action, from_status, to_status, decided_by, comment) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [p.entityType, p.entityId, p.action, p.fromStatus ?? null, p.toStatus ?? null, p.userId, p.comment ?? null],
  );
}
