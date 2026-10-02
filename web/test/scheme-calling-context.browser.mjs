/* Scheme Calling screen fixture: the calling list, an opened account, the
 * summary tabs and the RSO login.
 *
 * Owner request 2-Oct-2026: the page shows only this month's open accounts
 * with a pending installment, in calling order, with the pending amount per
 * showroom and per RSO and each month's collection on tabs of the same page.
 * An opened account is the call form first, then the account facts, the
 * customer's other pending accounts and the earlier calls. The "Purchases and
 * linked records" block (OQ-14, OB-03), the meta line (OB-30) and its stale /
 * failed / none modes left the page with that request, so this fixture no
 * longer drives them; it proves they are gone.
 *
 * SCH-01 (owner decision 25-Sep-2026) still holds: opening the list reads no
 * account; each account is read once, when its card is opened, and one card
 * is open at a time. The read is now the lean call sheet
 * (GET /crm/scheme-calling/:id/calls); the old detail route stays mocked and
 * must not be read at all.
 *
 * Every /api call is answered with synthetic data (scheme-calling-mock.mjs);
 * every other origin is aborted. Nothing is saved: the realtime ticket POST
 * is the one write allowed (helpers/liveEvents.mjs) and any other write
 * fails the run. The owner's screenshots (after-*.png) are written here.
 *
 * Run against a Vite started with SUNAAR_QA_FIXTURE=1 (helpers/qaGuard.mjs):
 *   SUNAAR_QA_NODE_MODULES=<dir with playwright> SUNAAR_QA_BASE=http://127.0.0.1:<port> \
 *     SUNAAR_QA_EVIDENCE_DIR=<dir> node web/test/scheme-calling-context.browser.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { checkAccessibility } from './helpers/axe.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { wrappedLabels } from './helpers/label-lines.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import {
    MONTHS, account, callSheetBody, dayMonthName, dayName, doNotContact, istDay, listBody, monthBack, monthName, rupees,
    siblingOf, summaryBody,
} from './scheme-calling-mock.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'scheme-calling-context-failure.png');
await assertFixtureServer(base);

const empty = { rows: [], total: 0, pages: 0, page: 1, perPage: 15 };
/* An instant on a day `offset` days from today, at an India wall-clock time. */
const at = (offset, time) => `${istDay(offset)}T${time}:00+05:30`;

/* The register an admin sees: thirteen pending accounts of eleven customers
   in three showrooms, in every group of the calling order, and one account
   with nothing pending (it shows only under a customer focus). Sunita Agarwal
   holds three pending accounts; Kavita Singh's has no installment amount, so
   its pending amount cannot be calculated. Neha Bajpai's is at Alambagh, a
   showroom the last refresh did not bring: the server keeps the accounts of
   its last good refresh in the list, as it keeps them on Showroom-wise. */
const ROWS = [
    account({ task_id: 4101, customer_id: '00041', customer_name: 'Sunita Agarwal', mobile: '9000000101', account_number: '1234', installment_amount: 5000,
        pending_installments: 2, paid_installments: 5, call_status: 'payment_promised', call_result: 'connected', customer_outcome: 'payment_promised',
        follow_up_date: istDay(-1), latest_event_id: 9001, remark: 'Will pay after salary on the 1st', last_called_by: 'Asha Verma', last_called_at: at(-3, '10:45') }),
    account({ task_id: 4102, customer_id: '00058', customer_name: 'Rakesh Verma', mobile: '9000000102', account_number: '2207', scheme_group_id: '9', installment_amount: 2000,
        carried_call_status: 'follow_up', carried_follow_up_date: istDay(), carried_remark: 'Call after 6 pm', carried_from_cycle: monthBack(1) }),
    account({ task_id: 4103, customer_id: '00077', customer_name: 'Meena Gupta', mobile: '9000000103', account_number: '1890', scheme_group_id: '7', installment_amount: 2500,
        draw_date: istDay(-1) }),
    account({ task_id: 4104, customer_id: '00102', customer_name: 'Imran Ansari', mobile: '9000000104', account_number: '3051', scheme_group_id: '15', pending_installments: 3,
        paid_installments: 4 }),
    account({ task_id: 4105, customer_id: '00131', customer_name: 'Kavita Singh', mobile: '9000000105', account_number: '0412', scheme_group_id: '4', installment_amount: null,
        pending_installments: 2, paid_installments: 6 }),
    account({ task_id: 4111, customer_id: '00041', customer_name: 'Sunita Agarwal', mobile: '9000000101', account_number: '1300', installment_amount: 2500,
        pending_installments: 2, paid_installments: 3 }),
    account({ task_id: 4112, customer_id: '00041', customer_name: 'Sunita Agarwal', mobile: '9000000101', account_number: '1415', scheme_group_id: '14', installment_amount: 5000 }),
    account({ task_id: 4106, customer_id: '00164', customer_name: 'Deepak Yadav', mobile: '9000000106', account_number: '2764', scheme_group_id: '11', rso_name: 'Rohit Singh',
        rso_emp_code: 187, call_status: 'no_answer', call_result: 'switched_off', latest_event_id: 9002, last_called_by: 'Rohit Singh', last_called_at: at(-1, '16:20') }),
    account({ task_id: 4107, customer_id: '00188', customer_name: 'Farah Siddiqui', mobile: '9000000107', account_number: '0935', scheme_group_id: '6', rso_name: 'Rohit Singh',
        rso_emp_code: 187, installment_amount: 1500, pending_installments: 2, paid_installments: 6, call_status: 'busy', call_result: 'busy', latest_event_id: 9003,
        last_called_by: 'Rohit Singh', last_called_at: at(-1, '16:35') }),
    account({ task_id: 4108, branch_id: 902, showroom_code: 'GMT', customer_id: '00203', customer_name: 'Anil Kapoor', mobile: '9000000108', account_number: '4410',
        scheme_group_id: '3', rso_name: 'Pooja Mishra', rso_emp_code: 204, installment_amount: 3000, call_status: 'follow_up', call_result: 'connected',
        customer_outcome: 'follow_up', follow_up_date: istDay(8), latest_event_id: 9004, remark: 'Out of station till next week', last_called_by: 'Pooja Mishra',
        last_called_at: at(-2, '12:05') }),
    account({ task_id: 4109, branch_id: 902, showroom_code: 'GMT', customer_id: '00231', customer_name: 'Pooja Srivastava', mobile: '9000000109', account_number: '5126',
        scheme_group_id: '8', rso_name: 'Pooja Mishra', rso_emp_code: 204, installment_amount: 2000, call_status: 'paid_resolved', call_result: 'connected',
        customer_outcome: 'paid_resolved', latest_event_id: 9005, remark: 'Paid at the counter today', last_called_by: 'Pooja Mishra', last_called_at: at(0, '09:40') }),
    account({ task_id: 4110, branch_id: 902, showroom_code: 'GMT', customer_id: '00256', customer_name: 'Harish Chandra', mobile: '9000000110', account_number: '6088',
        scheme_group_id: '2', rso_name: null, rso_emp_code: null, pending_installments: 4, paid_installments: 3, contact_restriction: doNotContact }),
    account({ task_id: 4113, customer_id: '00041', customer_name: 'Sunita Agarwal', mobile: '9000000101', account_number: '0998', scheme_group_id: '5', installment_amount: 2500,
        pending_installments: 0, has_pending: false, paid_installments: 11, last_payment_date: istDay(-6) }),
    account({ task_id: 4114, branch_id: 903, showroom_code: 'ALM', customer_id: '00310', customer_name: 'Neha Bajpai', mobile: '9000000114', account_number: '7301',
        scheme_group_id: '10', rso_name: 'Neha Tiwari', rso_emp_code: 310 }),
];

/* Sunita Agarwal's calls on all of her accounts: seven, so the card shows
   five and offers the rest. */
const SUNITA_CALLS = [
    { event_id: 9001, account_number: '1234', call_status: 'payment_promised', call_result: 'connected', customer_outcome: 'payment_promised',
        follow_up_date: istDay(-1), remark: 'Will pay after salary on the 1st', actor_name: 'Asha Verma', created_at: at(-3, '10:45') },
    { event_id: 8990, account_number: '1300', call_status: 'no_answer', call_result: 'no_answer', customer_outcome: null, follow_up_date: null, remark: null,
        actor_name: 'Asha Verma', created_at: at(-5, '11:30') },
    { event_id: 8975, account_number: '1234', call_status: 'busy', call_result: 'busy', customer_outcome: null, follow_up_date: null, remark: null,
        actor_name: 'Asha Verma', created_at: at(-9, '17:10') },
    { event_id: 8950, account_number: '1415', call_status: 'follow_up', call_result: 'connected', customer_outcome: 'follow_up', follow_up_date: istDay(-30),
        remark: 'Asked to call next week', actor_name: 'Rohit Singh', created_at: at(-36, '12:00') },
    { event_id: 8901, account_number: '1234', call_status: 'paid_resolved', call_result: null, customer_outcome: 'paid_resolved', follow_up_date: null,
        remark: 'Paid at the counter', actor_name: 'Asha Verma', created_at: at(-40, '13:25') },
    { event_id: 8850, account_number: '1234', call_status: 'no_answer', call_result: 'switched_off', customer_outcome: null, follow_up_date: null, remark: null,
        actor_name: 'Asha Verma', created_at: at(-44, '10:05') },
    { event_id: 8800, account_number: '1300', call_status: 'paid_resolved', call_result: 'connected', customer_outcome: 'paid_resolved', follow_up_date: null,
        remark: null, actor_name: 'Rohit Singh', created_at: at(-70, '15:45') },
];

