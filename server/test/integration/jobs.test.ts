import { describe, expect, it } from 'vitest';
import { runAlertScan } from '../../src/lib/alerts.js';
import { deliverOutbox } from '../../src/lib/mailer.js';
import { getApp, q } from '../helpers.js';

describe('background jobs', () => {
  it('alert scan creates de-duplicated notifications (license expiry, understaffing, AI offline)', async () => {
    const { pool } = await getApp();
    await q(`UPDATE ai_devices SET last_heartbeat_at = now() - interval '1 hour' WHERE device_code = 'LPR-S02-01'`);
    const first = await runAlertScan(pool);
    expect(first.license).toBeGreaterThan(0);
    expect(first.devices_offline).toBeGreaterThanOrEqual(1);
    const second = await runAlertScan(pool);
    expect(second.license).toBe(0); // dedupe_key prevents duplicates
    const [dev] = await q(`SELECT status FROM ai_devices WHERE device_code = 'LPR-S02-01'`);
    expect(dev.status).toBe('offline');
  });

  it('outbox delivery sends, retries failures and purges secret bodies', async () => {
    const { pool } = await getApp();
    await q(`INSERT INTO email_outbox (to_address, subject, body) VALUES ('ok@example.com','s','token-link'), ('bad@example.com','s','token-link')`);
    const sent: string[] = [];
    const r = await deliverOutbox(pool, async (to) => {
      if (to.startsWith('bad')) throw new Error('smtp down');
      sent.push(to);
    });
    expect(sent).toContain('ok@example.com');
    expect(r.failed).toBeGreaterThanOrEqual(1);
    const [bad] = await q(`SELECT attempts, last_error, sent_at FROM email_outbox WHERE to_address = 'bad@example.com'`);
    expect(bad.attempts).toBe(1);
    expect(bad.last_error).toBe('smtp down');
    expect(bad.sent_at).toBeNull();
    await q(`UPDATE email_outbox SET created_at = now() - interval '2 hours' WHERE to_address = 'ok@example.com'`);
    await deliverOutbox(pool, async () => undefined);
    const [ok] = await q(`SELECT body FROM email_outbox WHERE to_address = 'ok@example.com'`);
    expect(ok.body).toBe('[purged]');
    expect((await deliverOutbox(pool, null)).skipped).toBe(true);
  });
});
