/* GAP-15 — the Customer Directory Download button (owner decision
 * 20-Sep-2026, batch 14: "add a Download button so a filtered segment (Kitty
 * status, salesperson, any on-screen filter) can leave the screen as a file";
 * export rights = view rights, same masking, standard Report-info preamble
 * naming the filters and the history window).
 *
 * What this proves, with nothing reaching a backend:
 *   1. The button is on the directory toolbar, and is refused while the scope
 *      holds no customer — an empty file is never produced.
 *   2. A filtered segment downloads the WHOLE segment, not the visible page:
 *      the export reads every page of the APPLIED criteria and marks each read
 *      as an export, so the server can give it the bounded export page.
 *   3. The file carries the standard Report-info preamble, naming every
 *      filter applied (Kitty status and relationship owner included) AND the
 *      history window the purchase figures rest on.
 *   4. Masking is the screen's: a role whose contacts are masked gets the
 *      masked value in the file, never the real mobile.
 *   5. Identifiers survive a spreadsheet: customer code, showroom code and
 *      mobile are written as text cells, so leading zeros are kept.
 *   6. Read-only: only the realtime ticket POST may leave the page.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir, clearStaleFailure } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'customer-directory-export-failure.png');
await assertFixtureServer(base);

/* A manager: the server masks contacts for this role, so the file must too. */
const user = { id: 999996, role: 'manager', account_type: 'employee', full_name: 'Directory QA Fixture', branch_ids: [7] };
const SHOWROOMS = [{ branch_id: 7, code: 'S07', name: 'Synthetic showroom' }];
const OWNERS = [{ rso_emp_code: 101, rso_name: 'Asha' }];
/* A Kitty-status + owner segment: 75 customers, so a fixed-50 page would need
   two reads and the export can be seen looping the whole segment. */
const SEGMENT_TOTAL = 75;
const ALL_TOTAL = 100;
const AS_OF = '2026-09-20';

const customer = (n) => ({
    unique_customer_id: `7/${String(n).padStart(4, '0')}`,
    id: 1000 + n,
    customer_id: String(n).padStart(4, '0'),
    customer_name: `Directory customer ${n}`,
    branch_id: 7, branch_code: 'S07', branch_name: 'Synthetic showroom',
    /* Masked exactly as the server masks it for a manager. */
    mobile: '98XXXXXX42', email: 'd••••@example.com',
    rso_name: 'Asha', rso_emp_code: 101,
    contact_restriction: n === 1 ? { restricted: true, restriction: 'do_not_contact', reason: 'Asked to stop' } : { restricted: false, restriction: 'allowed', reason: null },
    cohort: 'existing', inactivity_bucket: 'months_3_6', inactivity_reason: null,
    history_start: '2020-01-01', coverage_complete: true,
    last_qualifying_purchase: '2026-05-05', eligible_bill_count: 3, eligible_net: '4500.00',
    bill_count: 3, net_value: '4500.00', last_bill: '2026-05-05',
    kitty_status: 'active', kitty_accounts: 1, manual_kitty_accounts: 0, manual_bill_count: 0,
    callback_state: 'none', next_callback_at: null, next_callback_source: null, next_scheme_callback_date: null,
    last_outcome: null, last_outcome_at: null, last_outcome_source: null,
    next_occasion_date: null, next_occasion_type: null, days_until: null,
    match_rank: 2, match_type: 'text', shared_mobile_records: 0,
});

/* The server side of the export page size lives in
   backend/src/services/crmCustomer.service.js, which this group does not own,
   so the directory list is still clamped to the operational 50 there. The
   fixture therefore runs BOTH servers: `honoursExport = false` is the server
   as it is today (every page 50, whatever the client asks for) and `true` is
   the server once that page-size change lands. The client must be correct
   under both — a complete, identical file either way — and must always ASK
   for the bounded page, which is what makes the download one read instead of
   one per fifty customers the moment the server honours it. */
