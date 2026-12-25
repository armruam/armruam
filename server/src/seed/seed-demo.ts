/**
 * SYNTHETIC TEST DATA ONLY — never runs automatically and never in production.
 *   local/CI:  ALLOW_DEMO_SEED=true npm run seed:demo                      (password: DEMO_PASSWORD)
 *   staging:   scripts/seed-staging.sh  (DEPLOY_ENV=staging + SEED_DEMO_PASSWORD from the secret manager)
 * Requires an EMPTY business database (fresh migration). SEED_RESET=true wipes demo data first (local only).
 */
import pg from 'pg';
import { resolveDeployEnv } from '../config.js';
import { createPool, withTx } from '../db/pool.js';
import { calculateRun } from '../modules/payroll.js';
import { calculateCosting } from '../domain/costing.js';
import { resolveCostingParams } from '../modules/sales.js';
import { FieldCipher, hashPassword, randomToken } from '../lib/crypto.js';
import { addDays, bangkokInstant, todayIn } from '../lib/util.js';

/** Public, committed password — local/CI only. Staging must use SEED_DEMO_PASSWORD. */
export const DEMO_PASSWORD = 'Demo@12345';

const env = process.env;

/**
 * Decide whether (and with which password) demo data may be loaded.
 * production → always refused; staging → explicit DEPLOY_ENV=staging and a strong secret password; local → public demo password.
 */
export function seedGuard(e: NodeJS.ProcessEnv = env): { password: string; deployEnv: 'local' | 'staging' } {
  const deployEnv = resolveDeployEnv(e);
  if (deployEnv === 'production') throw new Error('Refusing to seed test data: DEPLOY_ENV resolves to production (NODE_ENV=production without DEPLOY_ENV=staging)');
  if (!['1', 'true'].includes(String(e.ALLOW_DEMO_SEED))) throw new Error('Set ALLOW_DEMO_SEED=true to run demo seed');
  if (!e.DATABASE_URL || !e.PII_ENCRYPTION_KEY) throw new Error('DATABASE_URL and PII_ENCRYPTION_KEY are required');
  if (deployEnv === 'staging') {
    const pw = e.SEED_DEMO_PASSWORD ?? '';
    if (pw.length < 16 || pw === DEMO_PASSWORD || !/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/\d/.test(pw)) {
      throw new Error('Staging seed requires SEED_DEMO_PASSWORD from the secret manager (≥16 chars, upper+lower+digit, not the public demo password)');
    }
    return { password: pw, deployEnv };
  }
  return { password: DEMO_PASSWORD, deployEnv };
}

// Deterministic pseudo-random (reproducible demo data)
let seed = 20261119;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];

function thaiId(n: number): string {
  const base = `1${String(100000000000 + n * 7919).slice(-11)}`.slice(0, 12);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(base[i]) * (13 - i);
  return base + String((11 - (sum % 11)) % 10);
}

const FIRST = ['สมชาย', 'สมศักดิ์', 'ประสิทธิ์', 'วิชัย', 'สุรชัย', 'ธนพล', 'อนุชา', 'กิตติ', 'ชัยวัฒน์', 'บุญมี', 'สมพร', 'มานพ', 'วีระ', 'ปรีชา', 'อำนาจ', 'สุนทร', 'จักรพันธ์', 'นิพนธ์', 'ทองดี', 'สายสุนีย์', 'มาลี', 'วันเพ็ญ', 'กาญจนา', 'สุภาพร'];
const LAST = ['ใจดี', 'แสงทอง', 'รักษาดี', 'มั่นคง', 'ศรีสุข', 'บุญมา', 'พรหมมา', 'ทองคำ', 'วงศ์ไทย', 'สุขสวัสดิ์', 'เพชรรัตน์', 'อินทร์แก้ว', 'จันทร์หอม', 'ชัยมงคล'];

