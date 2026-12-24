/**
 * Browser E2E smoke test (Playwright, real Chromium) against a running server with demo data.
 *   BASE_URL=http://localhost:3000 node scripts/e2e.mjs
 * Checks: every menu route renders (no blank/404/JS error), role-based menus, guard mobile flow,
 * forbidden state, create/validate form, screenshots (desktop + mobile) into test-results/.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const OUT = process.env.E2E_OUT ?? 'test-results/e2e';
// Staging: E2E_PASSWORD = SEED_DEMO_PASSWORD (from the secret manager); local/CI default = public demo password
const PW = process.env.E2E_PASSWORD ?? 'Demo@12345';
await mkdir(OUT, { recursive: true });

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

async function loginPage(browser, email, ctxOpts = {}) {
  const ctx = await browser.newContext({ ...ctxOpts, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)|net::ERR|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  await page.goto(`${BASE}/login`);
  await page.fill('input[name=email]', email);
  await page.fill('input[name=password]', PW);
  await page.click('[data-testid=login-btn]');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  return { ctx, page, errors };
}

const browser = await chromium.launch();
try {
  // ---------------------------------------------------------------- 1) login failure message
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${BASE}/login`);
    await page.fill('input[name=email]', 'admin@demo.rsc.local');
    await page.fill('input[name=password]', 'wrong-password');
    await page.click('[data-testid=login-btn]');
    const msg = await page.locator('[data-testid=login-error]').textContent({ timeout: 10000 });
    record('login: wrong password shows Thai error', /ไม่ถูกต้อง/.test(msg ?? ''), msg ?? '');
    await page.goto(`${BASE}/employees`);
    await page.waitForURL(/\/login/);
    record('unauthenticated route redirects to login', page.url().includes('/login'));
    await ctx.close();
  }

  // ---------------------------------------------------------------- 2) admin: crawl every menu route
  const { ctx, page, errors } = await loginPage(browser, 'admin@demo.rsc.local', { viewport: { width: 1440, height: 900 } });
  await page.waitForSelector('[data-testid=kpi-revenue]', { timeout: 15000 });
  await page.screenshot({ path: `${OUT}/dashboard-desktop.png`, fullPage: true });
  const revenue = await page.locator('[data-testid=kpi-revenue]').innerText();
  record('dashboard renders KPI from DB', /\d/.test(revenue), revenue.replace(/\s+/g, ' '));
  const links = await page.$$eval('nav[aria-label="เมนูหลัก"] a', (as) => [...new Set(as.map((a) => a.getAttribute('href')))]);
  record('admin sees full menu', links.length >= 45, `${links.length} links`);
  for (const href of links) {
    const before = errors.length;
    await page.goto(`${BASE}${href}`);
    // wait for one of the terminal states
    await page
      .waitForFunction(() => !document.querySelector('[data-testid=loading]') && document.querySelector('main h1, main [data-testid]'), null, { timeout: 15000 })
      .catch(() => undefined);
    const state = await page.evaluate(() => ({
      h1: document.querySelector('main h1')?.textContent ?? '',
      notFound: !!document.querySelector('[data-testid=not-found]'),
      error: document.querySelector('[data-testid=error]')?.textContent ?? '',
      forbidden: !!document.querySelector('[data-testid=forbidden]'),
      blank: (document.querySelector('main')?.innerText ?? '').trim().length < 10,
      brokenSelect: [...document.querySelectorAll('select option')].some((o) => o.textContent?.includes('โหลดตัวเลือกไม่สำเร็จ')),
    }));
    const ok = !state.notFound && !state.error && !state.forbidden && !state.blank && !state.brokenSelect && errors.length === before;
    record(`route ${href}`, ok, ok ? state.h1 : JSON.stringify({ ...state, js: errors.slice(before) }));
  }

  // ---------------------------------------------------------------- 3) generic CRUD: create client with validation
  await page.goto(`${BASE}/clients`);
  await page.click('[data-testid=create-btn]');
  await page.click('[data-testid=save-btn]');
  const reqMsg = await page.locator('[data-testid=form-error]').textContent();
  record('form validation (required fields, Thai message)', /กรุณากรอก/.test(reqMsg ?? ''), reqMsg ?? '');
  await page.fill('#f-code', `E2E${Date.now() % 100000}`);
  await page.fill('#f-name', 'ลูกค้าทดสอบ E2E');
  await page.fill('#f-tax_id', '123');
  await page.click('[data-testid=save-btn]');
  const serverErr = await page.locator('[data-testid=form-error]').textContent();
  record('server-side validation surfaces field error', /ไม่ถูกต้อง|ข้อมูล/.test(serverErr ?? ''), serverErr ?? '');
  await page.fill('#f-tax_id', '');
  await page.click('[data-testid=save-btn]');
  await page.waitForSelector('text=เพิ่มข้อมูลแล้ว', { timeout: 10000 });
  record('create client via UI saves to DB', true);
  await page.fill('[data-testid=search-input]', 'ลูกค้าทดสอบ E2E');
  await page.waitForSelector('[data-testid=data-table] >> text=ลูกค้าทดสอบ E2E', { timeout: 10000 });
  record('search finds created record', true);

  // ---------------------------------------------------------------- 3b) inspection with checklist -> score computed server-side
  await page.goto(`${BASE}/inspections`);
  await page.click('[data-testid=create-btn]');
  await page.waitForSelector('[data-testid=checklist-checklist]');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=f-site_id] option').length > 1, null, { timeout: 10000 });
  await page.selectOption('[data-testid=f-site_id]', { index: 1 });
  await page.selectOption('#f-inspection_type', 'surprise');
  const boxes = page.locator('[data-testid=checklist-checklist] input[type=checkbox]');
  await boxes.nth(0).uncheck();
  await boxes.nth(1).uncheck();
  await page.click('[data-testid=save-btn]');
  await page.waitForSelector('text=เพิ่มข้อมูลแล้ว', { timeout: 10000 });
  await page.waitForSelector('[data-testid=data-table] >> text=66.7', { timeout: 10000 }).catch(() => undefined);
  const scoreShown = await page.locator('[data-testid=data-table] >> text=66.7').count();
  record('inspection checklist saved and score computed (4/6 = 66.67)', scoreShown > 0);

  // ---------------------------------------------------------------- 4) payroll detail page
  await page.goto(`${BASE}/payroll`);
  await page.click('[data-testid=data-table] a >> nth=0');
  await page.waitForSelector('main h1');
  await page.waitForSelector('[data-testid=payroll-items], [data-testid=empty]', { timeout: 15000 });
  await page.screenshot({ path: `${OUT}/payroll-detail.png`, fullPage: false });
  record('payroll run detail renders', true, await page.locator('main h1').innerText());
  await ctx.close();

  // ---------------------------------------------------------------- 5) guard on mobile
  const mob = await loginPage(browser, 'guard@demo.rsc.local', { ...devices['Pixel 7'] });
  await mob.page.waitForSelector('main h1');
  record('guard lands on self-service page', mob.page.url().endsWith('/me'), mob.page.url());
  await mob.page.screenshot({ path: `${OUT}/guard-mobile.png`, fullPage: true });
  const overflow = await mob.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  record('mobile: no horizontal overflow on /me', !overflow);
  await mob.page.click('[data-testid=menu-btn]');
  const guardLinks = await mob.page.$$eval('nav[aria-label="เมนูหลัก"] a', (as) => as.map((a) => a.getAttribute('href')));
  record('guard menu hides admin/payroll/billing', !guardLinks.some((h) => /admin|invoices|payroll$|clients/.test(h ?? '')), guardLinks.join(' '));
  await mob.page.goto(`${BASE}/admin/users`);
  await mob.page.waitForSelector('[data-testid=forbidden]', { timeout: 10000 });
  record('guard visiting admin URL sees Forbidden state', true);
  await mob.page.goto(`${BASE}/incidents`);
  await mob.page.waitForSelector('[data-testid=mobile-list], [data-testid=empty]', { timeout: 15000 });
  await mob.page.screenshot({ path: `${OUT}/incidents-mobile.png`, fullPage: false });
  record('incidents list renders as mobile cards', true);
  for (const href of guardLinks.filter((h, i, a) => h && a.indexOf(h) === i)) {
    await mob.page.goto(`${BASE}${href}`);
    await mob.page.waitForFunction(() => !document.querySelector('[data-testid=loading]') && document.querySelector('main h1'), null, { timeout: 15000 }).catch(() => undefined);
    await mob.page.waitForTimeout(300);
    const st = await mob.page.evaluate(() => ({
      broken: [...document.querySelectorAll('select option')].some((o) => o.textContent?.includes('โหลดตัวเลือกไม่สำเร็จ')),
      error: !!document.querySelector('[data-testid=error]'),
      forbidden: !!document.querySelector('[data-testid=forbidden]'),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }));
    record(`guard mobile route ${href}`, !st.broken && !st.error && !st.forbidden && !st.overflow, JSON.stringify(st));
  }
  const overflow2 = await mob.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  record('mobile: no horizontal overflow on /incidents', !overflow2);
  record('no JS errors for guard session', mob.errors.length === 0, mob.errors.join(' | '));
  await mob.ctx.close();

  // ---------------------------------------------------------------- 6) executive dashboard on tablet & client viewer
  const tab = await loginPage(browser, 'executive@demo.rsc.local', { ...devices['iPad (gen 7)'] });
  await tab.page.waitForSelector('[data-testid=kpi-revenue]', { timeout: 15000 });
  await tab.page.screenshot({ path: `${OUT}/dashboard-tablet.png`, fullPage: true });
  record('executive dashboard on tablet', true);
  await tab.ctx.close();
  const cv = await loginPage(browser, 'client@demo.rsc.local', { viewport: { width: 1280, height: 800 } });
  await cv.page.goto(`${BASE}/sites`);
  await cv.page.waitForSelector('[data-testid=data-table]', { timeout: 15000 });
  const rows = await cv.page.locator('[data-testid=data-table] tbody tr').count();
  record('client viewer sees only own sites (2)', rows === 2, `${rows} rows`);
  await cv.ctx.close();
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
await writeFile(`${OUT}/results.json`, JSON.stringify({ at: new Date().toISOString(), base: BASE, total: results.length, failed: failed.length, results }, null, 2));
console.log(`\nE2E: ${results.length - failed.length}/${results.length} passed`);
process.exitCode = failed.length ? 1 : 0;
