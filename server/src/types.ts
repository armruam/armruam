import type pg from 'pg';
import type { AppConfig } from './config.js';
import type { FieldCipher } from './lib/crypto.js';
import type { FileStorage } from './lib/files.js';

export type ScopeMode = 'all' | 'sites' | 'self' | 'none';

export interface DataScope {
  mode: ScopeMode;
  siteIds: string[];
  employeeId: string | null;
  clientId: string | null;
}

export interface AuthContext {
  userId: string;
  email: string;
  fullName: string;
  sessionId: string;
  csrfToken: string;
  roles: string[];
  permissions: Set<string>;
  scope: DataScope;
  mustChangePassword: boolean;
}

declare module 'fastify' {
  interface FastifyInstance {
    db: pg.Pool;
    config: AppConfig;
    cipher: FieldCipher;
    storage: FileStorage;
  }
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}
