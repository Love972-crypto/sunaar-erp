/* U253 fixture: the Orders Dashboard ageing drill, tiles and exports.
 *
 *   - Staff: every ageing count whose row has a vendor or showroom filter is a
 *     link carrying the server's own drill (status, age_basis, age_min /
 *     age_max or age_undated, vendor_id or branch_id); the overdue count links
 *     with the stage's overdue drill; the totals row carries the matrix's own
 *     filters; a row with no filter of its own never links.
 *   - The Dispatched tile sits after Confirmed; the Completed tile reads
 *     "Vendor marked complete — receipt may be pending".
 *   - The Summary CSV opens with the SEC-19 preamble (# Report, …, a blank
 *     line) and one table per section.
 *   - Vendor: the Orders download is ONE request to the server XLSX
 *     /api/vendor/orders/export.xlsx with the window's dates; the vendor list is
 *     never paged in the browser.
 *
 * Every /api call is answered here with synthetic data. The realtime ticket
 * POST is the only write the helper answers; any other non-GET fails the run.
 * Evidence is written to SUNAAR_QA_EVIDENCE_DIR (default: the canonical
 * evidence folder). */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneTouch } from './helpers/phone-touch.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'vendor-orders-dashboard-drill-failure.png');
const report = { fixtureOnly: true, checks: [], failures: [], phoneLayout: [] };

const BUCKET_KEYS = ['0-7', '8-15', '16-30', '31-60', '61+', 'undated'];
const emptyCell = () => ({ orders: 0, entries: 0, pcs: 0, without_commitments: 0, overdue: 0 });
const stageBlock = (bucketOverrides = {}, total = {}) => ({
    buckets: Object.fromEntries(BUCKET_KEYS.map((key) => [key, { ...emptyCell(), ...(bucketOverrides[key] || {}) }])),
    total: { ...emptyCell(), ...total },
});
const groupStages = () => ({
    sent_to_vendor: stageBlock(
        { '8-15': { orders: 3, entries: 3, pcs: 31 }, undated: { orders: 1, entries: 1, pcs: 0 } },
        { orders: 4, entries: 4, pcs: 31, overdue: 3 },
    ),
});
const ageingPayload = (groupBy) => ({
    group_by: groupBy,
    as_of: '2026-09-16T04:30:00.000Z',
    as_of_date_ist: '2026-09-16',
    sla_days: { confirm_after_send: 2, deliver_after_confirm: 15, verify_after_arrival: 2 },
    buckets: [
        { key: '0-7', min: 0, max: 7, drill: { age_min: 0, age_max: 7 } },
        { key: '8-15', min: 8, max: 15, drill: { age_min: 8, age_max: 15 } },
        { key: '16-30', min: 16, max: 30, drill: { age_min: 16, age_max: 30 } },
        { key: '31-60', min: 31, max: 60, drill: { age_min: 31, age_max: 60 } },
        { key: '61+', min: 61, max: null, drill: { age_min: 61 } },
        { key: 'undated', min: null, max: null, drill: { age_undated: 'true' } },
    ],
    stages: [
        { key: 'sent_to_vendor', label: 'Sent, not confirmed', age_basis: 'sent_at', sla_days: 2, counts: 'orders', pcs_basis: 'outstanding',
            drill: { status: 'sent_to_vendor', age_basis: 'sent_at' }, overdue_drill: { status: 'sent_to_vendor', age_basis: 'sent_at', age_min: 3 } },
    ],
    filters: { vendor_id: null, branch_id: null },
    scope: 'All showrooms',
    groups: groupBy === 'branch'
        ? [
            { id: 4, code: 'SC', name: 'Showroom C', active: true, filter: { branch_id: 4 }, stages: groupStages() },
            { id: null, code: null, name: 'No showroom recorded', active: null, filter: null, stages: groupStages() },
        ]
        : [{ id: 2, name: 'Sample Vendor One', filter: { vendor_id: 2 }, stages: groupStages() }],
    totals: { stages: groupStages() },
});
const analyticsPayload = {
    total: 13,
    counts: {
        pending_approval: 3, rejected_by_approver: 1, draft_cart: 2, sent_to_vendor: 4,
        confirmed_by_vendor: 1, dispatched: 1, completed: 5, rejected_by_vendor: 2, cancelled_by_manager: 1,
    },
    by_vendor: [{ vendor_name: 'Sample Vendor One', orders: 7, items: 22 }],
    by_category: [{ category_display: 'Gold Plain', line_items: 9, pieces: 41 }],
    by_branch: [{ branch_code: '0042', branch_name: 'Showroom C', orders: 7 }],
    daily: [{ day: '2026-09-15', orders: 3, sent: 2, confirmed: 1, completed: 1, dropped: 0 }],
    top_products: [{ name: 'Bangles', tag: 'BG-1', pcs: 12, times: 4 }],
};

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const calls = { ageing: [], vendorList: [], vendorExport: [], staffExport: [], writes: [] };

