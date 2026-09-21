import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const finalStateOnly = process.env.SUNAAR_QA_ORG_FINAL === '1';
const report = { fixtureOnly: true, finalStateOnly, checks: [], errors: [], writes: [] };
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true }); let page; let mode = 'success'; let release; let pending;
const deadline = setTimeout(() => { report.deadline = 'Diagnostic exceeded150seconds'; browser.close().catch(() => {}); }, 150000);
const record = { account_type: 'employee', id: 1, full_name: 'Fixture Employee', email: 'fixture@example.invalid', role: 'user', created_at: '2024-06-01T00:00:00Z', last_login_at: null };
try {
 const context = await browser.newContext();
 await context.addInitScript(() => { localStorage.setItem('sunaar.token', 'synthetic-org-layout'); localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator' })); });
 await context.route('**/*', async route => {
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
 });
 page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000); page.on('pageerror', e => report.errors.push(e.message));
 for (const width of (finalStateOnly ? [] : [360,390,430,768,1024,1280,1440,1920])) {
  mode = 'success'; await page.setViewportSize({ width, height: 900 }); await page.goto(`${base}/org/dashboard`); await page.getByText('Floor Manager', { exact: true }).waitFor();
  if (width >= 768) assert.equal(await page.locator('.org-report-breakdown .app-data-table__desktop').evaluateAll(tables => tables.every(table => table.scrollWidth <= table.clientWidth + 1)), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  if ([360,1440].includes(width)) await page.screenshot({ timeout: 45000, animations: 'disabled', path: path.join(output, `org-dashboard-${width}.png`) });
  report.checks.push({ width, allBreakdownColumnsVisible: 'pass', noPageOverflow: 'pass' });
 }
 for (const width of (finalStateOnly ? [1440] : [360,1440])) {
  console.log(`Dashboard compact states ${width}`);
  await page.setViewportSize({ width, height: 900 }); mode = 'slow'; pending = new Promise(resolve => { release = resolve; }); await page.goto(`${base}/org/dashboard`);
  const boxes = () => page.locator('.org-report-breakdown .app-data-table__content').evaluateAll(nodes => nodes.map(node => ({ y: node.getBoundingClientRect().y, height: node.getBoundingClientRect().height })));
  await page.locator('#org-report-roles .is-loading').waitFor(); const loading = await boxes(); console.log('Loading measured; releasing503');
  const response = page.waitForResponse(value => value.url().includes('/api/org/dashboard') && value.status() === 503, { timeout: 30000 }); mode = 'error'; release(); await response;
  await page.locator('#org-report-roles').getByText('Could not load records', { exact: true }).waitFor(); const error = await boxes(); console.log('Error measured; retryingempty');
  mode = 'empty'; await page.getByRole('button', { name: 'Refresh dashboard', exact: true }).click(); await page.getByRole('strong').filter({ hasText: 'No employee users yet' }).waitFor(); const empty = await boxes();
  for(let i=0;i<loading.length;i++) { assert.ok(Math.abs(loading[i].height-error[i].height)<=2); assert.ok(Math.abs(error[i].height-empty[i].height)<=2); assert.ok(Math.abs(loading[i].y-error[i].y)<=2); assert.ok(Math.abs(error[i].y-empty[i].y)<=2); }
  report.checks.push({ width, compactStates: { loading, error, empty } });
 }
 await page.setViewportSize({ width: 360, height: 900 }); await page.goto(`${base}/org/activity?from=2024-06-01&to=2024-06-01`);
 await page.getByRole('button', { name: 'No recorded login · 3', exact: true }).waitFor(); await page.screenshot({ timeout: 45000, animations: 'disabled', path: path.join(output, 'org-activity-count-spacing-360.png') });
 assert.deepEqual(report.errors, []); assert.deepEqual(report.writes, []);
} catch (error) { report.failure = error.message; throw error; }
finally { clearTimeout(deadline); release?.(); await browser.close(); await fs.writeFile(path.join(output, finalStateOnly ? 'org-dashboard-final-browser.json' : 'org-dashboard-layout-browser.json'), JSON.stringify(report, null, 2)); }
console.log(JSON.stringify(report, null, 2));

