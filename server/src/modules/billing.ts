import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { withTx } from '../db/pool.js';
import { recordApproval, writeAudit } from '../lib/audit.js';
import { badRequest, notFound, unprocessable } from '../lib/errors.js';
import { assertPerm, assertSiteAccess } from '../lib/rbac.js';
import { getRate, getRates } from '../lib/rates.js';
import { cleanRow, defineResource, fetchScoped, reasonSchema, registerResource, scopeSql, zDate, zOptDate, zOptText, zOptUuid, zReq, zUuid } from '../lib/resource.js';
import { addDays, round2, toCsv, todayIn } from '../lib/util.js';
import { registerTransition } from '../lib/workflow.js';

type Row = Record<string, unknown>;

export const DOC_PREFIX: Record<string, string> = {
  billing_note: 'BN',
  invoice: 'INV',
  tax_invoice: 'TIV',
  receipt: 'RC',
  credit_note: 'CN',
};

const itemSchema = z.object({
  description: zReq(500),
  quantity: z.coerce.number().positive('จำนวนต้องมากกว่า 0').max(100000),
  unit: z.string().trim().max(30).default('เดือน'),
  unit_price: z.coerce.number().min(0, 'ราคาต้องไม่ติดลบ').max(1e10),
});

const invoiceBase = {
  doc_type: z.enum(['billing_note', 'invoice', 'tax_invoice', 'receipt', 'credit_note']),
  client_id: zUuid,
  site_id: zOptUuid,
  contract_id: zOptUuid,
  ref_invoice_id: zOptUuid,
  issue_date: zDate.optional(),
  due_date: zDate.optional(),
  period_start: zOptDate,
  period_end: zOptDate,
  vat_rate: z.coerce.number().min(0).max(0.3).optional(),
  wht_rate: z.coerce.number().min(0).max(0.15).optional(),
  notes: zOptText(2000),
  items: z.array(itemSchema).min(1, 'ต้องมีรายการอย่างน้อย 1 รายการ').max(200),
};

export function computeInvoiceTotals(items: { quantity: number; unit_price: number }[], vatRate: number) {
  const lines = items.map((i) => round2(i.quantity * i.unit_price));
  const subtotal = round2(lines.reduce((a, b) => a + b, 0));
  const vat = round2(subtotal * vatRate);
  return { lines, subtotal, vat, total: round2(subtotal + vat) };
}

export function arStatus(inv: { status: string; is_disputed: boolean; due_date: string; outstanding: number }, today: string, dueSoonDays: number) {
  if (inv.status === 'paid' || inv.outstanding <= 0.005) return 'paid';
  if (inv.is_disputed) return 'disputed';
  if (inv.due_date < today) return 'overdue';
  if (inv.due_date <= addDays(today, dueSoonDays)) return 'due_soon';
  return 'not_due';
}

export function agingBucket(dueDate: string, today: string): 'not_due' | '0-30' | '31-60' | '61-90' | '90+' {
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000);
  if (days <= 0) return 'not_due';
  if (days <= 30) return '0-30';
  if (days <= 60) return '31-60';
  if (days <= 90) return '61-90';
  return '90+';
}