const USERS = {
    admin: { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin', branch_ids: [] },
    /* An RSO login: own accounts only, and "My summary" in place of the two summary tabs. */
    rso: { id: 999153, role: 'user', account_type: 'employee', full_name: 'Asha Verma', role_display: 'RSO', emp_code: 153, branch_ids: [901] },
    /* An RSO login with no employee code: the register cannot tell which accounts are theirs. */
    unresolved: { id: 999154, role: 'user', account_type: 'employee', full_name: 'New Joiner', role_display: 'RSO', emp_code: null, branch_ids: [901] },
};
const SHOWROOM_OPTIONS = [
    { branch_id: 901, showroom_code: 'CHK', name: 'Chowk', coverage_state: 'covered' },
    { branch_id: 902, showroom_code: 'GMT', name: 'Gomti Nagar', coverage_state: 'covered' },
    { branch_id: 903, showroom_code: 'ALM', name: 'Alambagh', coverage_state: 'missing' },
    { branch_id: 904, showroom_code: 'HZG', name: 'Hazratganj', coverage_state: 'missing' },
    { branch_id: 905, showroom_code: 'IND', name: 'Indira Nagar', coverage_state: 'covered' },
];
const RSO_OPTIONS = [
    { branch_id: 901, showroom_code: 'CHK', rso_emp_code: 153, rso_name: 'Asha Verma' },
    { branch_id: 901, showroom_code: 'CHK', rso_emp_code: 187, rso_name: 'Rohit Singh' },
    { branch_id: 902, showroom_code: 'GMT', rso_emp_code: 204, rso_name: 'Pooja Mishra' },
    { branch_id: 902, showroom_code: 'GMT', rso_emp_code: 221, rso_name: 'Imran Khan' },
];
/* What each login may see, as the server scopes it. */
const VIEWS = {
    admin: {
        rows: ROWS,
        options: { showrooms: SHOWROOM_OPTIONS, rsos: RSO_OPTIONS },
        list: {
            scope: { kind: 'all', rso_emp_code: null, resolved: true },
            coverage: { eligibleShowrooms: 5, coveredShowrooms: 3, missingShowrooms: [{ id: 903, code: 'ALM' }, { id: 904, code: 'HZG' }], complete: false },
        },
        summary: 'all',
    },
    rso: {
        rows: ROWS.filter((item) => item.branch_id === 901 && item.rso_emp_code === 153),
        options: { showrooms: SHOWROOM_OPTIONS.slice(0, 1), rsos: [] },
        list: { scope: { kind: 'own', rso_emp_code: 153, resolved: true } },
        summary: 'own',
    },
    unresolved: {
        rows: [],
        options: { showrooms: SHOWROOM_OPTIONS.slice(0, 1), rsos: [] },
        list: { scope: { kind: 'own', rso_emp_code: null, resolved: false } },
        summary: 'unresolved',
    },
};

/* Every RSO login carries the Shell's walking strip above the page
   (GET /floor/me), so the phone checks measure the page under it. */
const FLOOR_ME = { branchId: 901, rosterMarked: true, anyonePresent: true, present: true, inVisit: false, nextName: 'Rohit Singh', ahead: 2, walkingCount: 3,
    yours: null, nextTurn: null, gateNext: null, missed: [], openVisit: null };

const NO_EMPLOYEE_CODE = 'Your login has no employee code, so your Kitty accounts cannot be identified. Ask your manager to add it.';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = {
    fixtureOnly: true, checks: [], pageErrors: [], unexpectedWrites: [], blockedExternal: [], requests: [], callSheetReads: 0, callSheetReadsByTask: {},
    detailReads: 0, summaryReads: 0, phoneLayout: [], accessibility: [], shots: [],
};
let lastPage = null;
try {
    /* One signed-in browser context per login. Every context answers /api
       from the same synthetic register, scoped the way the server scopes it. */
    const openSession = async (kind, { viewport = { width: 1440, height: 900 }, touch = false, scale = 1 } = {}) => {
        const view = VIEWS[kind];
        const user = USERS[kind];
        const context = await browser.newContext({ viewport, hasTouch: touch, deviceScaleFactor: scale });
        await context.addInitScript(({ sessionUser, origin }) => {
            if (window.location.origin !== origin) return;
            localStorage.setItem('sunaar.token', 'isolated-scheme-calling-context-fixture');
            localStorage.setItem('sunaar.user', JSON.stringify(sessionUser));
            localStorage.setItem('sunaar-theme', 'light');
            window.__downloads = [];
            const createObjectURL = URL.createObjectURL.bind(URL);
            URL.createObjectURL = (blob) => {
                try { blob.text().then((text) => window.__downloads.push(text)); } catch { /* not a Blob */ }
                return createObjectURL(blob);
            };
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
                return route.fulfill({ status: 500, json: { message: 'Unexpected write in the Scheme Calling screen fixture.' } });
            }
            if (endpoint.startsWith('/crm/scheme-calling')) report.requests.push({ login: kind, endpoint, ...Object.fromEntries(url.searchParams) });
            let data = empty;
            if (endpoint === '/auth/me') data = { user };
            if (endpoint === '/floor/me') data = FLOOR_ME;
            if (endpoint === '/crm/scheme-calling/filter-options') {
                data = { cycleMonth: MONTHS[0], ...view.options, cycles: [MONTHS[0]], callStatuses: [], dueStatuses: [], callbackStatuses: ['due_today', 'overdue'] };
            }
            if (endpoint === '/crm/scheme-calling') data = listBody(view.rows, url.searchParams, view.list);
            if (endpoint === '/crm/scheme-calling/summary') {
                report.summaryReads += 1;
                data = summaryBody(view.summary);
            }
            const sheet = /^\/crm\/scheme-calling\/(\d+)\/calls$/.exec(endpoint);
            const sheetTask = sheet ? view.rows.find((item) => item.task_id === Number(sheet[1])) : null;
            if (sheetTask) {
                report.callSheetReads += 1;
                report.callSheetReadsByTask[sheetTask.task_id] = (report.callSheetReadsByTask[sheetTask.task_id] || 0) + 1;
                const sunita = sheetTask.customer_id === '00041';
                data = callSheetBody(sheetTask, sunita ? {
                    call_history: SUNITA_CALLS,
                    siblings: view.rows.filter((item) => item.customer_id === '00041' && item.task_id !== sheetTask.task_id && item.pending_installments > 0).map(siblingOf),
                    customer360: true,
                } : {});
            }
            /* The account profile the page read before 2-Oct-2026. It is still
               served, so a page that went back to it would be counted. */
            const detail = /^\/crm\/scheme-calling\/(\d+)$/.exec(endpoint);
            const detailTask = detail ? ROWS.find((item) => item.task_id === Number(detail[1])) : null;
            if (detailTask) {
                report.detailReads += 1;
                data = { task: detailTask, accounts: [], call_history: [], customer_profile: null, contact_masked: false, editable: true, callable: true };
            }
            return route.fulfill({ status: 200, json: data });
        });
        const session = await context.newPage();
        session.setDefaultTimeout(30_000);
        session.on('pageerror', (error) => report.pageErrors.push(error.message));
        lastPage = session;
        return session;
    };

    /* ---------- Helpers that take the page they act on ---------- */
    const mainOf = (page) => page.locator('#main-content');
    /* A row is found by the account number in its head (an open card's body names other accounts too). */
    const cardOf = (page, accountNumber) => mainOf(page).locator('.ax-list-card')
        .filter({ has: page.locator('.ax-list-head', { hasText: `A/C ${accountNumber} ` }) }).first();
    const headOf = (page, accountNumber) => cardOf(page, accountNumber).locator('button.ax-list-head');
    const openList = async (page, firstAccount = '1234') => {
        lastPage = page;
        await page.goto(`${base}/crm/scheme-calling`);
        await headOf(page, firstAccount).waitFor();
        await page.evaluate(() => document.fonts.ready);
    };
    const openCard = async (page, accountNumber) => {
        const head = headOf(page, accountNumber);
        if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
        assert.equal(await head.getAttribute('aria-expanded'), 'true', `the A/C ${accountNumber} card opened`);
        const profile = cardOf(page, accountNumber).locator('.scheme-call-profile');
        await profile.locator('.scheme-call-form').waitFor();
        return profile;
    };
    const selectTab = async (page, name) => {
        const tab = page.getByRole('tab', { name, exact: true });
        await tab.click();
        assert.equal(await tab.getAttribute('aria-selected'), 'true', `the ${name} tab is selected`);
        return page.locator(`#${await tab.getAttribute('aria-controls')}`);
    };
    const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
    /* The parts of one list row, read from the DOM text (not the styled text). */
    const rowParts = (page, accountNumber) => cardOf(page, accountNumber).evaluate((card) => {
        const clean = (node) => (node ? node.textContent.replace(/\s+/g, ' ').trim() : null);
        return {
            title: clean(card.querySelector('.ax-list-title')),
            lines: [...card.querySelectorAll('.ax-list-head .scheme-call-row__line')].map(clean),
            danger: [...card.querySelectorAll('.ax-list-head .scheme-call-row__line.is-danger')].map(clean),
            figure: clean(card.querySelector('.ax-list-figure')),
            badge: clean(card.querySelector('.ax-list-head .ax-badge')),
            badgeTone: [...(card.querySelector('.ax-list-head .ax-badge')?.classList || [])].find((name) => name.startsWith('ax-badge-')) || null,
        };
    });
    const tilesOf = (page) => mainOf(page).getByRole('group', { name: 'Scheme calling summary', exact: true }).evaluate((group) => (
        [...group.querySelectorAll('.ax-stat')].map((tile) => ({
            label: tile.querySelector('.ax-stat-eyebrow').textContent.trim(),
            value: tile.querySelector('.ax-stat-value').textContent.trim(),
            missing: tile.querySelector('.ax-stat-value').classList.contains('ax-stat-missing'),
            caption: tile.querySelector('.ax-stat-foot')?.textContent.replace(/\s+/g, ' ').trim() ?? null,
        }))
    ));
    /* A summary table as text: its caption, the two header rows, the body and the footer. */
    const tableOf = (panel) => panel.locator('.scheme-call-matrix').first().evaluate((box) => {
        const clean = (node) => node.textContent.replace(/\s+/g, ' ').trim();
        const rows = (selector) => [...box.querySelectorAll(selector)].map((row) => [...row.children].map(clean));
        const table = box.querySelector('table');
        return {
            region: box.getAttribute('aria-label'),
            caption: clean(table.querySelector('caption')),
            head: rows('thead tr'),
            body: rows('tbody tr'),
            foot: rows('tfoot tr'),
            footTitles: [...box.querySelectorAll('tfoot td')].map((cell) => cell.getAttribute('title')),
            note: document.getElementById(table.getAttribute('aria-describedby'))?.textContent.replace(/\s+/g, ' ').trim() ?? null,
            noteAfterScroller: Boolean(box.nextElementSibling && box.nextElementSibling.id === table.getAttribute('aria-describedby')),
            missing: box.querySelectorAll('.scheme-call-missing').length,
            notOpen: [...box.querySelectorAll('td .ax-sr')].map(clean),
            buttons: [...box.querySelectorAll('tbody th[scope="row"] button')].map(clean),
        };
    });
    const listRequests = (login) => report.requests.filter((item) => item.login === login && item.endpoint === '/crm/scheme-calling');
    const nextListRequest = async (page, login, action) => {
        const before = listRequests(login).length;
        await action();
        await page.waitForFunction(() => true);
        const deadline = Date.now() + 15_000;
        while (listRequests(login).length === before && Date.now() < deadline) await page.waitForTimeout(100);
        assert.ok(listRequests(login).length > before, 'the list was read again');
        return listRequests(login).at(-1);
    };
    const noOverflow = async (page, label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways page scroll: ${label}`);
    /* The Shell scrolls its page body, not the document, so a full-page
       capture stops at the first screen. The viewport grows to the height of
       the whole page for the capture and goes back afterwards. */
    const fullShot = async (page, name) => {
        const size = page.viewportSize();
        const extra = await page.evaluate(() => {
            const body = [...document.querySelectorAll('.ax-screen-body')].find((el) => el.scrollHeight > el.clientHeight + 1);
            if (!body) return 0;
            body.scrollTop = 0;
            return body.scrollHeight - body.clientHeight;
        });
        if (extra > 0) await page.setViewportSize({ width: size.width, height: size.height + extra });
        /* A card that has just opened is still unfolding: wait for it. */
        await page.evaluate(() => Promise.race([
            Promise.allSettled(document.getAnimations().map((animation) => animation.finished)),
            new Promise((resolve) => { setTimeout(resolve, 2000); }),
        ]));
        await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
        await page.screenshot({ path: path.join(output, name), fullPage: true });
        if (extra > 0) await page.setViewportSize(size);
        report.shots.push(name);
    };
    const axe = (page, label) => checkAccessibility(page, label, report.accessibility);

    /* ═══ SCH-01: what the page reads ═══ */
    const page = await openSession('admin');
    await openList(page);
    /* The fixture answers at once; a page that read every account on mount
       (the batch-18 regression: 50 reads on a real page) would have done so by now. */
    await page.waitForTimeout(1500);
    assert.deepEqual(report.callSheetReadsByTask, {}, `the list opened without reading any account (read ${JSON.stringify(report.callSheetReadsByTask)})`);
    assert.equal(report.summaryReads, 0, 'the summary is not read until a summary tab is opened');
    assert.deepEqual([...new Set(report.requests.map((item) => item.endpoint))].sort(), ['/crm/scheme-calling', '/crm/scheme-calling/filter-options'],
        'opening the page reads the list and the filter options only');
    assert.equal(await mainOf(page).locator('.scheme-call-form').count(), 0, 'no hidden call form while every card is shut');
    assert.equal(new URL(page.url()).search, '', 'opening the page adds no query string');
    const sheetRead = (id) => page.waitForResponse((response) => new URL(response.url()).pathname === `/api/crm/scheme-calling/${id}/calls`);
    let read = sheetRead(4103);
    await headOf(page, '1890').click();
    await read;
    await cardOf(page, '1890').getByText('No call has been recorded for this customer yet.').waitFor();
    assert.deepEqual(report.callSheetReadsByTask, { 4103: 1 }, 'opening one account reads that account only');
    read = sheetRead(4104);
    await headOf(page, '3051').click();
    await read;
    await page.waitForFunction(() => document.querySelectorAll('#main-content .scheme-call-profile').length === 1);
    await cardOf(page, '3051').getByText('No call has been recorded for this customer yet.').waitFor();
    assert.deepEqual(report.callSheetReadsByTask, { 4103: 1, 4104: 1 }, 'the next account is read when it is opened');
    assert.equal(await headOf(page, '1890').getAttribute('aria-expanded'), 'false', 'the first account closed as the next opened');
    assert.equal(await mainOf(page).locator('.scheme-call-form').count(), 1, 'one call form: the open card');
    assert.equal(report.detailReads, 0, 'the old account-profile route is never read');
    /* Owner request 2-Oct-2026: the "Purchases and linked records" block and
       the meta line under the name left the opened account. */
    assert.equal(await mainOf(page).getByRole('region', { name: 'Purchases and linked records', exact: true }).count(), 0, 'no Purchases and linked records block');
    assert.equal(await mainOf(page).locator('.scheme-call-profile__meta').count(), 0, 'no meta line in the opened account');
    assert.equal(await mainOf(page).getByText('Scheme account history').count(), 0, 'no scheme account history');
    /* An account whose call sheet says customer360 is false has no link, no
       siblings block and an empty "Earlier calls". */
    assert.equal(await cardOf(page, '3051').getByRole('link', { name: 'Open Customer 360', exact: true }).count(), 0, 'no Customer 360 link unless the call sheet allows it');
    assert.equal(await cardOf(page, '3051').getByText('Other pending accounts of this customer').count(), 0, 'no siblings block without siblings');
    report.checks.push({ item: 'SCH-01', readsOnOpen: 0, readsAfterTwoOpens: { ...report.callSheetReadsByTask }, oldDetailReads: report.detailReads, summaryReadsOnOpen: 0 });

    /* ═══ The calling list at 1440 ═══ */
    await openList(page);
    const tiles = await tilesOf(page);
    assert.deepEqual(tiles.map((tile) => tile.label), ['Pending accounts', 'Pending amount', 'Not called yet', 'Callbacks due'], 'the four tiles');
    assert.deepEqual([tiles[0].value, tiles[0].caption], ['13', '11 customers']);
    assert.deepEqual([tiles[1].value, tiles[1].caption], ['₹41.5k', '₹41,500 · calculated · 12 of 13 accounts'],
        'the pending amount, compact in the tile and exact under it, says it is calculated and how many accounts it covers');
    assert.deepEqual([tiles[2].value, tiles[2].caption], ['6', '2 to try again']);
    assert.deepEqual([tiles[3].value, tiles[3].caption], ['2', '1 to call on a later date']);
    assert.ok(tiles.every((tile) => !tile.missing), 'no tile is missing a figure');
    const tilesPlace = (target) => target.evaluate(() => ({
        tilesTop: document.querySelector('.scheme-call-kpis').getBoundingClientRect().top,
        toolsTop: document.querySelector('.scheme-call-results .ax-appbar-tools').getBoundingClientRect().top,
        pagerBottom: document.querySelector('.scheme-call-results .ax-pager').getBoundingClientRect().bottom,
    }));
    let place = await tilesPlace(page);
    assert.ok(place.tilesTop < place.toolsTop, `on a wide screen the tiles come first: ${JSON.stringify(place)}`);
    /* Calling order: callbacks due, not called yet, try again, a later date, done. */
    const order = await mainOf(page).locator('.ax-list-card .ax-list-head .scheme-call-row__line:first-child').evaluateAll((lines) => (
        lines.map((line) => /A\/C (\S+)/.exec(line.textContent)[1])
    ));
    assert.deepEqual(order, ['1234', '2207', '1890', '3051', '0412', '1300', '1415', '7301', '2764', '0935', '4410', '5126', '6088'], 'the rows are in calling order');
    let parts = await rowParts(page, '1234');
    assert.equal(parts.title, 'Sunita Agarwal');
    assert.deepEqual(parts.lines, [
        '90000 00101 · A/C 1234 · group 12 · CHK',
        `2 installments pending · draw ${dayName(istDay(8))} · last paid ${dayName(`${monthBack(2)}-05`)}`,
    ], 'the two lines under the name');
    assert.equal(parts.figure, '₹10,000', 'the row shows the pending amount in full rupees');
    assert.deepEqual([parts.badge, parts.badgeTone], [`Promised ${dayMonthName(istDay(-1))} · due`, 'ax-badge-warning']);
    parts = await rowParts(page, '2207');
    assert.equal(parts.lines[2], `Callback ${dayName(istDay())} · promised in ${monthName(monthBack(1))}`, 'a callback carried from last month is its own line');
    assert.deepEqual([parts.badge, parts.badgeTone], [`Callback ${dayMonthName(istDay())} · due`, 'ax-badge-warning']);
    parts = await rowParts(page, '1890');
    assert.match(parts.lines[1], /^1 installment pending · draw \S+ · draw date passed · last paid /, 'a passed draw date is said after the date');
    assert.deepEqual([parts.figure, parts.badge, parts.badgeTone], ['₹2,500', 'Not called yet', 'ax-badge-neutral']);
    parts = await rowParts(page, '0412');
    assert.equal(parts.figure, 'Not available', 'an amount that cannot be calculated is not available, never ₹0');
    assert.equal((await rowParts(page, '2764')).badge, 'Switched off', 'a retry shows its last call result');
    assert.equal((await rowParts(page, '0935')).badge, 'Busy');
    parts = await rowParts(page, '4410');
    assert.deepEqual([parts.badge, parts.badgeTone], [`Callback ${dayMonthName(istDay(8))}`, 'ax-badge-info']);
    assert.match(parts.lines[0], / · GMT$/, 'each row names its showroom when the viewer has more than one');
    parts = await rowParts(page, '5126');
    assert.deepEqual([parts.badge, parts.badgeTone], ['Paid / resolved', 'ax-badge-success']);
    parts = await rowParts(page, '6088');
    assert.deepEqual([parts.badge, parts.badgeTone], ['Do not contact', 'ax-badge-danger']);
    assert.deepEqual(parts.danger, ['Do not contact'], 'a do-not-contact customer says so in the danger colour');
    const listText = text(await mainOf(page).innerText());
    assert.match(listText, /Updated \d{2}-[A-Z][a-z]{2}-\d{4} · 10:50 IST/, 'one freshness line, in India time');
    /* The showrooms the last refresh did not bring are named. Their accounts
       from the refresh before stay in the list (Alambagh's is on screen
       here), so the banner does not say they are absent. */
    assert.match(listText, /The last refresh had no scheme data for ALM, HZG\. Their accounts here may be missing or out of date\./, 'the showrooms without data are named');
    assert.doesNotMatch(listText, /not in this list/);
    parts = await rowParts(page, '7301');
    assert.deepEqual([parts.title, parts.lines[0], parts.badge], ['Neha Bajpai', '90000 00114 · A/C 7301 · group 10 · ALM', 'Not called yet'],
        "an account of a showroom without data today is still listed, under that banner");
    assert.equal(await page.getByRole('button', { name: 'Export CSV', exact: true }).count(), 1, 'one Export CSV button');
    assert.match(text(await mainOf(page).locator('.ax-pager').innerText()), /Records: 13/, 'the pager counts the records');
    /* The filter row: the search box and the three selects share one top
       edge and one height (the owner rejects a row that does not). */
    const toolsGeometry = () => page.getByRole('group', { name: 'Calling list filters', exact: true }).evaluate((bar) => (
        [...bar.querySelectorAll('.ax-search input, .ax-field-input')].filter((node) => node.getClientRects().length > 0).map((node) => {
            const box = node.getBoundingClientRect();
            return { label: node.getAttribute('aria-label') || node.getAttribute('placeholder'), y: box.top, x: box.left, w: box.width, h: box.height };
        })
    ));
    const spread = (values) => Math.max(...values) - Math.min(...values);
    const controls = await toolsGeometry();
    assert.deepEqual(controls.map((control) => control.label), ['Search', 'Showroom', 'RSO', 'Call status'], 'the search and three selects');
    assert.ok(spread(controls.map((control) => control.h)) <= 1, `the filter controls share one height: ${JSON.stringify(controls)}`);
    assert.ok(spread(controls.map((control) => control.y)) <= 1, `the filter controls share one top edge: ${JSON.stringify(controls)}`);
    report.filterRow = controls;
    await noOverflow(page, 'list 1440');
    await axe(page, 'calling list 1440');
    await fullShot(page, 'after-list-1440.png');
    report.checks.push({ item: 'calling list 1440', tiles: 'pass', order: 'pass', rows: 'pass', filterRowAligned: 'pass' });

    /* ═══ An opened account ═══ */
    read = sheetRead(4101);
    const profile = await openCard(page, '1234');
    await read;
    await profile.getByRole('button', { name: /^Show all 7$/ }).waitFor();
    /* The form comes first: before the account facts in the document, and in
       the left column on a wide screen. */
    const layout = await profile.evaluate((root) => {
        const form = root.querySelector('.scheme-call-form');
        const facts = root.querySelector('.scheme-call-facts');
        const box = (node) => { const r = node.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right }; };
        return { formFirst: Boolean(form.compareDocumentPosition(facts) & Node.DOCUMENT_POSITION_FOLLOWING), form: box(form), facts: box(facts) };
    });
    assert.ok(layout.formFirst, 'the call form comes before the account facts');
    assert.ok(layout.form.right <= layout.facts.left + 1, `two columns at 1440, the form on the left: ${JSON.stringify(layout)}`);
    const call = profile.locator('a[href^="tel:"]');
    assert.equal(await call.getAttribute('href'), 'tel:9000000101', 'Call is a real tel: link');
    assert.equal(text(await call.innerText()), 'Call 90000 00101');
    const profileText = text(await profile.innerText());
    assert.match(profileText, new RegExp(`Last call: Connected · Kitty payment promised · ${dayName(istDay(-3))} · 10:45 IST · Asha Verma`), 'the last call, from the row');
    assert.match(profileText, /Will pay after salary on the 1st/);
    assert.match(profileText, new RegExp(`Promised to pay ${dayName(istDay(-1))}`));
    /* Nothing is pre-selected. */
    assert.deepEqual(await profile.getByRole('radio').evaluateAll((radios) => radios.map((radio) => radio.getAttribute('aria-checked'))), Array(6).fill('false'),
        'six call results, none chosen');
    const facts = await profile.locator('.scheme-call-facts > div').evaluateAll((items) => items.map((item) => (
        [item.querySelector('dt').textContent.trim(), item.querySelector('dd').textContent.replace(/\s+/g, ' ').trim()]
    )));
    assert.deepEqual(facts, [
        ['Pending', '2 × ₹5,000 = ₹10,000'],
        ['Installments paid', '5 of 11'],
        ['Last payment', dayName(`${monthBack(2)}-05`)],
        ['Draw date', `${dayName(istDay(8))} · draw 8`],
        ['Scheme', 'YGS 11 · group 12'],
        ['RSO', 'Asha Verma · EMP 153'],
        ['Customer ID', '00041'],
    ], 'the account facts, one line each');
    const siblings = profile.getByRole('region', { name: 'Other pending accounts of this customer', exact: true });
    assert.deepEqual(await siblings.locator('li').evaluateAll((items) => items.map((item) => item.textContent.replace(/\s+/g, ' ').trim())), [
        `A/C 1300 · group 12 · 2 × ₹2,500 = ₹5,000 · draw ${dayName(istDay(8))}`,
        `A/C 1415 · group 14 · 1 × ₹5,000 = ₹5,000 · draw ${dayName(istDay(8))}`,
    ], 'the other pending accounts');
    assert.match(text(await siblings.innerText()), /This customer: 3 accounts · ₹20,000 pending/);
    assert.match(text(await siblings.innerText()), /Save the call on each account\./);
    const calls = profile.getByRole('region', { name: 'Earlier calls to this customer', exact: true });
    assert.equal(await calls.locator('li').count(), 5, 'five earlier calls show');
    assert.equal(text(await calls.locator('li').first().locator('strong').innerText()),
        `A/C 1234 · Connected · Kitty payment promised · ${dayName(istDay(-3))} · 10:45 IST · Asha Verma`, 'the newest call first, with its account');
    const c360 = profile.getByRole('link', { name: 'Open Customer 360', exact: true });
    assert.equal(await c360.getAttribute('href'), '/crm/customer/901/00041', 'Customer 360 is a real link');
    /* The three actions of the side column look like buttons: filled
       secondary ones, as Open Customer 360 is on Follow-ups. A ghost button
       there read as one more line of grey text. */
    const sideActions = [
        siblings.getByRole('button', { name: "Show this customer's 3 accounts", exact: true }),
        calls.getByRole('button', { name: 'Show all 7', exact: true }),
        c360,
    ];
    for (const action of sideActions) {
        const look = await action.evaluate((node) => {
            const probe = document.createElement('span');
            probe.style.backgroundColor = 'var(--brand-soft)';
            node.parentElement.appendChild(probe);
            const fill = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return { classes: [...node.classList], background: getComputedStyle(node).backgroundColor, fill };
        });
        assert.ok(look.classes.includes('ax-btn-secondary') && !look.classes.includes('ax-btn-ghost'), `a side action is a secondary button: ${JSON.stringify(look)}`);
        assert.equal(look.background, look.fill, `a side action is filled, so it reads as a button: ${JSON.stringify(look)}`);
    }
    /* The opened account is two columns at this width: it must not widen the page. */
    await noOverflow(page, 'opened account 1440');
    await axe(page, 'opened account 1440');
    await fullShot(page, 'after-open-card-1440.png');
    await calls.getByRole('button', { name: 'Show all 7', exact: true }).click();
    assert.equal(await calls.locator('li').count(), 7, 'Show all lists every call');
    assert.deepEqual(report.callSheetReadsByTask, { 4103: 1, 4104: 1, 4101: 1 }, 'one call sheet per opened card');
    /* "Show this customer's accounts": the list becomes every open account of
       that customer, nothing pending included. */
    let request = await nextListRequest(page, 'admin', () => siblings.getByRole('button', { name: "Show this customer's 3 accounts", exact: true }).click());
    assert.deepEqual([request.customerId, request.branchId, request.dueStatus, request.order], ['00041', '901', 'all', 'queue'], 'the customer focus request');
    await headOf(page, '0998').waitFor();
    assert.match(text(await mainOf(page).innerText()), /Showing every open account of customer 00041 at CHK, including accounts with nothing pending\./);
    assert.equal(await mainOf(page).getByRole('group', { name: 'Applied filters', exact: true }).getByRole('button', { name: 'Remove Customer 00041 · CHK filter', exact: true }).count(), 1,
        'the focus is one chip');
    assert.equal(await mainOf(page).locator('.ax-list-card').count(), 4, 'four accounts of this customer');
    parts = await rowParts(page, '0998');
    assert.deepEqual([parts.figure, parts.badge], ['Nothing pending', null], 'an account with nothing pending has no badge');
    assert.equal(text(await page.getByRole('combobox', { name: 'Call status', exact: true }).innerText()), 'All accounts of this customer');
    /* Under that customer's focus the list already shows the accounts, so an
       opened card keeps the total and the note but does not offer a button
       that would do nothing. */
    const focusedCard = await openCard(page, '1300');
    const focusedSiblings = focusedCard.getByRole('region', { name: 'Other pending accounts of this customer', exact: true });
    await focusedSiblings.waitFor();
    assert.match(text(await focusedSiblings.innerText()), /This customer: 3 accounts · ₹20,000 pending Save the call on each account\.$/, 'the total and the note stay');
    assert.equal(await focusedSiblings.getByRole('button').count(), 0, "no \"Show this customer's accounts\" button under that customer's focus");
    await headOf(page, '1300').click();
    request = await nextListRequest(page, 'admin', () => mainOf(page).getByRole('button', { name: 'Show all pending accounts', exact: true }).first().click());
    assert.deepEqual([request.customerId, request.branchId, request.dueStatus], [undefined, undefined, 'pending'], 'back to the pending list');
    await headOf(page, '6088').waitFor();
    assert.ok(report.requests.every((item) => item.cycleMonth === undefined), 'the page never names a month');
    report.checks.push({ item: 'opened account 1440', formFirst: 'pass', facts: 'pass', siblings: 'pass', earlierCalls: 'pass', customer360Link: 'pass', customerFocus: 'pass' });

    /* ═══ An open card holds the list still ═══
       The list is in calling order and is read again every 60 seconds, but
       not while a card is open, with or without a note: the account being
       called must not move or leave. This session's clock is Playwright's,
       so a minute passes at once; only this page's own list reads are
       counted. */
    const timed = await openSession('admin');
    await timed.clock.install();
    const timedReads = [];
    timed.on('request', (sent) => {
        if (sent.method() === 'GET' && new URL(sent.url()).pathname === '/api/crm/scheme-calling') timedReads.push(sent.url());
    });
    await openList(timed);
    await timed.waitForTimeout(500);
    const aMinuteLater = async () => {
        await timed.clock.fastForward(61_000);
        await timed.waitForTimeout(800);
    };
    let timedBefore = timedReads.length;
    assert.ok(timedBefore >= 1, 'the timed page read the list when it opened');
    await aMinuteLater();
    assert.ok(timedReads.length > timedBefore, 'with no card open the list is read again after a minute');
    await openCard(timed, '1890');
    assert.equal(await cardOf(timed, '1890').getByRole('radio').evaluateAll((radios) => radios.filter((radio) => radio.getAttribute('aria-checked') === 'true').length), 0,
        'the card is open with nothing chosen: there is no unsaved note');
    timedBefore = timedReads.length;
    await aMinuteLater();
    await aMinuteLater();
    assert.equal(timedReads.length, timedBefore, 'with a card open the list is not read again, however long the call takes');
    assert.equal(await headOf(timed, '1890').getAttribute('aria-expanded'), 'true', 'the card is still open');
    await headOf(timed, '1890').click();
    assert.equal(await headOf(timed, '1890').getAttribute('aria-expanded'), 'false');
    timedBefore = timedReads.length;
    await aMinuteLater();
    assert.ok(timedReads.length > timedBefore, 'the refresh resumes once the card is closed');
    await timed.context().close();
    report.checks.push({ item: 'an open card holds the list', intervalWithNoCard: 'pass', intervalPausedWithCardOpen: 'pass', intervalResumes: 'pass' });

    /* ═══ Tabs by keyboard ═══ */
    await openList(page);
    const tabNames = await page.getByRole('tablist', { name: 'Scheme calling views', exact: true }).getByRole('tab').evaluateAll((tabs) => tabs.map((tab) => tab.textContent.trim()));
    assert.deepEqual(tabNames, ['Calling list', 'Showroom-wise', 'RSO-wise'], 'the three tabs');
    const tabState = () => page.getByRole('tablist', { name: 'Scheme calling views', exact: true }).evaluate((list) => {
        const tabs = [...list.querySelectorAll('[role="tab"]')];
        return {
            selected: tabs.filter((tab) => tab.getAttribute('aria-selected') === 'true').map((tab) => tab.textContent.trim()),
            stops: tabs.filter((tab) => tab.tabIndex === 0).map((tab) => tab.textContent.trim()),
            focused: document.activeElement?.getAttribute('role') === 'tab' ? document.activeElement.textContent.trim() : null,
            panels: tabs.map((tab) => {
                const panel = document.getElementById(tab.getAttribute('aria-controls'));
                return { role: panel?.getAttribute('role'), labelledBy: panel?.getAttribute('aria-labelledby') === tab.id, hidden: panel?.hidden };
            }),
        };
    });
    const summaryBefore = report.summaryReads;
    await page.getByRole('tab', { name: 'Calling list', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    let tabs = await tabState();
    assert.deepEqual([tabs.selected, tabs.stops, tabs.focused], [['Showroom-wise'], ['Showroom-wise'], 'Showroom-wise'], 'ArrowRight moves and selects');
    assert.deepEqual(tabs.panels.map((panel) => panel.hidden), [true, false, true], 'only the selected panel shows');
    assert.ok(tabs.panels.every((panel) => panel.role === 'tabpanel' && panel.labelledBy), 'each tab names its tabpanel');
    await page.locator('#scheme-calling-panel-showrooms .scheme-call-matrix').waitFor();
    assert.equal(report.summaryReads, summaryBefore + 1, 'the summary is read when a summary tab is first opened');
    await page.keyboard.press('End');
    tabs = await tabState();
    assert.deepEqual([tabs.selected, tabs.focused], [['RSO-wise'], 'RSO-wise'], 'End goes to the last tab');
    await page.locator('#scheme-calling-panel-rsos .scheme-call-matrix').waitFor();
    assert.equal(report.summaryReads, summaryBefore + 1, 'one summary read serves both tabs');
    await page.keyboard.press('ArrowRight');
    assert.deepEqual((await tabState()).selected, ['Calling list'], 'ArrowRight wraps to the first tab');
    await page.keyboard.press('ArrowLeft');
    assert.deepEqual((await tabState()).selected, ['RSO-wise'], 'ArrowLeft wraps to the last tab');
    await page.keyboard.press('Home');
    tabs = await tabState();
    assert.deepEqual([tabs.selected, tabs.focused], [['Calling list'], 'Calling list'], 'Home goes to the first tab');
    await headOf(page, '1234').waitFor();
    report.checks.push({ item: 'tabs by keyboard', status: 'pass' });

    /* ═══ Showroom-wise ═══ */
    const totals = summaryBody('all').totals;
    const totalCells = [
        '1,030', '₹58,98,500 · 1,025 of 1,030', '73',
        ...MONTHS.map((month) => rupees(totals.collection[month].value)),
    ];
    assert.deepEqual(totalCells.slice(3), ['₹6,21,500', '₹50,09,500', '₹49,92,000', '₹49,00,500'], 'the synthetic totals');
    const NOT_OPEN = '—Not open in this month';
    let panel = await selectTab(page, 'Showroom-wise');
    let table = await tableOf(panel);
    assert.equal(table.region, 'Showroom-wise · pending and collection');
    assert.equal(table.caption, 'Showroom-wise · pending and collection', 'a one-line caption names the table');
    assert.deepEqual(table.head, [
        ['Showroom', 'Pending', 'Collection (JewelDB)'],
        ['Accounts', 'Amount', 'Called', `${monthName(MONTHS[0])}so far`, ...MONTHS.slice(1).map(monthName)],
    ], 'two header rows; the months are newest first and the current one says so far');
    assert.deepEqual(table.body, [
        ['CHK · Chowk', '412', '₹25,79,000', '37', '₹3,12,500', '₹18,45,000', '₹17,90,500', '₹16,20,000'],
        ['GMT · Gomti Nagar', '356', '₹21,40,500 · 351 of 356', '22', '₹2,68,000', '₹15,12,000', '₹14,98,500', '₹14,33,000'],
        ['ALM · AlambaghLast refresh', '198', '₹9,87,000', '5', 'No data', '₹9,05,000', '₹8,80,500', '₹8,61,000'],
        ['IND · Indira Nagar', '64', '₹1,92,000', '9', '₹41,000', '₹95,000', NOT_OPEN, NOT_OPEN],
        ['AMB · Aminabad · Closed showroom', 'No data', 'No data', 'No data', 'No data', 'No data', '₹2,10,000', '₹3,88,500'],
        ['HZG · Hazratganj', 'No data', 'No data', 'No data', 'No data', '₹6,40,000', '₹6,12,500', '₹5,98,000'],
        ['KNP · Kanpur Road', 'No data', 'No data', 'No data', NOT_OPEN, NOT_OPEN, NOT_OPEN, NOT_OPEN],
        ['Showroom not identified', 'No data', 'No data', 'No data', 'No data', '₹12,500', 'No data', 'No data'],
    ], 'pending amount high to low, rows without figures last; No data and — are never 0');
    /* Four of the five showrooms that should have pending figures have them
       (Hazratganj is the gap). The closed showroom, the one not open yet and
       the row for collection without a showroom are not counted as gaps. */
    assert.deepEqual(table.foot, [['Total · 4 of 5 showrooms', ...totalCells]], 'the footer carries the server totals');
    assert.equal(table.footTitles[3], 'From 3 of 5 showrooms', 'a month total from fewer showrooms than were open says so');
    /* "351 of 356" under an amount says what it counts: in the cell's title, and in the note for a touch screen. */
    assert.equal(await panel.locator('tbody tr').nth(1).locator('td').nth(1).getAttribute('title'),
        'The amount covers 351 of 356 pending accounts; the others have no installment amount');
    assert.equal(table.footTitles[1], 'The amount covers 1,025 of 1,030 pending accounts; the others have no installment amount');
    assert.deepEqual(table.buttons, ['CHK · Chowk', 'GMT · Gomti Nagar', 'ALM · Alambagh', 'IND · Indira Nagar'], 'a name is a button only with pending accounts on the roster');
    assert.equal(await panel.locator('tbody tr').nth(2).locator('.ax-badge').innerText(), 'Last refresh', 'a stale showroom is marked beside its name');
    assert.ok(table.noteAfterScroller, 'the note sits after the scroller');
    const rowHeights = await panel.locator('tbody tr').evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)));
    assert.ok(Math.abs(rowHeights[0] - rowHeights[5]) <= 1 && Math.abs(rowHeights[3] - rowHeights[6]) <= 1,
        `a row whose name is a button is as tall as a row whose name is not: ${JSON.stringify(rowHeights)}`);
    assert.equal(table.note, 'Pending amount is calculated: pending installments × installment amount. '
        + 'Under an amount, a line such as 351 of 356 means the amount covers 351 of the 356 pending accounts; the others have no installment amount. '
        + 'Collection is collection_value as recorded in JewelDB (collection less new enrolment), the figure the Sales dashboard shows per showroom. '
        + `${monthName(MONTHS[0])} is so far. Last refresh = figures from the last refresh that had this showroom.`, 'the note explains what the table shows');
    assert.equal(await panel.getByRole('columnheader', { name: 'Called', exact: true }).getAttribute('title'), 'Pending accounts called this month');
    await noOverflow(page, 'showroom-wise 1440');
    await axe(page, 'showroom-wise 1440');
    await fullShot(page, 'after-showrooms-1440.png');
    /* A showroom name opens RSO-wise for that showroom, and focus follows to the tab. */
    await panel.getByRole('button', { name: 'CHK · Chowk', exact: true }).click();
    tabs = await tabState();
    assert.deepEqual([tabs.selected, tabs.focused], [['RSO-wise'], 'RSO-wise'], 'the drill-down selects RSO-wise and moves focus to its tab');
    panel = page.locator('#scheme-calling-panel-rsos');
    assert.equal(text(await panel.getByRole('combobox', { name: 'Showroom', exact: true }).innerText()), 'CHK · Chowk', 'RSO-wise is filtered to that showroom');
    table = await tableOf(panel);
    assert.deepEqual(table.body.map((row) => row[0]), ['Asha Verma · EMP 153 · CHK', 'Rohit Singh · EMP 187 · CHK', 'Unassigned · CHK'], "the showroom's RSOs");
    assert.deepEqual(table.foot[0].slice(0, 4), ['Total · 3 RSOs', '412', '₹25,79,000', '37'], "filtered to one showroom, the footer is that showroom's row");
    report.checks.push({ item: 'showroom-wise', noData: 'pass', notOpen: 'pass', stale: 'pass', footer: 'pass', drillDown: 'pass' });

    /* ═══ RSO-wise ═══ */
    await page.getByRole('combobox', { name: 'Showroom', exact: true }).click();
    await page.getByRole('option', { name: 'All showrooms', exact: true }).click();
    table = await tableOf(panel);
    assert.equal(table.caption, 'RSO-wise · pending and collection');
    assert.deepEqual(table.head[0], ['RSO', 'Pending', 'Collection (JewelDB)'], 'there is no Showroom column');
    assert.deepEqual(table.body.map((row) => row[0]), [
        'Pooja Mishra · EMP 204 · GMT', 'Asha Verma · EMP 153 · CHK', 'Rohit Singh · EMP 187 · CHK', 'Neha Tiwari · EMP 310 · ALM Last refresh', 'Imran Khan · EMP 221 · GMT',
        'Unassigned · CHK', 'EMP 418 · IND', 'EMP 77 · Showroom not identified', 'Sana Rizvi · EMP 95 · AMB', 'Vivek Saxena · EMP 402 · HZG',
    ], 'pending amount high to low, rows without figures last; the showroom is the second line of the name');
    /* The name and its showroom are two lines of one cell (and, with pending accounts, of one button). */
    const nameLines = await panel.locator('tbody tr').first().locator('th').evaluate((cell) => {
        const name = cell.querySelector('button > span:first-child').getBoundingClientRect();
        const second = cell.querySelector('.scheme-call-matrix__sub').getBoundingClientRect();
        return { nameBottom: name.bottom, secondTop: second.top, sameLeft: Math.abs(name.left - second.left) <= 1 };
    });
    assert.ok(nameLines.secondTop >= nameLines.nameBottom - 1 && nameLines.sameLeft, `the showroom code is the second line of the name: ${JSON.stringify(nameLines)}`);
    assert.deepEqual(table.body[0].slice(1), ['201', '₹12,15,500 · 198 of 201', '15', '₹1,58,000', '₹8,42,000', '₹8,28,500', '₹8,03,000']);
    assert.deepEqual(table.body[9].slice(1), ['No data', 'No data', 'No data', 'No data', '₹6,40,000', '₹6,12,500', '₹5,98,000'], 'collection only: pending is No data');
    assert.deepEqual(table.foot, [['Total · 10 RSOs', ...totalCells]], 'with no filter the footer carries the server totals');
    /* An RSO of a showroom whose figures are from an earlier refresh carries
       the same "Last refresh" badge as the showroom does on Showroom-wise,
       and the note under the table explains it. */
    assert.deepEqual(await panel.locator('tbody tr').evaluateAll((rows) => rows.map((row) => row.querySelectorAll('th .ax-badge').length)), [0, 0, 0, 1, 0, 0, 0, 0, 0, 0],
        'only the RSO of the stale showroom is marked');
    assert.equal(await panel.locator('tbody tr').nth(3).locator('th .ax-badge').innerText(), 'Last refresh');
    assert.match(table.note, /a line such as 198 of 201 means the amount covers 198 of the 201 pending accounts/);
    assert.match(table.note, /Last refresh = figures from the last refresh that had this showroom\.$/);
    await noOverflow(page, 'rso-wise 1440');
    await axe(page, 'rso-wise 1440');
    await fullShot(page, 'after-rsos-1440.png');
    /* Export CSV exports the active tab from the rows in memory. */
    const exported = async (tabName) => {
        await selectTab(page, tabName);
        const downloads = await page.evaluate(() => window.__downloads.length);
        await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
        await page.waitForFunction((count) => window.__downloads.length > count, downloads);
        return page.evaluate((index) => window.__downloads[index], downloads);
    };
    let csv = await exported('Showroom-wise');
    assert.match(csv, /# Report,Scheme calling · showroom summary/);
    assert.match(csv, /A blank cell is no data, not zero/);
    assert.match(csv, /\nCHK,Chowk,,412,2579000,412,37,312500,1845000,1790500,1620000\r?\nGMT,Gomti Nagar,,356,2140500,351,22,/, 'exact numbers, in the screen order');
    assert.match(csv, /\nALM,Alambagh,Last refresh,198,987000,198,5,,905000,880500,861000\r?\n/, 'a stale showroom is noted; its missing month is blank');
    assert.match(csv, /\nHZG,Hazratganj,,,,,,,640000,612500,598000\r?\n/, 'a missing figure is a blank cell, never 0');
    assert.match(csv, /\nKNP,Kanpur Road,,,,,,,,,\r?\n/, 'a month the showroom was not open is blank');
    csv = await exported('RSO-wise');
    assert.match(csv, /# Report,Scheme calling · RSO summary/);
    assert.match(csv, /# Rows,10\r?\n/, 'every RSO row on the screen is exported');
    assert.match(csv, /\nALM,Neha Tiwari,[^,\n]*310[^,\n]*,Last refresh,198,987000,198,5,,905000,880500,861000\r?\n/, 'an RSO of a stale showroom is noted in the CSV too');
    assert.match(csv, /\nCHK,Asha Verma,[^,\n]*153[^,\n]*,,188,1204000,188,21,/, 'an RSO of a covered showroom has no note');
    const rsoTools = page.getByRole('group', { name: 'RSO-wise filters', exact: true });
    await rsoTools.locator('.ax-search input').fill('asha');
    await page.waitForFunction(() => document.querySelectorAll('#scheme-calling-panel-rsos tbody tr').length === 1);
    table = await tableOf(panel);
    assert.deepEqual([table.body.map((row) => row[0]), table.foot], [['Asha Verma · EMP 153 · CHK'], []], 'one row has no footer');
    /* An RSO name opens the Calling list for that showroom and RSO. */
    request = await nextListRequest(page, 'admin', () => panel.getByRole('button', { name: 'Asha Verma · EMP 153 · CHK', exact: true }).click());
    assert.deepEqual([request.branchId, request.rso, request.dueStatus, request.order], ['901', '153', 'pending', 'queue'], 'the drill-down request');
    tabs = await tabState();
    assert.deepEqual([tabs.selected, tabs.focused], [['Calling list'], 'Calling list'], 'the drill-down selects the Calling list and moves focus to its tab');
    const chips = mainOf(page).getByRole('group', { name: 'Applied filters', exact: true });
    assert.deepEqual(await chips.getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.textContent.replace(/\s+/g, ' ').trim())),
        ['Showroom: CHK · Chowk', 'RSO: Asha Verma · EMP 153', 'Clear all'], 'the applied filters show as chips');
    assert.equal(text(await page.getByRole('combobox', { name: 'RSO', exact: true }).innerText()), 'Asha Verma · EMP 153');
    await headOf(page, '1234').waitFor();
    assert.equal(await mainOf(page).locator('.ax-list-card').count(), 7, "Asha Verma's pending accounts at Chowk");
    /* The chips row is a control row: every chip and Clear all share a top and a height. */
    const chipBoxes = await chips.getByRole('button').evaluateAll((buttons) => buttons.map((button) => { const r = button.getBoundingClientRect(); return { y: r.top, h: r.height }; }));
    assert.ok(spread(chipBoxes.map((box) => box.h)) <= 1 && spread(chipBoxes.map((box) => box.y)) <= 1, `the chips share one top and height: ${JSON.stringify(chipBoxes)}`);
    request = await nextListRequest(page, 'admin', () => chips.getByRole('button', { name: 'Clear all', exact: true }).click());
    assert.deepEqual([request.branchId, request.rso], [undefined, undefined], 'Clear all returns to every pending account');
    await headOf(page, '6088').waitFor();
    /* "Unassigned" drills with rso=unassigned. */
    panel = await selectTab(page, 'RSO-wise');
    await panel.locator('.ax-search input').fill('');
    request = await nextListRequest(page, 'admin', () => panel.getByRole('button', { name: 'Unassigned · CHK', exact: true }).click());
    assert.deepEqual([request.branchId, request.rso], ['901', 'unassigned'], 'the Unassigned row opens accounts with no RSO');
    assert.match(text(await mainOf(page).getByRole('group', { name: 'Applied filters', exact: true }).innerText()), /RSO: No RSO on the account/);
    report.checks.push({ item: 'rso-wise', order: 'pass', footer: 'pass', csv: 'pass', search: 'pass', drillDown: 'pass', unassigned: 'pass' });

    /* ═══ Phone: screenshots, what fits, and the open card ═══ */
    const phone = await openSession('admin', { viewport: { width: 360, height: 780 }, touch: true, scale: 2 });
    await openList(phone);
    await noOverflow(phone, 'list 360');
    assert.deepEqual((await tilesOf(phone)).map((tile) => [tile.label, tile.value]),
        [['Pending accounts', '13'], ['Pending amount', '₹41.5k'], ['Not called yet', '6'], ['Callbacks due', '2']], 'the same four figures on a phone');
    assert.equal(await mainOf(phone).locator('.scheme-call-kpis .ax-stat-foot').evaluateAll((feet) => feet.filter((foot) => foot.getClientRects().length > 0).length), 0,
        'at 599px and below a tile shows its label and value only');
    /* On a phone the tiles follow the list and its pager, so the first
       account to call is on the first screen. */
    place = await tilesPlace(phone);
    assert.ok(place.tilesTop >= place.pagerBottom, `at 599px and below the tiles come after the pager: ${JSON.stringify(place)}`);
    await fullShot(phone, 'after-list-360.png');
    /* The open card: no floating Filters button sits over the form. */
    assert.equal(await phone.locator('.ax-fab').filter({ hasText: 'Filters' }).count(), 1, 'the Filters button floats over the list');
    const phoneProfile = await openCard(phone, '1234');
    await phoneProfile.getByRole('button', { name: /^Show all 7$/ }).waitFor();
    assert.equal(await phone.locator('.ax-fab').count(), 0, 'no floating button while a card is open');
    const stacked = await phoneProfile.evaluate((root) => {
        const top = (selector) => root.querySelector(selector).getBoundingClientRect().top;
        return { call: top('a[href^="tel:"]'), form: top('.scheme-call-form'), facts: top('.scheme-call-facts') };
    });
    assert.ok(stacked.call < stacked.form && stacked.form < stacked.facts, `on a phone: Call, then the form, then the facts: ${JSON.stringify(stacked)}`);
    await fullShot(phone, 'after-open-card-360.png');
    /* The longest form: Connected, a promise and its date. */
    await phoneProfile.getByRole('radiogroup', { name: 'Call result', exact: true }).getByRole('radio', { name: 'Connected', exact: true }).click();
    await phoneProfile.getByRole('radiogroup', { name: "Customer's answer", exact: true }).getByRole('radio', { name: 'Kitty payment promised', exact: true }).click();
    await phoneProfile.getByLabel('Payment date (optional)', { exact: true }).first().waitFor();
    /* Every choice button holds its label on one line, and the buttons of a
       line share one top edge and one height. */
    const choices = await phoneProfile.locator('.scheme-call-form [role="radio"]').evaluateAll((radios) => radios.map((radio) => {
        const box = radio.getBoundingClientRect();
        const label = radio.querySelector('span') || radio;
        const range = document.createRange();
        range.selectNodeContents(label);
        const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
        return { label: radio.textContent.trim(), top: Math.round(box.top), height: Math.round(box.height), left: Math.round(box.left), right: Math.round(box.right), lines };
    }));
    assert.deepEqual(choices.filter((choice) => choice.lines !== 1).map((choice) => choice.label), [], `no choice label wraps at 360: ${JSON.stringify(choices)}`);
    assert.ok(choices.every((choice) => choice.height >= 44), `every choice is a 44px target: ${JSON.stringify(choices)}`);
    for (const choice of choices) {
        const line = choices.filter((other) => Math.abs(other.top - choice.top) <= 20);
        assert.ok(line.every((other) => other.top === choice.top && other.height === choice.height),
            `choice buttons on one line share a top and a height: ${JSON.stringify(line)}`);
    }
    /* At every scroll position no floating button lies over a choice button or Save. */
    const floating = await phone.evaluate(async () => {
        const scroller = [...document.querySelectorAll('.ax-screen-body')].find((el) => el.scrollHeight > el.clientHeight + 1) || document.scrollingElement;
        const targets = [...document.querySelectorAll('.scheme-call-form [role="radio"], .scheme-call-form button[type="submit"]')];
        const frame = () => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
        const hits = [];
        let steps = 0;
        for (let top = 0; top <= scroller.scrollHeight - scroller.clientHeight + 40; top += 40) {
            scroller.scrollTop = top;
            await frame();
            steps += 1;
            const buttons = [...new Set([
                ...document.querySelectorAll('.ax-fab, [data-floating]'),
                ...[...document.querySelectorAll('button')].filter((button) => getComputedStyle(button).position === 'fixed' && !button.closest('.ax-bottomnav')),
            ])].filter((button) => button.getClientRects().length > 0);
            for (const button of buttons) {
                const b = button.getBoundingClientRect();
                for (const target of targets) {
                    const t = target.getBoundingClientRect();
                    const area = Math.max(0, Math.min(b.right, t.right) - Math.max(b.left, t.left)) * Math.max(0, Math.min(b.bottom, t.bottom) - Math.max(b.top, t.top));
                    if (area > 1) hits.push(`${button.textContent.trim()} over ${target.textContent.trim()} at scroll ${top}`);
                }
            }
        }
        /* Save, brought into view, is clear of the bottom navigation. */
        const save = document.querySelector('.scheme-call-form button[type="submit"]');
        save.scrollIntoView({ block: 'nearest' });
        await frame();
        const nav = document.querySelector('.ax-bottomnav');
        const saveBox = save.getBoundingClientRect();
        return { hits, steps, targets: targets.length, saveBottom: saveBox.bottom, saveTop: saveBox.top, navTop: nav ? nav.getBoundingClientRect().top : innerHeight };
    });
    assert.equal(floating.targets, 12, 'six call results, five answers and Save were measured');
    assert.deepEqual(floating.hits, [], `no floating button over a choice button or Save (${floating.steps} scroll positions)`);
    assert.ok(floating.saveTop >= 0 && floating.saveBottom <= floating.navTop + 1, `Save can be brought clear of the bottom navigation: ${JSON.stringify(floating)}`);
    await fullShot(phone, 'after-open-card-promised-360.png');
    /* Two figure columns show beside the name column, on both summary tabs. */
    const figureColumns = (target) => target.locator('.scheme-call-matrix').first().evaluate((box) => {
        const edge = box.getBoundingClientRect();
        const row = box.querySelector('tbody tr');
        const name = row.querySelector('th').getBoundingClientRect();
        const cells = [...row.querySelectorAll('td')].slice(0, 2).map((cell) => cell.getBoundingClientRect());
        return { scrollLeft: box.scrollLeft, boxLeft: edge.left, boxRight: edge.right, nameRight: name.right, firstLeft: cells[0].left, secondRight: cells[1].right, nameShare: name.width / edge.width };
    });
    for (const [tabName, shot] of [['Showroom-wise', 'after-showrooms-360.png'], ['RSO-wise', 'after-rsos-360.png']]) {
        await openList(phone);
        const phonePanel = await selectTab(phone, tabName);
        await phonePanel.locator('.scheme-call-matrix').waitFor();
        const columns = await figureColumns(phonePanel);
        assert.ok(columns.firstLeft >= columns.nameRight - 1 && columns.secondRight <= columns.boxRight + 1,
            `two figure columns are fully visible beside the name on ${tabName} at 360: ${JSON.stringify(columns)}`);
        assert.ok(columns.nameShare <= 0.46, `the name column takes at most 45% of the table box on ${tabName}: ${JSON.stringify(columns)}`);
        await noOverflow(phone, `${tabName} 360`);
        await fullShot(phone, shot);
    }
    report.checks.push({ item: 'phone 360', tilesWithoutCaption: 'pass', noFloatingButtonOverForm: 'pass', twoFigureColumns: 'pass' });

    /* ═══ Phone layout probe and one-line labels (owner, 24-Sep-2026 and
       25-Sep-2026): the list, an opened account with its longest form, and
       each summary tab, at 360 / 390 / 430 on a touch screen. axe runs on
       each tab at 390. ═══ */
    const labelFailures = [];
    const oneLineLabels = async (target, label, width) => {
        for (const row of await wrappedLabels(target)) labelFailures.push(`${label} ${width}: "${row.label}" ${row.cut ? 'is cut off' : `takes ${row.lines} lines`}`);
    };
    const sweep = (target, label, ready, axeLabel) => sweepPhoneAll(target, `scheme-calling-context ${label}`, {
        results: report.phoneLayout,
        shots: output,
        open: async (width) => {
            await openList(target);
            await ready();
            await oneLineLabels(target, label, width);
            if (width === 390 && axeLabel) await axe(target, axeLabel);
        },
    });
    await sweep(phone, 'list', async () => {}, 'calling list 390');
    await sweep(phone, 'profile', async () => {
        const card = await openCard(phone, '1234');
        await card.getByRole('button', { name: /^Show all 7$/ }).waitFor();
        await card.getByRole('radiogroup', { name: 'Call result', exact: true }).getByRole('radio', { name: 'Connected', exact: true }).click();
        await card.getByRole('radiogroup', { name: "Customer's answer", exact: true }).getByRole('radio', { name: 'Kitty payment promised', exact: true }).click();
        await card.getByLabel('Payment date (optional)', { exact: true }).first().waitFor();
    }, 'opened account 390');
    await sweep(phone, 'showroom-wise', async () => {
        await (await selectTab(phone, 'Showroom-wise')).locator('.scheme-call-matrix').waitFor();
    }, 'showroom-wise 390');
    await sweep(phone, 'rso-wise', async () => {
        await (await selectTab(phone, 'RSO-wise')).locator('.scheme-call-matrix').waitFor();
    }, 'rso-wise 390');

    /* ═══ The RSO login ═══ */
    const rsoPhone = await openSession('rso', { viewport: { width: 360, height: 780 }, touch: true, scale: 2 });
    await openList(rsoPhone);
    assert.deepEqual(await rsoPhone.getByRole('tab').evaluateAll((items) => items.map((item) => item.textContent.trim())), ['Calling list', 'My summary'],
        'an RSO login has the Calling list and My summary');
    assert.equal(await rsoPhone.locator('#scheme-calling-panel-showrooms').count(), 0, 'no Showroom-wise panel for an RSO login');
    /* D7 on a phone: who to call next is on the first screen. */
    const fold = await rsoPhone.evaluate(() => {
        const head = document.querySelector('#main-content button.ax-list-head');
        const nav = document.querySelector('.ax-bottomnav');
        const scroller = [...document.querySelectorAll('.ax-screen-body')].find((el) => el.scrollHeight > el.clientHeight + 1) || document.scrollingElement;
        return {
            strip: document.querySelector('#main-content .floor-strip')?.textContent.replace(/\s+/g, ' ').trim() ?? null,
            viewport: [innerWidth, innerHeight],
            scrollTop: scroller.scrollTop,
            navTop: nav && nav.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight,
            nameTop: head.querySelector('.ax-list-title').getBoundingClientRect().top,
            name: head.querySelector('.ax-list-title').textContent.trim(),
            mobileLine: head.querySelector('.scheme-call-row__line').textContent.trim(),
            mobileBottom: head.querySelector('.scheme-call-row__line').getBoundingClientRect().bottom,
        };
    });
    assert.deepEqual(fold.viewport, [360, 780]);
    assert.match(fold.strip || '', /You have received 3 walkings today\./, "the RSO's walking strip is above the page, as on a real phone");
    assert.deepEqual([fold.name, fold.mobileLine], ['Sunita Agarwal', '90000 00101 · A/C 1234 · group 12'], 'one showroom: the row does not repeat it');
    assert.ok(fold.scrollTop === 0 && fold.nameTop >= 0 && fold.mobileBottom <= fold.navTop,
        `at 360x780 the first row's name and mobile line are above the bottom navigation without scrolling: ${JSON.stringify(fold)}`);
    report.firstRowFold = fold;
    const rsoRequest = listRequests('rso').at(-1);
    assert.deepEqual([rsoRequest.dueStatus, rsoRequest.order, rsoRequest.rso, rsoRequest.cycleMonth], ['pending', 'queue', undefined, undefined]);
    const myPanel = await selectTab(rsoPhone, 'My summary');
    await myPanel.locator('.scheme-call-matrix').waitFor();
    const mine = await myPanel.locator('.scheme-call-matrix').evaluate((box) => {
        const clean = (node) => node.textContent.replace(/\s+/g, ' ').trim();
        return {
            head: [...box.querySelectorAll('thead th')].map(clean),
            rows: [...box.querySelectorAll('tbody tr')].map((row) => [...row.children].map(clean)),
            sideways: box.scrollWidth - box.clientWidth,
            tools: document.querySelectorAll('#scheme-calling-panel-rsos .ax-appbar-tools').length,
        };
    });
    /* My summary is transposed: one row per figure, one column per own line. */
    assert.deepEqual(mine.head, ['Figure', 'CHK']);
    assert.deepEqual(mine.rows, [
        ['Pending'],
        ['Pending accounts', '188'],
        ['Pending amount', '₹12,04,000'],
        ['Called', '21'],
        ['Collection (JewelDB)'],
        [`${monthName(MONTHS[0])}so far`, '₹1,50,000'],
        [monthName(MONTHS[1]), '₹9,05,000'],
        [monthName(MONTHS[2]), '₹8,80,000'],
        [monthName(MONTHS[3]), '₹7,90,000'],
    ], 'one row per figure, the months newest first');
    assert.ok(mine.sideways <= 1, `My summary needs no sideways scroll at 360 (${mine.sideways}px)`);
    /* An RSO's own line is not the Sales dashboard's showroom figure, and
       this table has no "Last refresh" badge: the note mentions neither. */
    assert.equal(text(await myPanel.locator('.scheme-call-matrix__note').innerText()), 'Pending amount is calculated: pending installments × installment amount. '
        + `Collection is collection_value as recorded in JewelDB (collection less new enrolment). ${monthName(MONTHS[0])} is so far.`, 'the note under My summary');
    assert.equal(mine.tools, 0, 'My summary has no tools');
    await noOverflow(rsoPhone, 'my summary 360');
    await fullShot(rsoPhone, 'after-my-summary-360.png');
    await sweep(rsoPhone, 'rso list', async () => {}, 'rso calling list 390');
    await sweep(rsoPhone, 'my summary', async () => {
        await (await selectTab(rsoPhone, 'My summary')).locator('.scheme-call-matrix').waitFor();
    }, 'my summary 390');
    /* On a wide screen the RSO has no Showroom select (one showroom) and no RSO select. */
    const rsoWide = await openSession('rso');
    await openList(rsoWide);
    assert.deepEqual(await rsoWide.getByRole('group', { name: 'Calling list filters', exact: true }).getByRole('combobox').evaluateAll((boxes) => boxes.map((box) => box.getAttribute('aria-label'))),
        ['Call status'], 'an RSO login filters by call status only');
    const ownFacts = await (await openCard(rsoWide, '1234')).locator('.scheme-call-facts dt').evaluateAll((items) => items.map((item) => item.textContent.trim()));
    assert.equal(ownFacts.includes('RSO'), false, 'an RSO login is not told its own name on every account');
    await (await selectTab(rsoWide, 'My summary')).locator('.scheme-call-matrix').waitFor();
    await axe(rsoWide, 'my summary 1440');
    report.checks.push({ item: 'RSO login', tabs: 'pass', firstRowOnFirstScreen: 'pass', mySummaryTransposed: 'pass' });

    /* ═══ An RSO login with no employee code ═══ */
    const lost = await openSession('unresolved');
    await lost.goto(`${base}/crm/scheme-calling`);
    await mainOf(lost).getByText(NO_EMPLOYEE_CODE, { exact: true }).waitFor();
    const lostTiles = await tilesOf(lost);
    assert.deepEqual(lostTiles.map((tile) => [tile.value, tile.missing, tile.caption]), Array(4).fill(['Not available', true, null]),
        'no figure can be identified: Not available, never 0');
    assert.equal(await mainOf(lost).locator('.ax-empty').count(), 0, 'no empty-state text: the list does not claim nothing is pending');
    assert.doesNotMatch(text(await mainOf(lost).innerText()), /No accounts to call|No open account has a pending installment/);
    assert.equal(await mainOf(lost).getByText(NO_EMPLOYEE_CODE, { exact: true }).count(), 1, 'the banner shows once');
    const lostPanel = await selectTab(lost, 'My summary');
    await lostPanel.getByText(NO_EMPLOYEE_CODE, { exact: true }).waitFor();
    assert.equal(await lostPanel.locator('table').count(), 0, 'My summary shows only the banner: no table, no zeros');
    assert.equal(await lost.getByRole('button', { name: 'Export CSV', exact: true }).isDisabled(), true, 'nothing to export');
    await axe(lost, 'no employee code 1440');
    report.checks.push({ item: 'RSO login with no employee code', banner: 'pass', noZeros: 'pass', noTable: 'pass' });

    assert.deepEqual(labelFailures, [], 'every tile and field label fits one line on a phone');
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430], oneLineLabels: 'pass', axe: report.accessibility.map((entry) => entry.label) });
    assert.equal(report.detailReads, 0, 'the old account-profile route was never read');
    assert.ok(Object.values(report.callSheetReadsByTask).length > 0 && report.requests.filter((item) => /\/calls$/.test(item.endpoint)).length === report.callSheetReads,
        'every call-sheet request was answered by the mock');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.unexpectedWrites, [], 'opening an account writes nothing');
    assert.deepEqual(report.blockedExternal, []);
} catch (error) {
    report.failure = error.stack || String(error);
    if (lastPage) {
        report.failureBody = (await lastPage.locator('body').innerText().catch(() => 'Unavailable')).slice(0, 4000);
        await lastPage.screenshot({ path: path.join(output, 'scheme-calling-context-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'scheme-calling-context-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, shots: report.shots, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites }, null, 2));