const apiFor = (user) => async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api')) {
        if (url.origin !== new URL(base).origin) return route.abort();
        return route.continue();
    }
    const live = answerLiveEvents(route);
    if (live) return live;
    if (request.method() !== 'GET') {
        calls.writes.push(`${request.method()} ${url.pathname}`);
        return route.fulfill({ status: 405, json: { message: 'This fixture is read-only.' } });
    }
    const query = Object.fromEntries(url.searchParams);
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user } });
    if (url.pathname === '/api/vendors/lookup') return route.fulfill({ json: { data: [{ id: 2, vendor_name: 'Sample Vendor One' }] } });
    if (url.pathname === '/api/vendors/orders/analytics' || url.pathname === '/api/vendor/orders/analytics') {
        return route.fulfill({ json: analyticsPayload });
    }
    if (url.pathname === '/api/vendors/orders/ageing') {
        calls.ageing.push(query);
        return route.fulfill({ json: ageingPayload(query.group_by === 'branch' ? 'branch' : 'vendor') });
    }
    if (url.pathname === '/api/vendor/orders/export.xlsx') {
        calls.vendorExport.push(query);
        return route.fulfill({ status: 200, contentType: XLSX_TYPE, body: Buffer.from('synthetic-vendor-xlsx') });
    }
    if (url.pathname === '/api/vendors/orders/export.xlsx') {
        calls.staffExport.push(query);
        return route.fulfill({ status: 200, contentType: XLSX_TYPE, body: Buffer.from('synthetic-staff-xlsx') });
    }
    if (url.pathname === '/api/vendor/orders') {
        calls.vendorList.push(query);
        return route.fulfill({ json: { data: [], pagination: { page: 1, perPage: 15, total: 0, pages: 1 } } });
    }
    return route.fulfill({ json: { data: [], rows: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } } });
};

