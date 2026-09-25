/* Customer link review browser fixture (W10-02). Every /api call is answered
 * with synthetic data; every other origin is blocked. Only two writes are
 * allowed: POST /api/events/ticket (the realtime stream a read-only page opens)
 * and POST /api/crm/customers/links (the feature under test). Any other write
 * fails the run.
 *
 * Covers the manual-link counts and do-not-contact badge on the directory, the
 * note that eligible purchases still count source links only, the Link review
 * tab's aria-controls wiring (no dangling id before its panel mounts), the
 * confirmed (no longer provisional) link policy line, the link drawer's dirty
 * guard, unlink, the Kitty tab, the Customer records tab (OB-23 (4): the admin
 * review list of profiles auto-linked by mobile where the names differ), an
 * RSO's refusal, and a link request key built without crypto.randomUUID (an
 * unsecured LAN origin).
 *
 *   SUNAAR_QA_BASE=http://127.0.0.1:5470 node web/test/link-review.browser.mjs
 * Optional SUNAAR_QA_EVIDENCE_DIR writes link-review-browser.json and, on a
 * failure, link-review-failure.png. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';
import { DIALOG_CHECKS, sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5470';
const evidence = process.env.SUNAAR_QA_EVIDENCE_DIR || '';
clearStaleFailure(evidence, 'link-review-failure.png');
const report = { fixtureOnly: true, checks: [], pageErrors: [], writes: [], unexpectedWrites: [], reviewRequests: [], phoneLayout: [] };

const admin = { id: 999991, role: 'super_admin', account_type: 'admin', full_name: 'Link QA Fixture', role_display: 'Super Admin' };
const rso = { id: 999992, role: 'user', account_type: 'employee', full_name: 'RSO QA Fixture', emp_code: '77', branch_ids: [7], role_display: 'RSO' };
const emptyEnvelope = { rows: [], data: [], count: 0, total: 0, pages: 0, page: 1, perPage: 15, status: 'ok' };
const SECTIONS = { linked_bills: 'ok', purchase_history: 'ok', callbacks: 'ok', last_outcome: 'ok', unlinked_bill_matches: 'not_requested' };

const dirRow = (n, extra = {}) => ({
    unique_customer_id: `7/${String(n).padStart(4, '0')}`, customer_id: String(n).padStart(4, '0'), customer_name: `Synthetic Customer ${n}`,
    branch_id: 7, branch_code: 'CHK', branch_name: 'Synthetic showroom seven', mobile: '0000000000', email: null,
    rso_name: 'Synthetic RSO', rso_emp_code: 77, created_date: '2024-04-02', bill_count: 2, manual_bill_count: n === 1 ? 1 : 0,
    first_bill: '2025-05-10', last_bill: '2025-10-01', gross_value: '11500.00', return_value: '0', net_value: '11500.00',
    kitty_status: 'active', kitty_accounts: 1, kitty_active_accounts: 1, manual_kitty_accounts: n === 1 ? 1 : 0,
    open_tasks: 0, overdue_tasks: 0, callback_state: 'none', last_outcome: null,
    contact_restriction: n === 1 ? { restriction: 'do_not_contact', restricted: true, reason: 'Asked on a call', storage: 'configured' }
        : { restriction: 'unknown', restricted: false, storage: 'configured' },
    eligible_bill_count: 1, eligible_net: '10000.00', last_qualifying_purchase: '2025-05-10', inactivity_bucket: 'months_3_6', cohort: 'existing',
    shared_mobile_records: 0, match_rank: null, match_type: null, ...extra,
});
const directory = (user, q) => ({
    rows: q === '1949' ? [] : [dirRow(1), dirRow(2)], total: q === '1949' ? 0 : 2, page: 1, perPage: 15, pages: q === '1949' ? 0 : 1,
    access_scope: user.role === 'user' ? 'own_and_assigned_customers' : 'full_business', exact_match_count: q ? 0 : null,
    unlinked_bill_matches: q === '1949' ? { status: 'ok', count: 1, bills: [{ fy_year: 2025, branch_id: 7, branch_code: 'CHK', invoice_no: '1949', reason: 'ambiguous' }] } : null,
    purchase_history_as_of: '2026-09-19', cohort_period: { from: '2026-04-01', to: '2026-09-19' }, callback_source: 'ok',
    sections: { ...SECTIONS, ...(q ? { unlinked_bill_matches: 'ok' } : {}) }, bills_as_of: '2026-09-19T02:00:00.000Z', stale: false,
    link_overrides: 'ok', link_review_available: user.role !== 'user', coverage_available: user.role === 'super_admin', contact_masked: user.role === 'user',
});
const billRow = (key, invoice, reason, extra = {}) => ({
    entity_type: 'bill', entity_key: key, fy_year: 2025, branch_id: 7, branch_code: 'CHK', branch_name: 'Synthetic showroom seven',
    invoice_no: invoice, bill_first_date: '2025-10-01', gross_amt: '1500.00', return_amt: '0.00', net_amt: '1500.00', customer_identity_count: 2,
    reason, current: { link_method: 'none', customer: null }, override: null,
    candidates: [
        { unique_customer_id: '7/0012', customer_id: '0012', customer_name: 'Asha Synthetic', in_master: true, documents: 1, document_amount: '1000.00' },
        { unique_customer_id: '7/99', customer_id: '99', customer_name: 'Ravi Synthetic', in_master: true, documents: 1, document_amount: '500.00' },
    ],
    ...extra,
});
/* OQ-05 was confirmed on 19-Sep-2026 (batch U207), so the policy is no longer
   provisional and the page must not call it one. */
