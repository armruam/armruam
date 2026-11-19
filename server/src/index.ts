import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { runMigrations } from './db/migrate.js';
import { runAlertScan } from './lib/alerts.js';
import { createMailer, deliverOutbox } from './lib/mailer.js';

const config = loadConfig();
const app = await buildApp({ config });

if (process.env.MIGRATE_ON_START === 'true') {
  const res = await runMigrations(app.db, undefined, (m) => app.log.info(`[migrate] ${m}`));
  app.log.info({ applied: res.applied.length }, 'migrations complete');
}

const mailer = createMailer(config.SMTP_URL, config.MAIL_FROM);
if (!mailer) app.log.warn('SMTP_URL not set: password-reset emails stay queued in email_outbox');
const mailTimer = setInterval(async () => {
  try {
    const r = await deliverOutbox(app.db, mailer);
    if (r.sent || r.failed) app.log.info({ mail: r }, 'outbox delivery');
  } catch (err) {
    app.log.error({ err: (err as Error).message }, 'outbox delivery failed');
  }
}, 30_000);

let timer: NodeJS.Timeout | undefined;
const scan = async () => {
  try {
    const r = await runAlertScan(app.db);
    app.log.info({ alerts: r }, 'alert scan');
  } catch (err) {
    app.log.error({ err: (err as Error).message }, 'alert scan failed');
  }
};

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  if (timer) clearInterval(timer);
  clearInterval(mailTimer);
  await app.close();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

try {
  await app.listen({ host: config.HOST, port: config.PORT });
  if (process.env.DISABLE_ALERT_SCAN !== 'true') {
    void scan();
    timer = setInterval(() => void scan(), 15 * 60_000);
  }
} catch (err) {
  app.log.fatal(err);
  process.exit(1);
}
