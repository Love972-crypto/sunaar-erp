/* CRM Dashboard access fixture (owner answer U254, 19-Sep-2026).
 *
 * The CRM Dashboard opens to admin as well as super_admin. Its two
 * drill-throughs lead to super_admin-only pages (the non-conversion list and
 * the showroom Customer MIS), so admin sees the same figures without the
 * buttons that would end on an access-denied page; super_admin keeps both.
 * The sidebar lists the dashboard for both roles.
 *
 * Every /api call is answered with synthetic data; every other origin is
 * aborted. The page is read-only: the realtime ticket POST is the one write
 * allowed (helpers/liveEvents.mjs) and any other write fails the run.
 *
 * Run against a Vite started with SUNAAR_QA_FIXTURE=1 (helpers/qaGuard.mjs):
 *   SUNAAR_QA_NODE_MODULES=<dir with playwright> SUNAAR_QA_BASE=http://127.0.0.1:<port> \
 *     SUNAAR_QA_EVIDENCE_DIR=<dir> node web/test/crm-dashboard-access.browser.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
await assertFixtureServer(base);

const DRILL_BUTTONS = ['Open non-conversion list', 'Open showroom purchase report'];
const empty = { rows: [], total: 0, pages: 0, page: 1, perPage: 15, data: [], pagination: { total: 0, pages: 0, page: 1, perPage: 15 } };
const showroom = { branch_id: 999, code: 'QA', name: 'Synthetic showroom', branch_code: 'QA', rso_name: 'Synthetic Agent', rso_emp_code: 99999,
    walked_in: 12, converted: 5, bills: 6, kitty_count: 2, net_value: 125000, gross_value: 150000, return_value: 25000 };
const dashboard = { kpis: { walked_in: 12, converted: 5, bills: 6, kitty_count: 2, net_value: 125000 }, branches: [showroom], rsos: [showroom] };
const ROLES = {
    super_admin: { id: 999991, role: 'super_admin', account_type: 'admin', full_name: 'QA Owner', role_display: 'Super Admin', branch_ids: [] },
    admin: { id: 999992, role: 'admin', account_type: 'admin', full_name: 'QA Admin', role_display: 'Admin', branch_ids: [] },
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { fixtureOnly: true, checks: [], pageErrors: [], unexpectedWrites: [], blockedExternal: [], dashboardReads: 0 };
try {
    for (const [role, user] of Object.entries(ROLES)) {
        const context = await browser.newContext();
        await context.addInitScript(({ sessionUser, origin }) => {
            if (window.location.origin !== origin) return;
            localStorage.setItem('sunaar.token', 'isolated-crm-dashboard-fixture');
            localStorage.setItem('sunaar.user', JSON.stringify(sessionUser));
        }, { sessionUser: user, origin: new URL(base).origin });
        await context.route('**/*', async (route) => {
            const request = route.request();
            const url = new URL(request.url());
            if (!url.pathname.startsWith('/api')) {
                if (url.origin === new URL(base).origin) return route.continue();
                report.blockedExternal.push(url.origin);
                return route.abort();
            }
            const live = answerLiveEvents(route); if (live) return live;
            const endpoint = url.pathname.slice(4);
            if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
                report.unexpectedWrites.push(`${request.method()} ${endpoint}`);
                return route.fulfill({ status: 500, json: { message: 'Unexpected write in the CRM dashboard fixture.' } });
            }
            if (endpoint === '/auth/me') return route.fulfill({ status: 200, json: { user } });
            if (endpoint === '/crm/dashboard') {
                report.dashboardReads += 1;
                return route.fulfill({ status: 200, json: { range: { from: url.searchParams.get('from'), to: url.searchParams.get('to') }, ...dashboard } });
            }
            return route.fulfill({ status: 200, json: empty });
        });
        const page = await context.newPage();
        page.on('pageerror', (error) => report.pageErrors.push(`${role}: ${error.message}`));
        for (const width of [360, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(`${base}/crm/dashboard`);
            await page.waitForURL((url) => url.pathname === '/crm/dashboard', { timeout: 15000 });
            const showroomRow = page.locator('#crx-showrooms-table button.sov-tr').first();
            await showroomRow.waitFor({ timeout: 15000 });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${role} dashboard overflow at ${width}`);
            await showroomRow.click();
            /* The expanded showroom row shows its figures for both roles. */
            await page.getByRole('img', { name: /Registration-to-purchase split/ }).first().waitFor();
            const counts = {};
            for (const name of DRILL_BUTTONS) counts[name] = await page.getByRole('button', { name, exact: true }).count();
            if (role === 'super_admin') {
                assert.deepEqual(counts, { 'Open non-conversion list': 1, 'Open showroom purchase report': 1 }, `super_admin keeps both drill-throughs at ${width}`);
            } else {
                assert.deepEqual(counts, { 'Open non-conversion list': 0, 'Open showroom purchase report': 0 },
                    `admin sees no button that leads to a super_admin-only page at ${width}`);
            }
            /* The desktop sidebar lists the dashboard for both roles (Sidebar.jsx rolesOnly). */
            if (width === 1440) {
                await page.locator('a[href="/crm/dashboard"]:visible').first().waitFor();
            }
            await page.screenshot({ path: path.join(output, `crm-dashboard-${role}-${width}.png`), fullPage: true });
            report.checks.push({ role, width, dashboardOpens: 'pass', drillThroughs: role === 'super_admin' ? 'shown' : 'hidden',
                sidebar: width === 1440 ? 'pass' : 'not checked (drawer)' });
        }
        /* admin is still refused the drill-through pages themselves. */
        if (role === 'admin') {
            for (const target of ['/crm/customer-mis', '/crm/non-conversion']) {
                await page.goto(`${base}${target}`);
                await page.waitForURL((url) => url.pathname === '/unauthorized', { timeout: 15000 });
            }
            report.checks.push({ role, drillPagesRefused: 'pass' });
        }
        await context.close();
    }
    assert.ok(report.dashboardReads > 0, 'the dashboard was read');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.unexpectedWrites, [], 'no write other than the realtime ticket');
} finally {
    await fs.writeFile(path.join(output, 'crm-dashboard-access-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites }, null, 2));
