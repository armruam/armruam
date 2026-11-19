# KNOWN LIMITATIONS

| ID | Area | Limitation | Impact | Workaround / next step |
|---|---|---|---|---|
| L-01 | Delivery | `git push` to `armruam/armruam` returned **403** (Claude GitHub App has no push access in this environment). All work is committed locally on branch `claude/rsc-security-system-continuation-owcohv` | Code not yet on GitHub; no PR created | Install/authorise the Claude GitHub App for the repo (https://github.com/apps/claude/installations/select_target) or reconnect GitHub at claude.ai, then push the branch |
| L-02 | Legal rates | SSO cap 17,500 from 2026, minimum wage 400, PIT method are configurable assumptions (ASSUMPTIONS A8–A10) | Payroll amounts may differ from law/company policy | HR/Accounting must verify in Settings before first real payroll |
| L-03 | Payroll | No public-holiday calendar (holiday OT 3× must be requested as OT), no leave quota/balance, no extra tax allowances, no statutory forms (สปส.1-10, ภ.ง.ด.1/1ก, 50 ทวิ) or bank-specific transfer formats (generic CSV only) | Manual work for HR/Accounting | Version 2 backlog |
| L-04 | Documents | Tax invoice / quotation printing uses the browser print of the detail page — not a certified tax-invoice PDF layout; no e-Tax Invoice | Need formal template before sending tax invoices from the system | Add PDF template (company header, branch, tax ID, signatures) |
| L-05 | Email | SMTP worker implemented and unit-tested with a stub; **not tested against a real SMTP server** | Password reset by email unavailable until `SMTP_URL` set | Admin can reset passwords from ผู้ใช้งาน page |
| L-06 | Scaling | Rate-limit counters are in-memory (per instance) | Limits are per instance if horizontally scaled | Add Redis store to `@fastify/rate-limit` before running >1 instance |
| L-07 | Storage | Files stored on local disk volume (`LocalFileStorage`) | Single-instance; volume must be backed up | Implement S3/GCS adapter for `FileStorage` interface |
| L-08 | Mobile | QR patrol scanning uses manual entry / external scanner app (no in-browser camera decoding); offline queue covers check-in/out and patrol scans only | Other forms need connectivity | Add camera QR decoder (e.g. BarcodeDetector API) |
| L-09 | AI | Adapters built from generic vendor formats; no real CCTV/LPR/panic/fire vendor integrated or tested; drone/face access are device types only | Vendor-specific mapping needed per contract | Add adapter per vendor in `server/src/adapters/ai/` |
| L-10 | Notifications | In-app notifications only (no LINE/SMS/push) | Supervisors must open the app | Add LINE Notify/Messaging API or SMS gateway job |
| L-11 | Accounts | ~~Resigned staff keep login~~ — **resolved (R-14)**: status resigned/blacklisted disables the linked user and revokes sessions. *Suspended* staff keep access (by design) | — | — |
| L-12 | Key rotation | No tool to rotate `PII_ENCRYPTION_KEY` (re-encrypt) | Key compromise requires custom job | Write re-encryption CLI in v2 |
| L-13 | PDPA | Masking, encryption, minimal visitor data and audit exist; no consent records, data-subject request workflow or automatic retention/purge | Legal process must be handled outside the system | v2: retention policies + DSR workflow |
| L-14 | Testing | Not executed: load/performance test, real devices (GPS/camera on phones), real SMTP, multi-instance, accessibility audit with screen reader | Unknown behaviour at scale | Pilot 1 site for 30 days; run k6 load test before scaling |
| L-15 | UI | Data tables page server-side at 25 rows; CSV export ≤10,000 rows; dashboard charts are simple bars (no drill-down) | Large exports need filters | — |
| L-16 | Contracts/Quotations | Converting an accepted quotation into a contract/site is manual | Re-keying | v2 automation |
| L-17 | Multi-company | Single company (multi-branch, multi-site), not multi-tenant | — | — |
