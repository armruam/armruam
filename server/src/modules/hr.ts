import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { writeAudit } from '../lib/audit.js';
import { isValidThaiNationalId } from '../lib/crypto.js';
import { badRequest, notFound, unprocessable } from '../lib/errors.js';
import { getRate } from '../lib/rates.js';
import { assertPerm, hasPerm } from '../lib/rbac.js';
import {
  type HookCtx,
  defineResource,
  fetchScoped,
  registerResource,
  scopeSql,
  zDate,
  zEmailOpt,
  zMoney,
  zOptDate,
  zOptText,
  zOptUuid,
  zPhone,
  zReq,
  zUuid,
} from '../lib/resource.js';
import { maskTail, todayIn } from '../lib/util.js';

const employeeFields = {
  employee_code: z
    .string()
    .trim()
    .min(1, 'จำเป็นต้องระบุ')
    .max(20)
    .regex(/^[A-Za-z0-9-]+$/, 'ใช้ได้เฉพาะ A-Z 0-9 -'),
  prefix: zOptText(20),
  first_name: zReq(100),
  last_name: zReq(100),
  nickname: zOptText(50),
  national_id: z
    .string()
    .trim()
    .regex(/^\d{13}$/, 'เลขบัตรประชาชนต้องเป็นตัวเลข 13 หลัก')
    .refine(isValidThaiNationalId, 'เลขบัตรประชาชนไม่ถูกต้อง (checksum)')
    .nullish()
    .or(z.literal('').transform(() => null)),
  birth_date: zOptDate,
  gender: z.enum(['male', 'female', 'other']).nullish(),
  phone: zPhone,
  email: zEmailOpt,
  address: zOptText(500),
  position: z.string().trim().max(100).default('พนักงานรักษาความปลอดภัย'),
  employment_type: z.enum(['daily', 'monthly']).default('daily'),
  daily_wage: zMoney.default(0),
  monthly_salary: zMoney.default(0),
  position_allowance: zMoney.default(0),
  travel_allowance: zMoney.default(0),
  diligence_allowance: zMoney.default(0),
  bank_name: zOptText(100),
  bank_account_no: z
    .string()
    .trim()
    .regex(/^[0-9-]{6,20}$/, 'เลขบัญชีไม่ถูกต้อง')
    .nullish()
    .or(z.literal('').transform(() => null)),
  bank_account_name: zOptText(200),
  emergency_contact_name: zOptText(200),
  emergency_contact_phone: zPhone,
  emergency_contact_relation: zOptText(50),
  license_no: zOptText(50),
  license_expiry: zOptDate,
  criminal_check_date: zOptDate,
  criminal_check_result: z.enum(['pending', 'clear', 'flagged']).nullish(),
  health_check_date: zOptDate,
  health_check_result: z.enum(['pending', 'fit', 'unfit']).nullish(),
  home_site_id: zOptUuid,
  hire_date: zOptDate,
  resign_date: zOptDate,
  status: z.enum(['active', 'suspended', 'resigned', 'blacklisted']).default('active'),
  status_reason: zOptText(500),
  sso_enrolled: z.boolean().default(true),
  tax_id: zOptText(20),
  notes: zOptText(),
};

const employeeCreate = z.object(employeeFields).superRefine((v, ctx) => {
  if (v.employment_type === 'daily' && !(Number(v.daily_wage) > 0)) {
    ctx.addIssue({ code: 'custom', path: ['daily_wage'], message: 'พนักงานรายวันต้องระบุค่าแรงต่อวัน' });
  }
  if (v.employment_type === 'monthly' && !(Number(v.monthly_salary) > 0)) {
    ctx.addIssue({ code: 'custom', path: ['monthly_salary'], message: 'พนักงานรายเดือนต้องระบุเงินเดือน' });
  }
  if (v.status !== 'active' && !v.status_reason) {
    ctx.addIssue({ code: 'custom', path: ['status_reason'], message: 'กรุณาระบุเหตุผลของสถานะ' });
  }
});

