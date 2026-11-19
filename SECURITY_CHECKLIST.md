# SECURITY CHECKLIST

| Control | Implementation | Verified by |
|---|---|---|
| Password hashing | scrypt (N=16384, r=8, p=1, 64-byte key, per-user salt) | `domain.test.ts`, `auth.test.ts` (no plaintext in DB) |
| Password policy | ≥10 chars, letters + digits; must change on first login / after admin reset | `auth.test.ts` |
| Session | random 256-bit token, only SHA-256 hash stored; httpOnly, SameSite=Lax, `Secure` + `__Host-` prefix in production; idle 60 min, absolute 12 h; revoked on logout/password change/deactivation | `auth.test.ts` |
| CSRF | per-session token required in `x-csrf-token` for all non-GET requests | `auth.test.ts`, smoke |
| Brute force | account lock after 5 failures for 15 min (audited); login rate limit 10/min/IP; generic error (no user enumeration); constant-time dummy hash for unknown users | `auth.test.ts` |
| Rate limiting | 600 req/min per session (per IP when anonymous), applied before session DB lookup; webhook 600/min | `ratelimit.test.ts` |
| Password reset | single-use token (hash stored), 30 min expiry, same response for unknown emails, revokes sessions, email body purged after delivery | `auth.test.ts`, `jobs.test.ts` |
| RBAC | 13 roles, 76 permissions, checked on every API (`assertPerm`); UI hides menus/buttons as secondary layer | `rbac-scope.test.ts`, PERMISSION_MATRIX.md |
| Data scope (multi-project isolation) | SQL-level filter per role scope (all / assigned sites / client / self); out-of-scope IDs → 404; writes validated against scope | `rbac-scope.test.ts` |
| Segregation of duties | requester ≠ approver (advances, leave, OT, attendance corrections); payroll preparer/reviewer ≠ approver | `payroll.test.ts` |
| Leaver access | employee status resigned/blacklisted → linked login disabled + sessions revoked (audited `auto_deactivate`) | `workforce.test.ts` |
| Privilege escalation | only Super Admin grants Super Admin; last Super Admin cannot be removed; cannot disable self | `rbac-scope.test.ts` |
| PII encryption | national ID & bank account AES-256-GCM (`PII_ENCRYPTION_KEY`), HMAC blind index for uniqueness, masked in API, full view audited (`view_sensitive`); visitor ID only last 4 digits | `workforce.test.ts` |
| Audit log | append-only (DB trigger) — actor, time, old/new values, reason, IP, user-agent, session, request id; secrets redacted | `platform.test.ts` |
| Input validation | zod schemas on every endpoint (Thai messages); identifier whitelists for sort/filter; parameterised SQL only | all integration tests |
| SQL injection | no string-concatenated user input; dynamic identifiers validated by regex whitelist | `rbac-scope.test.ts` (injection-looking IDs) |
| File upload | type detected from magic bytes (JPG/PNG/WEBP/PDF/MP4/MOV), extension must match, ≤10 MB, random stored name, SHA-256 recorded | `operations.test.ts` |
| Private files | stored outside web root; download requires session + entity permission + scope + HMAC-signed URL (5 min, bound to user); `Content-Security-Policy: sandbox`, `nosniff`, `no-store` | `operations.test.ts` |
| Security headers | CSP (self only, frame-ancestors none), HSTS (prod), X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy, API `Cache-Control: no-store` | `auth.test.ts`, smoke, Docker run |
| CORS | same-origin by default; explicit allowlist via `CORS_ORIGINS`; credentials only for allowed origins | code review (`app.ts`) |
| Webhooks | HMAC-SHA256 over `timestamp.body`, ±5 min replay window, per-vendor secret encrypted at rest, shown once; idempotent event ids | `platform.test.ts` |
| CSV export | formula-injection neutralised (`'` prefix), every export audited | `domain.test.ts`, `platform.test.ts` |
| Error handling | no stack traces to clients; Thai messages; request id for support | `platform.test.ts` |
| Logging | request logs contain method/url-path/ip/id only (no bodies or query strings); cookies/CSRF/signature headers redacted | log grep (0 PII hits) |
| Secrets | none in source; `.env` git-ignored; production refuses placeholder `SESSION_SECRET`, http `APP_BASE_URL`, demo seed | config tests (manual run, TEST_REPORT) |
| Dependencies | `npm audit` = 0 vulnerabilities | TEST_REPORT |
| Container | non-root user (uid 999), healthcheck, no dev deps in runtime image | Docker run |

## Operational security tasks (owner: IT/Admin)

- [ ] Store `SESSION_SECRET`, `PII_ENCRYPTION_KEY`, DB password in a secret manager; back up `PII_ENCRYPTION_KEY` offline (loss = PII unrecoverable)
- [ ] TLS certificate on reverse proxy; set `TRUST_PROXY=true` only behind a trusted proxy
- [ ] Restrict PostgreSQL network access to the app; app DB role is owner of its schema but **not** superuser
- [ ] Rotate AI vendor webhook secrets annually or on staff change
- [ ] Review Audit Log weekly (approve/reverse/export/view_sensitive actions)
- [ ] Quarterly access review (resigned/blacklisted employees are auto-disabled; review office accounts not linked to employees)
