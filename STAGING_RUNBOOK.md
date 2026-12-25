# STAGING RUNBOOK

> สถานะ: **ซ้อมครบทุกขั้นตอนแล้ว (rehearsal)** บนเครื่องทดสอบ — รอ Credential จากทีม IT เพื่อ deploy จริง
> หลักการ: secret อยู่ใน Secret Manager เท่านั้น → render เป็นไฟล์ `/etc/rsc/staging.env` (chmod 600) บนเครื่อง staging → ห้ามส่งทาง chat/อีเมล/ticket

## 1. สิ่งที่ทีม IT เตรียม (ตามที่ตกลง — ครบ 6 รายการ)

> IT แจ้งกลับเฉพาะ **สถานะ + ข้อมูลที่ไม่ใช่ความลับ** (คอลัมน์ "ส่งมอบ") — รหัสผ่าน / API key / key เข้ารหัส อยู่ใน **Secret Manager เท่านั้น** ห้ามส่งทาง chat / อีเมล / ticket

| # | รายการ | ข้อกำหนดขั้นต่ำ | ส่งมอบอะไร (ไม่ใช่ secret) | ตรวจด้วย |
|---|---|---|---|---|
| 1 | PostgreSQL Managed (staging) | PG 16 (≥14), TLS, private network/allowlist เฉพาะ IP เครื่อง staging, automated backup + PITR, extensions `pgcrypto` `citext` `btree_gist` อนุญาต | host, port, ชื่อ DB, ชื่อ role (**role ไม่ใช่ superuser**, เป็น owner ของ DB) — รหัสผ่านเก็บใน Secret Manager | `preflight` |
| 2 | Hosting + Domain (staging) | Linux VM 2 vCPU / 2 GB / 30 GB, Docker Engine + Compose v2, เปิด 80/443 เท่านั้น (SSH จำกัด IP), DNS A record เช่น `staging-sms.raumpol.com` → IP เครื่อง, เชื่อม DB ผ่าน private network, ออก internet ได้ไปยัง registry และ Let's Encrypt | โดเมน, IP, ผู้ดูแลเครื่อง, อีเมลรับแจ้งเตือนใบรับรอง TLS (`ACME_EMAIL` — สคริปต์บังคับ) | `dig`, `deploy-staging.sh` |
| 3 | SMTP API key | ผู้ให้บริการส่งเมลแบบ API key / app password, จำกัดผู้ส่ง `no-reply@raumpol.com`, ตั้ง SPF/DKIM | ชื่อ host:port ของ SMTP — key อยู่ใน Secret Manager | `preflight` (SMTP verify) |
| 4 | อีเมล Super Admin **2 คน** | อีเมลบริษัทรายบุคคลของผู้รับผิดชอบระบบ 2 คน (หลัก + สำรอง break-glass) — ไม่ใช่อีเมลส่วนตัวหรืออีเมลกลาง | อีเมล 2 รายการ + ชื่อผู้ถือ | คนที่ 1: create-admin ในสคริปต์; คนที่ 2: สร้างจากหน้า ผู้ใช้งาน หลัง login (§5) |
| 5 | Secret Manager | เก็บ `DATABASE_URL`, `SESSION_SECRET`, `PII_ENCRYPTION_KEY` (staging ใช้ key **คนละตัว** กับ production), `SMTP_URL`, `SEED_DEMO_PASSWORD` (**staging เท่านั้น** ≥ 16 ตัว มีตัวใหญ่/เล็ก/ตัวเลข — รหัสบัญชีข้อมูลทดสอบ) | ชื่อ secret แต่ละตัว + ผู้มีสิทธิ์อ่าน (deploy job/เครื่อง staging เท่านั้น) | — |
| 6 | Container registry + Git repo | registry ส่วนตัว (เช่น GHCR / Artifact Registry); build image จาก **commit ที่ CI ผ่าน** ติด tag เวอร์ชัน (ห้าม `:latest`); deploy key แบบอ่านอย่างเดียวให้เครื่อง staging clone repo ได้ | ชื่อ image + tag, **commit SHA** ที่ใช้ build + ลิงก์ CI run ที่เขียว | `docker pull`, `git clone`, CI |