async function assertMinimumWage(ctx: HookCtx, data: Record<string, unknown>, existing: Record<string, unknown> | null) {
  const touched = !existing || ['employment_type', 'daily_wage', 'monthly_salary'].some((k) => data[k] !== undefined);
  if (!touched) return;
  const merged = { ...(existing ?? {}), ...data };
  const min = await getRate(ctx.db, 'min_daily_wage', todayIn());
  if (merged.employment_type === 'monthly') {
    if (Number(merged.monthly_salary) + 0.005 < min * 30) {
      throw unprocessable(`เงินเดือนต่ำกว่าค่าจ้างขั้นต่ำ (${min} บาท/วัน × 30 = ${(min * 30).toLocaleString()} บาท)`, { field: 'monthly_salary' });
    }
  } else if (Number(merged.daily_wage) + 0.005 < min) {
    throw unprocessable(`ค่าแรงต่อวันต่ำกว่าค่าจ้างขั้นต่ำ ${min} บาท`, { field: 'daily_wage' });
  }
}

async function encryptPiiChecked(ctx: HookCtx, data: Record<string, unknown>, existing: Record<string, unknown> | null) {
  await assertMinimumWage(ctx, data, existing);
  return encryptPii(ctx, data, existing);
}

function encryptPii(ctx: HookCtx, data: Record<string, unknown>, existing: Record<string, unknown> | null) {
  const out = { ...data };
  if ('national_id' in out) {
    const v = out.national_id as string | null | undefined;
    delete out.national_id;
    if (v) {
      out.national_id_enc = ctx.app.cipher.encrypt(v);
      out.national_id_hash = ctx.app.cipher.blindIndex(v);
      out.national_id_last4 = v.slice(-4);
    } else if (v === null) {
      out.national_id_enc = null;
      out.national_id_hash = null;
      out.national_id_last4 = null;
    }
  }
  if ('bank_account_no' in out) {
    const v = out.bank_account_no as string | null | undefined;
    delete out.bank_account_no;
    if (v) {
      out.bank_account_enc = ctx.app.cipher.encrypt(v);
      out.bank_account_last4 = v.replace(/\D/g, '').slice(-4);
    } else if (v === null) {
      out.bank_account_enc = null;
      out.bank_account_last4 = null;
    }
  }
  const status = (out.status ?? existing?.status) as string | undefined;
  if (existing && out.status && out.status !== existing.status && out.status !== 'active' && !out.status_reason) {
    throw badRequest('กรุณาระบุเหตุผลของการเปลี่ยนสถานะ', { field: 'status_reason' });
  }
  if (status === 'resigned' && !out.resign_date && !existing?.resign_date) {
    out.resign_date = new Date().toISOString().slice(0, 10);
  }
  return out;
}

export const employeesDef = defineResource({
  name: 'employees',
  table: 'employees',
  perms: { read: 'employees:read', write: 'employees:write', delete: 'employees:delete', export: 'employees:export' },
  createSchema: employeeCreate,
  updateSchema: z.object(employeeFields).partial(),
  select: `s.name AS home_site_name, s.code AS home_site_code, (t.first_name || ' ' || t.last_name) AS full_name,
           CASE WHEN t.license_expiry IS NULL THEN NULL ELSE (t.license_expiry - current_date) END AS license_days_left`,
  joins: 'LEFT JOIN sites s ON s.id = t.home_site_id',
  search: ['employee_code', 'first_name', 'last_name', 'nickname', 'phone', 'license_no'],
  sortable: ['employee_code', 'first_name', 'status', 'hire_date', 'license_expiry', 'created_at'],
  filters: { status: 'status', home_site_id: 'home_site_id', employment_type: 'employment_type' },
  defaultSort: 't.employee_code',
  scope: { site: 't.home_site_id', employee: 't.id' },
  softDelete: true,
  stamp: { created: 'created_by', updated: 'updated_by' },
  beforeWrite: encryptPiiChecked,
  afterWrite: async (ctx, row, existing) => {
    // Security: resigned / blacklisted staff lose system access immediately
    if (existing && row.status !== existing.status && ['resigned', 'blacklisted'].includes(String(row.status))) {
      const { rows } = await ctx.db.query<{ id: string }>(
        `UPDATE users SET is_active = false WHERE employee_id = $1 AND is_active RETURNING id`,
        [row.id],
      );
      for (const u of rows) {
        await ctx.db.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [u.id]);
        await writeAudit(ctx.db, ctx.req, { action: 'auto_deactivate', entityType: 'users', entityId: u.id, newValues: { reason: `employee ${row.status}` } });
      }
    }
  },
  transformOut: (row) => ({
    ...row,
    national_id_masked: row.national_id_last4 ? `•••••••••${row.national_id_last4}` : null,
    bank_account_masked: row.bank_account_last4 ? `••••••${row.bank_account_last4}` : null,
  }),
  exportColumns: [
    { key: 'employee_code', label: 'รหัสพนักงาน' },
    { key: 'full_name', label: 'ชื่อ-นามสกุล' },
    { key: 'position', label: 'ตำแหน่ง' },
    { key: 'home_site_name', label: 'หน่วยงาน' },
    { key: 'phone', label: 'โทรศัพท์' },
    { key: 'license_no', label: 'เลขใบอนุญาต' },
    { key: 'license_expiry', label: 'ใบอนุญาตหมดอายุ' },
    { key: 'status', label: 'สถานะ' },
    { key: 'hire_date', label: 'วันเริ่มงาน' },
  ],
});