export async function seedDemo(pool: pg.Pool, cipher: FieldCipher, log = console.log, password = DEMO_PASSWORD) {
  const { rows: existing } = await pool.query<{ n: number }>(`SELECT count(*)::int n FROM clients`);
  if (existing[0].n > 0) {
    if (!['1', 'true'].includes(String(env.SEED_RESET))) throw new Error('Database already has clients. Seed requires an empty database (or SEED_RESET=true in non-production).');
    await resetBusinessData(pool);
  }
  const pwHash = await hashPassword(password);
  const today = todayIn();
  const monthStart = `${today.slice(0, 7)}-01`;
  const prevMonthStart = addDays(monthStart, -1).slice(0, 7) + '-01';
  const prevMonthEnd = addDays(monthStart, -1);
  const monthEnd = addDays(`${addDays(monthStart, 32).slice(0, 7)}-01`, -1);

  return withTx(pool, async (db) => {
    const q = (sql: string, p: unknown[] = []) => db.query(sql, p);
    const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];

    // ---------------- Branch / clients / sites ----------------
    const hq = await one(`INSERT INTO branches (code, name, address, phone) VALUES ('HQ','สำนักงานใหญ่ บางกรวย','96/10 หมู่ 6 ถนนบางกรวย-ไทรน้อย ต.บางกรวย อ.บางกรวย จ.นนทบุรี 11130','02-446-6400') RETURNING id`);
    const clientsData = [
      { code: 'C001', name: 'บริษัท ไทยพัฒนา อินดัสเทรียล จำกัด (ข้อมูลสาธิต)', tax: '0105500000011', industry: 'โรงงาน', term: 30 },
      { code: 'C002', name: 'นิติบุคคลอาคารชุด ริเวอร์ไซด์ เรสซิเดนซ์ (ข้อมูลสาธิต)', tax: '0994000000022', industry: 'คอนโดมิเนียม', term: 15 },
      { code: 'C003', name: 'โรงพยาบาลเวชการุณย์ (ข้อมูลสาธิต)', tax: '0105500000033', industry: 'โรงพยาบาล', term: 45 },
    ];
    const clients: string[] = [];
    for (const c of clientsData) {
      const r = await one(
        `INSERT INTO clients (code, name, tax_id, branch_label, address, phone, email, industry, credit_term_days) VALUES ($1,$2,$3,'สำนักงานใหญ่',$4,'02-000-0000',$5,$6,$7) RETURNING id`,
        [c.code, c.name, c.tax, 'นนทบุรี (ที่อยู่สาธิต)', `contact+${c.code.toLowerCase()}@example.com`, c.industry, c.term],
      );
      clients.push(r.id);
      await q(`INSERT INTO client_contacts (client_id, name, position, phone, email, is_primary) VALUES ($1,$2,'ผู้จัดการอาคาร','081-000-0000',$3,true)`, [
        r.id,
        `คุณติดต่อ ${c.code}`,
        `manager+${c.code.toLowerCase()}@example.com`,
      ]);
    }
    const sitesData = [
      { code: 'S01', client: 0, name: 'โรงงานบางบัวทอง', area: 'นนทบุรีเหนือ', lat: 13.9094, lng: 100.4244 },
      { code: 'S02', client: 0, name: 'คลังสินค้าบางใหญ่', area: 'นนทบุรีเหนือ', lat: 13.8762, lng: 100.4092 },
      { code: 'S03', client: 1, name: 'คอนโดริเวอร์ไซด์ บางกรวย', area: 'นนทบุรีใต้', lat: 13.8059, lng: 100.4836 },
      { code: 'S04', client: 2, name: 'โรงพยาบาล อาคารหลัก', area: 'กรุงเทพฯ ตะวันตก', lat: 13.7798, lng: 100.4744 },
      { code: 'S05', client: 2, name: 'โรงพยาบาล อาคารจอดรถ', area: 'กรุงเทพฯ ตะวันตก', lat: 13.7802, lng: 100.4751 },
    ];
    const shifts = Object.fromEntries((await q(`SELECT code, id FROM shifts`)).rows.map((r) => [r.code, r.id]));
    const sites: { id: string; client: string; posts: string[] }[] = [];
    for (const s of sitesData) {
      const r = await one(
        `INSERT INTO sites (code, client_id, branch_id, name, address, area, latitude, longitude, geofence_radius_m, required_headcount, start_date, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,250,$9,'2025-01-01','active') RETURNING id`,
        [s.code, clients[s.client], hq.id, s.name, `${s.name} (ที่อยู่สาธิต)`, s.area, s.lat, s.lng, 12],
      );
      const posts: string[] = [];
      for (const [i, pn] of ['ป้อมทางเข้าหลัก', 'จุดตรวจลานจอด', 'จุดลาดตระเวน'].entries()) {
        const p = await one(`INSERT INTO posts (site_id, code, name) VALUES ($1,$2,$3) RETURNING id`, [r.id, `P${i + 1}`, pn]);
        posts.push(p.id);
        if (i < 2) {
          await q(`INSERT INTO post_shift_requirements (post_id, shift_id, headcount) VALUES ($1,$2,1),($1,$3,1)`, [p.id, shifts.D12, shifts.N12]);
        }
      }
      sites.push({ id: r.id, client: clients[s.client], posts });
    }

    // ---------------- Employees (60) ----------------
    const employees: { id: string; site: number; code: string; post: string; shift: string; off: number }[] = [];
    for (let i = 0; i < 60; i++) {
      const site = i % 5;
      const nid = thaiId(i + 1);
      const acct = `12345${String(10000 + i)}`;
      const isSup = i < 5;
      const licExpiry = i % 13 === 0 ? addDays(today, 10 + i) : addDays(today, 200 + i * 5);
      const code = `G${String(i + 1).padStart(4, '0')}`;
      const r = await one(
        `INSERT INTO employees (employee_code, prefix, first_name, last_name, nickname, national_id_enc, national_id_hash, national_id_last4, birth_date, gender, phone,
                                position, employment_type, daily_wage, monthly_salary, position_allowance, travel_allowance, diligence_allowance,
                                bank_name, bank_account_enc, bank_account_last4, bank_account_name, emergency_contact_name, emergency_contact_phone, emergency_contact_relation,
                                license_no, license_expiry, criminal_check_date, criminal_check_result, health_check_date, health_check_result,
                                home_site_id, hire_date, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'ธนาคารกรุงไทย',$19,$20,$21,$22,'089-000-0000','ญาติ',
                 $23,$24,'2025-01-05','clear','2025-01-05','fit',$25,$26,'active') RETURNING id`,
        [
          code,
          i % 6 === 5 ? 'นาง' : 'นาย',
          pick(FIRST),
          pick(LAST),
          null,
          cipher.encrypt(nid),
          cipher.blindIndex(nid),
          nid.slice(-4),
          `19${70 + (i % 25)}-0${1 + (i % 9)}-15`,
          i % 6 === 5 ? 'female' : 'male',
          `08${String(10000000 + i * 1371).slice(0, 8)}`,
          isSup ? 'หัวหน้าชุด' : 'พนักงานรักษาความปลอดภัย',
          isSup ? 'monthly' : 'daily',
          isSup ? 0 : 400 + (i % 3) * 20,
          isSup ? 16500 : 0,
          isSup ? 1500 : 0,
          600,
          isSup ? 0 : 500,
          cipher.encrypt(acct),
          acct.slice(-4),
          'ชื่อบัญชีสาธิต',
          'ผู้ติดต่อฉุกเฉิน (สาธิต)',
          `ล.${String(600000 + i)}`,
          licExpiry,
          sites[site].id,
          addDays('2025-01-01', i * 7),
        ],
      );
      employees.push({ id: r.id, site, code, post: sites[site].posts[i % 2], shift: i % 2 === 0 ? shifts.D12 : shifts.N12, off: i % 7 });
      await q(`INSERT INTO employee_site_history (employee_id, site_id, start_date) VALUES ($1,$2,$3)`, [r.id, sites[site].id, addDays('2025-01-01', i * 7)]);
      await q(`INSERT INTO employee_training (employee_id, course_name, provider, training_date, hours, result, certificate_no, expiry_date) VALUES ($1,'หลักสูตรพนักงานรักษาความปลอดภัยเบื้องต้น','สมาคมฯ (สาธิต)','2025-01-03',40,'passed',$2,$3)`, [
        r.id,
        `TR-${code}`,
        addDays(today, 365 + i),
      ]);
    }
    // One extra resigned + one blacklisted for realism
    await q(`UPDATE employees SET status = 'resigned', status_reason = 'ลาออกเอง (สาธิต)', resign_date = $2 WHERE id = $1`, [employees[59].id, addDays(today, -40)]);

    // ---------------- Users for every role ----------------
    const mkUser = async (email: string, name: string, roles: string[], opts: { employee?: string; client?: string; sites?: string[] } = {}) => {
      const u = await one(
        `INSERT INTO users (email, full_name, password_hash, must_change_password, employee_id, client_id) VALUES ($1,$2,$3,false,$4,$5) RETURNING id`,
        [email, name, pwHash, opts.employee ?? null, opts.client ?? null],
      );
      await q(`INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = ANY($2)`, [u.id, roles]);
      for (const s of opts.sites ?? []) await q(`INSERT INTO user_site_access (user_id, site_id) VALUES ($1,$2)`, [u.id, s]);
      return u.id as string;
    };
    const D = '@demo.rsc.local';
    const users = {
      admin: await mkUser(`admin${D}`, 'ผู้ดูแลระบบ (Demo)', ['super_admin']),
      exec: await mkUser(`executive${D}`, 'ผู้บริหาร (Demo)', ['executive']),
      ops: await mkUser(`ops${D}`, 'ผจก.ปฏิบัติการ (Demo)', ['operations_manager']),
      area: await mkUser(`area${D}`, 'ผจก.เขตนนทบุรีเหนือ (Demo)', ['area_manager'], { sites: [sites[0].id, sites[1].id] }),
      inspector: await mkUser(`inspector${D}`, 'ผู้ตรวจคุณภาพ (Demo)', ['inspector'], { sites: [sites[0].id, sites[1].id, sites[2].id] }),
      supervisor: await mkUser(`supervisor${D}`, 'หัวหน้าหน่วย S01 (Demo)', ['site_supervisor'], { sites: [sites[0].id], employee: employees[0].id }),
      guard: await mkUser(`guard${D}`, 'รปภ. S01 (Demo)', ['security_guard'], { employee: employees[5].id }),
      hr: await mkUser(`hr${D}`, 'เจ้าหน้าที่บุคคล (Demo)', ['hr_officer']),
      payroll: await mkUser(`payroll${D}`, 'เจ้าหน้าที่เงินเดือน (Demo)', ['payroll_officer']),
      accountant: await mkUser(`accountant${D}`, 'นักบัญชี (Demo)', ['accountant']),
      sales: await mkUser(`sales${D}`, 'เจ้าหน้าที่ขาย (Demo)', ['sales_officer']),
      client: await mkUser(`client${D}`, 'ลูกค้า C001 (Demo)', ['client_viewer'], { client: clients[0] }),
      ai: await mkUser(`ai${D}`, 'เจ้าหน้าที่ศูนย์ AI (Demo)', ['ai_operator']),
    };
    await q(`UPDATE sites SET area_manager_user_id = $1 WHERE id = ANY($2)`, [users.area, [sites[0].id, sites[1].id]]);
    await q(`UPDATE sites SET supervisor_user_id = $1 WHERE id = $2`, [users.supervisor, sites[0].id]);

    // ---------------- Contracts ----------------
    for (const [i, s] of sites.entries()) {
      await q(
        `INSERT INTO contracts (contract_no, client_id, site_id, title, start_date, end_date, monthly_value, guards_count, billing_day, payment_term_days, status, locked_at, locked_by, created_by)
         VALUES ($1,$2,$3,$4,'2025-01-01','2026-12-31',$5,12,25,30,'active',now(),$6,$7)`,
        [`CT-2025-${String(i + 1).padStart(3, '0')}`, s.client, s.id, `สัญญาบริการรักษาความปลอดภัย ${sitesData[i].name}`, 245000 + i * 15000, users.exec, users.sales],
      );
    }

    // ---------------- Schedules: previous month + current month ----------------
    const ACTIVE_DAYS: string[] = [];
    for (let d = prevMonthStart; d <= monthEnd; d = addDays(d, 1)) ACTIVE_DAYS.push(d);
    for (const e of employees.slice(0, 59)) {
      const isNight = e.shift === shifts.N12;
      for (const d of ACTIVE_DAYS) {
        const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
        if (dow === e.off) continue;
        const start = bangkokInstant(d, isNight ? '19:00' : '07:00');
        const end = bangkokInstant(isNight ? addDays(d, 1) : d, isNight ? '07:00' : '19:00');
        await q(
          `INSERT INTO schedules (site_id, post_id, shift_id, employee_id, work_date, start_at, end_at, status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'planned',$8)`,
          [sites[e.site].id, e.post, e.shift, e.id, d, start, end, users.ops],
        );
      }
    }
    log('[seed] schedules created');

    // ---------------- Attendance for past shifts ----------------
    const { rows: past } = await q(`SELECT id, employee_id, site_id, work_date, start_at, end_at FROM schedules WHERE end_at < now() ORDER BY start_at`);
    const sitesById = Object.fromEntries(sitesData.map((s, i) => [sites[i].id, s]));
    for (const s of past) {
      const r = rand();
      if (r < 0.03) {
        await q(`UPDATE schedules SET status = 'no_show' WHERE id = $1`, [s.id]);
        continue;
      }
      const late = r < 0.12 ? Math.floor(rand() * 40) + 6 : Math.floor(rand() * 4);
      const ci = new Date(new Date(s.start_at).getTime() + (late - 3) * 60_000);
      const co = new Date(new Date(s.end_at).getTime() + Math.floor(rand() * 10) * 60_000);
      const st = new Date(s.start_at);
      const en = new Date(s.end_at);
      const worked = Math.floor((Math.min(co.getTime(), en.getTime()) - Math.max(ci.getTime(), st.getTime())) / 60_000);
      const site = sitesById[s.site_id];
      const lateMin = late > 5 ? Math.floor((ci.getTime() - st.getTime()) / 60_000) : 0;
      await q(
        `INSERT INTO attendance (employee_id, site_id, schedule_id, work_date, check_in_at, check_out_at, check_in_lat, check_in_lng, check_in_distance_m, within_geofence_in,
                                 check_out_lat, check_out_lng, check_out_distance_m, within_geofence_out, source, late_minutes, worked_minutes, status, device_info)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$7,$8,$9,$10,'online',$11,$12,'closed','DemoPhone/1.0')`,
        [s.employee_id, s.site_id, s.id, s.work_date, ci, co, site.lat + 0.0003, site.lng + 0.0002, 40, true, Math.max(0, lateMin), Math.max(0, worked)],
      );
      await q(`UPDATE schedules SET status = 'completed' WHERE id = $1`, [s.id]);
    }
    log(`[seed] attendance for ${past.length} past shifts`);

    // ---------------- Leave / OT / Advances ----------------
    await q(
      `INSERT INTO leave_requests (employee_id, site_id, leave_type, start_date, end_date, days, reason, status, requested_by, decided_by, decided_at)
       VALUES ($1,$2,'sick',$3,$3,1,'ป่วยไข้หวัด','approved',$4,$5,now()), ($6,$7,'personal',$8,$8,1,'ธุระส่วนตัว','pending',$4,NULL,NULL)`,
      [employees[10].id, sites[0].id, addDays(today, -20), users.supervisor, users.area, employees[15].id, sites[0].id, addDays(today, 5)],
    );
    for (let i = 0; i < 8; i++) {
      const e = employees[i * 5 + 1];
      await q(
        `INSERT INTO overtime (employee_id, site_id, work_date, hours, rate_multiplier, reason, status, requested_by, decided_by, decided_at)
         VALUES ($1,$2,$3,$4,1.5,'ทดแทนกำลังพลขาด',$5,$6,$7,$8)`,
        [e.id, sites[e.site].id, addDays(prevMonthStart, 3 + i * 3), 4, i < 6 ? 'approved' : 'pending', users.supervisor, i < 6 ? users.ops : null, i < 6 ? new Date() : null],
      );
    }
    const advStatuses = ['approved', 'approved', 'approved', 'submitted', 'draft', 'rejected', 'cancelled', 'approved'];
    for (let i = 0; i < 24; i++) {
      const e = employees[(i * 7) % 58];
      const st = advStatuses[i % advStatuses.length];
      const reqDate = i < 14 ? addDays(prevMonthStart, 2 + i) : addDays(monthStart, Math.min(i - 14, 15));
      const no = (await one(`SELECT next_doc_no('ADV','ADV',$1) AS no`, [reqDate.slice(0, 7).replace('-', '')])).no;
      await q(
        `INSERT INTO daily_advances (advance_no, employee_id, site_id, request_date, amount, reason, status, created_by, submitted_by, submitted_at,
                                     approved_by, approved_at, rejected_by, rejected_at, reject_reason, cancelled_by, cancelled_at, cancel_reason)
         VALUES ($1,$2,$3,$4,$5,'เบิกค่าใช้จ่ายรายวัน',$6,$7,
                 CASE WHEN $6 <> 'draft' THEN $7::uuid END, CASE WHEN $6 <> 'draft' THEN now() END,
                 CASE WHEN $6 = 'approved' THEN $8::uuid END, CASE WHEN $6 = 'approved' THEN now() END,
                 CASE WHEN $6 = 'rejected' THEN $8::uuid END, CASE WHEN $6 = 'rejected' THEN now() END, CASE WHEN $6 = 'rejected' THEN 'เกินวงเงิน' END,
                 CASE WHEN $6 = 'cancelled' THEN $7::uuid END, CASE WHEN $6 = 'cancelled' THEN now() END, CASE WHEN $6 = 'cancelled' THEN 'ขอยกเลิก' END)`,
        [no, e.id, sites[e.site].id, reqDate, 300 + (i % 5) * 200, st, users.supervisor, users.area],
      );
    }

    // ---------------- Payroll: previous month locked, current month draft ----------------
    const prNo = (await one(`SELECT next_doc_no('PR','PR',$1) AS no`, [prevMonthStart.slice(0, 7).replace('-', '')])).no;
    const run = await one(
      `INSERT INTO payroll_runs (run_no, run_type, period_start, period_end, pay_date, status, notes, created_by) VALUES ($1,'regular',$2,$3,$4,'draft','รอบเงินเดือนสาธิต',$5) RETURNING *`,
      [prNo, prevMonthStart, prevMonthEnd, addDays(prevMonthEnd, 1), users.payroll],
    );
    await q(`INSERT INTO attendance_periods (period_start, period_end, status, closed_by, closed_at) VALUES ($1,$2,'closed',$3,now())`, [prevMonthStart, prevMonthEnd, users.payroll]);
    const calc = await calculateRun(db, run, users.payroll);
    await q(`UPDATE payroll_runs SET status='reviewed', reviewed_by=$2, reviewed_at=now() WHERE id=$1`, [run.id, users.payroll]);
    await q(`UPDATE payroll_runs SET status='approved', approved_by=$2, approved_at=now() WHERE id=$1`, [run.id, users.exec]);
    await q(`UPDATE payroll_runs SET status='paid', paid_by=$2, paid_at=now() WHERE id=$1`, [run.id, users.accountant]);
    await q(`UPDATE daily_advances SET status='deducted', deducted_by=$2, deducted_at=now() WHERE payroll_run_id=$1 AND status='attached'`, [run.id, users.accountant]);
    await q(`UPDATE payroll_runs SET status='locked', locked_by=$2, locked_at=now() WHERE id=$1`, [run.id, users.exec]);
    await q(`INSERT INTO approvals (entity_type, entity_id, action, from_status, to_status, decided_by, comment) VALUES ('payroll-runs',$1,'approve','reviewed','approved',$2,'อนุมัติ (สาธิต)')`, [run.id, users.exec]);
    const cur = (await one(`SELECT next_doc_no('PR','PR',$1) AS no`, [monthStart.slice(0, 7).replace('-', '')])).no;
    await q(`INSERT INTO payroll_runs (run_no, run_type, period_start, period_end, pay_date, status, created_by) VALUES ($1,'regular',$2,$3,$4,'draft',$5)`, [cur, monthStart, monthEnd, addDays(monthEnd, 1), users.payroll]);
    log(`[seed] payroll ${prNo}: ${calc.employees} employees`);

    // ---------------- Patrol ----------------
    for (const [si, s] of sites.entries()) {
      const route = await one(`INSERT INTO patrol_routes (site_id, name, frequency_minutes) VALUES ($1,'เส้นทางตรวจรอบอาคาร',120) RETURNING id`, [s.id]);
      const pts: string[] = [];
      for (let p = 1; p <= 4; p++) {
        const pt = await one(`INSERT INTO patrol_points (route_id, site_id, code, name, qr_code, sequence) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [
          route.id,
          s.id,
          `CP${p}`,
          `จุดตรวจที่ ${p}`,
          `RSC-PP-DEMO-${si + 1}${p}-${randomToken(4)}`,
          p,
        ]);
        pts.push(pt.id);
      }
      for (let h = 0; h < 24; h += 2) {
        for (const [pi, pt] of pts.entries()) {
          if (rand() < 0.1) continue;
          await q(
            `INSERT INTO patrol_logs (route_id, point_id, site_id, employee_id, scanned_at, method, result, note) VALUES ($1,$2,$3,$4,$5,'qr',$6,$7)`,
            [route.id, pt, s.id, employees[si].id, new Date(Date.now() - (h * 60 + pi * 5) * 60_000), rand() < 0.05 ? 'issue' : 'normal', null],
          );
        }
      }
    }
    await q(`UPDATE patrol_logs SET note = 'พบประตูไม่ได้ล็อก' WHERE result = 'issue'`);

    // ---------------- Daily reports / handovers / site logs ----------------
    for (const [si, s] of sites.entries()) {
      for (let d = 1; d <= 5; d++) {
        const date = addDays(today, -d);
        const no = (await one(`SELECT next_doc_no('DR','DR',$1) AS no`, [date.slice(0, 7).replace('-', '')])).no;
        await q(
          `INSERT INTO daily_reports (report_no, site_id, report_date, shift_id, manpower_planned, manpower_actual, summary, status, submitted_by, submitted_at, created_by)
           VALUES ($1,$2,$3,$4,2,2,'สถานการณ์ปกติ ตรวจตราครบทุกจุด','submitted',$5,now(),$5)`,
          [no, s.id, date, shifts.D12, users.supervisor],
        );
      }
      await q(`INSERT INTO handovers (site_id, from_shift_id, to_shift_id, from_employee_id, to_employee_id, summary, status, created_by) VALUES ($1,$2,$3,$4,$5,'ส่งมอบกุญแจ 12 ดอก วิทยุ 2 เครื่อง','pending',$6)`, [
        s.id,
        shifts.D12,
        shifts.N12,
        employees[si].id,
        employees[si + 5].id,
        users.supervisor,
      ]);
      for (const t of ['visitor', 'vehicle', 'parcel', 'contractor']) {
        await q(`INSERT INTO site_logs (site_id, log_type, subject_name, company, purpose, vehicle_plate, time_in, recorded_by) VALUES ($1,$2,$3,'บริษัทสาธิต','ติดต่องาน',$4,now() - interval '2 hours',$5)`, [
          s.id,
          t,
          `ผู้มาติดต่อ ${t}`,
          t === 'vehicle' ? 'กข 1234' : null,
          users.supervisor,
        ]);
      }
    }

    // ---------------- Incidents ----------------
    const incSpecs: [string, string, string, string][] = [
      ['theft', 'medium', 'closed', 'พบการขโมยสายไฟบริเวณลานจอด'],
      ['intrusion', 'high', 'investigating', 'บุคคลภายนอกปีนรั้วด้านหลัง'],
      ['fire', 'critical', 'controlled', 'ควันจากห้องไฟฟ้า'],
      ['accident', 'low', 'closed', 'รถชนไม้กั้นทางเข้า'],
      ['medical', 'high', 'closed', 'ผู้มาติดต่อหมดสติ'],
      ['suspicious', 'low', 'reported', 'รถจอดทิ้งไว้นานผิดปกติ'],
      ['vandalism', 'medium', 'acknowledged', 'พ่นสีกำแพง'],
      ['dispute', 'medium', 'responding', 'ทะเลาะวิวาทบริเวณป้อม'],
      ['alarm', 'low', 'closed', 'สัญญาณเตือนภัยดังผิดพลาด'],
      ['equipment', 'low', 'reported', 'ไม้กั้นอัตโนมัติขัดข้อง'],
      ['theft', 'high', 'closed', 'สินค้าในคลังสูญหาย'],
      ['intrusion', 'critical', 'investigating', 'ตรวจพบผู้บุกรุกเวลากลางคืน'],
    ];
    for (const [i, [cat, sev, st, title]] of incSpecs.entries()) {
      const s = sites[i % 5];
      const occurred = new Date(Date.now() - (i * 3 + 1) * 86400_000);
      const no = (await one(`SELECT next_doc_no('INC','INC',to_char($1::timestamptz,'YYYYMM')) AS no`, [occurred])).no;
      const closed = st === 'closed';
      const inc = await one(
        `INSERT INTO incidents (incident_no, site_id, title, category, severity, status, occurred_at, location_text, description, response_taken, root_cause, corrective_action,
                                reported_by, acknowledged_by, acknowledged_at, closed_by, closed_at, close_note)
         VALUES ($1,$2,$3,$4,$5,'reported',$6,'บริเวณหน่วยงาน',$7,$8,$9,$10,$11,NULL,NULL,NULL,NULL,NULL) RETURNING id`,
        [no, s.id, title, cat, sev, occurred, `${title} (ข้อมูลสาธิต)`, 'แจ้งหัวหน้าหน่วยและตรวจสอบพื้นที่', closed ? 'ไฟส่องสว่างไม่เพียงพอ' : null, closed ? 'เพิ่มไฟส่องสว่างและรอบตรวจ' : null, users.supervisor],
      );
      const flow = ['reported', 'acknowledged', 'responding', 'controlled', 'investigating', 'closed'];
      const target = flow.indexOf(st);
      for (let k = 1; k <= target; k++) {
        await q(`INSERT INTO incident_actions (incident_id, action_type, from_status, to_status, note, created_by, created_at) VALUES ($1,'status_change',$2,$3,'ดำเนินการ (สาธิต)',$4,$5)`, [
          inc.id,
          flow[k - 1],
          flow[k],
          users.area,
          new Date(occurred.getTime() + k * 15 * 60_000),
        ]);
      }
      await q(
        `UPDATE incidents SET status = $2, acknowledged_by = CASE WHEN $3 > 0 THEN $4::uuid END, acknowledged_at = CASE WHEN $3 > 0 THEN occurred_at + interval '15 minutes' END,
                closed_by = CASE WHEN $2 = 'closed' THEN $4::uuid END, closed_at = CASE WHEN $2 = 'closed' THEN occurred_at + interval '1 day' END,
                close_note = CASE WHEN $2 = 'closed' THEN 'ปิดเหตุการณ์ (สาธิต)' END WHERE id = $1`,
        [inc.id, st, target, users.area],
      );
    }

    // ---------------- Inspections & CA ----------------
    for (const [i, s] of sites.entries()) {
      const checklist = [
        { item: 'แต่งกายถูกระเบียบ', passed: true },
        { item: 'สมุดบันทึกเหตุการณ์ครบถ้วน', passed: i % 2 === 0 },
        { item: 'ตรวจจุดครบตามรอบ', passed: true },
        { item: 'อุปกรณ์สื่อสารพร้อมใช้', passed: i !== 3 },
      ];
      const score = (checklist.filter((c) => c.passed).length / checklist.length) * 100;
      const no = (await one(`SELECT next_doc_no('QC','QC',to_char(now(),'YYYYMM')) AS no`)).no;
      const insp = await one(
        `INSERT INTO inspections (inspection_no, site_id, inspection_type, inspected_at, inspector_user_id, score, checklist, findings, status, created_by)
         VALUES ($1,$2,$3,now() - interval '3 days',$4,$5,$6,$7,'submitted',$4) RETURNING id`,
        [no, s.id, i % 2 ? 'surprise' : 'site_audit', users.inspector, score, JSON.stringify(checklist), score < 100 ? 'พบข้อบกพร่องบางรายการ' : 'ผ่านทุกรายการ'],
      );
      if (score < 100) {
        const ca = (await one(`SELECT next_doc_no('CA','CA',to_char(now(),'YYYYMM')) AS no`)).no;
        await q(
          `INSERT INTO corrective_actions (ca_no, site_id, inspection_id, title, description, owner_user_id, due_date, status, created_by) VALUES ($1,$2,$3,$4,'แก้ไขตามผลตรวจ',$5,$6,$7,$8)`,
          [ca, s.id, insp.id, 'ปรับปรุงตามผลการตรวจ', users.supervisor, addDays(today, i === 1 ? -2 : 7), i === 1 ? 'open' : 'in_progress', users.inspector],
        );
      }
    }

    // ---------------- Equipment ----------------
    const cats: [string, string, number][] = [
      ['radio', 'วิทยุสื่อสาร Motorola', 4500],
      ['flashlight', 'ไฟฉาย LED', 450],
      ['baton_light', 'กระบองไฟ', 350],
      ['reflective_vest', 'เสื้อสะท้อนแสง', 250],
      ['guard_scan', 'เครื่อง Guard Scan', 6500],
      ['phone', 'โทรศัพท์ประจำป้อม', 3900],
      ['first_aid', 'ชุดปฐมพยาบาล', 800],
      ['uniform', 'เครื่องแบบ รปภ.', 900],
    ];
    let eqn = 1;
    for (const [cat, name, cost] of cats) {
      for (let k = 0; k < 5; k++) {
        const eq = await one(
          `INSERT INTO equipment (asset_code, category, name, serial_no, status, purchase_date, cost, created_by) VALUES ($1,$2,$3,$4,'in_stock',$5,$6,$7) RETURNING id`,
          [`EQ-${String(eqn).padStart(4, '0')}`, cat, name, `SN${100000 + eqn}`, k < 2 ? addDays(today, -5 - k) : '2025-02-01', cost, users.ops],
        );
        eqn++;
        if (k < 3) {
          const emp = employees[(eqn * 3) % 58];
          await q(`INSERT INTO equipment_assignments (equipment_id, employee_id, site_id, assigned_by) VALUES ($1,$2,$3,$4)`, [eq.id, emp.id, sites[emp.site].id, users.ops]);
          await q(`UPDATE equipment SET status='assigned', site_id=$2 WHERE id=$1`, [eq.id, sites[emp.site].id]);
        } else if (k === 3 && cat === 'radio') {
          await q(`UPDATE equipment SET status='repair' WHERE id=$1`, [eq.id]);
        }
      }
    }

    // ---------------- CRM & Quotations ----------------
    const opps: [string, string, number, number][] = [
      ['หมู่บ้านจัดสรร ลลิล (สาธิต)', 'lead', 180000, 10],
      ['ห้างสรรพสินค้า บางใหญ่ (สาธิต)', 'qualified', 650000, 20],
      ['โรงเรียนนานาชาติ (สาธิต)', 'survey', 220000, 30],
      ['นิคมอุตสาหกรรม (สาธิต)', 'costing', 900000, 40],
      ['อาคารสำนักงาน ราชพฤกษ์ (สาธิต)', 'proposal', 320000, 50],
      ['คลังสินค้าออนไลน์ (สาธิต)', 'negotiation', 410000, 70],
      ['คอนโด ริมน้ำ (สาธิต)', 'won', 260000, 100],
      ['โรงแรม (สาธิต)', 'lost', 300000, 0],
    ];
    const params = await resolveCostingParams(db, today, 0.2, {});
    for (const [i, [name, stage, val, prob]] of opps.entries()) {
      const no = (await one(`SELECT next_doc_no('OPP','OPP',to_char(now(),'YYYYMM')) AS no`)).no;
      const o = await one(
        `INSERT INTO sales_opportunities (opp_no, prospect_name, contact_name, contact_phone, requirement, num_posts, num_shifts, competitors, expected_monthly_value, probability, stage,
                                          next_action, next_action_date, owner_user_id, win_loss_reason, closed_at, created_by)
         VALUES ($1,$2,'ผู้ติดต่อสาธิต','02-111-1111','ต้องการ รปภ. 24 ชม.',$3,2,'คู่แข่ง A',$4,$5,$6,'นัดประชุม',$7,$8,$9,$10,$8) RETURNING id`,
        [no, name, 2 + (i % 3), val, prob, stage, addDays(today, i - 3), users.sales, stage === 'won' ? 'ราคาเหมาะสมและบริการดี' : stage === 'lost' ? 'ราคาสูงกว่าคู่แข่ง' : null, ['won', 'lost'].includes(stage) ? new Date() : null],
      );
      await q(`INSERT INTO opportunity_stage_history (opportunity_id, from_stage, to_stage, changed_by) VALUES ($1,NULL,$2,$3)`, [o.id, stage, users.sales]);
      if (['costing', 'proposal', 'negotiation', 'won'].includes(stage)) {
        const posts = [
          { name: 'ป้อมหน้า', day_guards: 1, night_guards: 1, hours_per_shift: 12, days_per_month: 30, daily_wage: 400 },
          { name: 'ลาดตระเวน', day_guards: 1, night_guards: 1, hours_per_shift: 12, days_per_month: 30, daily_wage: 400 },
        ];
        const result = calculateCosting(posts, params);
        const qno = (await one(`SELECT next_doc_no('QT','QT',to_char(now(),'YYYYMM')) AS no`)).no;
        const qt = await one(
          `INSERT INTO quotations (quotation_no, opportunity_id, customer_name, title, issue_date, valid_until, status, costing_inputs, costing_result, total_cost, target_margin,
                                   subtotal, vat_rate, vat_amount, grand_total, profit, created_by)
           VALUES ($1,$2,$3,'ใบเสนอราคาบริการรักษาความปลอดภัย',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
          [
            qno,
            o.id,
            name,
            today,
            addDays(today, 30),
            stage === 'won' ? 'accepted' : stage === 'costing' ? 'draft' : 'sent',
            JSON.stringify({ posts, target_margin: 0.2, overrides: {} }),
            JSON.stringify(result),
            result.totals.total_cost,
            params.target_margin,
            result.totals.price_before_vat,
            params.vat_rate,
            result.totals.vat_amount,
            result.totals.net_price,
            result.totals.profit,
            users.sales,
          ],
        );
        let ln = 1;
        for (const l of result.lines) {
          await q(
            `INSERT INTO quotation_items (quotation_id, line_no, description, quantity, unit, unit_cost, unit_price, amount, cost_breakdown) VALUES ($1,$2,$3,$4,'อัตรา/เดือน',$5,$6,$7,$8)`,
            [qt.id, ln++, `บริการรักษาความปลอดภัย - ${l.name}`, l.positions, l.direct_cost / l.positions, result.totals.price_before_vat / 2 / l.positions, result.totals.price_before_vat / 2, JSON.stringify(l)],
          );
        }
      }
    }

    // ---------------- Invoices & payments (last 3 months) ----------------
    const { rows: contracts } = await q(`SELECT * FROM contracts ORDER BY contract_no`);
    for (let m = 3; m >= 1; m--) {
      const ps = addDays(monthStart, -1);
      let pStart = ps.slice(0, 7) + '-01';
      for (let k = 1; k < m; k++) pStart = addDays(pStart, -1).slice(0, 7) + '-01';
      const pEnd = addDays(addDays(pStart, 32).slice(0, 7) + '-01', -1);
      for (const [ci, c] of contracts.entries()) {
        const sub = Number(c.monthly_value);
        const vat = Math.round(sub * 0.07 * 100) / 100;
        const issue = addDays(pEnd, 1);
        const no = (await one(`SELECT next_doc_no('DOC_TIV','TIV',$1) AS no`, [issue.slice(0, 4)])).no;
        const inv = await one(
          `INSERT INTO invoices (doc_type, client_id, site_id, contract_id, issue_date, due_date, period_start, period_end, subtotal, vat_rate, vat_amount, total, wht_rate,
                                 status, created_by)
           VALUES ('tax_invoice',$1,$2,$3,$4,$5,$6,$7,$8,0.07,$9,$10,0.03,'draft',$11) RETURNING id, total`,
          [c.client_id, c.site_id, c.id, issue, addDays(issue, 30), pStart, pEnd, sub, vat, sub + vat, users.accountant],
        );
        await q(`INSERT INTO invoice_items (invoice_id, line_no, description, quantity, unit, unit_price, amount) VALUES ($1,1,$2,1,'เดือน',$3,$3)`, [
          inv.id,
          `ค่าบริการรักษาความปลอดภัย งวด ${pStart} - ${pEnd}`,
          sub,
        ]);
        await q(`UPDATE invoices SET status = 'issued', doc_no = $2, issued_by = $3, issued_at = now() WHERE id = $1`, [inv.id, no, users.accountant]);
        // Older months mostly paid; one overdue + one partially paid + one disputed for AR demo
        const payFull = m === 3 ? ci !== 2 : m === 2 ? ci < 2 : false;
        if (payFull) {
          const wht = Math.round(sub * 0.03 * 100) / 100;
          const pno = (await one(`SELECT next_doc_no('PAY','PAY',$1) AS no`, [issue.slice(0, 4)])).no;
          await q(`INSERT INTO payments (payment_no, invoice_id, client_id, payment_date, amount, wht_amount, method, reference, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,'transfer','โอนเงิน (สาธิต)',$7)`, [
            pno,
            inv.id,
            c.client_id,
            addDays(issue, 25),
            Number(inv.total) - wht,
            wht,
            users.accountant,
          ]);
        } else if (m === 2 && ci === 3) {
          const pno = (await one(`SELECT next_doc_no('PAY','PAY',$1) AS no`, [issue.slice(0, 4)])).no;
          await q(`INSERT INTO payments (payment_no, invoice_id, client_id, payment_date, amount, method, recorded_by) VALUES ($1,$2,$3,$4,100000,'transfer',$5)`, [pno, inv.id, c.client_id, addDays(issue, 28), users.accountant]);
        } else if (m === 2 && ci === 4) {
          await q(`UPDATE invoices SET is_disputed = true, dispute_note = 'ลูกค้าโต้แย้งจำนวนชั่วโมง (สาธิต)' WHERE id = $1`, [inv.id]);
        }
      }
    }
    // A draft invoice for the current month
    await q(
      `INSERT INTO invoices (doc_type, client_id, site_id, contract_id, issue_date, due_date, period_start, period_end, subtotal, vat_rate, vat_amount, total, status, created_by)
       VALUES ('tax_invoice',$1,$2,$3,$4,$5,$6,$7,$8,0.07,$9,$10,'draft',$11)`,
      [contracts[0].client_id, contracts[0].site_id, contracts[0].id, today, addDays(today, 30), monthStart, monthEnd, 245000, 17150, 262150, users.accountant],
    );

    // ---------------- KPI targets ----------------
    for (const [metric, v] of [
      ['revenue', 1400000],
      ['gross_profit', 350000],
      ['net_margin', 20],
      ['headcount', 60],
      ['incidents', 5],
      ['sla', 98],
      ['turnover', 3],
      ['overdue_ar', 300000],
    ] as [string, number][]) {
      await q(`INSERT INTO kpi_targets (period_month, metric, target_value, created_by) VALUES ($1,$2,$3,$4),($5,$2,$3,$4)`, [monthStart, metric, v, users.exec, prevMonthStart]);
    }

    // ---------------- AI vendors / devices / events ----------------
    const vendorSecret = 'demo-webhook-secret-not-for-production';
    const v1 = await one(`INSERT INTO ai_vendors (code, name, adapter, webhook_secret_enc) VALUES ('demo-cctv','Demo AI CCTV Vendor','cctv_ai',$1) RETURNING id`, [cipher.encrypt(vendorSecret)]);
    const v2 = await one(`INSERT INTO ai_vendors (code, name, adapter, webhook_secret_enc) VALUES ('demo-generic','Demo Generic Integration','generic',$1) RETURNING id`, [cipher.encrypt(vendorSecret)]);
    const devs: { id: string; site: string; type: string; vendor: string }[] = [];
    const devTypes: [string, string, string][] = [
      ['ai_cctv', 'CAM', v1.id],
      ['lpr', 'LPR', v2.id],
      ['panic_button', 'PANIC', v2.id],
      ['fire_detection', 'FIRE', v2.id],
    ];
    for (const [si, s] of sites.entries()) {
      for (const [ti, [type, prefix, vendor]] of devTypes.entries()) {
        if (si > 2 && ti > 1) continue;
        const d = await one(
          `INSERT INTO ai_devices (vendor_id, site_id, device_code, device_type, name, location_text, status, last_heartbeat_at) VALUES ($1,$2,$3,$4,$5,'อาคาร A',$6,$7) RETURNING id`,
          [vendor, s.id, `${prefix}-S0${si + 1}-01`, type, `${prefix} ${sitesData[si].name}`, si === 4 && ti === 1 ? 'offline' : 'online', new Date()],
        );
        devs.push({ id: d.id, site: s.id, type, vendor });
      }
    }
    const evTypes: [string, string][] = [
      ['cctv.intrusion', 'high'],
      ['cctv.loitering', 'medium'],
      ['lpr.blacklist', 'high'],
      ['fire.smoke', 'critical'],
      ['panic.pressed', 'critical'],
      ['cctv.line_crossing', 'low'],
    ];
    const evStatus = ['new', 'acknowledged', 'resolved', 'false_alarm', 'escalated', 'resolved'];
    for (let i = 0; i < 24; i++) {
      const d = devs[i % devs.length];
      const [type, sev] = evTypes[i % evTypes.length];
      const st = evStatus[i % evStatus.length];
      await q(
        `INSERT INTO ai_events (vendor_id, device_id, site_id, external_event_id, event_type, severity, occurred_at, description, payload, status,
                                acknowledged_by, acknowledged_at, resolved_by, resolved_at, resolution_note, escalation_level)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'เหตุการณ์จำลอง','{}',$8,
                 CASE WHEN $8 <> 'new' THEN $9::uuid END, CASE WHEN $8 <> 'new' THEN now() END,
                 CASE WHEN $8 IN ('resolved','false_alarm') THEN $9::uuid END, CASE WHEN $8 IN ('resolved','false_alarm') THEN now() END,
                 CASE WHEN $8 IN ('resolved','false_alarm') THEN 'ตรวจสอบแล้ว (สาธิต)' END, CASE WHEN $8 = 'escalated' THEN 1 ELSE 0 END)`,
        [d.vendor, d.id, d.site, `DEMO-${1000 + i}`, type, sev, new Date(Date.now() - i * 3 * 3600_000), st, users.ai],
      );
    }

    await q(`INSERT INTO audit_logs (actor_email, action, entity_type, new_values) VALUES ('seed:demo','seed','system',$1)`, [JSON.stringify({ at: new Date().toISOString() })]);
    log('[seed] demo data complete');
    return { users, sites: sites.map((s) => s.id), clients, payrollRun: run.id };
  });
}