const hrefParams = async (locator) => new URL(await locator.getAttribute('href'), base).searchParams;

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    /* ─── Staff ─── */
    const admin = { id: 999981, sub: 999981, account_type: 'admin', role: 'admin', full_name: 'Dashboard QA', branch_ids: [] };
    const context = await browser.newContext({ timezoneId: 'Asia/Kolkata', acceptDownloads: true });
    await context.addInitScript((seed) => {
        localStorage.setItem('sunaar.token', 'isolated-dashboard-drill');
        localStorage.setItem('sunaar.user', JSON.stringify(seed));
    }, admin);
    await context.route('**/*', apiFor(admin));
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => report.failures.push(error.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/vendors/dashboard`, { waitUntil: 'domcontentloaded', timeout: 60000 });

    /* Tiles: Dispatched after Confirmed, honest completion copy. */
    await page.getByRole('link', { name: /^Dispatched: 1 orders/ }).waitFor();
    /* Batch 18 (anvatrix): each tile is an a.ax-stat-pick link wrapping a Stat. */
    const tileLabels = (await page.locator('a.ax-stat-pick .ax-stat-eyebrow').allTextContents()).map((label) => label.trim());
    assert.equal(tileLabels.indexOf('Dispatched'), tileLabels.indexOf('Confirmed') + 1, `tile order: ${tileLabels.join('|')}`);
    await page.getByText('Vendor marked complete — receipt may be pending').waitFor();
    assert.equal(await page.getByText('Fulfilled and closed').count(), 0);
    assert.equal((await hrefParams(page.getByRole('link', { name: /^Dispatched: 1 orders/ }))).get('status'), 'dispatched');
    report.checks.push('Dispatched tile follows Confirmed and drills with status=dispatched; Completed reads "Vendor marked complete — receipt may be pending"');

    /* Ageing by vendor: bucket, undated, overdue and total are links with the server drill. */
    const ageing = page.getByRole('region', { name: 'Ageing' });
    await ageing.getByText('Sent, not confirmed · as of 16-Sep-2026 IST').waitFor();
    const bucket = await hrefParams(ageing.getByRole('link', { name: /^Sample Vendor One, Sent, not confirmed, 8–15 days: 3 orders/ }));
    assert.deepEqual(['status', 'age_basis', 'age_min', 'age_max', 'vendor_id'].map((key) => bucket.get(key)), ['sent_to_vendor', 'sent_at', '8', '15', '2']);
    const undated = await hrefParams(ageing.getByRole('link', { name: /^Sample Vendor One, Sent, not confirmed, No date recorded: 1 orders/ }));
    assert.deepEqual(['status', 'age_basis', 'age_undated', 'vendor_id'].map((key) => undated.get(key)), ['sent_to_vendor', 'sent_at', 'true', '2']);
    assert.equal(undated.get('age_min'), null, 'the undated drill has no day range');
    const overdue = await hrefParams(ageing.getByRole('link', { name: /^Sample Vendor One, Sent, not confirmed, overdue past 2 days: 3 orders/ }));
    assert.deepEqual(['status', 'age_basis', 'age_min', 'vendor_id'].map((key) => overdue.get(key)), ['sent_to_vendor', 'sent_at', '3', '2']);
    const totals = await hrefParams(ageing.getByRole('link', { name: /^All vendors, Sent, not confirmed, 8–15 days: 3 orders/ }));
    assert.equal(totals.get('vendor_id'), null, 'the totals row carries the matrix filters (none here)');
    assert.equal(totals.get('age_min'), '8');
    await ageing.getByText(/Each count opens the orders list filtered to exactly these orders/).waitFor();
    assert.equal(await ageing.getByText(/cannot filter by age or showroom|figures, not links/).count(), 0, 'the old no-link note is gone');
    report.checks.push('ageing by vendor: bucket, undated, overdue and totals counts link with status, age_basis, age range or age_undated and vendor_id');

    /* Ageing by showroom: a showroom row links with branch_id; "No showroom recorded" never links. */
    await ageing.getByRole('combobox', { name: 'Group by' }).click();
    await page.getByRole('option', { name: 'By showroom', exact: true }).click();
    await ageing.getByText('SC · Showroom C').waitFor();
    const showroom = await hrefParams(ageing.getByRole('link', { name: /^SC · Showroom C, Sent, not confirmed, 8–15 days: 3 orders/ }));
    assert.deepEqual(['status', 'age_basis', 'age_min', 'age_max', 'branch_id'].map((key) => showroom.get(key)), ['sent_to_vendor', 'sent_at', '8', '15', '4']);
    assert.equal(await ageing.getByRole('link', { name: /^No showroom recorded/ }).count(), 0, 'a row without a filter of its own never links');
    report.checks.push('ageing by showroom: a showroom row links with branch_id; the "No showroom recorded" row stays figures');

    /* Summary CSV: the SEC-19 preamble, then a table per section; the showroom code stays text. */
    const summaryDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Summary CSV', exact: true }).click();
    const summary = await fs.readFile(await (await summaryDownload).path(), 'utf8');
    assert.match(summary, /^\uFEFF?# Report,Vendor orders summary\n/);
    assert.match(summary, /\n# Filter: Vendor,All vendors\n/);
    assert.match(summary, /\n# Filter: Window,Last 30 days\n/);
    assert.match(summary, /\n\nSection,Status,Orders\nStatus,Pending Approval,3\n/);
    assert.match(summary, /\nStatus,Dispatched,1\n/);
    assert.match(summary, /\nBranches,"=""0042""",Showroom C,7\n/, 'the showroom code keeps its leading zeros');
    report.checks.push('Summary CSV opens with the SEC-19 preamble and one table per section; a branch code stays text');

    /* Staff Orders XLSX stays the staff server export. */
    await page.getByRole('button', { name: 'Orders XLSX', exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((node) => node.textContent.trim() === 'Orders XLSX' && !node.disabled && node.getAttribute('aria-busy') !== 'true'));
    await page.waitForTimeout(300);
    assert.equal(calls.staffExport.length, 1);
    assert.equal(calls.vendorExport.length, 0);
    /* Phone layout (owner request 24-Sep-2026): the staff dashboard at 360 / 390 / 430 on a touch screen. */
    await sweepPhoneTouch(page, '/vendors/dashboard', { results: report.phoneLayout, open: async () => {
        await page.goto(`${base}/vendors/dashboard`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.getByRole('link', { name: /^Dispatched: 1 orders/ }).waitFor();
        await page.getByRole('region', { name: 'Ageing' }).getByText('Sent, not confirmed · as of 16-Sep-2026 IST').waitFor();
    } });
    await context.close();

    /* ─── Vendor ─── */
    const vendorUser = { id: 2, sub: 2, account_type: 'vendor', role: 'vendor', full_name: 'Sample Vendor One' };
    const vendorContext = await browser.newContext({ timezoneId: 'Asia/Kolkata', acceptDownloads: true });
    await vendorContext.addInitScript((seed) => {
        localStorage.setItem('sunaar.token', 'isolated-dashboard-drill-vendor');
        localStorage.setItem('sunaar.user', JSON.stringify(seed));
    }, vendorUser);
    await vendorContext.route('**/*', apiFor(vendorUser));
    page = await vendorContext.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => report.failures.push(`vendor: ${error.message}`));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/vendor/orders-dashboard`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByRole('link', { name: /^Dispatched: 1 orders/ }).waitFor();
    assert.equal(await page.getByRole('link', { name: /^Pending Approval/ }).count(), 0, 'no internal tiles for a vendor');
    const vendorDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Orders XLSX', exact: true }).click();
    const vendorFile = await vendorDownload;
    assert.match(vendorFile.suggestedFilename(), /^my-orders-\d{4}-\d{2}-\d{2}\.xlsx$/);
    assert.equal(calls.vendorExport.length, 1, 'one server export request');
    assert.ok(calls.vendorExport[0].date_from && calls.vendorExport[0].date_to, 'the export carries the window');
    assert.equal(calls.vendorExport[0].vendor_id, undefined, 'the vendor never names a vendor id; the server uses the session');
    assert.equal(calls.vendorList.length, 0, 'the vendor list is never paged in the browser');
    report.checks.push('vendor Orders XLSX is one GET /api/vendor/orders/export.xlsx with the window dates; no browser paging of /api/vendor/orders');
    /* Phone layout (owner request 24-Sep-2026): the vendor's dashboard at 360 / 390 / 430 on a touch screen. */
    await sweepPhoneTouch(page, '/vendor/orders-dashboard', { results: report.phoneLayout, open: async () => {
        await page.goto(`${base}/vendor/orders-dashboard`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.getByRole('link', { name: /^Dispatched: 1 orders/ }).waitFor();
        await page.waitForFunction(() => !document.querySelector('.ax-skel-group'));
    } });
    report.checks.push('both order dashboards pass the phone layout probe at 360, 390 and 430');
    await vendorContext.close();

    assert.deepEqual(calls.writes, [], 'no write other than the realtime ticket');
    assert.deepEqual(report.failures, []);
} catch (error) {
    report.failures.push(error.message);
    if (page) await page.screenshot({ path: path.join(output, 'vendor-orders-dashboard-drill-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, 'vendor-orders-dashboard-drill-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify(report, null, 2));
