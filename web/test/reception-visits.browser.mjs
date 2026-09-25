/* Reception Visits browser fixture (W11-01). Every /api call is answered here
 * with synthetic data; every other origin is blocked. POST /api/events/ticket
 * is the only allowed write besides the reception preview / stage / publish /
 * discard calls this fixture asserts on — any other non-GET fails the run.
 *
 * Covers partial and not_expected coverage, "No data" (never 0) for a showroom
 * with no import, the other-identity-rule preview, history fixed-50 pagination
 * and the ?page=2 deep link, the FormDrawer isDirty guard, the branch-manager
 * view without conversion, and the refusal of the manager role.
 *
 *   SUNAAR_QA_BASE=http://127.0.0.1:5400 node web/test/reception-visits.browser.mjs
 * Optional SUNAAR_QA_EVIDENCE_DIR writes reception-visits-browser.json and, on
 * a failure, reception-visits-failure.png.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';
import { DIALOG_CHECKS, sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5400';
const evidence = process.env.SUNAAR_QA_EVIDENCE_DIR || '';
clearStaleFailure(evidence, 'reception-visits-failure.png');
const WIDTHS = [360, 390, 430, 768, 1024, 1280, 1440, 1920];

const FIELDS = [
    { key: 'visit_date', label: 'Visit date', required: true, required_unless: null, hint: 'A date cell, or day-month-year text.' },
    { key: 'visit_time', label: 'Time in', required: false, required_unless: null, hint: 'Optional.' },
    { key: 'showroom_code', label: 'Showroom code', required: false, required_unless: null, hint: 'Optional.' },
    { key: 'register_serial', label: 'Register serial', required: false, required_unless: null, hint: 'Optional.' },
    { key: 'visitor_name', label: 'Visitor name', required: false, required_unless: null, hint: 'Optional.' },
    { key: 'visitor_mobile', label: 'Mobile number', required: false, required_unless: 'register_serial', hint: 'Kept exactly as written.' },
    { key: 'customer_code', label: 'Customer code', required: false, required_unless: null, hint: 'Optional.' },
    { key: 'outcome', label: 'Outcome / remarks', required: false, required_unless: null, hint: 'Optional.' },
];
const CONTRACT = { version: 'reception-register-v1', provisional_columns: true,
    note: 'Provisional column list. No sample reception register has been shared yet, so every import confirms which column holds each field.',
    identity_note: 'One visit = showroom + visit date + mobile number, plus the register serial when the sheet has one (owner decision).', fields: FIELDS };
const SHOWROOMS = [{ id: 901, code: 'QA1', name: 'Synthetic One', active_since: '2022-04-01' }, { id: 902, code: 'QA2', name: 'Synthetic Two', active_since: '2022-04-01' }];
const figure = (converted, eligible) => ({ converted, eligible, open: 0, rate: eligible ? Math.round(converted * 1000 / eligible) / 10 : null });
const conversion = { linked_visits: 3, same_day: figure(1, 3), seven_day: figure(2, 3), kitty_same_day: figure(1, 3), kitty_seven_day: figure(1, 3) };
const metrics = (admin) => ({
    storage: 'ok', period: { from: '2026-09-01', to: '2026-09-19', as_of: '2026-09-19' },
    basis: { window_days: 7 }, conversion_visible: admin, ...(admin ? {} : { conversion_note: 'Walk-in conversion is visible to admin and above.' }),
    showrooms: [
        { branch_id: 901, code: 'QA1', name: 'Synthetic One', closed: false, state: 'partial', imported_from: '2026-09-01', imported_through: '2026-09-15',
            coverage: { expected_from: '2026-09-01', expected_through: '2026-09-19', expected_days: 19, covered_days: 15,
                ranges: [{ from: '2026-09-01', through: '2026-09-15' }], gaps: [{ from: '2026-09-16', through: '2026-09-19' }] },
            published_batches: 2, visits: 120, distinct_visitors: 97, unidentified_visits: 2, linked_visits: 3, conversion: admin ? conversion : null },
        ...(admin ? [
            { branch_id: 902, code: 'QA2', name: 'Synthetic Two', closed: false, state: 'no_import', imported_from: null, imported_through: null,
                coverage: { expected_from: '2026-09-01', expected_through: '2026-09-19', expected_days: 19, covered_days: 0, ranges: [], gaps: [{ from: '2026-09-01', through: '2026-09-19' }] },
                published_batches: 0, visits: null, distinct_visitors: null, unidentified_visits: null, linked_visits: null, conversion: null },
            { branch_id: 903, code: 'QA3', name: 'Synthetic Three', closed: false, state: 'not_open', imported_from: null, imported_through: null,
                coverage: { expected_from: null, expected_through: null, expected_days: 0, covered_days: 0, ranges: [], gaps: [] },
                published_batches: 0, visits: null, distinct_visitors: null, unidentified_visits: null, linked_visits: null, conversion: null },
            { branch_id: 904, code: 'QA4', name: 'Synthetic Warehouse', closed: false, state: 'not_expected', imported_from: null, imported_through: null,
                coverage: { expected_from: '2026-09-01', expected_through: '2026-09-19', expected_days: 19, covered_days: 0, ranges: [], gaps: [{ from: '2026-09-01', through: '2026-09-19' }] },
                published_batches: 0, visits: null, distinct_visitors: null, unidentified_visits: null, linked_visits: null, conversion: null },
        ] : []),
    ],
    totals: { visits: 120, distinct_visitors: 97, unidentified_visits: 2, linked_visits: 3, coverage: 'partial', covered_showrooms: 0, partial_showrooms: ['QA1'],
        expected_showrooms: admin ? 2 : 1, missing_showrooms: admin ? ['QA2'] : [], not_expected_showrooms: admin ? ['QA4'] : [], conversion: admin ? conversion : null },
    kpis: { walkin_visits: 120, walkin_distinct_visitors: 97, walkin_coverage: 'partial' },
});
const batch = (id, status, extra = {}) => ({
    id: String(id), branch_id: 901, showroom_code: 'QA1', showroom_name: 'Synthetic One', showroom_closed: false,
    file_name: `qa1-register-${id}.csv`, file_bytes: 2048, status, identity_rule: 'showroom_date_mobile', identity: 'Showroom + visit date + mobile number',
    contract_version: 'reception-register-v1', mapping: { visit_date: 'Date', visitor_mobile: 'Mobile' },
    counts: { total_rows: 15, valid_rows: 12, error_rows: 2, warning_rows: 1, duplicate_in_file: 1, already_imported_at_stage: 2, customer_linked_rows: 3,
        inserted_rows: status === 'published' ? 10 : null, skipped_existing_rows: status === 'published' ? 2 : null, linked_inserted_rows: status === 'published' ? 3 : null },
    issues_total: 3, first_visit_date: '2026-09-01', last_visit_date: '2026-09-15',
    uploaded_by: { type: 'employee', name: 'Synthetic Manager', role: 'branch_manager' }, created_at: `2026-09-${String(1 + (id % 18)).padStart(2, '0')}T05:30:00.000Z`,
    published_by: status === 'published' ? { type: 'employee', name: 'Synthetic Manager', role: 'branch_manager' } : null,
    published_at: status === 'published' ? '2026-09-16T06:00:00.000Z' : null, publish_attempts: status === 'published' ? 1 : 0,
    failed_at: null, failure: status === 'failed' ? 'Publishing failed. No visit from this file was saved and earlier imports are unchanged. The batch is marked failed: publish it again or discard it.' : null,
    discarded_at: null, discarded_by_name: null, ...extra,
});
const HISTORY = Array.from({ length: 51 }, (_, i) => batch(5000 + i, i === 0 ? 'staged' : i === 1 ? 'failed' : i === 2 ? 'discarded' : 'published'));
const ISSUES = [
    { row: 4, field: 'visit_date', severity: 'error', message: 'Visit date "31-02-2026" is not a date. Write it day first, for example 14-09-2026.' },
    { row: 7, field: 'showroom_code', severity: 'error', message: 'Unknown showroom code "XYZ".' },
    { row: 9, field: null, severity: 'duplicate', message: 'Same visit as file row 2; it is imported once.' },
];
const PREVIEW_ISSUES = Array.from({ length: 20 }, (_, i) => ({ row: 2 + i, field: 'visit_time', severity: 'warning', message: `Time "later ${i}" is not a time; the visit is imported without a time.` }));
const preview = (mapping) => ({
    persisted: false, storage: 'ok', contract: CONTRACT, branch: SHOWROOMS[0],
    file: { name: 'register.csv', bytes: 64, sha256: 'a'.repeat(64), sheet_name: 'Sheet1', header_row: 1,
        headers: [{ name: 'Date', column: 'A', samples: ['05-09-2026'] }, { name: 'Mobile', column: 'B', samples: ['09876543210'] }, { name: 'Name', column: 'C', samples: ['Asha'] }] },
    mapping: mapping || { visit_date: 'Date', visit_time: null, showroom_code: null, register_serial: null, visitor_name: 'Name', visitor_mobile: 'Mobile', customer_code: null, outcome: null },
    mapping_source: mapping ? 'chosen' : 'suggested', missing_fields: [], identity_rule: 'showroom_date_mobile', identity: 'Showroom + visit date + mobile number', ready: true,
    counts: { total_rows: 22, valid_rows: 21, error_rows: 1, warning_rows: 20, duplicate_in_file: 0, customer_linked: 0, already_imported: 14,
        already_imported_other_rule: 3, new_visits: 7 },
    first_visit_date: '2026-09-05', last_visit_date: '2026-09-06', issues: PREVIEW_ISSUES, issues_total: 20,
    sample_rows: Array.from({ length: 15 }, (_, i) => ({ row: 2 + i, visit_date: '2026-09-05', visit_time: null, source_serial: null, visitor_name: `Visitor ${i + 1}`,
        visitor_mobile: `0987654${String(3200 + i)}`, customer_code: null, customer_linked: false, outcome: null,
        status: i < 7 ? 'new' : i < 10 ? 'already_imported_other_rule' : 'already_imported' })),
});

const report = { checks: [], pageErrors: [], unexpectedWrites: [], writes: [], phoneLayout: [] };
const requests = [];
const state = { metrics: 'ok', user: null };
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const handle = async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api')) {
        if (url.origin === new URL(base).origin) return route.continue();
        return route.abort();
    }
    const live = answerLiveEvents(route); if (live) return live;
    const endpoint = url.pathname.replace(/^\/api/, '');
    const method = request.method();
    requests.push({ method, endpoint, search: url.search });
    const admin = ['super_admin', 'admin'].includes(state.user?.role);
    if (endpoint === '/auth/me') return json(route, { user: state.user });
    if (endpoint === '/crm/visits/options') return json(route, { storage: 'ok', contract: CONTRACT, showrooms: admin ? SHOWROOMS : [SHOWROOMS[0]],
        statuses: ['staged', 'published', 'failed', 'discarded'], conversion_visible: admin, conversion_window_days: 7, limits: { max_file_bytes: 5242880, max_rows: 20000 } });
    if (endpoint === '/crm/visits/metrics') return state.metrics === 'error' ? json(route, { message: 'Synthetic failure' }, 500) : json(route, metrics(admin));
    if (endpoint === '/crm/visits/imports' && method === 'GET') {
        const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
        return json(route, { storage: 'ok', rows: HISTORY.slice((page - 1) * 50, page * 50), total: HISTORY.length, page, perPage: 50, pages: Math.max(1, Math.ceil(HISTORY.length / 50)) });
    }
    const detail = /^\/crm\/visits\/imports\/(\d+)$/.exec(endpoint);
    if (detail && method === 'GET') {
        const id = Number(detail[1]);
        const row = HISTORY.find((entry) => Number(entry.id) === id) || batch(id, state.published?.has(id) ? 'published' : 'staged');
        const current = state.published?.has(id) ? batch(id, 'published') : row;
        return json(route, { storage: 'ok', batch: current, issues: { rows: ISSUES, total: 3, all_issues: 3, page: 1, perPage: 50, pages: 1 } });
    }
    if (endpoint === '/crm/visits/imports/preview' && method === 'POST') {
        const body = request.postDataBuffer()?.toString('utf8') || '';
        report.writes.push({ endpoint, branch: /name="branchId"\r\n\r\n(\d+)/.exec(body)?.[1], hasMapping: body.includes('name="mapping"') });
        const mapping = /name="mapping"\r\n\r\n(\{[^\r]*\})/.exec(body)?.[1];
        return json(route, preview(mapping ? JSON.parse(mapping) : null));
    }
    if (endpoint === '/crm/visits/imports' && method === 'POST') {
        const body = request.postDataBuffer()?.toString('utf8') || '';
        const requestKey = /name="requestKey"\r\n\r\n([^\r]+)/.exec(body)?.[1];
        report.writes.push({ endpoint, requestKey, hasMapping: body.includes('name="mapping"') });
        return json(route, { batch: batch(6001, 'staged'), replayed: false, reused: false }, 201);
    }
    const publish = /^\/crm\/visits\/imports\/(\d+)\/publish$/.exec(endpoint);
    if (publish && method === 'POST') {
        const bodyJson = request.postDataJSON();
        report.writes.push({ endpoint, requestKey: bodyJson.requestKey });
        state.published = state.published || new Set();
        state.published.add(Number(publish[1]));
        return json(route, { batch: batch(Number(publish[1]), 'published'), replayed: false });
    }
    if (method !== 'GET') { report.unexpectedWrites.push({ method, endpoint }); return json(route, { message: 'Unexpected write' }, 500); }
    return json(route, { rows: [], total: 0, pages: 0, page: 1, perPage: 50, data: [] });
};

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let context; let page;
const open = async (user) => {
    if (context) await context.close();
    state.user = user;
    context = await browser.newContext();
    await context.addInitScript((u) => { localStorage.setItem('sunaar.token', 'reception-visits-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(u)); }, user);
    await context.route('**/*', handle);
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
};
const noOverflow = async (label) => {
    const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
    assert.ok(widths.scroll <= widths.inner, `${label}: overflow ${widths.scroll} > ${widths.inner}`);
};
/* Batch 18 (anvatrix): each KPI is a Stat (.ax-stat: eyebrow label, value, caption); the showroom table and the
   import history are RecordList cards inside their Sections; each Pager is a navigation named "Pagination"; the
   drawers are dialogs named by their title. */