// Allow "home_site_id" null for HQ staff only when user has global scope (enforced by engine: create without site requires all-scope)

const empDocFields = z.object({
  employee_id: zUuid,
  doc_type: z.enum(['id_card', 'guard_license', 'criminal_record', 'health_check', 'application', 'employment_contract', 'house_registration', 'education', 'other']),
  doc_no: zOptText(60),
  issue_date: zOptDate,
  expiry_date: zOptDate,
  notes: zOptText(500),
});

export const empDocsDef = defineResource({
  name: 'employee-documents',
  table: 'employee_documents',
  perms: { read: 'employees:read', write: 'employees:write', delete: 'employees:write' },
  createSchema: empDocFields.refine((v) => !v.issue_date || !v.expiry_date || v.expiry_date >= v.issue_date, {
    message: 'วันหมดอายุต้องไม่ก่อนวันออก',
    path: ['expiry_date'],
  }),
  updateSchema: empDocFields.omit({ employee_id: true }).partial(),
  select: `(e.first_name || ' ' || e.last_name) AS employee_name, e.employee_code,
           CASE WHEN t.expiry_date IS NULL THEN NULL ELSE (t.expiry_date - current_date) END AS days_left`,
  joins: 'JOIN employees e ON e.id = t.employee_id',
  filters: { employee_id: 'employee_id', doc_type: 'doc_type' },
  defaultSort: 't.expiry_date NULLS LAST',
  scope: { employee: 't.employee_id' },
  stamp: { created: 'created_by' },
});

export const trainingDef = defineResource({
  name: 'employee-training',
  table: 'employee_training',
  perms: { read: 'employees:read', write: 'employees:write', delete: 'employees:write' },
  createSchema: z.object({
    employee_id: zUuid,
    course_name: zReq(),
    provider: zOptText(200),
    training_date: zDate,
    hours: z.coerce.number().min(0.5).max(1000).nullish(),
    result: z.enum(['passed', 'failed', 'attended']).nullish(),
    certificate_no: zOptText(60),
    expiry_date: zOptDate,
  }),
  select: `(e.first_name || ' ' || e.last_name) AS employee_name, e.employee_code`,
  joins: 'JOIN employees e ON e.id = t.employee_id',
  filters: { employee_id: 'employee_id' },
  dateFilter: 'training_date',
  defaultSort: 't.training_date DESC',
  scope: { employee: 't.employee_id' },
  stamp: { created: 'created_by' },
});

export const siteHistoryDef = defineResource({
  name: 'employee-site-history',
  table: 'employee_site_history',
  perms: { read: 'employees:read', write: 'employees:write' },
  createSchema: z.object({ employee_id: zUuid, site_id: zUuid, start_date: zDate, end_date: zOptDate, note: zOptText(500) }),
  select: `s.name AS site_name, (e.first_name || ' ' || e.last_name) AS employee_name`,
  joins: 'JOIN sites s ON s.id = t.site_id JOIN employees e ON e.id = t.employee_id',
  filters: { employee_id: 'employee_id', site_id: 'site_id' },
  defaultSort: 't.start_date DESC',
  scope: { employee: 't.employee_id' },
  stamp: { created: 'created_by' },
});