let honoursExport = false;
const directoryResponse = (params) => {
    const page = Number(params.get('page')) || 1;
    const exporting = params.get('export') === '1';
    const asked = Number(params.get('perPage'));
    const perPage = exporting && honoursExport
        ? Math.min(Number.isFinite(asked) && asked > 0 ? Math.trunc(asked) : 1000, 1000)
        : 50;
    const segmented = params.get('kittyStatus') === 'active' || Boolean(params.get('ownerEmpCode'));
    const empty = params.get('kittyStatus') === 'none';
    const total = empty ? 0 : (segmented ? SEGMENT_TOTAL : ALL_TOTAL);
    const first = (page - 1) * perPage + 1;
    const rows = Array.from({ length: Math.max(0, Math.min(perPage, total - first + 1)) }, (unused, index) => customer(first + index));
    return {
        rows, total, page, perPage, pages: Math.ceil(total / perPage) || 0,
        access_scope: 'authorized_showrooms',
        contact_masked: true, contact_search: 'exact_only',
        coverage_available: false, link_review_available: false,
        link_overrides: 'ok',
        filters: {
            q: params.get('q') || '', branchIds: [], ownerEmpCode: params.get('ownerEmpCode') || null,
            cohort: params.get('cohort') || 'all', inactivity: params.get('inactivity') || 'all',
            kittyStatus: params.get('kittyStatus') || 'all', callback: 'all', outcome: 'all', occasion: 'all',
            sort: 'name', dir: '',
        },
        exact_match_count: null, search_basis: null, unlinked_bill_matches: null,
        history_basis: 'all_available_linked_records',
        purchase_history_basis: 'observed_sale_line_value_including_tax',
        purchase_history_as_of: AS_OF,
        cohort_period: { from: '2026-04-01', to: AS_OF, basis: 'first_observed_qualifying_purchase_in_financial_year_to_date' },
        inactivity: {
            basis: 'last_observed_qualifying_purchase', as_of: AS_OF,
            thresholds: { months_3: '2026-06-20', months_6: '2026-03-20', months_12: '2025-09-20' },
            history_start_config: 'configured',
        },
        callback_source: 'ok',
        callback_basis: { timezone: 'Asia/Kolkata', scheme_register_month: '2026-09' },
        sections: { linked_bills: 'ok', purchase_history: 'ok', callbacks: 'ok', last_outcome: 'ok', unlinked_bill_matches: 'not_requested' },
    };
};

