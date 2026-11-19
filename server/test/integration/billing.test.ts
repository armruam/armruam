import { beforeAll, describe, expect, it } from 'vitest';
import { as, q, today, type Session } from '../helpers.js';

let acc: Session;
let client: { id: string };
let site: { id: string };
beforeAll(async () => {
  acc = await as('accountant');
  [client] = await q(`SELECT id FROM clients WHERE code = 'C002'`);
  [site] = await q(`SELECT id FROM sites WHERE client_id = $1 LIMIT 1`, [client.id]);
});

const draft = (extra: Record<string, unknown> = {}) => ({
  doc_type: 'tax_invoice',
  client_id: client.id,
  site_id: site.id,
  issue_date: today(),
  items: [{ description: 'ค่าบริการ', quantity: 1, unit: 'เดือน', unit_price: 100000 }],
  ...extra,
});

describe('invoice numbering', () => {
  it('assigns numbers only at issue; concurrent issues never duplicate', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await acc.call('POST', '/api/invoices', draft());
      expect(r.status).toBe(201);
      expect(r.body.data.doc_no).toBeNull();
      expect(Number(r.body.data.vat_amount)).toBe(7000);
      expect(Number(r.body.data.total)).toBe(107000);
      ids.push(r.body.data.id);
    }
    const results = await Promise.all(ids.map((id) => acc.call('POST', `/api/invoices/${id}/issue`)));
    results.forEach((r) => expect(r.status).toBe(200));
    const nos = results.map((r) => r.body.data.doc_no);
    expect(new Set(nos).size).toBe(8);
    nos.forEach((n) => expect(n).toMatch(/^TIV-\d{4}-\d{6}$/));
  });
  it('database refuses duplicate document numbers', async () => {
    const [a] = await q(`SELECT doc_no FROM invoices WHERE doc_no IS NOT NULL LIMIT 1`);
    await expect(
      q(`INSERT INTO invoices (doc_type, doc_no, client_id, due_date, status, subtotal, total) VALUES ('invoice',$1,$2,current_date,'issued',1,1)`, [a.doc_no, client.id]),
    ).rejects.toThrow(/invoices_doc_no_uq/);
  });
  it('issued documents are immutable; drafts are editable', async () => {
    const r = await acc.call('POST', '/api/invoices', draft());
    const id = r.body.data.id;
    expect((await acc.call('PATCH', `/api/invoices/${id}`, { items: [{ description: 'แก้', quantity: 2, unit: 'เดือน', unit_price: 50000 }] })).status).toBe(200);
    await acc.call('POST', `/api/invoices/${id}/issue`);
    expect((await acc.call('PATCH', `/api/invoices/${id}`, { notes: 'x' })).status).toBe(422);
    await expect(q(`UPDATE invoices SET total = 1 WHERE id = $1`, [id])).rejects.toThrow(/ห้ามแก้ไข/);
    await expect(q(`UPDATE invoice_items SET amount = 1 WHERE invoice_id = $1`, [id])).rejects.toThrow(/ห้ามแก้ไข/);
    expect((await acc.call('DELETE', `/api/invoices/${id}`, { reason: 'ลบทดสอบ' })).status).toBe(422);
  });
  it('sales officer cannot issue/cancel (permission)', async () => {
    const sales = await as('sales');
    const [d] = await q(`SELECT id FROM invoices WHERE status = 'draft' LIMIT 1`);
    expect((await sales.call('POST', `/api/invoices/${d.id}/issue`)).status).toBe(403);
  });
});