แบบฟอร์มแจ้งสถานะจาก IT (คัดลอกส่งได้ — **ไม่มีค่าความลับ**):
```text
1 PostgreSQL     : [พร้อม/ยังไม่พร้อม] host=…  port=…  db=…  role=… (non-superuser)  TLS=yes  backup/PITR=yes
2 VM/Domain      : [พร้อม/ยังไม่พร้อม] domain=…  IP=…  admin=…  ACME_EMAIL=…  80/443 only, SSH restricted
3 SMTP           : [พร้อม/ยังไม่พร้อม] host:port=…  sender=no-reply@…  SPF/DKIM=yes   (key อยู่ใน Secret Manager)
4 Super Admin    : [พร้อม/ยังไม่พร้อม] คนที่ 1=…@raumpol.com (ชื่อ…)  คนที่ 2=…@raumpol.com (ชื่อ…)
5 Secret Manager : [พร้อม/ยังไม่พร้อม] secrets: DATABASE_URL, SESSION_SECRET, PII_ENCRYPTION_KEY, SMTP_URL, SEED_DEMO_PASSWORD  readers=…
6 Registry/Git   : [พร้อม/ยังไม่พร้อม] image=…/rsc-sms:<tag>  commit=<sha>  CI=<link ที่เขียว>  deploy key=read-only
```

สร้าง secret แบบสุ่ม (รันบนเครื่องที่เชื่อถือได้ แล้ว **วางลง Secret Manager โดยตรง**):
```bash
openssl rand -hex 32   # SESSION_SECRET
openssl rand -hex 32   # PII_ENCRYPTION_KEY  -> เก็บสำเนา offline 2 ผู้ถือด้วย
openssl rand -base64 24 | tr -d '/+=' | cut -c1-20 | sed 's/^/Rsc9/'   # SEED_DEMO_PASSWORD (staging เท่านั้น)
```

## 2. Render env file บนเครื่อง staging

ใช้ `deploy/staging/staging.env.template` เป็นแม่แบบ — ดึงค่าจาก Secret Manager ด้วยเครื่องมือของผู้ให้บริการ (เช่น `gcloud secrets versions access`, `aws secretsmanager get-secret-value`, `op inject`) แล้ว:
```bash
sudo install -d -m 700 /etc/rsc
sudo install -m 600 /dev/null /etc/rsc/staging.env   # แล้วเขียนค่าลงไฟล์นี้ด้วยเครื่องมือ secret manager
```

## 3. Build & publish image (CI หรือเครื่อง build)

```bash
VERSION=0.1.1   # ต้องเป็น tag ที่ผ่าน CI แล้ว ห้ามใช้ :latest
docker build -t <registry>/rsc-sms:$VERSION .
docker push <registry>/rsc-sms:$VERSION
```

## 4. Deploy (บนเครื่อง staging)

```bash
git clone <repo> && cd <repo> && git checkout <commit ที่ build image>
IMAGE=<registry>/rsc-sms:$VERSION DOMAIN=staging-sms.raumpol.com ACME_EMAIL=it@raumpol.com \
ENV_FILE=/etc/rsc/staging.env ADMIN_EMAIL=<super-admin-email> \
./scripts/deploy-staging.sh
```
ขั้นตอนอัตโนมัติ: pull → **preflight** (หยุดถ้ามี FAIL) → **backup ก่อน migrate** (ถ้ามีข้อมูล) → **migrate** → **สร้าง Super Admin** (ครั้งแรก; แสดงรหัสชั่วคราวครั้งเดียวบน terminal) → `docker compose up` (app + Caddy HTTPS อัตโนมัติ) → รอ `/api/ready` → **smoke test** → บันทึก `last-good-image`

สคริปต์ปฏิเสธ: image `:latest`/ไม่มี tag, env file ที่ไม่ใช่ chmod 600, ไม่มี `ACME_EMAIL`

### 4.1 โหลดข้อมูลทดสอบ (staging เท่านั้น — ครั้งเดียวบน DB ว่าง)

