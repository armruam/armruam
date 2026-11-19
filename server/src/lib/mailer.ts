import nodemailer from 'nodemailer';
import type pg from 'pg';

/**
 * Outbox pattern: business code inserts into email_outbox inside its transaction;
 * this worker delivers asynchronously with retry (max 5 attempts).
 * When SMTP_URL is not configured the rows stay queued (admins can reset passwords from the Users page).
 */
export function createMailer(smtpUrl: string | undefined, from: string) {
  if (!smtpUrl) return null;
  const transport = nodemailer.createTransport(smtpUrl);
  return async (to: string, subject: string, text: string) => {
    await transport.sendMail({ from, to, subject, text });
  };
}

export async function deliverOutbox(db: pg.Pool, send: ((to: string, subject: string, text: string) => Promise<void>) | null, batch = 20) {
  if (!send) return { sent: 0, failed: 0, skipped: true };
  const { rows } = await db.query<{ id: string; to_address: string; subject: string; body: string }>(
    `SELECT id, to_address, subject, body FROM email_outbox
      WHERE sent_at IS NULL AND attempts < 5 AND created_at > now() - interval '1 day'
      ORDER BY created_at LIMIT $1`,
    [batch],
  );
  let sent = 0;
  let failed = 0;
  for (const m of rows) {
    try {
      await send(m.to_address, m.subject, m.body);
      await db.query(`UPDATE email_outbox SET sent_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1`, [m.id]);
      sent++;
    } catch (err) {
      await db.query(`UPDATE email_outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1`, [m.id, String((err as Error).message).slice(0, 300)]);
      failed++;
    }
  }
  // Reset links are secrets: purge delivered/expired bodies after 1 day
  await db.query(`UPDATE email_outbox SET body = '[purged]' WHERE body <> '[purged]' AND (sent_at IS NOT NULL OR created_at < now() - interval '1 day') AND created_at < now() - interval '1 hour'`);
  return { sent, failed, skipped: false };
}