describe('payments, credit note and AR', () => {
  let id: string;
  beforeAll(async () => {
    const r = await acc.call('POST', '/api/invoices', draft({ due_date: today() }));
    id = r.body.data.id;
    await acc.call('POST', `/api/invoices/${id}/issue`);
  });
  it('partial payment -> partially_paid; overpayment rejected (app + DB)', async () => {
    const p1 = await acc.call('POST', `/api/invoices/${id}/payments`, { payment_date: today(), amount: 50000, method: 'transfer' });
    expect(p1.status).toBe(201);
    let inv = (await acc.call('GET', `/api/invoices/${id}`)).body.data;
    expect(inv.status).toBe('partially_paid');
    expect(Number(inv.outstanding)).toBe(57000);
    expect((await acc.call('POST', `/api/invoices/${id}/payments`, { payment_date: today(), amount: 60000, method: 'transfer' })).status).toBe(422);
    await expect(
      q(`INSERT INTO payments (payment_no, invoice_id, client_id, payment_date, amount, method) VALUES ('PAY-X-1',$1,$2,current_date,999999,'cash')`, [id, client.id]),
    ).rejects.toThrow(/เกินยอดคงค้าง/);
    // credit note for 7000 reduces outstanding
    const cn = await acc.call('POST', '/api/invoices', { doc_type: 'credit_note', client_id: client.id, site_id: site.id, ref_invoice_id: id, items: [{ description: 'ลดหนี้', quantity: 1, unit: 'รายการ', unit_price: 6542.06 }] });
    expect(cn.status).toBe(201);
    const cnIssue = await acc.call('POST', `/api/invoices/${cn.body.data.id}/issue`);
    expect(cnIssue.status).toBe(200);
    expect(cnIssue.body.data.doc_no).toMatch(/^CN-/);
    inv = (await acc.call('GET', `/api/invoices/${id}`)).body.data;
    expect(Number(inv.credited_amount)).toBe(7000);
    // remaining paid in full with withholding tax
    const p2 = await acc.call('POST', `/api/invoices/${id}/payments`, { payment_date: today(), amount: 47000, wht_amount: 3000, method: 'transfer' });
    expect(p2.status).toBe(201);
    inv = (await acc.call('GET', `/api/invoices/${id}`)).body.data;
    expect(inv.status).toBe('paid');
    // void payment returns to partially paid; payments cannot be deleted or edited
    expect((await acc.call('POST', `/api/payments/${p2.body.data.id}/void`, { reason: 'เช็คเด้ง' })).status).toBe(200);
    inv = (await acc.call('GET', `/api/invoices/${id}`)).body.data;
    expect(inv.status).toBe('partially_paid');
    await expect(q(`DELETE FROM payments WHERE id = $1`, [p1.body.data.id])).rejects.toThrow(/ห้ามลบ/);
    await expect(q(`UPDATE payments SET amount = 1 WHERE id = $1`, [p1.body.data.id])).rejects.toThrow(/ห้ามแก้ไข/);
    // cannot cancel invoice with recorded payments
    expect((await acc.call('POST', `/api/invoices/${id}/cancel`, { reason: 'ทดสอบ' })).status).toBe(422);
  });
  it('AR aging lists outstanding with status & buckets matching DB', async () => {
    const r = await acc.call('GET', '/api/billing/ar-aging');
    expect(r.status).toBe(200);
    const [db] = await q(`SELECT coalesce(sum(total - paid_amount - credited_amount),0) s FROM invoices WHERE doc_type IN ('invoice','tax_invoice') AND status IN ('issued','partially_paid')`);
    expect(r.body.data.total).toBeCloseTo(Number(db.s), 2);
    const sumBuckets = Object.values(r.body.data.buckets as Record<string, number>).reduce((a, b) => a + b, 0);
    expect(sumBuckets).toBeCloseTo(r.body.data.total, 2);
    expect(r.body.data.items.some((i: { ar_status: string }) => i.ar_status === 'disputed')).toBe(true);
    expect(r.body.data.items.some((i: { ar_status: string }) => i.ar_status === 'overdue')).toBe(true);
  });
  it('invoice from contract prevents duplicate period billing', async () => {
    const [c] = await q(`SELECT id FROM contracts WHERE status = 'active' LIMIT 1`);
    const a = await acc.call('POST', '/api/invoices/from-contract', { contract_id: c.id, period_start: '2032-01-01', period_end: '2032-01-31' });
    expect(a.status).toBe(201);
    const b = await acc.call('POST', '/api/invoices/from-contract', { contract_id: c.id, period_start: '2032-01-01', period_end: '2032-01-31' });
    expect(b.status).toBe(422);
  });
});

describe('quotation costing API', () => {
  it('preview and save compute price = cost / (1 - margin) and VAT', async () => {
    const sales = await as('sales');
    const costing = { posts: [{ name: 'ป้อม', day_guards: 1, night_guards: 1, hours_per_shift: 12, days_per_month: 30, daily_wage: 400 }], target_margin: 0.25 };
    const p = await sales.call('POST', '/api/costing/preview', costing);
    expect(p.status).toBe(200);
    const t = p.body.data.result.totals;
    expect(t.price_before_vat).toBeCloseTo(t.total_cost / 0.75, 1);
    const s = await sales.call('POST', '/api/quotations', { customer_name: 'ลูกค้าทดสอบ', title: 'เสนอราคา', costing });
    expect(s.status).toBe(201);
    expect(Number(s.body.data.subtotal)).toBeCloseTo(t.price_before_vat, 1);
    expect(Number(s.body.data.vat_amount)).toBeCloseTo(t.price_before_vat * 0.07, 1);
    const items = await sales.call('GET', `/api/quotations/${s.body.data.id}/items`);
    expect(items.body.data.length).toBe(1);
    // sales officer cannot send (needs quotations:approve); executive can; sent quotation locked
    expect((await sales.call('POST', `/api/quotations/${s.body.data.id}/send`)).status).toBe(403);
    const exec = await as('executive');
    expect((await exec.call('POST', `/api/quotations/${s.body.data.id}/send`)).status).toBe(200);
    expect((await sales.call('PATCH', `/api/quotations/${s.body.data.id}`, { costing: { ...costing, target_margin: 0.1 } })).status).toBe(422);
    const v2 = await sales.call('POST', `/api/quotations/${s.body.data.id}/new-version`, { reason: 'ลูกค้าขอปรับ' });
    expect(v2.status).toBe(201);
    expect(v2.body.data.quotation_no).toMatch(/-R2$/);
    expect(v2.body.data.status).toBe('draft');
  });
});
