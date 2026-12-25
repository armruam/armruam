# SYSTEM ARCHITECTURE

## Overview

```
Browser / Mobile PWA (React 18 + Tailwind, Thai UI)
   │  HTTPS, same-origin, httpOnly session cookie + CSRF header
   ▼
Reverse proxy / LB (TLS)  ──►  Node.js 22 · Fastify 5 (single process, stateless except sessions in DB)
                                 ├─ helmet (CSP/HSTS), CORS allowlist, rate-limit (per session / per IP)
                                 ├─ session + RBAC + data-scope (preValidation hook)
                                 ├─ modules (REST /api/*)  ──► PostgreSQL 16 (constraints + triggers)
                                 ├─ private file storage (STORAGE_DIR volume, signed short-lived URLs)
                                 ├─ jobs: alert scan (15 min), SMTP outbox (30 s)
                                 └─ /api/integrations/ai/:vendor/* (HMAC webhooks → adapters)
AI vendors (CCTV, LPR, panic, fire, generic) ──► HMAC-signed webhooks
```

## Repository layout

| Path | Content |
|---|---|
| `server/migrations/*.sql` | Schema, constraints, triggers, reference data (roles/permissions/rates) — checksum-verified runner |
| `server/src/app.ts` | Fastify bootstrap: plugins, security headers, module registration, SPA hosting |
| `server/src/lib/` | `resource.ts` (generic CRUD + scope + audit + CSV), `workflow.ts` (status transitions + approvals + SoD), `session.ts`, `rbac.ts`, `audit.ts`, `crypto.ts` (scrypt, AES-GCM, HMAC), `files.ts`, `rates.ts` (effective-dated config), `alerts.ts`, `mailer.ts` |
| `server/src/domain/` | Pure business logic: `payroll-calc.ts`, `costing.ts`, `attendance.ts` (unit tested) |
| `server/src/modules/` | auth, admin, system, org, hr, workforce, attendance, payroll, operations, quality, sales, billing, dashboard, ai, files |
| `server/src/adapters/ai/` | Vendor adapters normalising payloads into one `NormalizedAiEvent` |
| `server/src/seed/` | Synthetic test data (guarded: local/CI, or staging with `DEPLOY_ENV=staging` + secret password; never production) |
| `server/test/` | Vitest unit + integration (real PostgreSQL, fresh DB per run) |
| `web/src/` | React SPA: `components/resource.tsx` (config-driven list/form/actions/attachments/history), `resources/index.tsx` (module configs), `pages/*` (dashboard, check-in, payroll, quotations, invoices, admin…) |
| `scripts/` | backup, restore, smoke, e2e |

## Key design decisions

1. **Defence in depth for money & integrity** — rules exist in the API *and* as PostgreSQL constraints/triggers, so a bug or a direct SQL session cannot break them:
   - `schedules_no_overlap` (GiST exclusion) — no overlapping shifts per employee
   - `payroll_items_no_double_regular` — an employee is in only one live regular payroll per period
   - `daily_advances` CHECK + trigger — an advance is attached to one run only; amount immutable after submit
   - `payroll_runs_guard`/`payroll_items_guard` — locked/approved runs immutable; only Reversal/Adjustment
   - `invoices_doc_no_uq` + `next_doc_no()` (atomic upsert counter) — unique invoice numbers under concurrency
   - `invoices_guard`, `payments_guard`, `payments_sync_invoice` — issued docs immutable, payments void-only, no over-payment
   - `corrective_actions_evidence_guard` — CA cannot close without evidence file + note
   - `attendance_period_guard` — closed attendance periods are locked
   - `audit_logs_block_mutation` — audit log append-only
2. **Generic resource engine** — every entity declares schema (zod), joins, search/sort/filter whitelists, scope columns and hooks; one implementation provides list/get/create/update/delete/export with audit, so permission and scope enforcement cannot be forgotten per endpoint.
3. **Data scope in SQL** — `scopeSql()` injects `site_id = ANY(user_sites)` / `employee_id = self` conditions into every query; out-of-scope IDs return 404.
4. **Workflow transitions** — `registerTransition()` enforces allowed `from` states, optional reason, segregation of duties, writes `approvals` + `audit_logs` in the same transaction.
5. **Effective-dated configuration** — `settings_rates(key, value, effective_from)`; calculations look up the rate valid on the business date.
6. **PII protection** — national ID & bank account encrypted with AES-256-GCM (+ HMAC blind index for uniqueness), masked in API responses, full view audited.
7. **Vendor-agnostic AI** — webhooks verified with HMAC(timestamp.body) + 5-minute replay window, normalised by adapter, idempotent on `(vendor, external_event_id)`.
8. **Offline-first check-in** — client queue in IndexedDB with `client_ref` UUID (unique index ⇒ idempotent retries), original timestamp honoured up to 72 h.

## Request lifecycle

`onRequest` (helmet, CORS, rate-limit keyed by session/IP) → `preValidation` (session lookup, idle/absolute expiry, CSRF for unsafe methods, load roles/permissions/scope, forced password change) → handler (`assertPerm` → zod parse → transaction → audit) → error handler (zod → 400 field errors in Thai, PG constraint → 409/422 Thai messages, unknown → 500 without stack).

## Scalability notes

Stateless app nodes can scale horizontally behind a load balancer **after** moving rate-limit storage to Redis and file storage to object storage (see KNOWN_LIMITATIONS.md). Indexed queries per site/date; dashboard aggregates are computed on demand (consider materialised views beyond ~500k attendance rows/month).