const report = { fixtureOnly: true, checks: [], pageErrors: [], requests: [], unexpectedWrites: [], blockedExternal: [], phoneLayout: [] };
const check = (name, detail) => report.checks.push({ name, detail });

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext();
    await context.addInitScript((fixtureUser) => {
        localStorage.setItem('sunaar.token', 'isolated-directory-export-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
        /* Capture what a CSV download would contain, without leaving the page. */
        window.__downloads = [];
        const createObjectURL = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
            try { blob.text().then((text) => window.__downloads.push(text)); } catch { /* not a Blob */ }
            return createObjectURL(blob);
        };
    }, user);

    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin);
            return route.abort();
        }
        const live = answerLiveEvents(route);
        if (live) return live;
        if (!['GET', 'HEAD'].includes(request.method())) {
            report.unexpectedWrites.push({ method: request.method(), endpoint: url.pathname.slice(4) });
            return route.fulfill({ status: 405, json: { message: 'Synthetic fixture refuses unexpected writes' } });
        }
        const endpoint = url.pathname.slice(4);
        if (endpoint === '/auth/me') return route.fulfill({ status: 200, json: { user } });
        if (endpoint === '/crm/customers/filter-options') {
            return route.fulfill({ status: 200, json: { showrooms: SHOWROOMS, owners: OWNERS, access_scope: 'authorized_showrooms',
                cohort_period: { from: '2026-04-01', to: AS_OF }, sections: { showrooms: 'ok', owners: 'ok' } } });
        }
        if (endpoint === '/crm/customers') {
            report.requests.push({ endpoint: 'directory', ...Object.fromEntries(url.searchParams) });
            return route.fulfill({ status: 200, json: directoryResponse(url.searchParams) });
        }
        return route.fulfill({ status: 200, json: { rows: [], total: 0, pages: 0, page: 1, perPage: 50 } });
    });

    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    await page.goto(`${base}/crm/customers`);
    const download = page.getByRole('button', { name: 'Download CSV', exact: true });
    await download.waitFor();
    await page.getByText('Directory customer 1', { exact: true }).first().waitFor();
    check('button-present', true);

    /* 1) An empty scope offers nothing to download. */
    await page.getByLabel('Kitty status').click();
    await page.getByRole('option', { name: 'No Kitty account', exact: true }).click();
    await page.waitForFunction(() => document.body.innerText.includes('No customer'), null, { timeout: 20000 })
        .catch(() => {});
    await page.waitForFunction(() => {
        const button = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Download CSV');
        return button && button.disabled;
    }, null, { timeout: 20000 });
    check('empty-scope-disabled', true);

    /* 2) A real segment: Kitty status + relationship owner. */
    await page.getByLabel('Kitty status').click();
    await page.getByRole('option', { name: 'Active Kitty', exact: true }).click();
    await page.getByLabel('Relationship owner').click();
    await page.getByRole('option', { name: /^Asha/ }).click();
    await page.waitForFunction(() => {
        const button = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Download CSV');
        return button && !button.disabled;
    }, null, { timeout: 20000 });

    const runDownload = async () => {
        const before = report.requests.length;
        const had = await page.evaluate(() => window.__downloads.length);
        await download.click();
        await page.waitForFunction((count) => window.__downloads.length > count, had, { timeout: 30000 });
        return {
            csv: await page.evaluate((index) => window.__downloads[index], had),
            reads: report.requests.slice(before).filter((entry) => entry.endpoint === 'directory'),
        };
    };

    /* (a) The server as it is today: the directory list is still clamped to
           the operational 50, so the loop takes two reads — and the file is
           still complete and correct. */
    const clamped = await runDownload();
    assert.equal(clamped.reads.length, Math.ceil(SEGMENT_TOTAL / 50),
        'against a server that clamps to 50 the loop still walks the whole segment');

    /* (b) The same client against a server that honours the export page: ONE
           read for the whole segment. */
    honoursExport = true;
    const bounded = await runDownload();
    const exportReads = bounded.reads;
    const csv = bounded.csv;
    assert.equal(exportReads.length, 1, 'once the server honours the export page the whole segment is one read');
    assert.ok(exportReads.length < clamped.reads.length);
    assert.ok(exportReads.length < Math.ceil(SEGMENT_TOTAL / 50),
        `the download made ${exportReads.length} read(s), fewer than the ${Math.ceil(SEGMENT_TOTAL / 50)} a fixed-50 loop needs`);

    for (const reads of [clamped.reads, exportReads]) {
        assert.ok(reads.length > 0, 'the download issued its own reads');
        assert.ok(reads.every((entry) => entry.export === '1'),
            'every download read is marked as an export, so the server may give it the bounded page');
        assert.ok(reads.every((entry) => Number(entry.perPage) === 1000),
            'the client always asks for the bounded export page, never the screen\u2019s 50');
        assert.ok(reads.every((entry) => entry.kittyStatus === 'active' && entry.ownerEmpCode === '101'),
            'the download follows the APPLIED segment, not a draft or the unfiltered list');
    }
    /* The file itself must not depend on how many pages it took. */
    const withoutStamp = (text) => text.split('\n').filter((line) => !line.startsWith('# Generated at,')).join('\n');
    assert.equal(withoutStamp(csv), withoutStamp(clamped.csv),
        'the file is identical however many pages the server needed');
    check('export-reads', { clamped: clamped.reads.length, bounded: exportReads.length, perPage: exportReads[0].perPage });

    /* 3) The preamble: every filter applied, and the history window. */
    const lines = csv.split('\n');
    const header = lines.findIndex((line) => line.startsWith('Customer ID,'));
    assert.ok(header > 0, 'the table header follows the metadata block');
    const preamble = lines.slice(0, header).join('\n');
    assert.ok(preamble.includes('# Report,Customer directory'), 'the file names the report');
    assert.ok(preamble.includes('# Timezone,Asia/Kolkata'));
    assert.ok(/# Generated at,/.test(preamble));
    assert.ok(preamble.includes(`# As of,${AS_OF}`));
    assert.ok(preamble.includes('# Filter: Kitty status,Active Kitty'), 'the Kitty segment is named');
    assert.ok(preamble.includes('# Filter: Relationship owner,Asha'), 'the salesperson segment is named');
    assert.ok(preamble.includes('# Filter: Showrooms,All active showrooms'));
    assert.ok(preamble.includes('# Filter: Search,None'));
    assert.match(preamble, /# History window,"?All available history through 2026-09-20; inactivity thresholds 2026-06-20 \(3 months\), 2026-03-20 \(6 months\), 2025-09-20 \(12 months\)/,
        'the file states the history window the purchase figures rest on');
    assert.ok(preamble.includes('# Purchase cohort window,'));
    assert.ok(/# Contact,.*masked/.test(preamble), 'the file says the contacts in it are masked');
    assert.ok(preamble.includes(`# Rows,${SEGMENT_TOTAL}`), 'the row count lets a reader check the file against the screen');
    check('preamble', preamble.split('\n').length);

    /* 4 + 5) Every row of the segment; masked contacts; text identifiers. */
    const bodyRows = lines.slice(header + 1).filter((line) => line.trim() !== '');
    assert.equal(bodyRows.length, SEGMENT_TOTAL, 'the whole segment is written, not the visible page');
    /* The browser writes the server's own value: the rows arrive masked for
       this role, so the file is masked. Nothing here can unmask anything. */
    assert.ok(csv.includes('98XXXXXX42'), 'the masked mobile is written exactly as the screen shows it');
    assert.ok(csv.includes('d\u2022\u2022\u2022\u2022@example.com'), 'the masked email too');
    /* csv.js writes a NUMBER-LIKE value in a text column as the Excel text
       literal ="0001", so leading zeros survive; a code carrying letters
       (S07) cannot be read as a number and stays plain. */
    assert.ok(bodyRows[0].startsWith('"=""0001""",Directory customer 1,'),
        `the customer code is a text cell so leading zeros survive: ${bodyRows[0].slice(0, 80)}`);
    assert.ok(bodyRows[0].includes('"=""101"""'), 'the owner emp code is a text cell too');
    assert.ok(bodyRows[0].includes('Do not contact'), 'a do-not-contact customer is labelled, not hidden');
    check('rows', bodyRows.length);

    await page.screenshot({ path: path.join(output, 'customer-directory-export.png'), fullPage: true });

    /* 6) Phone layout (owner, 24-Sep-2026): the directory with its Download
          CSV action and masked contacts at 360 / 390 / 430 on a touch screen
          (helpers/mobile-probe.mjs). */
    await sweepPhoneAll(page, 'customer-directory-export /crm/customers', {
        results: report.phoneLayout,
        shots: output,
        open: async () => {
            await page.goto(`${base}/crm/customers`);
            await page.getByRole('button', { name: 'Download CSV', exact: true }).filter({ visible: true }).first().waitFor();
            await page.getByText('Directory customer 1', { exact: true }).first().waitFor();
        },
    });
    check('phone-layout-probe', [360, 390, 430]);
    assert.deepEqual(report.unexpectedWrites, [], 'the directory is read-only apart from the realtime ticket');
    assert.deepEqual(report.pageErrors, [], 'no page error');
    assert.deepEqual(report.blockedExternal, [], 'nothing left the fixture');
    report.ok = true;
} catch (error) {
    report.ok = false;
    report.error = error.message;
    if (page) await page.screenshot({ path: path.join(output, 'customer-directory-export-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'customer-directory-export.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ fixture: 'customer-directory-export', ok: report.ok, checks: report.checks.length }));
