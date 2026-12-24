import { z } from 'zod';

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Where this instance runs. Unset + NODE_ENV=production resolves to "production" (strictest). */
  DEPLOY_ENV: z.enum(['local', 'staging', 'production']).optional(),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: bool.default(false),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  APP_BASE_URL: z.string().url().default('http://localhost:3000'),
  CORS_ORIGINS: z.string().default(''),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  PII_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'PII_ENCRYPTION_KEY must be 64 hex chars (32 bytes)'),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(168).default(12),
  LOGIN_MAX_ATTEMPTS: z.coerce.number().int().min(3).max(20).default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  RATE_LIMIT_MAX: z.coerce.number().int().min(10).default(600),
  RATE_LIMIT_LOGIN_MAX: z.coerce.number().int().min(1).default(10),
  STORAGE_DIR: z.string().default('./storage'),
  UPLOAD_MAX_MB: z.coerce.number().min(1).max(50).default(10),
  SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  TRUST_PROXY: bool.default(false),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('no-reply@raumpol.com'),
  ALLOW_DEMO_SEED: bool.default(false),
  TZ_BUSINESS: z.string().default('Asia/Bangkok'),
});

export type DeployEnv = 'local' | 'staging' | 'production';
export type AppConfig = z.infer<typeof schema> & { corsOrigins: string[]; isProd: boolean; deployEnv: DeployEnv };

/** Fail-safe resolution: a production build without an explicit DEPLOY_ENV is treated as production. */
export function resolveDeployEnv(env: { NODE_ENV?: string; DEPLOY_ENV?: string }): DeployEnv {
  const d = env.DEPLOY_ENV;
  if (d === 'local' || d === 'staging' || d === 'production') {
    if (env.NODE_ENV === 'production' && d === 'local') return 'production';
    return d;
  }
  return env.NODE_ENV === 'production' ? 'production' : 'local';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const c = parsed.data;
  const isProd = c.NODE_ENV === 'production';
  const deployEnv = resolveDeployEnv(c);
  if (isProd && c.DEPLOY_ENV === 'local') {
    throw new Error('DEPLOY_ENV=local is not allowed with NODE_ENV=production (use staging or production)');
  }
  if (isProd) {
    if (/change[-_ ]?me|dev|test|example/i.test(c.SESSION_SECRET)) {
      throw new Error('SESSION_SECRET looks like a placeholder; generate a random value for production');
    }
    if (c.ALLOW_DEMO_SEED) {
      throw new Error('ALLOW_DEMO_SEED must be false in production');
    }
    if (!c.APP_BASE_URL.startsWith('https://')) {
      throw new Error('APP_BASE_URL must use https:// in production');
    }
  }
  return {
    ...c,
    isProd,
    deployEnv,
    corsOrigins: c.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
  };
}