const policy = { roles: ['super_admin', 'admin'], provisional: false, second_approver: false, merges: 'never', same_showroom_only: true,
    label: 'Super admins and admins may link or unlink. Every change is audited and reversible; customer records are never merged.' };
const review = (params) => {
    const type = params.get('type') || 'bill';
    const state = params.get('state') || 'open';
    let summary;
    if (type === 'bill') {
        summary = { open: { ambiguous: 1, blank_customer: 1, customer_not_in_master: 0 }, resolved: { ambiguous: 0, blank_customer: 0, customer_not_in_master: 0, source_linked: 1 }, open_total: 2, resolved_total: 1 };
    } else if (type === 'customer_identity') {
        summary = { open: { name_differs: 2 }, resolved: { name_differs: 0, source_linked: 1 }, open_total: 2, resolved_total: 1 };
    } else {
        summary = { open: { customer_not_in_master: 1 }, resolved: { customer_not_in_master: 0, source_linked: 0 }, open_total: 1, resolved_total: 0 };
    }
    let rows;
    if (type === 'customer_identity') {
        /* OB-23 (4). Two records one real mobile put in one profile under
           clearly different names, plus one already corrected. A corrected
           record has LEFT the automatic group, so the API sends
           group_records: null - the cell must say so, never "0 records". */
        rows = [identityRow('7/0960', '0960', 'Vipin Kumar', '9811112222', '2024-06-01', 'CHK'),
            identityRow('8/0961', '0961', 'Sunita Devi', '9811112222', '2024-06-02', 'DLK'),
            identityRow('9/0962', '0962', 'Corrected Synthetic', '9833334444', '2024-06-03', 'NRB', {
                reason: 'source_linked', group_records: null, link_method: 'manual',
                current: { link_method: 'unlinked', customer: null },
                override: { id: '7', action: 'unlink', reason: 'Mother and daughter share one number', actor_name: 'Synthetic admin', created_at: '2026-09-20T06:00:00.000Z' },
            })];
    } else if (type === 'kitty_account') {
        rows = [{ entity_type: 'kitty_account', entity_key: '7/0555/G9/00091/2025-01-01', branch_id: 7, branch_code: 'CHK', branch_name: 'Synthetic showroom seven',
            scheme_account_no: '00091', scheme_group_id: 'G9', enrollment_date: '2025-01-01', account_close_date: null, group_status: 'Active', seen_now: true,
            is_actionable: true, reason: 'customer_not_in_master', current: { link_method: 'none', customer: null }, override: null,
            source_customer: { unique_customer_id: '7/0555', customer_id: '0555', customer_name: 'Kitty only synthetic', mobile: '9000000555', in_master: false },
            candidates: [{ unique_customer_id: '7/0555', customer_id: '0555', customer_name: 'Kitty only synthetic', in_master: false }] }];
    } else if (state === 'resolved') {
        rows = [billRow('2025/7/1001', '1001', 'source_linked', {
            current: { link_method: 'manual', customer: { unique_customer_id: '7/12', customer_id: '12', customer_name: 'Asha Synthetic' } },
            override: { id: '3', action: 'link', reason: 'Correct record', actor_name: 'Synthetic admin', created_at: '2026-09-18T06:00:00.000Z' },
            customer_identity_count: 1, candidates: [{ unique_customer_id: '7/0012', customer_id: '0012', customer_name: 'Asha Synthetic', in_master: true, documents: 1 }] })];
    } else {
        rows = [
            billRow('2025/7/1949', '1949', 'ambiguous'),
            billRow('2025/7/1006', '1006', 'blank_customer', { customer_identity_count: 0, candidates: [], invoice_no: '1006' }),
        ];
    }
    return { rows, total: rows.length, page: 1, perPage: 15, pages: 1, type, filters: {}, summary, sections: { candidates: 'ok' }, policy,
        roster_basis: 'active_showrooms_only', contact_masked: false, bills_as_of: '2026-09-19T02:00:00.000Z', stale: false };
};
/* One showroom customer record in the auto-linked-by-mobile review list. */
const identityRow = (key, code, name, mobile, created, branchCode, extra = {}) => ({
    entity_type: 'customer_identity', entity_key: key, branch_id: Number(key.split('/')[0]), branch_code: branchCode,
    branch_name: `Synthetic showroom ${branchCode}`, reason: 'name_differs',
    current: { link_method: 'direct', customer: { unique_customer_id: key, customer_id: code, customer_name: name } },
    override: null,
    source_customer: { unique_customer_id: key, customer_id: code, customer_name: name, mobile, created_date: created, in_master: true },
    group_records: 2, link_method: 'mobile', candidates: [], ...extra,
});