const stat = (label) => page.locator('section.crx-kpi-slot .ax-stat').filter({ has: page.locator('.ax-stat-eyebrow').getByText(label, { exact: true }) });
const kpi = (label) => stat(label).locator('.ax-stat-value');
const showroomCard = (code) => page.locator('#rv-showrooms').locator('.ax-list-card').filter({ has: page.locator('.ax-list-meta').getByText(code, { exact: true }) });
const historyPager = () => page.locator('#rv-history').getByRole('navigation', { name: 'Pagination', exact: true });
const ADMIN = { id: 1, role: 'super_admin', account_type: 'admin', full_name: 'QA Admin', branch_ids: [] };
const BM = { id: 2, role: 'branch_manager', account_type: 'employee', full_name: 'QA Manager', emp_code: 1, branch_ids: [901] };
const MANAGER = { id: 3, role: 'manager', account_type: 'employee', full_name: 'QA Floor', emp_code: 2, branch_ids: [901] };

try {
    await open(ADMIN);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/crm/reception-visits`);
    await kpi('Walk-in Visits').filter({ hasText: /^120$/ }).waitFor();
    assert.equal(await kpi('Same-day Purchase').innerText(), '33.3%');
    assert.equal(await kpi('7-day Purchase').innerText(), '66.7%');
    const qa2 = showroomCard('QA2');
    assert.match(await qa2.innerText(), /No import for this period/);
    assert.match(await qa2.innerText(), /No data/);
    assert.doesNotMatch(await qa2.innerText(), /\b0\b/, 'a showroom without an import never shows 0');
    await page.getByText('No reception register imported for QA2', { exact: false }).waitFor();
    await page.getByText('QA1 is only partly imported for this period', { exact: false }).waitFor();
    const qa1 = showroomCard('QA1');
    assert.match(await qa1.innerText(), /Partial: imported 01.Sep.2026 . 15.Sep.2026 \(15 of 19 days\)/);
    const qa4 = showroomCard('QA4');
    assert.match(await qa4.innerText(), /No sales recorded: no register expected/);
    assert.doesNotMatch(await page.locator('section.crx-kpi-slot').innerText(), /QA4/);
    assert.match(await stat('Walk-in Visits').innerText(), /Partial figure · 0 of 2 showrooms fully imported/);
    assert.ok(await page.getByRole('link', { name: 'Reception Visits' }).count() >= 1, 'sidebar item for admin');
    report.checks.push('admin KPIs, partial coverage with in-period ranges, not-expected warehouse, No data for a showroom without import, sidebar');
    if (process.env.SHOT_DIR) {
        await page.locator('#rv-showrooms').screenshot({ path: path.join(process.env.SHOT_DIR, 'fix-showrooms-1440.png') });
        await page.locator('section.crx-kpi-slot').screenshot({ path: path.join(process.env.SHOT_DIR, 'fix-kpis-1440.png') });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(300);
        await page.locator('#rv-showrooms').screenshot({ path: path.join(process.env.SHOT_DIR, 'fix-showrooms-390.png') });
        await page.setViewportSize({ width: 1440, height: 900 });
    }

    const history = page.locator('#rv-history');
    await history.getByText('qa1-register-5000.csv').first().waitFor();
    assert.equal(await history.locator('.ax-list-card').count(), 50, 'fixed 50 per page');
    await historyPager().getByRole('button', { name: 'Next page' }).click();
    await history.getByText('qa1-register-5050.csv').first().waitFor();
    assert.ok(requests.some((r) => r.endpoint === '/crm/visits/imports' && /page=2/.test(r.search)));
    await historyPager().getByRole('button', { name: 'First page' }).click();
    await history.getByText('qa1-register-5000.csv').first().waitFor();
    report.checks.push('history fixed-50 pagination');

    /* A deep link to page 2 stays on page 2 (no reset on mount). */
    requests.length = 0;
    await page.goto(`${base}/crm/reception-visits?page=2`);
    await history.getByText('qa1-register-5050.csv').first().waitFor();
    await page.waitForTimeout(400);
    assert.match(page.url(), /[?&]page=2\b/, 'the URL keeps page=2');
    const historyCalls = requests.filter((r) => r.endpoint === '/crm/visits/imports' && r.method === 'GET');
    assert.ok(historyCalls.length >= 1 && historyCalls.every((r) => /page=2/.test(r.search)), `history requested only page 2: ${historyCalls.map((r) => r.search).join(' ')}`);
    await historyPager().getByRole('button', { name: 'First page' }).click();
    await history.getByText('qa1-register-5000.csv').first().waitFor();
    report.checks.push('history deep link ?page=2 is kept');

    /* The import's card opens to its Review action (a staged import). */
    const importCard = history.locator('.ax-list-card').filter({ hasText: 'qa1-register-5000.csv' });
    await importCard.locator('button.ax-list-head').click();
    await importCard.locator('.ax-list-actions').getByRole('button', { name: 'Review', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'qa1-register-5000.csv', exact: true });
    await drawer.getByText('Unknown showroom code "XYZ".').waitFor();
    await drawer.getByRole('button', { name: 'Publish visits', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByText('Publish visits to QA1?').waitFor();
    await dialog.getByRole('button', { name: 'Publish visits' }).click();
    await page.getByText('Published QA1: 10 new visits · 2 already imported.').waitFor();
    const publishes = report.writes.filter((w) => w.endpoint.endsWith('/publish'));
    assert.equal(publishes.length, 1);
    assert.match(publishes[0].requestKey, /^[A-Za-z0-9_-]{16,100}$/);
    await drawer.getByRole('button', { name: 'Close' }).last().waitFor();
    await drawer.getByRole('button', { name: 'Close' }).last().click();
    report.checks.push('review drawer publish through ConfirmDialog with a request key');

    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(150);
        await noOverflow(`admin ${width}`);
    }
    report.checks.push('no page overflow 360-1920');

    /* Phone layout (owner, 24-Sep-2026): the admin page - KPIs, showroom
       cards, the import history with a card opened - at 360 / 390 / 430 on a
       touch screen (helpers/mobile-probe.mjs). */
    await sweepPhoneAll(page, 'reception-visits admin', {
        results: report.phoneLayout,
        shots: evidence || null,
        open: async () => {
            await page.goto(`${base}/crm/reception-visits`);
            await kpi('Walk-in Visits').filter({ hasText: /^120$/ }).waitFor();
            const card = page.locator('#rv-history .ax-list-card').filter({ hasText: 'qa1-register-5000.csv' });
            await card.locator('button.ax-list-head').click();
            await card.locator('.ax-list-actions').getByRole('button', { name: 'Review', exact: true }).waitFor();
        },
    });
    report.checks.push('phone layout probe (admin) at 360 / 390 / 430');

    state.metrics = 'error';
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${base}/crm/reception-visits`);
    await page.getByText('Walk-in figures could not load', { exact: true }).waitFor();
    assert.doesNotMatch(await page.locator('section.crx-kpi-slot').innerText(), /\d/, 'no figure while metrics failed');
    assert.equal(await page.locator('section.crx-kpi-slot .ax-stat').count(), 0, 'no KPI card while metrics failed');
    state.metrics = 'ok';
    report.checks.push('metrics error shows one banner, no figures');

    await open(BM);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}/crm/reception-visits`);
    await kpi('Walk-in Visits').filter({ hasText: /^120$/ }).waitFor();
    assert.equal(await page.locator('section.crx-kpi-slot .ax-stat').count(), 2, 'no conversion KPIs below admin');
    await page.getByText('Walk-in conversion is visible to admin and above.').waitFor();
    /* Below 905px the PageHeader primary action is docked in the phone action bar. */
    await page.getByRole('button', { name: 'Import register' }).filter({ visible: true }).click();
    const importDrawer = page.getByRole('dialog', { name: 'Import Reception Register', exact: true });
    await importDrawer.getByText('1. Showroom and File').waitFor();
    await importDrawer.locator('input[type=file]').setInputFiles({ name: 'register.csv', mimeType: 'text/csv', buffer: Buffer.from('Date,Mobile,Name\n05-09-2026,09876543210,Asha\n') });
    await importDrawer.getByText('3. Check').waitFor();
    await importDrawer.getByText('Rows in file').waitFor();
    const previewWrite = report.writes.find((w) => w.endpoint === '/crm/visits/imports/preview');
    assert.deepEqual(previewWrite, { endpoint: '/crm/visits/imports/preview', branch: '901', hasMapping: false }, 'first check has no mapping (suggested)');
    assert.equal(await importDrawer.getByRole('navigation', { name: 'Pagination', exact: true }).count(), 1, 'the rows to check carry the one pager');
    await importDrawer.getByText('14 (3 under the other identity rule)').waitFor();
    assert.ok(await importDrawer.getByText('Already imported (other identity rule)').count() >= 1, 'sample rows name the other identity rule');
    await page.keyboard.press('Escape');
    await page.getByRole('alertdialog').getByText('Discard this register?').waitFor();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing' }).click();
    await noOverflow('import drawer 390');
    await importDrawer.getByRole('button', { name: 'Stage 21 rows' }).click();
    await page.getByText('Staged. Check the counts, then publish.').waitFor();
    const stageWrite = report.writes.find((w) => w.endpoint === '/crm/visits/imports');
    assert.match(stageWrite.requestKey, /^[A-Za-z0-9_-]{16,100}$/);
    assert.equal(stageWrite.hasMapping, true);
    await page.getByRole('dialog', { name: 'qa1-register-6001.csv', exact: true }).getByRole('button', { name: 'Publish visits', exact: true }).waitFor();
    report.checks.push('branch manager: no conversion, import drawer check + isDirty guard + stage opens review');

    /* Phone layout: the branch manager's page and its Import drawer. The
       drawer covers the page on purpose, so it skips the floating check.
       Nothing is uploaded: each width reloads the page. */
    for (const [label, ready, checks] of [
        ['manager', async () => {}],
        ['import drawer', async () => {
            await page.getByRole('button', { name: 'Import register' }).filter({ visible: true }).click();
            await page.getByRole('dialog', { name: 'Import Reception Register', exact: true }).getByText('1. Showroom and File').waitFor();
        }, DIALOG_CHECKS],
    ]) {
        await sweepPhoneAll(page, `reception-visits ${label}`, {
            results: report.phoneLayout,
            shots: evidence || null,
            ...(checks ? { checks } : {}),
            open: async () => {
                await page.goto(`${base}/crm/reception-visits`);
                await kpi('Walk-in Visits').filter({ hasText: /^120$/ }).waitFor();
                await ready();
            },
        });
    }
    report.checks.push('phone layout probe (branch manager) at 360 / 390 / 430');

    await open(MANAGER);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${base}/crm/reception-visits`);
    await page.waitForURL(/\/unauthorized/);
    assert.equal(await page.getByRole('link', { name: 'Reception Visits' }).count(), 0, 'no sidebar item for manager');
    report.checks.push('manager refused and no sidebar item');

    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.unexpectedWrites, [], 'only the ticket POST and the reception writes under test are allowed');
    report.ok = true;
    console.log(JSON.stringify({ ok: true, checks: report.checks, writes: report.writes.length }, null, 2));
} catch (error) {
    report.ok = false;
    report.failure = error.message;
    console.log(JSON.stringify({ ok: false, error: error.message, checks: report.checks, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites }, null, 2));
    if (page) {
        report.failureUrl = page.url();
        const body = await page.locator('body').innerText().catch(() => '');
        report.failureBody = body.slice(0, 4000);
        console.log(body.slice(0, 3000));
        if (evidence) {
            await fs.mkdir(evidence, { recursive: true });
            await page.screenshot({ path: path.join(evidence, 'reception-visits-failure.png'), fullPage: true }).catch(() => {});
        }
    }
    process.exitCode = 1;
} finally {
    if (evidence) {
        await fs.mkdir(evidence, { recursive: true });
        await fs.writeFile(path.join(evidence, 'reception-visits-browser.json'), JSON.stringify({ ...report, requests: requests.length }, null, 2));
    }
    await browser.close();
}