export const invoicesDef = defineResource({
  name: 'invoices',
  table: 'invoices',
  perms: { read: 'billing:read', write: 'billing:write', delete: 'billing:write', export: 'billing:export' },
  createSchema: z.object(invoiceBase),
  updateSchema: z.object(invoiceBase).omit({ doc_type: true }).partial(),
  select: `c.name AS client_name, c.tax_id AS client_tax_id, s.name AS site_name, r.doc_no AS ref_doc_no, ct.contract_no,
           (t.total - t.paid_amount - t.credited_amount) AS outstanding,
           CASE WHEN t.status IN ('issued','partially_paid') AND t.due_date < current_date THEN current_date - t.due_date ELSE 0 END AS days_overdue`,
  joins: 'JOIN clients c ON c.id = t.client_id LEFT JOIN sites s ON s.id = t.site_id LEFT JOIN invoices r ON r.id = t.ref_invoice_id LEFT JOIN contracts ct ON ct.id = t.contract_id',
  search: ['doc_no', 'c.name', 'notes'],
  sortable: ['issue_date', 'due_date', 'total', 'status', 'doc_no'],
  filters: { status: 'status', doc_type: 'doc_type', client_id: 'client_id', site_id: 'site_id', is_disputed: 'is_disputed' },
  dateFilter: 'issue_date',
  defaultSort: 't.issue_date DESC, t.created_at DESC',
  scope: { site: 't.site_id', client: 't.client_id' },
  stamp: { created: 'created_by' },
  canUpdate: (r) => (r.status !== 'draft' ? 'เอกสารที่ออกเลขแล้วแก้ไขไม่ได้ ให้ยกเลิกหรือออกใบลดหนี้' : null),
  canDelete: (r) => (r.status !== 'draft' ? 'ลบได้เฉพาะฉบับร่าง' : null),
  beforeWrite: async (ctx, data, existing) => {
    const merged = { ...(existing ?? {}), ...data } as Row;
    const issue = String(merged.issue_date ?? todayIn());
    if (merged.site_id) {
      const { rows } = await ctx.db.query(`SELECT client_id FROM sites WHERE id = $1`, [merged.site_id]);
      if (rows[0]?.client_id !== merged.client_id) throw badRequest('หน่วยงานไม่ใช่ของลูกค้ารายนี้', { field: 'site_id' });
      assertSiteAccess(ctx.auth, String(merged.site_id));
    }
    if (merged.doc_type === 'credit_note' && !merged.ref_invoice_id) throw badRequest('ใบลดหนี้ต้องอ้างอิงใบแจ้งหนี้', { field: 'ref_invoice_id' });
    if (!existing) {
      const { rows } = await ctx.db.query(`SELECT credit_term_days FROM clients WHERE id = $1`, [merged.client_id]);
      if (!rows[0]) throw badRequest('ไม่พบลูกค้า', { field: 'client_id' });
      data.issue_date = issue;
      data.due_date = data.due_date ?? addDays(issue, Number(rows[0].credit_term_days));
      const rates = await getRates(ctx.db, ['vat_rate', 'wht_service_rate'] as const, issue);
      data.vat_rate = data.vat_rate ?? (merged.doc_type === 'billing_note' || merged.doc_type === 'receipt' ? 0 : rates.vat_rate);
      data.wht_rate = data.wht_rate ?? rates.wht_service_rate;
    }
    if (String(data.due_date ?? merged.due_date) < issue) throw badRequest('วันครบกำหนดต้องไม่ก่อนวันที่เอกสาร', { field: 'due_date' });
    if (data.items) {
      const t = computeInvoiceTotals(data.items as { quantity: number; unit_price: number }[], Number(data.vat_rate ?? merged.vat_rate));
      data.subtotal = t.subtotal;
      data.vat_amount = t.vat;
      data.total = t.total;
      (ctx as unknown as { _items: unknown })._items = data.items;
      delete data.items;
    } else if (data.vat_rate !== undefined && existing) {
      const vat = round2(Number(existing.subtotal) * Number(data.vat_rate));
      data.vat_amount = vat;
      data.total = round2(Number(existing.subtotal) + vat);
    }
    return data;
  },
  afterWrite: async (ctx, row) => {
    const items = (ctx as unknown as { _items?: { description: string; quantity: number; unit: string; unit_price: number }[] })._items;
    if (!items) return;
    await ctx.db.query(`DELETE FROM invoice_items WHERE invoice_id = $1`, [row.id]);
    let n = 1;
    for (const i of items) {
      await ctx.db.query(
        `INSERT INTO invoice_items (invoice_id, line_no, description, quantity, unit, unit_price, amount) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [row.id, n++, i.description, i.quantity, i.unit, i.unit_price, round2(i.quantity * i.unit_price)],
      );
    }
  },
  exportColumns: [
    { key: 'doc_no', label: 'เลขที่' },
    { key: 'doc_type', label: 'ประเภท' },
    { key: 'issue_date', label: 'วันที่' },
    { key: 'due_date', label: 'ครบกำหนด' },
    { key: 'client_name', label: 'ลูกค้า' },
    { key: 'site_name', label: 'หน่วยงาน' },
    { key: 'subtotal', label: 'ก่อน VAT' },
    { key: 'vat_amount', label: 'VAT' },
    { key: 'total', label: 'รวม' },
    { key: 'paid_amount', label: 'ชำระแล้ว' },
    { key: 'outstanding', label: 'คงค้าง' },
    { key: 'status', label: 'สถานะ' },
  ],
});

export const paymentsDef = defineResource({
  name: 'payments',
  table: 'payments',
  perms: { read: 'billing:read', write: 'billing:payment' },
  createSchema: z.object({}),
  select: 'i.doc_no, i.site_id, c.name AS client_name, u.full_name AS recorded_by_name',
  joins: 'JOIN invoices i ON i.id = t.invoice_id JOIN clients c ON c.id = t.client_id LEFT JOIN users u ON u.id = t.recorded_by',
  search: ['payment_no', 'reference', 'i.doc_no', 'c.name'],
  filters: { invoice_id: 'invoice_id', client_id: 'client_id', status: 'status', method: 'method' },
  dateFilter: 'payment_date',
  defaultSort: 't.payment_date DESC',
  scope: { site: 'i.site_id', client: 't.client_id' },
});

export const followupsDef = defineResource({
  name: 'debt-followups',
  table: 'debt_followups',
  perms: { read: 'billing:read', write: 'billing:write' },
  createSchema: z.object({
    invoice_id: zUuid,
    followup_date: zDate.optional(),
    method: z.enum(['phone', 'email', 'visit', 'letter', 'line']),
    contact_person: zOptText(200),
    note: zReq(2000),
    promised_pay_date: zOptDate,
    next_followup_date: zOptDate,
  }),
  select: 'i.doc_no, i.site_id, i.client_id, c.name AS client_name, u.full_name AS created_by_name',
  joins: 'JOIN invoices i ON i.id = t.invoice_id JOIN clients c ON c.id = i.client_id LEFT JOIN users u ON u.id = t.created_by',
  filters: { invoice_id: 'invoice_id' },
  defaultSort: 't.followup_date DESC',
  scope: { site: 'i.site_id', client: 'i.client_id' },
  stamp: { created: 'created_by' },
});

async function recalcInvoiceStatus(db: pg.PoolClient, invoiceId: string) {
  await db.query(
    `UPDATE invoices SET status = CASE
        WHEN paid_amount + credited_amount >= total - 0.005 THEN 'paid'
        WHEN paid_amount > 0 THEN 'partially_paid' ELSE 'issued' END
      WHERE id = $1 AND status IN ('issued','partially_paid','paid')`,
    [invoiceId],
  );
}

export async function billingRoutes(app: FastifyInstance) {
  registerResource(app, invoicesDef);
  registerResource(app, paymentsDef, { create: false, update: false });
  registerResource(app, followupsDef, { update: false });

  app.get('/api/invoices/:id/items', async (req) => {
    const auth = assertPerm(req, 'billing:read');
    const { id } = req.params as { id: string };
    if (!(await fetchScoped(app.db, invoicesDef, auth, id))) throw notFound();
    const { rows } = await app.db.query(`SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY line_no`, [id]);
    return { data: rows };
  });

  // Draft invoice from an active contract
  app.post('/api/invoices/from-contract', async (req, reply) => {
    const auth = assertPerm(req, 'billing:write');
    const body = z
      .object({ contract_id: zUuid, period_start: zDate, period_end: zDate, issue_date: zDate.optional(), doc_type: z.enum(['invoice', 'tax_invoice']).default('tax_invoice') })
      .parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const { rows } = await db.query(`SELECT * FROM contracts WHERE id = $1`, [body.contract_id]);
      const c = rows[0];
      if (!c) throw notFound('ไม่พบสัญญา');
      if (c.status !== 'active') throw unprocessable('ออกใบแจ้งหนี้ได้เฉพาะสัญญาที่มีผล');
      if (c.site_id) assertSiteAccess(auth, c.site_id);
      const { rows: dup } = await db.query(
        `SELECT doc_no FROM invoices WHERE contract_id = $1 AND period_start = $2 AND period_end = $3 AND status <> 'cancelled' AND doc_type IN ('invoice','tax_invoice')`,
        [c.id, body.period_start, body.period_end],
      );
      if (dup[0]) throw unprocessable(`มีใบแจ้งหนี้ของงวดนี้แล้ว (${dup[0].doc_no ?? 'ฉบับร่าง'})`);
      const issue = body.issue_date ?? todayIn();
      const vat = await getRate(db, 'vat_rate', issue);
      const t = computeInvoiceTotals([{ quantity: 1, unit_price: Number(c.monthly_value) }], vat);
      const ins = await db.query(
        `INSERT INTO invoices (doc_type, client_id, site_id, contract_id, issue_date, due_date, period_start, period_end, subtotal, vat_rate, vat_amount, total, wht_rate, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,(SELECT value FROM settings_rates WHERE key='wht_service_rate' AND effective_from <= $5::date ORDER BY effective_from DESC LIMIT 1),$13) RETURNING id`,
        [body.doc_type, c.client_id, c.site_id, c.id, issue, addDays(issue, Number(c.payment_term_days)), body.period_start, body.period_end, t.subtotal, vat, t.vat, t.total, auth.userId],
      );
      await db.query(`INSERT INTO invoice_items (invoice_id, line_no, description, quantity, unit, unit_price, amount) VALUES ($1,1,$2,1,'เดือน',$3,$3)`, [
        ins.rows[0].id,
        `ค่าบริการรักษาความปลอดภัย ${c.title} งวด ${body.period_start} ถึง ${body.period_end} (สัญญา ${c.contract_no} v${c.version})`,
        t.subtotal,
      ]);
      const row = await fetchScoped(db, invoicesDef, auth, ins.rows[0].id);
      await writeAudit(db, req, { action: 'create', entityType: 'invoices', entityId: ins.rows[0].id, newValues: row });
      reply.status(201); // sent by Fastify after withTx() has committed (R-17)
      return { data: row };
    });
  });

  // Issue: assign unique running number atomically (same UPDATE as status change)
  registerTransition(app, invoicesDef, 'issue', {
    perm: 'billing:issue',
    action: 'issue',
    from: ['draft'],
    to: (row) => (row.doc_type === 'receipt' ? 'paid' : 'issued'),
    validate: async (row, body, _a, db) => {
      if (!(Number(row.total) > 0)) throw unprocessable('ยอดเอกสารต้องมากกว่า 0');
      const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int n FROM invoice_items WHERE invoice_id = $1`, [row.id]);
      if (!rows[0].n) throw unprocessable('เอกสารไม่มีรายการ');
      if (row.doc_type === 'credit_note') {
        const { rows: refs } = await db.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [row.ref_invoice_id]);
        const ref = refs[0];
        if (!ref || !['issued', 'partially_paid'].includes(ref.status)) throw unprocessable('ใบแจ้งหนี้ที่อ้างอิงต้องออกแล้วและยังไม่ชำระครบ');
        const outstanding = Number(ref.total) - Number(ref.paid_amount) - Number(ref.credited_amount);
        if (Number(row.total) > outstanding + 0.005) throw unprocessable(`ยอดใบลดหนี้เกินยอดคงค้าง (${outstanding.toFixed(2)})`);
      }
      const prefix = DOC_PREFIX[String(row.doc_type)];
      const { rows: no } = await db.query(`SELECT next_doc_no($1, $2, $3) AS no`, [`DOC_${prefix}`, prefix, String(row.issue_date).slice(0, 4)]);
      (body as Row)._doc_no = no[0].no;
    },
    set: (_r, body, auth) => ({ doc_no: (body as Row)._doc_no, issued_by: auth.userId, issued_at: new Date() }),
    after: async (db, row) => {
      if (row.doc_type === 'credit_note') {
        await db.query(`UPDATE invoices SET credited_amount = credited_amount + $2 WHERE id = $1`, [row.ref_invoice_id, row.total]);
        await recalcInvoiceStatus(db, String(row.ref_invoice_id));
      }
    },
  });

  registerTransition(app, invoicesDef, 'cancel', {
    perm: 'billing:cancel',
    action: 'cancel',
    from: ['draft', 'issued', 'paid'],
    to: 'cancelled',
    requireReason: true,
    validate: async (row, _b, _a, db) => {
      if (row.doc_type === 'invoice' || row.doc_type === 'tax_invoice') {
        if (row.status === 'paid') throw unprocessable('เอกสารชำระแล้ว ให้ Void การชำระก่อน หรือออกใบลดหนี้');
        const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int n FROM payments WHERE invoice_id = $1 AND status = 'recorded'`, [row.id]);
        if (rows[0].n) throw unprocessable('มีรายการรับชำระอยู่ ต้อง Void ก่อนยกเลิก');
        if (Number(row.credited_amount) > 0) throw unprocessable('มีใบลดหนี้อ้างอิงอยู่ ต้องยกเลิกใบลดหนี้ก่อน');
      }
    },
    set: (_r, b, auth) => ({ cancelled_by: auth.userId, cancelled_at: new Date(), cancel_reason: (b as Row).reason }),
    after: async (db, row) => {
      if (row.doc_type === 'credit_note' && row.doc_no) {
        await db.query(`UPDATE invoices SET credited_amount = greatest(0, credited_amount - $2) WHERE id = $1`, [row.ref_invoice_id, row.total]);
        await recalcInvoiceStatus(db, String(row.ref_invoice_id));
      }
    },
  });

  app.post('/api/invoices/:id/dispute', async (req) => {
    const auth = assertPerm(req, 'billing:write');
    const { id } = req.params as { id: string };
    const body = z.object({ disputed: z.boolean(), note: z.string().trim().min(3, 'กรุณาระบุรายละเอียด').max(2000) }).parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const inv = await fetchScoped(db, invoicesDef, auth, id, true);
      if (!inv) throw notFound();
      if (!['issued', 'partially_paid'].includes(String(inv.status))) throw unprocessable('ทำเครื่องหมายโต้แย้งได้เฉพาะเอกสารค้างชำระ');
      await db.query(`UPDATE invoices SET is_disputed = $2, dispute_note = $3 WHERE id = $1`, [id, body.disputed, body.note]);
      await writeAudit(db, req, { action: body.disputed ? 'dispute' : 'undispute', entityType: 'invoices', entityId: id, oldValues: { is_disputed: inv.is_disputed }, newValues: { is_disputed: body.disputed }, reason: body.note });
      return { data: cleanRow(invoicesDef, (await fetchScoped(db, invoicesDef, auth, id))!, auth, app) };
    });
  });

  app.post('/api/invoices/:id/payments', async (req, reply) => {
    const auth = assertPerm(req, 'billing:payment');
    const { id } = req.params as { id: string };
    const body = z
      .object({
        payment_date: zDate,
        amount: z.coerce.number().positive('จำนวนเงินต้องมากกว่า 0').max(1e11),
        wht_amount: z.coerce.number().min(0).max(1e10).default(0),
        method: z.enum(['transfer', 'cheque', 'cash', 'other']),
        reference: zOptText(200),
      })
      .parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const inv = await fetchScoped(db, invoicesDef, auth, id, true);
      if (!inv) throw notFound();
      if (!['invoice', 'tax_invoice'].includes(String(inv.doc_type))) throw unprocessable('บันทึกรับชำระได้เฉพาะใบแจ้งหนี้/ใบกำกับภาษี');
      if (!['issued', 'partially_paid'].includes(String(inv.status))) throw unprocessable('เอกสารต้องออกแล้วและยังไม่ชำระครบ');
      const outstanding = Number(inv.total) - Number(inv.paid_amount) - Number(inv.credited_amount);
      if (body.amount + body.wht_amount > outstanding + 0.005) throw unprocessable(`ยอดรับชำระเกินยอดคงค้าง (${outstanding.toFixed(2)} บาท)`);
      const { rows: no } = await db.query(`SELECT next_doc_no('PAY','PAY',$1) AS no`, [body.payment_date.slice(0, 4)]);
      const { rows } = await db.query(
        `INSERT INTO payments (payment_no, invoice_id, client_id, payment_date, amount, wht_amount, method, reference, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [no[0].no, id, inv.client_id, body.payment_date, body.amount, body.wht_amount, body.method, body.reference ?? null, auth.userId],
      );
      await writeAudit(db, req, { action: 'record_payment', entityType: 'invoices', entityId: id, newValues: rows[0] });
      reply.status(201); // sent by Fastify after withTx() has committed (R-17)
      return { data: rows[0] };
    });
  });

  app.post('/api/payments/:id/void', async (req) => {
    const auth = assertPerm(req, 'billing:payment');
    const { id } = req.params as { id: string };
    const { reason } = reasonSchema.parse(req.body ?? {});
    return withTx(app.db, async (db) => {
      const p = await fetchScoped(db, paymentsDef, auth, id, true);
      if (!p) throw notFound();
      if (p.status !== 'recorded') throw unprocessable('รายการนี้ถูก Void แล้ว');
      await db.query(`UPDATE payments SET status = 'voided', voided_by = $2, voided_at = now(), void_reason = $3 WHERE id = $1`, [id, auth.userId, reason]);
      await recordApproval(db, { entityType: 'payments', entityId: id, action: 'void', fromStatus: 'recorded', toStatus: 'voided', userId: auth.userId, comment: reason });
      await writeAudit(db, req, { action: 'void', entityType: 'payments', entityId: id, oldValues: { status: 'recorded' }, newValues: { status: 'voided' }, reason });
      return { data: { id, status: 'voided' } };
    });
  });

  // Accounts receivable aging
  app.get('/api/billing/ar-aging', async (req, reply) => {
    const auth = assertPerm(req, 'billing:read');
    const q = z.object({ client_id: zUuid.optional(), format: z.enum(['json', 'csv']).default('json') }).parse(req.query);
    const params: unknown[] = [];
    const scope = scopeSql(invoicesDef.scope, auth, params);
    let cond = '';
    if (q.client_id) {
      params.push(q.client_id);
      cond = `AND t.client_id = $${params.length}`;
    }
    const { rows } = await app.db.query(
      `SELECT t.id, t.doc_no, t.doc_type, t.issue_date, t.due_date, t.total, t.paid_amount, t.credited_amount, t.status, t.is_disputed,
              (t.total - t.paid_amount - t.credited_amount) AS outstanding, c.id AS client_id, c.name AS client_name, s.name AS site_name
         FROM invoices t JOIN clients c ON c.id = t.client_id LEFT JOIN sites s ON s.id = t.site_id
        WHERE t.doc_type IN ('invoice','tax_invoice') AND t.status IN ('issued','partially_paid') AND ${scope} ${cond}
        ORDER BY t.due_date`,
      params,
    );
    const today = todayIn();
    const dueSoon = await getRate(app.db, 'ar_due_soon_days', today);
    const items = rows.map((r) => ({
      ...r,
      outstanding: Number(r.outstanding),
      ar_status: arStatus({ status: r.status, is_disputed: r.is_disputed, due_date: r.due_date, outstanding: Number(r.outstanding) }, today, dueSoon),
      bucket: agingBucket(r.due_date, today),
    }));
    const buckets = { not_due: 0, '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 } as Record<string, number>;
    const byStatus = { not_due: 0, due_soon: 0, overdue: 0, disputed: 0 } as Record<string, number>;
    for (const i of items) {
      buckets[i.bucket] = round2(buckets[i.bucket] + i.outstanding);
      byStatus[i.ar_status] = round2((byStatus[i.ar_status] ?? 0) + i.outstanding);
    }
    if (q.format === 'csv') {
      assertPerm(req, 'billing:export');
      await writeAudit(app.db, req, { action: 'export', entityType: 'ar-aging', newValues: { rows: items.length } });
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', `attachment; filename="ar-aging-${today}.csv"`);
      return toCsv(items, [
        { key: 'doc_no', label: 'เลขที่' },
        { key: 'client_name', label: 'ลูกค้า' },
        { key: 'site_name', label: 'หน่วยงาน' },
        { key: 'issue_date', label: 'วันที่' },
        { key: 'due_date', label: 'ครบกำหนด' },
        { key: 'total', label: 'ยอดเอกสาร' },
        { key: 'outstanding', label: 'คงค้าง' },
        { key: 'ar_status', label: 'สถานะ' },
        { key: 'bucket', label: 'อายุหนี้' },
      ]);
    }
    return { data: { items, buckets, byStatus, total: round2(items.reduce((a, i) => a + i.outstanding, 0)), asOf: today } };
  });
}
