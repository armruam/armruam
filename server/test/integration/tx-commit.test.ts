import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { as, q, today, type Session } from '../helpers.js';

// R-17: a handler must not send its response from inside a withTx() callback.
// withTx() runs COMMIT only after the callback returns, so an early reply.send() lets the client
// see 201 before the data is committed (stale read-after-write) and even when COMMIT later fails.

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? tsFiles(p) : p.endsWith('.ts') ? [p] : [];
  });
}

/** Returns "file:line" for every withTx( callback whose body calls reply.send()/reply.status(..).send(). */
function sendsInsideTx(): string[] {
  const offenders: string[] = [];
  for (const file of tsFiles(SRC)) {
    const src = readFileSync(file, 'utf8');
    let at = src.indexOf('withTx(');
    while (at !== -1) {
      const open = src.indexOf('{', at);
      let depth = 0;
      let close = open;
      for (; close < src.length; close++) {
        if (src[close] === '{') depth++;
        else if (src[close] === '}' && --depth === 0) break;
      }
      if (/reply\s*(\.\s*(status|code)\([^)]*\))?\s*\.\s*send\(/.test(src.slice(open, close))) {
        offenders.push(`${relative(SRC, file)}:${src.slice(0, at).split('\n').length}`);
      }
      at = src.indexOf('withTx(', at + 1);
    }
  }
  return offenders;
}

describe('R-17 responses are sent only after COMMIT', () => {
  let acc: Session;
  let invoiceId: string;

  beforeAll(async () => {
    acc = await as('accountant');
    const [client] = await q(`SELECT id FROM clients WHERE code = 'C002'`);
    const [site] = await q(`SELECT id FROM sites WHERE client_id = $1 LIMIT 1`, [client.id]);
    const r = await acc.call('POST', '/api/invoices', {
      doc_type: 'tax_invoice',
      client_id: client.id,
      site_id: site.id,
      issue_date: today(),
      items: [{ description: 'R-17 commit test', quantity: 1, unit: 'เดือน', unit_price: 1000 }],
    });
    invoiceId = r.body.data.id;
    expect((await acc.call('POST', `/api/invoices/${invoiceId}/issue`)).status).toBe(200);
    // Deferred constraint trigger: passes during the statement, fails at COMMIT (marker amount only)
    await q(`CREATE OR REPLACE FUNCTION r17_fail_at_commit() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN IF NEW.amount = 123.45 THEN RAISE EXCEPTION 'R17 simulated commit failure' USING ERRCODE = 'P0001'; END IF; RETURN NULL; END $$`);
    await q(`CREATE CONSTRAINT TRIGGER r17_fail_at_commit AFTER INSERT ON payments DEFERRABLE INITIALLY DEFERRED
             FOR EACH ROW EXECUTE FUNCTION r17_fail_at_commit()`);
  });

  afterAll(async () => {
    await q(`DROP TRIGGER IF EXISTS r17_fail_at_commit ON payments`);
    await q(`DROP FUNCTION IF EXISTS r17_fail_at_commit()`);
  });

  it('a COMMIT failure is reported to the client as an error, never as 201', async () => {
    const r = await acc.call('POST', `/api/invoices/${invoiceId}/payments`, { payment_date: today(), amount: 123.45, method: 'transfer' });
    expect(r.status).toBe(422);
    const [n] = await q(`SELECT count(*)::int n FROM payments WHERE invoice_id = $1`, [invoiceId]);
    expect(n.n).toBe(0);
  });

  it('read-after-write: state is committed when the 201 arrives', async () => {
    const p = await acc.call('POST', `/api/invoices/${invoiceId}/payments`, { payment_date: today(), amount: 1070, method: 'transfer' });
    expect(p.status).toBe(201);
    const [row] = await q(`SELECT status FROM invoices WHERE id = $1`, [invoiceId]);
    expect(row.status).toBe('paid');
  });

  it('static guard: no handler calls reply.send() inside a withTx() callback', () => {
    expect(sendsInsideTx()).toEqual([]);
  });
});
