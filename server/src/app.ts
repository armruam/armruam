import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { AppConfig } from './config.js';
import { createPool } from './db/pool.js';
import { FieldCipher, sha256 } from './lib/crypto.js';
import { errorHandler } from './lib/errors.js';
import { type FileStorage, LocalFileStorage } from './lib/files.js';
import { cookieName, registerSessionHook } from './lib/session.js';
import { adminRoutes } from './modules/admin.js';
import { aiRoutes } from './modules/ai.js';
import { attendanceRoutes } from './modules/attendance.js';
import { authRoutes } from './modules/auth.js';
import { billingRoutes } from './modules/billing.js';
import { dashboardRoutes } from './modules/dashboard.js';
import { fileRoutes } from './modules/files.js';
import { hrRoutes } from './modules/hr.js';
import { operationsRoutes } from './modules/operations.js';
import { orgRoutes } from './modules/org.js';
import { payrollRoutes } from './modules/payroll.js';
import { qualityRoutes } from './modules/quality.js';
import { salesRoutes } from './modules/sales.js';
import { systemRoutes } from './modules/system.js';
import { workforceRoutes } from './modules/workforce.js';
import './types.js';

export interface BuildOptions {
  config: AppConfig;
  pool?: pg.Pool;
  storage?: FileStorage;
  logger?: boolean;
}

const REDACT = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'req.headers["x-rsc-signature"]',
  'res.headers["set-cookie"]',
];

export async function buildApp(opts: BuildOptions): Promise<FastifyInstance> {
  const { config } = opts;
  const app = Fastify({
    logger:
      opts.logger === false
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: { paths: REDACT, censor: '[REDACTED]' },
            // Do not log request bodies or query strings that may contain PII.
            serializers: {
              req: (r) => ({ method: r.method, url: r.url.split('?')[0], ip: r.ip, id: r.id }),
            },
          },
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 1024 * 1024,
    genReqId: () => crypto.randomUUID(),
    disableRequestLogging: false,
  });

  const pool = opts.pool ?? createPool(config.DATABASE_URL, { ssl: config.DATABASE_SSL, max: config.DATABASE_POOL_MAX });
  app.decorate('db', pool);
  app.decorate('config', config);
  app.decorate('cipher', new FieldCipher(config.PII_ENCRYPTION_KEY));
  app.decorate('storage', opts.storage ?? new LocalFileStorage(path.resolve(config.STORAGE_DIR)));
  if (!opts.pool) app.addHook('onClose', async () => pool.end());

  app.setErrorHandler(errorHandler);

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        ...(config.isProd ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    hsts: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('permissions-policy', 'camera=(self), geolocation=(self), microphone=()');
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    return payload;
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      // Same-origin requests have no Origin header or match APP_BASE_URL.
      if (!origin || origin === config.APP_BASE_URL || config.corsOrigins.includes(origin)) return cb(null, true);
      cb(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['content-type', 'x-csrf-token'],
  });
  await app.register(cookie, { secret: config.SESSION_SECRET });
  await app.register(rateLimit, {
    global: true,
    max: config.RATE_LIMIT_MAX,
    timeWindow: '1 minute',
    allowList: (req) => !req.url.startsWith('/api/'),
    // Key by session (many guards/office staff can share one NAT IP); anonymous traffic keyed by IP
    keyGenerator: (req) => {
      const token = req.cookies?.[cookieName(config.isProd)];
      return token ? `s:${sha256(token).slice(0, 24)}` : `ip:${req.ip}`;
    },
    errorResponseBuilder: () => ({
      statusCode: 429,
      code: 'RATE_LIMITED',
      error: { code: 'RATE_LIMITED', message: 'มีการเรียกใช้งานบ่อยเกินไป กรุณารอสักครู่' },
    }),
  });
  await app.register(multipart, { limits: { fileSize: config.UPLOAD_MAX_MB * 1024 * 1024, files: 1, fields: 30 } });

  registerSessionHook(app);

  await app.register(systemRoutes);
  await app.register(authRoutes);
  await app.register(adminRoutes);
  await app.register(orgRoutes);
  await app.register(hrRoutes);
  await app.register(workforceRoutes);
  await app.register(attendanceRoutes);
  await app.register(payrollRoutes);
  await app.register(operationsRoutes);
  await app.register(qualityRoutes);
  await app.register(salesRoutes);
  await app.register(billingRoutes);
  await app.register(dashboardRoutes);
  await app.register(aiRoutes);
  await app.register(fileRoutes);

  // Static SPA (production build)
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webDist = [path.resolve(here, '../../web/dist'), path.resolve(here, '../../../web/dist')].find((p) => existsSync(p));
  if (webDist) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/', index: ['index.html'], wildcard: false });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) {
      return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'ไม่พบ API ที่ร้องขอ' } });
    }
    if (webDist && req.method === 'GET') return reply.sendFile('index.html');
    return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'ไม่พบหน้า' } });
  });

  return app;
}