export async function hrRoutes(app: FastifyInstance) {
  registerResource(app, employeesDef);
  registerResource(app, empDocsDef);
  registerResource(app, trainingDef);
  registerResource(app, siteHistoryDef);

  // Full PII view — permission-gated and audit-logged on every access.
  app.get('/api/employees/:id/sensitive', async (req) => {
    const auth = assertPerm(req, 'employees:read_sensitive');
    const { id } = req.params as { id: string };
    const row = await fetchScoped(app.db, employeesDef, auth, id);
    if (!row) throw notFound();
    const dec = (v: unknown) => (typeof v === 'string' && v ? app.cipher.decrypt(v) : null);
    await writeAudit(app.db, req, { action: 'view_sensitive', entityType: 'employees', entityId: id, newValues: { fields: ['national_id', 'bank_account_no'] } });
    return { data: { national_id: dec(row.national_id_enc), bank_account_no: dec(row.bank_account_enc) } };
  });

  // Expiring documents (license, documents, training) within N days
  app.get('/api/hr/expiring', async (req) => {
    const auth = assertPerm(req, 'employees:read');
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const params: unknown[] = [days];
    const scope = scopeSql(employeesDef.scope, auth, params);
    const { rows } = await app.db.query(
      `SELECT * FROM (
         SELECT t.id AS employee_id, t.employee_code, t.first_name || ' ' || t.last_name AS employee_name, 'guard_license' AS doc_type,
                t.license_no AS doc_no, t.license_expiry AS expiry_date, (t.license_expiry - current_date) AS days_left, t.home_site_id
           FROM employees t WHERE t.deleted_at IS NULL AND t.status = 'active' AND t.license_expiry IS NOT NULL
            AND t.license_expiry <= current_date + $1::int AND ${scope}
         UNION ALL
         SELECT t.id, t.employee_code, t.first_name || ' ' || t.last_name, d.doc_type, d.doc_no, d.expiry_date, (d.expiry_date - current_date), t.home_site_id
           FROM employee_documents d JOIN employees t ON t.id = d.employee_id
          WHERE t.deleted_at IS NULL AND t.status = 'active' AND d.expiry_date IS NOT NULL AND d.expiry_date <= current_date + $1::int AND ${scope}
         UNION ALL
         SELECT t.id, t.employee_code, t.first_name || ' ' || t.last_name, 'training:' || tr.course_name, tr.certificate_no, tr.expiry_date, (tr.expiry_date - current_date), t.home_site_id
           FROM employee_training tr JOIN employees t ON t.id = tr.employee_id
          WHERE t.deleted_at IS NULL AND t.status = 'active' AND tr.expiry_date IS NOT NULL AND tr.expiry_date <= current_date + $1::int AND ${scope}
       ) x ORDER BY expiry_date LIMIT 500`,
      params,
    );
    return { data: rows };
  });

  app.get('/api/employees/:id/summary', async (req) => {
    const auth = assertPerm(req, 'employees:read');
    const { id } = req.params as { id: string };
    const row = await fetchScoped(app.db, employeesDef, auth, id);
    if (!row) throw notFound();
    const { rows } = await app.db.query(
      `SELECT
         (SELECT count(*)::int FROM attendance a WHERE a.employee_id = $1 AND a.work_date >= current_date - 90) AS attendance_90d,
         (SELECT coalesce(sum(a.late_minutes),0)::int FROM attendance a WHERE a.employee_id = $1 AND a.work_date >= current_date - 90) AS late_minutes_90d,
         (SELECT count(*)::int FROM schedules s WHERE s.employee_id = $1 AND s.status IN ('absent','no_show') AND s.work_date >= current_date - 90) AS absences_90d,
         (SELECT count(*)::int FROM leave_requests l WHERE l.employee_id = $1 AND l.status = 'approved' AND l.start_date >= current_date - 365) AS leaves_365d,
         (SELECT coalesce(sum(d.amount),0) FROM daily_advances d WHERE d.employee_id = $1 AND d.status IN ('approved','attached')) AS outstanding_advances,
         (SELECT count(*)::int FROM equipment_assignments ea WHERE ea.employee_id = $1 AND ea.returned_at IS NULL) AS equipment_held`,
      [id],
    );
    return { data: { ...rows[0], can_view_sensitive: hasPerm(auth, 'employees:read_sensitive'), masked_id: maskTail(row.national_id_last4 as string) } };
  });
}