```bash
export SEED_DEMO_PASSWORD="$(<คำสั่งอ่าน secret ของผู้ให้บริการ> rsc-staging-seed-password)"   # ไม่พิมพ์รหัสบน command line
IMAGE=<registry>/rsc-sms:$VERSION ENV_FILE=/etc/rsc/staging.env ./scripts/seed-staging.sh
```
ข้อมูลสังเคราะห์: สาขา/ลูกค้า/หน่วยงาน/พนักงาน/เวร/ลงเวลา/เงินเบิก/Payroll/ใบแจ้งหนี้ + บัญชีทดสอบ 13 บทบาท `<role>@demo.rsc.local` (รหัส = `SEED_DEMO_PASSWORD`)

ระบบป้องกัน 3 ชั้น: ต้องมี `DEPLOY_ENV=staging` ใน env file + `SEED_DEMO_PASSWORD` แข็งแรง (รหัสสาธารณะ `Demo@12345` ใช้ไม่ได้) + DB ต้องว่าง; `DEPLOY_ENV=production` (หรือไม่ระบุ) → seed ปฏิเสธ และ preflight = **FAIL** ถ้าพบบัญชีทดสอบ (staging = WARN)
**ห้ามคัดลอก DB staging ไป production** — Pilot ใช้ข้อมูลจริงบนฐานข้อมูลแยก (§7)

## 5. หลัง deploy (ทำทันที)

1. Login ด้วย Super Admin คนที่ 1 → เปลี่ยนรหัสผ่าน (ระบบบังคับ) → สร้าง Super Admin คนที่ 2 (อีเมลจาก IT ข้อ 4) → คนที่ 2 login เปลี่ยนรหัสผ่าน
2. รัน smoke แบบ login: `BASE_URL=https://staging-sms.raumpol.com SMOKE_EMAIL=executive@demo.rsc.local SMOKE_PASSWORD="$SEED_DEMO_PASSWORD" ./scripts/smoke.sh` แล้ว E2E ทุกเมนู/ทุกบทบาท (เครื่องทดสอบที่มี Node + Playwright): `BASE_URL=https://staging-sms.raumpol.com E2E_PASSWORD="$SEED_DEMO_PASSWORD" node scripts/e2e.mjs`
3. `docker run --rm --env-file /etc/rsc/staging.env <image> node server/dist/cli/preflight.js` → ต้องไม่มี FAIL
4. ตั้ง cron backup (DATA_BACKUP_RESTORE.md) + restore drill 1 ครั้งลง DB ใหม่
5. ตั้ง uptime monitor ที่ `https://<domain>/api/ready`

## 6. Rollback

```bash
IMAGE=$(cat /var/lib/rsc-deploy/last-good-image) DOMAIN=... ACME_EMAIL=... ENV_FILE=/etc/rsc/staging.env ./scripts/deploy-staging.sh
```
ถ้า migration ทำให้ใช้ image เก่าไม่ได้: restore backup ที่สคริปต์สร้างก่อน migrate (`/var/backups/rsc/rsc-db-<ts>.dump`) ลง **DB ใหม่** ตาม DATA_BACKUP_RESTORE.md แล้วชี้ `DATABASE_URL` ไปที่ DB นั้น

## 7. เตรียม Internal Pilot 1 หน่วย 30 วัน (หลัง staging ผ่าน)

> Pilot ใช้ **ข้อมูลพนักงานจริง** → ต้องอยู่บนฐานข้อมูลที่ **ไม่มีข้อมูลทดสอบ** (`DEPLOY_ENV=production`, preflight ไม่มี FAIL) — การ deploy ไปบัญชี production ต้องได้รับอนุมัติก่อน

