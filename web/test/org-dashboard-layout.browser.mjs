import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';

import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const finalStateOnly = process.env.SUNAAR_QA_ORG_FINAL === '1';
const report = { fixtureOnly: true, finalStateOnly, checks: [], errors: [], writes: [], appFindings: [] };
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true }); let page; let mode = 'success'; let release; let pending;
const deadline = setTimeout(() => { report.deadline = 'Diagnostic exceeded150seconds'; browser.close().catch(() => {}); }, 150000);
const record = { account_type: 'employee', id: 1, full_name: 'Fixture Employee', email: 'fixture@example.invalid', role: 'user', created_at: '2024-06-01T00:00:00Z', last_login_at: null };
try {
 const context = await browser.newContext();
 const seed = () => { localStorage.setItem('sunaar.token', 'synthetic-org-layout'); localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator' })); };
 await context.addInitScript(seed);
 const answer = async route => {
  const req = route.request(); const url = new URL(req.url());
  if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
  /* The shell's stream-ticket POST (and its stream) is the only non-GET allowed; every other write is still recorded below. */
  const live = answerLiveEvents(route); if (live) return live;
  if (req.method() !== 'GET') { report.writes.push(url.pathname); return route.fulfill({ status: 403, json: {} }); }
  if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] } } });
  if (url.pathname === '/api/org/dashboard') {
   console.log(`Dashboard fixture request: ${mode}`);
   if (mode === 'slow') await pending;
   if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic dashboard unavailable' } });
   return route.fulfill({ json: { kpis: { branches: 3, users: 16, active_users: 0, categories: null }, users_by_role: mode === 'empty' ? [] : [{ role: 'user', c: 14 }, { role: 'floor_manager', c: 2 }], categories_by_main: mode === 'empty' ? [] : [{ main_category: 'diamond-jewellery', c: 3 }], recent_activities: mode === 'empty' ? [] : [record] } });
  }
  if (url.pathname === '/api/org/activity') return route.fulfill({ json: { data: [record], pagination: { page: 1, pages: 1, total: 1 }, counts: { logged_in: 16, never: 3 } } });
  return route.fulfill({ status: 503, json: { message: 'Unrelated synthetic endpoint' } });
 };
 await context.route('**/*', answer);
 page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000); page.on('pageerror', e => report.errors.push(e.message));
 /* Batch-18 (anvatrix) dashboard: KPI Stats, then "Users by role" / "Categories by main" / snapshots as RecordList cards. */
 const stat = label => page.locator('.ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${label}$`, 'i') }) }).locator('.ax-stat-value');
 const main = () => page.locator('#main-content');
 for (const width of (finalStateOnly ? [] : [360,390,430,768,1024,1280,1440,1920])) {
  mode = 'success'; await page.setViewportSize({ width, height: 900 }); await page.goto(`${base}/org/dashboard`); await main().getByText('Floor Manager', { exact: true }).first().waitFor();
  /* Every breakdown card shows all of its content: nothing clipped sideways. */
  assert.equal(await page.locator('.org-report-stack .ax-list-card').evaluateAll(cards => cards.length > 0 && cards.every(card => card.scrollWidth <= card.clientWidth + 1)), true, `breakdown cards fit at ${width}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  if ([360,1440].includes(width)) await page.screenshot({ timeout: 45000, animations: 'disabled', path: path.join(output, `org-dashboard-${width}.png`) });
  report.checks.push({ width, allBreakdownContentVisible: 'pass', noPageOverflow: 'pass' });
 }
 for (const width of (finalStateOnly ? [1440] : [360,1440])) {
  console.log(`Dashboard compact states ${width}`);
  await page.setViewportSize({ width, height: 900 }); mode = 'slow'; pending = new Promise(resolve => { release = resolve; }); await page.goto(`${base}/org/dashboard`);
  /* Retired: pre-batch-18 design (each breakdown's table-state box kept the same y/height across loading, error and empty).
     The anvatrix page shows one skeleton while loading and one banner on error; what the user is told is still checked. */
  await main().locator('.ax-skel-group').first().waitFor();
  /* While loading nothing is presented as a figure: no 0 and no "Not recorded" for a count that is only unknown. */
  assert.equal(await page.locator('.ax-stat').count(), 0, 'no KPI figure while the dashboard is loading');
  console.log('Loading checked; releasing503');
  const response = page.waitForResponse(value => value.url().includes('/api/org/dashboard') && value.status() === 503, { timeout: 30000 }); mode = 'error'; release(); await response;
  await main().getByText('Could not load organisation dashboard', { exact: true }).waitFor();
  assert.equal(await page.locator('.ax-stat').count(), 0, 'a failed load shows no KPI figure');
  assert.equal(await main().getByText('Floor Manager', { exact: true }).count(), 0, 'a failed load shows no breakdown rows');
  assert.equal(await main().getByRole('button', { name: 'Try again', exact: true }).count(), 1, 'the failure offers a retry');
  console.log('Error checked; retryingempty');
  /* App finding: PageHeader's primary action ("Refresh dashboard") is display:none at 904px and under. Recorded; the
     error banner's own "Try again" is the retry the user can reach. */
  if (!(await page.getByRole('button', { name: 'Refresh dashboard', exact: true }).filter({ visible: true }).count())) report.appFindings.push(`${width}px: no visible "Refresh dashboard" (PageHeader primary hidden at 904px and under)`);
  mode = 'empty'; await main().getByRole('button', { name: 'Try again', exact: true }).click();
  await main().getByRole('heading', { name: 'No employee users yet', exact: true }).first().waitFor();
  assert.equal(await main().getByRole('heading', { name: 'No employee users yet', exact: true }).count(), 1, 'the empty breakdown says so once');
  assert.equal(await main().getByRole('heading', { name: 'No categories yet', exact: true }).count(), 1);
  assert.equal(await main().getByRole('heading', { name: 'No account snapshots yet', exact: true }).count(), 1);
  /* Missing is never zero; a real zero is still zero. */
  assert.equal((await stat('Categories').textContent()).trim(), 'Not recorded');
  assert.equal((await stat('Active users').textContent()).trim(), '0');
  report.checks.push({ width, loadingShowsNoFigures: 'pass', errorBannerWithRetry: 'pass', emptyStatesOnce: 'pass', missingNotZero: 'pass' });
 }
 await page.setViewportSize({ width: 360, height: 900 }); await page.goto(`${base}/org/activity?from=2024-06-01&to=2024-06-01`);
 /* The login-status count now reads as a Stat, not as the old status button. */
 await stat('No recorded login').filter({ hasText: /^3$/ }).waitFor(); await page.screenshot({ timeout: 45000, animations: 'disabled', path: path.join(output, 'org-activity-count-spacing-360.png') });
 assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
 /* Phone layout (owner 24-Sep-2026): the dashboard and the activity report on a touch phone at 360 / 390 / 430. */
 if (!finalStateOnly) {
  mode = 'success'; report.phoneLayout = [];
  await phoneSweep(browser, { name: 'org-dashboard', output, results: report.phoneLayout,
   prepare: async phoneContext => { await phoneContext.addInitScript(seed); await phoneContext.route('**/*', answer); },
   onPage: phone => phone.on('pageerror', e => report.errors.push(e.message)),
   states: [
    { label: '/org/dashboard', open: async phone => { await phone.goto(`${base}/org/dashboard`); await phone.locator('#main-content').getByText('Floor Manager', { exact: true }).first().waitFor(); } },
    { label: '/org/activity', open: async phone => { await phone.goto(`${base}/org/activity?from=2024-06-01&to=2024-06-01`); await phone.locator('.ax-stat').filter({ hasText: /No recorded login/i }).waitFor(); await phone.locator('#org-report-activity .ax-list-card').first().waitFor(); } },
   ] });
  report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
 }
 assert.deepEqual(report.errors, []); assert.deepEqual(report.writes, []);
 assert.deepEqual(report.appFindings, [], 'App findings (see report.appFindings)');
} catch (error) { report.failure = error.message; throw error; }
finally { clearTimeout(deadline); release?.(); await browser.close(); await fs.writeFile(path.join(output, finalStateOnly ? 'org-dashboard-final-browser.json' : 'org-dashboard-layout-browser.json'), JSON.stringify(report, null, 2)); }
console.log(JSON.stringify(report, null, 2));