const history = { rows: [
    { id: '2', action: 'unlink', customer: null, previous: { link_method: 'manual', customer: { unique_customer_id: '7/0012', customer_id: '0012', customer_name: 'Asha Synthetic' } },
        reason: 'Hold until confirmed', actor_name: 'Synthetic owner', created_at: '2026-09-18T07:00:00.000Z' },
    { id: '1', action: 'link', customer: { unique_customer_id: '7/0012', customer_id: '0012', customer_name: 'Asha Synthetic' }, previous: { link_method: 'none', customer: null },
        reason: 'Customer confirmed', actor_name: 'Synthetic admin', created_at: '2026-09-18T06:00:00.000Z' },
], total: 2, page: 1, perPage: 15, pages: 1, basis: 'append_only_history' };

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let lastPage = null;                                   // the page a failure screenshot comes from
try {
    const contextFor = async (user) => {
        const context = await browser.newContext();
        await context.addInitScript((fixtureUser) => {
            localStorage.setItem('sunaar.token', 'isolated-test-fixture');
            localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
        }, user);
        await context.route('**/*', async (route) => {
            const request = route.request();
            const url = new URL(request.url());
            if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
            const endpoint = url.pathname.slice(4);
            const method = request.method();
            if (method !== 'GET') {
                if (method === 'POST' && endpoint === '/events/ticket') return route.fulfill({ status: 200, json: { ticket: 'fixture' } });
                if (method === 'POST' && endpoint === '/crm/customers/links') {
                    const body = request.postDataJSON();
                    report.writes.push(body);
                    return route.fulfill({ status: 201, json: { event: { id: '9', created_at: '2026-09-19T05:00:00.000Z' }, entity_type: body.entityType,
                        entity_key: body.entityKey, action: body.action, link_method: body.action === 'link' ? 'manual' : 'unlinked',
                        unique_customer_id: body.customerId ?? null, previous: { link_method: 'none', unique_customer_id: null }, requestKey: body.requestKey, replayed: false } });
                }
                report.unexpectedWrites.push(`${method} ${endpoint}`);
                return route.fulfill({ status: 500, json: { message: 'Unexpected write in fixture' } });
            }
            let data = emptyEnvelope;
            let status = 200;
            if (endpoint === '/auth/me') data = { user };
            else if (endpoint === '/crm/customers/filter-options') {
                data = { showrooms: [{ branch_id: 7, code: 'CHK', name: 'Synthetic showroom seven' }], owners: [], access_scope: 'full_business',
                    sections: { showrooms: 'ok', owners: 'ok' }, cohort_period: { from: '2026-04-01', to: '2026-09-19' } };
            } else if (endpoint === '/crm/customers') {
                data = directory(user, url.searchParams.get('q') || '');
                if (url.searchParams.get('branchIds') === '7' && url.searchParams.get('q')) {
                    data = { ...data, rows: [dirRow(12, { unique_customer_id: '7/12', customer_id: '12', customer_name: 'Asha Duplicate' })], total: 1, pages: 1 };
                }
            } else if (endpoint === '/crm/customers/link-review') {
                report.reviewRequests.push(Object.fromEntries(url.searchParams));
                if (url.searchParams.get('q') === 'nocfg') { status = 503; data = { message: 'not configured', code: 'link_overrides_not_configured' }; }
                else data = review(url.searchParams);
            } else if (endpoint === '/crm/customers/link-history') data = history;
            return route.fulfill({ status, json: data });
        });
        const page = await context.newPage();
        lastPage = page;
        page.on('pageerror', (error) => report.pageErrors.push(error.message));
        return { context, page };
    };
    /* Rows are RecordList cards (batch 18): a card is found by its title; its
       row actions sit in the collapsed body, so the card is opened first and
       the action is scoped to it (the button no longer names its record). */
    const cardOf = (scope, title) => scope.locator('.ax-list-card').filter({ has: scope.page().locator('.ax-list-title', { hasText: title }) }).first();
    const openCard = async (card) => {
        const head = card.locator('button.ax-list-head');
        if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
        await card.locator('.ax-list-head[aria-expanded="true"]').waitFor();
        return card;
    };
    const rowAction = async (scope, title, label) => (await openCard(cardOf(scope, title))).getByRole('button', { name: label, exact: true });
    const noOverflow = async (page, label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: page overflow`);

    /* 1. Admin: directory badges, then the Link review tab. */
    const { context, page } = await contextFor(admin);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/crm/customers`);
    await page.getByRole('link', { name: 'Synthetic Customer 1', exact: true }).first().waitFor({ timeout: 20000 });
    const customersPanel = page.locator('#customer-directory-panel-customers');
    await customersPanel.locator('.ax-list').getByText('Do not contact', { exact: true }).first().waitFor();
    await page.getByText('incl. 1 manual link', { exact: true }).first().waitFor();
    await page.getByText(/Active Kitty · 1 account · 1 manually linked/).first().waitFor();
    assert.equal(report.reviewRequests.length, 0, 'the review loads only when its tab opens');
    report.checks.push({ step: 'directory: do-not-contact badge, manual link counts', status: 'pass' });

    /* U202 dropped the per-row "Source links only · manual links not counted"
       label; the one note under the table is what now says it, so the label must
       be gone from every row and the note must still be there. */
    const row1 = cardOf(customersPanel, 'Synthetic Customer 1');
    assert.equal(await row1.getByText(/Source links only/).count(), 0, 'the per-row source-links label is gone (U202)');
    await page.getByText(/eligible purchases, cohort and inactivity still count source links only\./).first().waitFor();
    report.checks.push({ step: 'fix: one note says eligible purchases still count source links only (U202)', status: 'pass' });

    /* Fix check: the Link review tab controls a panel only once that panel exists. */
    const reviewTab = page.getByRole('tab', { name: 'Link review', exact: true });
    assert.equal(await reviewTab.getAttribute('aria-controls'), null, 'no dangling aria-controls before the panel mounts');
    assert.equal(await page.locator('#customer-directory-panel-links').count(), 0);
    assert.equal(await page.getByRole('tab', { name: 'Customers', exact: true }).getAttribute('aria-controls'), 'customer-directory-panel-customers');

    await page.getByRole('tab', { name: 'Link review', exact: true }).click();
    await page.getByText('Invoice 1949', { exact: true }).first().waitFor();
    assert.equal(await page.getByRole('tab', { name: 'Link review', exact: true }).getAttribute('aria-selected'), 'true');
    assert.equal(await reviewTab.getAttribute('aria-controls'), 'customer-directory-panel-links');
    assert.equal(await page.locator('#customer-directory-panel-links[role="tabpanel"]').count(), 1, 'aria-controls names a panel in the DOM');
    report.checks.push({ step: 'fix: aria-controls only once the review panel is rendered', status: 'pass' });
    await page.getByText(/Link policy/).first().waitFor();
    assert.equal(await page.getByText(/Provisional policy/).count(), 0, 'OQ-05 is confirmed (U207): nothing calls the policy provisional');
    await page.getByText('Needs review: 1 ambiguous · 1 without a customer ID · 0 with an unknown customer ID · Corrected: 1.', { exact: true }).waitFor();
    await page.getByText('0012 · Asha Synthetic; 99 · Ravi Synthetic', { exact: true }).first().waitFor();
    assert.equal(await page.getByRole('link', { name: 'Synthetic Customer 1', exact: true }).first().isVisible(), false, 'the customers panel is hidden');
    report.checks.push({ step: 'link review tab: rows, candidates, confirmed link policy, summary', status: 'pass' });

    /* 2. Link drawer: dirty guard, then a link with a candidate and a reason. */
    const linksPanel = page.locator('#customer-directory-panel-links');
    await (await rowAction(linksPanel, 'Invoice 1949', 'Link')).click();
    const drawer = page.getByRole('dialog', { name: 'Link Invoice 1949', exact: true });
    await drawer.waitFor();
    await drawer.getByRole('textbox', { name: /Reason for this correction/ }).fill('Customer confirmed the purchase at the counter.');
    await page.keyboard.press('Escape');
    const discard = page.getByRole('alertdialog', { name: 'Discard This Correction?', exact: true });
    await discard.waitFor();
    await discard.getByRole('button', { name: 'Keep editing', exact: true }).click();
    await discard.waitFor({ state: 'hidden' });
    assert.equal(await drawer.getByRole('textbox', { name: /Reason for this correction/ }).inputValue(), 'Customer confirmed the purchase at the counter.', 'the reason survives Keep editing');
    await drawer.getByRole('button', { name: 'Link bill', exact: true }).click();
    await drawer.getByText('Choose the customer this record belongs to.', { exact: true }).waitFor();
    assert.equal(report.writes.length, 0, 'no write without a customer');
    await drawer.getByRole('combobox', { name: 'Link to customer', exact: true }).click();
    await page.getByRole('option', { name: 'Asha Synthetic · ID 0012 · on the documents', exact: true }).click();
    await drawer.getByRole('button', { name: 'Change history', exact: false }).first().click();
    await drawer.getByText(/Linked to Asha Synthetic · ID 0012/).waitFor();
    await drawer.getByText(/Unlinked/).first().waitFor();
    await drawer.getByRole('button', { name: 'Link bill', exact: true }).click();
    await drawer.waitFor({ state: 'hidden' });
    assert.equal(report.writes.length, 1);
    const [linkBody] = report.writes;
    assert.deepEqual({ ...linkBody, requestKey: undefined }, { entityType: 'bill', entityKey: '2025/7/1949', action: 'link', customerId: '7/0012',
        reason: 'Customer confirmed the purchase at the counter.', requestKey: undefined });
    assert.match(linkBody.requestKey, /^[A-Za-z0-9_-]{16,100}$/);
    report.checks.push({ step: 'link drawer: isDirty guard, required customer, history, POST body', status: 'pass' });

    /* 3. Search another customer of the showroom and unlink a corrected record. */
    await linksPanel.getByRole('combobox', { name: 'Review state', exact: true }).click();
    await page.getByRole('option', { name: 'Corrected', exact: true }).click();
    await page.getByText('Invoice 1001', { exact: true }).first().waitFor();
    await page.getByText('Manual link', { exact: true }).first().waitFor();
    await (await rowAction(linksPanel, 'Invoice 1001', 'Unlink')).click();
    const unlink = page.getByRole('dialog', { name: 'Unlink Invoice 1001', exact: true });
    await unlink.waitFor();
    assert.equal(await unlink.getByRole('combobox', { name: 'Link to customer', exact: true }).count(), 0, 'an unlink names no customer');
    await unlink.getByRole('textbox', { name: /Reason for this correction/ }).fill('Wrong record; hold until confirmed.');
    await unlink.getByRole('button', { name: 'Unlink bill', exact: true }).click();
    await unlink.waitFor({ state: 'hidden' });
    assert.deepEqual({ ...report.writes[1], requestKey: undefined }, { entityType: 'bill', entityKey: '2025/7/1001', action: 'unlink',
        reason: 'Wrong record; hold until confirmed.', requestKey: undefined });
    await (await rowAction(linksPanel, 'Invoice 1001', 'Relink')).click();
    const relink = page.getByRole('dialog', { name: 'Link Invoice 1001', exact: true });
    await relink.waitFor();
    await relink.getByRole('textbox', { name: 'Find a customer of this showroom', exact: true }).fill('Asha');
    await relink.getByRole('combobox', { name: 'Link to customer', exact: true }).click();
    await page.getByRole('option', { name: /Asha Duplicate · ID 12/ }).waitFor();
    assert.equal(await page.getByRole('option', { name: /Asha Duplicate · ID 12 · 0000000000 · counts here now/ }).count(), 1, 'the current customer is marked');
    /* Escape closes only the open list; the drawer around it stays open. */
    await page.keyboard.press('Escape');
    await page.getByRole('option', { name: /Asha Duplicate · ID 12/ }).waitFor({ state: 'detached' });
    assert.equal(await relink.isVisible(), true, 'Escape in the customer list leaves the drawer open');
    await relink.getByRole('button', { name: 'Cancel', exact: true }).click();
    await relink.waitFor({ state: 'hidden' });
    assert.equal(report.writes.length, 2, 'cancel writes nothing');
    report.checks.push({ step: 'corrected records: unlink, relink search within the showroom, cancel', status: 'pass' });

    /* 4. Kitty accounts and the not-configured state. */
    await linksPanel.getByRole('combobox', { name: 'Record type', exact: true }).click();
    await page.getByRole('option', { name: 'Kitty accounts', exact: true }).click();
    await page.getByText('Kitty A/C 00091', { exact: true }).first().waitFor();
    await page.getByText(/ID 0555 · Kitty only synthetic/).first().waitFor();
    assert.ok(report.reviewRequests.some((entry) => entry.type === 'kitty_account'));

    /* 4b. OB-23 (4): the auto-linked-by-mobile list is reachable in the app.
       Before this it existed only in the API: the Record type control offered
       Bills and Kitty accounts alone, and an identity row reaching the drawer
       would have been titled "Kitty A/C undefined". */
    await linksPanel.getByRole('combobox', { name: 'Record type', exact: true }).click();
    await page.getByRole('option', { name: 'Customer records', exact: true }).click();
    await page.getByText('Customer ID 0960', { exact: true }).first().waitFor();
    assert.ok(report.reviewRequests.some((entry) => entry.type === 'customer_identity'), 'the page asks for the identity list');
    assert.equal(await page.getByText(/Kitty A\/C undefined/).count(), 0, 'an identity row is never titled as a Kitty account');
    const vipinRow = await openCard(cardOf(linksPanel, 'Customer ID 0960'));
    const vipinText = (await vipinRow.innerText()).replace(/\s+/g, ' ');
    assert.match(vipinText, /Vipin Kumar/, `the name on the record is shown: ${vipinText}`);
    assert.match(vipinText, /2 records on this mobile/, `the group size is shown: ${vipinText}`);
    assert.match(vipinText, /Auto-linked by mobile, names differ clearly/, `the reason reads in words: ${vipinText}`);
    assert.match(vipinText, /Linked by mobile/, `the current state is said in identity words: ${vipinText}`);
    /* A corrected record has left the automatic group: a missing figure, never 0. */
    const correctedText = (await (await openCard(cardOf(linksPanel, 'Customer ID 0962'))).innerText()).replace(/\s+/g, ' ');
    assert.match(correctedText, /Not in an automatic group/, `a corrected record says so: ${correctedText}`);
    assert.doesNotMatch(correctedText, /0 records on this mobile/, `never a zero group: ${correctedText}`);
    /* The list splits nothing by itself: an admin does it, with a reason, in
       the shared drawer - and an identity link is cross-showroom on purpose. */
    await (await rowAction(linksPanel, 'Customer ID 0960', 'Unlink')).click();
    const identityDrawer = page.getByRole('dialog', { name: 'Unlink Customer ID 0960', exact: true });
    await identityDrawer.waitFor();
    await identityDrawer.getByText('Mobile group', { exact: true }).waitFor();
    await identityDrawer.getByText(/This customer record then stands on its own/).waitFor();
    assert.equal(await identityDrawer.getByText(/A record links only to a customer of its own showroom/).count(), 0,
        'the same-showroom rule is not claimed for an identity link');
    const writesBeforeIdentity = report.writes.length;
    await identityDrawer.getByRole('button', { name: 'Cancel', exact: true }).click();
    await identityDrawer.waitFor({ state: 'hidden' });
    assert.equal(report.writes.length, writesBeforeIdentity, 'opening and cancelling writes nothing');
    await page.getByText(/A customer record may be linked to a record of ANY showroom/).first().waitFor();
    report.checks.push({ step: 'customer records: the auto-linked-by-mobile review list', status: 'pass' });

    /* Back to Kitty accounts for the not-configured state below. */
    await linksPanel.getByRole('combobox', { name: 'Record type', exact: true }).click();
    await page.getByRole('option', { name: 'Kitty accounts', exact: true }).click();
    await page.getByText('Kitty A/C 00091', { exact: true }).first().waitFor();
    await linksPanel.getByRole('searchbox', { name: 'Find record', exact: true }).fill('nocfg');
    await page.getByText(/Link corrections are not configured on this database yet/).waitFor();
    await page.getByText('Link corrections not configured', { exact: true }).first().waitFor();
    report.checks.push({ step: 'Kitty accounts and the not-configured state', status: 'pass' });

    /* 5. Back to customers keeps the list; the unlinked notice opens the review with the invoice. */
    await page.getByRole('tab', { name: 'Customers', exact: true }).click();
    await page.getByRole('link', { name: 'Synthetic Customer 2', exact: true }).first().waitFor();
    await customersPanel.getByRole('searchbox', { name: 'Find customer', exact: true }).fill('1949');
    await page.getByText(/Bill 1949 found but not linked to a customer/).waitFor();
    const before = report.reviewRequests.length;
    await page.getByRole('button', { name: 'Review in Link review', exact: true }).click();
    await page.getByText('Invoice 1949', { exact: true }).first().waitFor();
    assert.ok(report.reviewRequests.slice(before).some((entry) => entry.q === '1949'), 'the review searches the invoice');
    report.checks.push({ step: 'tab switch keeps state; unlinked notice opens the review', status: 'pass' });

    /* 6. Every width: no overflow on the review, phones use cards; the drawer fits. */
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/customers`);
        // A same-URL navigation keeps the history state, so the saved tab may be restored.
        await page.getByRole('tab', { name: 'Customers', exact: true }).waitFor({ timeout: 20000 });
        await page.getByRole('tab', { name: 'Link review', exact: true }).click();
        await page.getByText('Invoice 1949', { exact: true }).first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        await noOverflow(page, `review ${width}`);
        if (width < 768) {
            const card = await openCard(cardOf(page.locator('#customer-directory-panel-links'), 'Invoice 1949'));
            await card.getByText('Customer IDs on Documents', { exact: true }).waitFor();
            await card.getByRole('button', { name: 'Link', exact: true }).click();
            const phoneDrawer = page.getByRole('dialog', { name: 'Link Invoice 1949', exact: true });
            await phoneDrawer.waitFor();
            await noOverflow(page, `drawer ${width}`);
            await phoneDrawer.getByRole('button', { name: 'Cancel', exact: true }).click();
            await phoneDrawer.waitFor({ state: 'hidden' });
        }
        report.checks.push({ width, overflow: 'pass' });
    }

    /* 6b. Phone layout (owner, 24-Sep-2026): the Link review tab with a card
       opened, and its Link drawer, at 360 / 390 / 430 on a touch screen
       (helpers/mobile-probe.mjs). The drawer covers the page on purpose, so
       it skips the floating check. Nothing is saved. */
    const writesBeforeProbe = report.writes.length;
    for (const [label, ready, checks] of [
        ['review card', async () => {}],
        ['link drawer', async () => {
            await cardOf(page.locator('#customer-directory-panel-links'), 'Invoice 1949').getByRole('button', { name: 'Link', exact: true }).click();
            await page.getByRole('dialog', { name: 'Link Invoice 1949', exact: true }).getByRole('button', { name: 'Link bill', exact: true }).waitFor();
        }, DIALOG_CHECKS],
    ]) {
        await sweepPhoneAll(page, `link-review ${label}`, {
            results: report.phoneLayout,
            shots: evidence || null,
            ...(checks ? { checks } : {}),
            open: async () => {
                await page.goto(`${base}/crm/customers`);
                await page.getByRole('tab', { name: 'Customers', exact: true }).waitFor({ timeout: 20000 });
                await page.getByRole('tab', { name: 'Link review', exact: true }).click();
                await page.getByText('Invoice 1949', { exact: true }).first().waitFor();
                const card = await openCard(cardOf(page.locator('#customer-directory-panel-links'), 'Invoice 1949'));
                await card.getByText('Customer IDs on Documents', { exact: true }).waitFor();
                await ready();
            },
        });
    }
    assert.equal(report.writes.length, writesBeforeProbe, 'the phone probe saved nothing');
    report.checks.push({ step: 'phone layout probe at 360 / 390 / 430', status: 'pass' });
    await context.close();

    /* 7. An RSO sees no Link review tab and never calls the review. */
    const { context: rsoContext, page: rsoPage } = await contextFor(rso);
    const reviewCount = report.reviewRequests.length;
    await rsoPage.setViewportSize({ width: 1440, height: 900 });
    await rsoPage.goto(`${base}/crm/customers`);
    await rsoPage.getByRole('link', { name: 'Synthetic Customer 1', exact: true }).first().waitFor({ timeout: 20000 });
    assert.equal(await rsoPage.getByRole('tab', { name: 'Link review', exact: true }).count(), 0);
    assert.equal(await rsoPage.getByRole('tablist').count(), 0);
    assert.equal(report.reviewRequests.length, reviewCount);
    await rsoContext.close();
    report.checks.push({ step: 'RSO: no Link review tab, no review request', status: 'pass' });

    /* 8. Fix check: without crypto.randomUUID (plain-HTTP LAN) the link still submits with a valid request key. */
    const { context: lanContext, page: lanPage } = await contextFor(admin);
    await lanContext.addInitScript(() => { Object.defineProperty(Crypto.prototype, 'randomUUID', { value: undefined, configurable: true }); });
    await lanPage.setViewportSize({ width: 1440, height: 900 });
    await lanPage.goto(`${base}/crm/customers`);
    assert.equal(await lanPage.evaluate(() => typeof globalThis.crypto.randomUUID), 'undefined', 'randomUUID is unavailable in this context');
    await lanPage.getByRole('tab', { name: 'Link review', exact: true }).click();
    await lanPage.getByText('Invoice 1949', { exact: true }).first().waitFor({ timeout: 20000 });
    await (await rowAction(lanPage.locator('#customer-directory-panel-links'), 'Invoice 1949', 'Link')).click();
    const lanDrawer = lanPage.getByRole('dialog', { name: 'Link Invoice 1949', exact: true });
    await lanDrawer.waitFor();
    await lanDrawer.getByRole('textbox', { name: /Reason for this correction/ }).fill('Checked over the LAN.');
    await lanDrawer.getByRole('combobox', { name: 'Link to customer', exact: true }).click();
    await lanPage.getByRole('option', { name: 'Asha Synthetic · ID 0012 · on the documents', exact: true }).click();
    const writesBefore = report.writes.length;
    await lanDrawer.getByRole('button', { name: 'Link bill', exact: true }).click();
    await lanDrawer.waitFor({ state: 'hidden' });
    assert.equal(report.writes.length, writesBefore + 1, 'the link was submitted');
    assert.match(report.writes.at(-1).requestKey, /^[0-9a-f]{32}$/, 'getRandomValues fallback key');
    await lanContext.close();
    report.checks.push({ step: 'fix: link submits without crypto.randomUUID (getRandomValues key)', status: 'pass' });

    assert.deepEqual(report.unexpectedWrites, [], 'no write other than the ticket and the link change');
    assert.deepEqual(report.pageErrors, []);
    report.ok = true;
} catch (error) {
    report.ok = false;
    report.failure = error.message;
    const shot = lastPage;
    if (shot && evidence) {
        report.failureUrl = shot.url();
        report.failureBody = (await shot.locator('body').innerText().catch(() => 'Unavailable')).slice(0, 4000);
        await fs.mkdir(evidence, { recursive: true });
        await shot.screenshot({ path: path.join(evidence, 'link-review-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    if (evidence) {
        await fs.mkdir(evidence, { recursive: true });
        await fs.writeFile(path.join(evidence, 'link-review-browser.json'), JSON.stringify(report, null, 2));
    }
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, writes: report.writes.length, unexpectedWrites: report.unexpectedWrites, pageErrors: report.pageErrors }, null, 2));