export async function resetBusinessData(pool: pg.Pool) {
  // Wipes users too — never on a deployed instance (staging re-seed = fresh database instead)
  if (env.NODE_ENV === 'production' || resolveDeployEnv(env) !== 'local') throw new Error('reset refused outside local development');
  // audit_logs are append-only by trigger; for demo reset we drop & recreate the trigger temporarily.
  await pool.query(`
    ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update;
    TRUNCATE ai_events, ai_devices, ai_vendors, debt_followups, payments, invoice_items, invoices, quotation_items, quotations, site_surveys,
             opportunity_stage_history, sales_opportunities, equipment_assignments, equipment, corrective_actions, inspections, site_logs, handovers,
             incident_actions, incidents, daily_reports, patrol_logs, patrol_points, patrol_routes, daily_advances, payroll_adjustments, payroll_items,
             payroll_runs, attendance_corrections, attendance, attendance_periods, overtime, leave_requests, shift_swap_requests, schedules,
             employee_site_history, employee_training, employee_documents, post_shift_requirements, posts, contracts, user_site_access,
             sessions, password_reset_tokens, email_outbox, user_roles, attachments, approvals, notifications, kpi_targets, document_sequences, audit_logs CASCADE;
    DELETE FROM users; DELETE FROM employees; DELETE FROM sites; DELETE FROM client_contacts; DELETE FROM clients; DELETE FROM branches;
    ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_no_update;
  `);
}

// CLI entry (tsx locally, node server/dist/seed/seed-demo.js inside the image)
if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { password, deployEnv } = seedGuard();
    const pool = createPool(env.DATABASE_URL!, { ssl: ['1', 'true'].includes(String(env.DATABASE_SSL)) });
    const cipher = new FieldCipher(env.PII_ENCRYPTION_KEY!);
    try {
      await seedDemo(pool, cipher, console.log, password);
      console.log(`\nDemo accounts (${deployEnv === 'staging' ? 'password: SEED_DEMO_PASSWORD from the secret manager' : `password: ${DEMO_PASSWORD}`}):`);
      for (const r of ['admin', 'executive', 'ops', 'area', 'inspector', 'supervisor', 'guard', 'hr', 'payroll', 'accountant', 'sales', 'client', 'ai']) {
        console.log(`  ${r}@demo.rsc.local`);
      }
    } finally {
      await pool.end();
    }
  } catch (err) {
    console.error(`[seed] FAILED: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}