| ลำดับ | งาน | ผู้รับผิดชอบ | อ้างอิง |
|---|---|---|---|
| 1 | เลือกหน่วย Pilot 1 หน่วย: **สถานที่จริง + จังหวัด + รูปแบบกะจริง + นโยบายค่าจ้าง** (กรอกส่วนที่ 0) | Operations + HR | LEGAL §0 |
| 2 | ยืนยัน L1–L13 (L6, L11 แก้ตามกฎที่มีผลแล้ว; **บัญชีขอคำยืนยัน L3 จาก สปส. สำหรับรูปแบบกะจริง**) → **ลงนามครบ 4 บทบาท** → บันทึกค่าตั้งที่ยืนยันในระบบ | HR + บัญชี + กฎหมาย/DPO + ผู้บริหาร | LEGAL §2–3 |
| 3 | Master data หน่วย Pilot: สาขา → ลูกค้า → หน่วยงาน (พิกัด/Geofence ทดสอบหน้างาน) → จุด → อัตรากำลัง → สัญญา (อนุมัติ) | Operations | GO_LIVE C |
| 4 | พนักงาน Pilot ครบ (ใบอนุญาต + วันหมดอายุ) → ตั้ง `license_check_mode` = 2 | HR | L13 |
| 5 | ผู้ใช้ตามบทบาท + ผูกพนักงาน/ลูกค้า; ผู้อนุมัติ Payroll ≠ ผู้จัดทำ | Admin | ADMIN_MANUAL §2 |
| 6 | พิมพ์/ติด QR จุดตรวจ, ทดสอบลงเวลาด้วยมือถือจริงที่หน้างาน (GPS ในรัศมี) | หัวหน้าหน่วย | USER_MANUAL §1 |
| 7 | อบรมผู้ใช้ (รปภ., หัวหน้าหน่วย, HR, Payroll, บัญชี) — รวมวิธีเติม OT วันหยุด (LEGAL L6) | Operations | USER_MANUAL |
| 8 | **รัน Payroll เทียบ Excel เดิม 1 รอบ** — ตรวจยอดรายคนทุกคอลัมน์ | Payroll + บัญชี | PAYROLL_VERIFICATION.md |
| 9 | **ส่วนต่างที่อธิบายไม่ได้ = 0** → จึงขออนุมัติจ่ายจริง | Payroll → ผู้บริหาร | LEGAL §4 |
| 10 | ทบทวนผลรายสัปดาห์ตามตัวชี้วัด Pilot | ผู้บริหาร | GO_LIVE E |

## 8. ผลการซ้อม (rehearsal) — 2026-11-29

| ขั้น | ผล |
|---|---|
| preflight (NODE_ENV=production) | 0 fail (warn: DB ไม่มี TLS ในเครื่องซ้อม, Super Admin 1 คน, ไม่มี SMTP) |
| backup ก่อน migrate (pg_dump ใน container) | dump verified |
| migrate | 9/9 ครั้งแรก, รอบสอง no-op |
| create-admin | สร้างครั้งแรก, รอบสอง "already exists" (idempotent) |
| compose up (app + Caddy) | app healthy (read-only rootfs, cap_drop ALL, user rsc) |
| smoke ผ่าน HTTPS proxy | ALL PASSED รวม HSTS, CSP, nosniff; header `X-Robots-Tag: noindex` |
| guard ของสคริปต์ | ปฏิเสธ `:latest`, image ไม่มี tag, env file 644 |
| bug ที่พบและแก้ระหว่างซ้อม | Caddy ไม่ start เมื่อ `ACME_EMAIL` ว่าง → บังคับให้ต้องระบุ; volume ไฟล์สร้างก่อน compose → กำหนดเป็น external |
| ซ้อมโหลดข้อมูลทดสอบ (2026-12-24, Docker image `rsc-sms:0.1.2-rc1` build จาก commit นี้ + PostgreSQL 16, role ไม่ใช่ superuser) | `seed-staging.sh`: env file production → ปฏิเสธ, `:latest` → ปฏิเสธ, ไม่มีรหัส → ปฏิเสธ; เรียก seed ตรงด้วย env production → ปฏิเสธ; staging → preflight 0 fail แล้วโหลดสำเร็จ (59 พนักงาน, Payroll 1 รอบ, 13 บัญชี); login รหัสสาธารณะ `Demo@12345` = 401, รหัสลับ = 200; **E2E 88/88** ทุกเมนู/ทุกบทบาทด้วย `E2E_PASSWORD` |
