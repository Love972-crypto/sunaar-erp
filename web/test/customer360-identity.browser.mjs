/* Customer 360 identity across showrooms (OB-23, owner decision 20-Sep-2026,
 * OWNER_DECISIONS batch 12).
 *
 * A shared family number can put two real people into one profile, so the
 * profile must SAY that the showroom customer IDs were linked automatically
 * from the mobile number, list every linked showroom with its own ID and its
 * own date, and offer an ADMINISTRATOR the unlink. This fixture proves:
 *   - the automatic-link notice and the linked-showroom list for an admin;
 *   - the unlink control, its mandatory-reason dialog (window.confirm is
 *     forbidden in this app) and the single POST it sends;
 *   - a customer whose mobile is a placeholder (9999999999) says why it can
 *     never link, and is offered no unlink;
 *   - a branch manager is offered no unlink control at all (can_unlink false);
 *   - a viewer whose access_scope is not full_business, and who therefore may
 *     be seeing only their own showroom's record of a customer who really has
 *     several, is told "...that you can open" and never that no other ID
 *     exists - while a full-business viewer is told plainly;
 *   - 1440 and 390 with no horizontal page scroll.
 *
 * OB-23, the TOTALS ROLLUP (same owner decision): the profile SAYS which
 * identity its money figures cover, and when the viewer's Customer 360 scope
 * hides linked showroom IDs it says how many - never silently including one
 * (a scope leak) and never silently dropping one (a part passed off as the
 * whole).
 *
 * OB-19, WHATSAPP CONSENT (owner decision 20-Sep-2026): consent is ASSUMED
 * YES for every customer and is never shown as a recorded consent; a staff
 * member can record the exception when a customer objects, with a mandatory
 * reason in the app's own dialog; a do-not-contact customer is told the
 * restriction applies regardless.
 *
 * Every /api call is answered with synthetic data. The one write allowed
 * without the fixture failing is the realtime ticket POST; the unlink POST is
 * recorded and asserted explicitly.
 *
 * Run against a Vite started with SUNAAR_QA_FIXTURE=1 (helpers/qaGuard.mjs):
 *   SUNAAR_QA_NODE_MODULES=<dir with playwright> SUNAAR_QA_BASE=http://127.0.0.1:<port> \
 *     SUNAAR_QA_EVIDENCE_DIR=<dir> node web/test/customer360-identity.browser.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { DIALOG_CHECKS, sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const report = { fixtureOnly: true, checks: [], pageErrors: [], unexpectedWrites: [], unlinkWrites: [], whatsappWrites: [], phoneLayout: [] };

const KEY = '999/00012';
const JUNK_KEY = '999/00900';
const ADMIN = { id: 999501, role: 'admin', account_type: 'admin', full_name: 'Synthetic Admin', role_display: 'Admin' };
const MANAGER = { id: 999502, role: 'branch_manager', account_type: 'employee', sub: 999502, branch_ids: [999], full_name: 'Synthetic Manager', role_display: 'Branch Manager' };

const emptyEnvelope = { rows: [], total: 0, page: 1, perPage: 15, pages: 0, status: 'ok' };

const identityOf = (key, mobile) => ({
    id: 501, unique_customer_id: key, customer_id: key.split('/')[1], customer_name: 'Synthetic Customer',
    branch_id: 999, branch_code: 'QA', branch_name: 'Synthetic showroom', mobile, email: null,
    rso_name: 'Synthetic Owner', rso_emp_code: 9001, created_date: '2023-04-04',
    birthday: null, anniversary: null, birthday_source: null, birthday_effective: null, birthday_corrected: false,
    anniversary_source: null, anniversary_effective: null, anniversary_corrected: false,
    dates_corrected_by_name: null, dates_corrected_at: null,
    first_synced_at: '2026-08-14T02:30:00Z', last_synced_at: '2026-08-14T02:30:00Z', last_source: 'jeweldb_customer_master',
});

/* The linked group: this showroom's ID and one older ID in another showroom,
   joined by the mobile number alone. */
const LINKED = (unlinked) => ({
    status: 'ok', basis: 'normalised_last_10_digits_indian_mobile_not_junk',
    rule: 'Linked automatically on a mobile number of exactly 10 digits starting 6-9 that is not a placeholder or a straight run of digits.',
    mobile_linkable: true, not_linkable_reason: null,
    records: unlinked ? [
        { unique_customer_id: KEY, customer_id: '00012', customer_name: 'Synthetic Customer', branch_id: 999, branch_code: 'QA',
            branch_name: 'Synthetic showroom', created_date: '2023-04-04', rso_name: 'Synthetic Owner', rso_emp_code: 9001,
            link_method: 'self', is_self: true },
    ] : [
        { unique_customer_id: '998/00077', customer_id: '00077', customer_name: 'Synthetic Relative', branch_id: 998, branch_code: 'QB',
            branch_name: 'Synthetic showroom two', created_date: '2021-06-15', rso_name: 'Other RSO', rso_emp_code: 9003,
            link_method: 'mobile', is_self: false },
        { unique_customer_id: KEY, customer_id: '00012', customer_name: 'Synthetic Customer', branch_id: 999, branch_code: 'QA',
            branch_name: 'Synthetic showroom', created_date: '2023-04-04', rso_name: 'Synthetic Owner', rso_emp_code: 9001,
            link_method: 'self', is_self: true },
    ],
    auto_linked: !unlinked, manually_linked: false, linked_records: unlinked ? 0 : 1, showrooms: unlinked ? 1 : 2,
    customer_since: unlinked
        ? { date: '2023-04-04', unique_customer_id: KEY, branch_code: 'QA', branch_name: 'Synthetic showroom', basis: 'oldest_showroom_customer_id_creation_date_across_linked_ids' }
        : { date: '2021-06-15', unique_customer_id: '998/00077', branch_code: 'QB', branch_name: 'Synthetic showroom two', basis: 'oldest_showroom_customer_id_creation_date_across_linked_ids' },
    override: unlinked
        ? { action: 'unlink', reason: 'Mother and daughter share one number', actor_name: 'Synthetic Admin', at: '2026-09-21T06:00:00Z' }
        : null,
    can_unlink: true, entity_type: 'customer_identity',
});

/* The record stands ALONE in the answer: either because nothing else really
   links to it, or because the viewer's own Customer 360 scope filtered the
   other showrooms' records out. The payload is identical; only access_scope
   tells the two apart, so the profile's wording must depend on it. */
const ALONE = {
    status: 'ok', basis: 'normalised_last_10_digits_indian_mobile_not_junk',
    rule: 'Linked automatically on a mobile number of exactly 10 digits starting 6-9 that is not a placeholder or a straight run of digits.',
    mobile_linkable: true, not_linkable_reason: null,
    records: [{ unique_customer_id: KEY, customer_id: '00012', customer_name: 'Synthetic Customer', branch_id: 999, branch_code: 'QA',
        branch_name: 'Synthetic showroom', created_date: '2023-04-04', rso_name: 'Synthetic Owner', rso_emp_code: 9001,
        link_method: 'self', is_self: true }],
    auto_linked: false, manually_linked: false, linked_records: 0, showrooms: 1,
    customer_since: { date: '2023-04-04', unique_customer_id: KEY, branch_code: 'QA', branch_name: 'Synthetic showroom',
        basis: 'oldest_showroom_customer_id_creation_date_across_linked_ids' },
    override: null, can_unlink: false, entity_type: 'customer_identity',
};

/* The placeholder staff type: it can never link, and the profile says why. */
const JUNK_LINKED = {
    status: 'ok', basis: 'normalised_last_10_digits_indian_mobile_not_junk',
    rule: 'Linked automatically on a mobile number of exactly 10 digits starting 6-9 that is not a placeholder or a straight run of digits.',
    mobile_linkable: false, not_linkable_reason: 'all_same_digit',
    records: [{ unique_customer_id: JUNK_KEY, customer_id: '00900', customer_name: 'Placeholder Customer', branch_id: 999, branch_code: 'QA',
        branch_name: 'Synthetic showroom', created_date: '2024-05-01', rso_name: 'Synthetic Owner', rso_emp_code: 9001,
        link_method: 'self', is_self: true }],
    auto_linked: false, manually_linked: false, linked_records: 0, showrooms: 1,
    customer_since: { date: '2024-05-01', unique_customer_id: JUNK_KEY, branch_code: 'QA', branch_name: 'Synthetic showroom',
        basis: 'oldest_showroom_customer_id_creation_date_across_linked_ids' },
    override: null, can_unlink: true, entity_type: 'customer_identity',
};

const ASSUMED_WHATSAPP = { consent: 'assumed_yes', opted_out: false, recorded: false, reason: null, at: null, by_name: null,
    basis: 'assumed_yes_unless_the_customer_objected', storage: 'configured' };
const OPTED_OUT_WHATSAPP = { consent: 'no', opted_out: true, recorded: true, reason: 'Asked on a call not to be messaged',
    at: '2026-09-21T06:30:00Z', by_name: 'Synthetic Admin', basis: 'assumed_yes_unless_the_customer_objected', storage: 'configured' };

/* OB-23: what the money figures cover, and what they leave out. */
const rollupOf = (records, outside) => ({
    basis: records > 1 ? 'linked_showroom_customer_ids_in_viewer_scope' : 'this_showroom_customer_id_only',
    rule: records > 1 ? 'Every showroom customer ID linked to this person that you can open.' : 'This showroom customer ID only.',
    records, records_outside_scope: outside, identity_status: 'ok',
    covers: { lifetime: 'linked_showroom_customer_ids_in_viewer_scope', purchase: 'linked_showroom_customer_ids_in_viewer_scope',
        category_mix: 'linked_showroom_customer_ids_in_viewer_scope', bills: 'linked_showroom_customer_ids_in_viewer_scope',
        kitty: 'linked_showroom_customer_ids_in_viewer_scope', relationship_owner: 'linked_showroom_customer_ids_in_viewer_scope',
        period: 'linked_showroom_customer_ids_in_viewer_scope', payments: 'this_showroom_customer_id_only',
        follow_up: 'this_showroom_customer_id_only', occasions: 'this_showroom_customer_id_only',
        timeline: 'this_showroom_customer_id_only', shared_mobile: 'this_showroom_customer_id_only' },
});

const profileOf = (key, { identityBlock, canUnlink, rollup, whatsapp = ASSUMED_WHATSAPP, restricted = false }) => ({
    access_scope: canUnlink ? 'full_business' : 'authorized_showrooms',
    contact_masked: false,
    identity: identityOf(key, key === JUNK_KEY ? '9999999999' : '9812345678'),
    contact_preference: restricted
        ? { restricted: true, restriction: 'do_not_contact', storage: 'configured', reason: 'Asked not to be contacted', source: 'customer_profile', updated_at: '2026-09-20T06:00:00Z', updated_by_name: 'Synthetic Admin' }
        : { restricted: false, restriction: 'allowed', storage: 'configured', reason: null, source: null, at: null, by_name: null },
    whatsapp_consent: whatsapp,
    lifetime: { total_bills: 0, lifetime_gross: '0.00', lifetime_return: '0.00', lifetime_net: '0.00', first_purchase: null, last_purchase: null },
    purchase_history: { basis: 'observed_qualifying_mis_definition', as_of: '2026-09-21', eligible_bill_count: 0 },
    category_mix: [],
    linked_identity: { ...identityBlock, can_unlink: canUnlink },
    summary: {
        as_of: { date: '2026-09-21', at: '2026-09-21T06:00:00Z', timezone: 'Asia/Kolkata' },
        rollup: rollup || rollupOf(identityBlock.records.length, 0),
        purchase: { status: 'ok', basis: 'observed_qualifying_mis_definition', as_of: '2026-09-21', eligible_bill_count: 0, eligible_net: null, average_bill_value: null, last_bill: null },
        kitty: { status: 'ok', basis: 'source_account_snapshots', link_basis: 'source_links_then_current_manual_overrides', accounts_total: 0, accounts_active: 0, accounts_closed: 0, accounts_in_latest_snapshot: 0, latest_snapshot_at: null, paid_to_date: null, paid_to_date_accounts: 0, paid_to_date_basis: 'installment_amount_times_paid_installments' },
        relationship_owner: { status: 'ok', basis: 'rso_of_most_recent_sale_bill_or_kitty_enrolment', permanent: false, rso_name: null, rso_emp_code: null, since: null, source: null },
        bills: { status: 'ok', basis: 'sale_bills_only_payment_documents_under_payments', link_basis: 'source_links_then_current_manual_overrides', sale_bills_total: 0 },
        payments: { status: 'ok', basis: 'recorded_payment_documents_not_an_allocation_ledger', documents_total: 0 },
        follow_up: { status: 'ok', tasks_status: 'ok', scheme_status: 'ok', timezone: 'Asia/Kolkata', open_tasks: 0, overdue_tasks: 0, action_task: null, next_scheme_follow_up_date: null,
            action_task_basis: 'earliest_due_open_task_in_viewer_follow_up_scope_excluding_celebration_calls' },
        segments: { status: 'ok', inactivity_bucket: 'history_unknown', repeat_buyer: false, kitty_member: false },
        shared_mobile_records: 0,
        linked_records: identityBlock.linked_records,
        identifiers: { canonical_key: key, source_customer_code: key.split('/')[1], source: 'jeweldb_customer_master', showroom_namespace: 'QA', showroom_id: 999 },
        occasions: { status: 'ok', as_of: '2026-09-21', basis: 'effective_dates_crm_correction_over_source', next_birthday: null, next_anniversary: null, next_occasion_date: null, next_occasion_type: null, days_until: null },
        dates: { birthday: { source: null, effective: null, corrected: false }, anniversary: { source: null, effective: null, corrected: false }, corrected_by_name: null, corrected_at: null },
        period: null,
    },
    field_ownership: {},
    sections: { lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: 'ok', segments: 'ok', occasions: 'ok',
        bills: 'ok', payments: 'ok', shared_mobile: 'ok', linked_identity: 'ok', relationship_owner: 'ok' },
    bills_as_of: '2026-09-21T02:00:00Z', stale: false, stale_reason: null,
    history_basis: 'all_available_linked_records',
    financial_coverage: { receivable: 'source_unavailable', unallocated_credit: 'source_unavailable', kitty_collection_ledger: 'source_unavailable', full_lifetime_history: 'not_verified' },
});

await assertFixtureServer(base);

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
    /* ── 1. The administrator: notice, list, and the audited unlink ── */
    let unlinked = false;
    let whatsappOptedOut = false;
    const adminContext = await browser.newContext();
    await adminContext.addInitScript((fixtureUser) => {
        localStorage.setItem('sunaar.token', 'isolated-identity-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
    }, ADMIN);
    await adminContext.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const live = answerLiveEvents(route);
        if (live) return live;
        const method = route.request().method();
        if (method === 'POST' && url.pathname === '/api/crm/customers/links') {
            const body = route.request().postDataJSON();
            report.unlinkWrites.push({ entityType: body.entityType, entityKey: body.entityKey, action: body.action, reason: body.reason, hasKey: typeof body.requestKey === 'string' && body.requestKey.length >= 16 });
            unlinked = true;
            return route.fulfill({ status: 200, json: { event: { id: '1', created_at: '2026-09-21T06:00:00Z' }, entity_type: 'customer_identity', entity_key: KEY, action: 'unlink', link_method: 'unlinked', unique_customer_id: null, previous: { link_method: 'direct', unique_customer_id: '998/00077' }, replayed: false } });
        }
        /* OB-19: the audited WhatsApp consent change. Recorded here so the
           flow is really executed, and asserted below. */
        if (method === 'PATCH' && url.pathname === '/api/crm/customers/whatsapp-consent') {
            const body = route.request().postDataJSON();
            report.whatsappWrites.push({ customerId: body.customerId, next: body.next, reason: body.reason });
            whatsappOptedOut = body.next === 'no';
            return route.fulfill({ status: 200, json: { customer: { unique_customer_id: KEY } } });
        }
        if (method !== 'GET') {
            report.unexpectedWrites.push(`${method} ${url.pathname}`);
            return route.fulfill({ status: 500, json: { message: 'Unexpected write in the identity fixture.' } });
        }
        const endpoint = url.pathname.slice(4);
        if (endpoint === '/auth/me') return route.fulfill({ status: 200, json: { user: ADMIN } });
        /* The customer key carries a '/', so the client may encode it. */
        if (endpoint.startsWith('/crm/customer/')) {
            const key = decodeURIComponent(endpoint.slice('/crm/customer/'.length));
            if (key === JUNK_KEY) return route.fulfill({ status: 200, json: profileOf(JUNK_KEY, { identityBlock: JUNK_LINKED, canUnlink: true }) });
            return route.fulfill({ status: 200, json: profileOf(KEY, {
                identityBlock: LINKED(unlinked), canUnlink: true,
                whatsapp: whatsappOptedOut ? OPTED_OUT_WHATSAPP : ASSUMED_WHATSAPP,
            }) });
        }
        return route.fulfill({ status: 200, json: emptyEnvelope });
    });
    const page = await adminContext.newPage();
    page.setDefaultTimeout(30_000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    for (const width of [1440, 390]) {
        unlinked = false;
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/customer/${KEY}`);
        const block = page.getByRole('region', { name: 'Linked showroom customer IDs', exact: true });
        await block.waitFor();
        const text = (await block.innerText()).replace(/\s+/g, ' ');
        /* The profile SAYS the link was made automatically. */
        assert.match(text, /These showroom customer IDs were linked automatically from the mobile number, not by a person\./, `notice at ${width}: ${text}`);
        /* Every linked showroom, with its own ID and its own date. */
        assert.match(text, /QB · Synthetic showroom two · ID 00077 Customer since 15-Jun-2021 · Linked automatically from the mobile number/, `other showroom at ${width}: ${text}`);
        assert.match(text, /QA · Synthetic showroom · ID 00012 Customer since 04-Apr-2023 · This showroom/, `own showroom at ${width}: ${text}`);
        /* "Customer since" leads with the OLDEST linked showroom's date. */
        const facts = (await page.locator('.customer360-facts--identity').innerText()).replace(/\s+/g, ' ');
        /* The fact labels are upper-cased by the stylesheet, so match without case. */
        assert.match(facts, /Customer since 15-Jun-2021 Oldest linked showroom ID · QB 00077/i, `customer since at ${width}: ${facts}`);
        /* OB-23 (owner decision, batch 12): the profile SAYS which identity
           the money figures cover. This admin can open both records, so
           nothing is left out and nothing is claimed that is not counted. */
        assert.match(text, /Totals below cover 2 linked showroom customer IDs, counted once each\./, `rollup line at ${width}: ${text}`);
        assert.doesNotMatch(text, /outside your access/, 'an admin who can open every linked ID is told nothing is missing');
        assert.equal(await block.locator('[data-rollup-basis="linked_showroom_customer_ids_in_viewer_scope"]').count(), 1,
            'the rollup basis is on the element, not only in the sentence');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no page overflow at ${width}`);
        await block.screenshot({ path: path.join(output, `customer360-identity-${width}.png`) });

        /* The unlink: a mandatory reason in the app's own dialog, never
           window.confirm, then exactly one POST. */
        await block.getByRole('button', { name: 'Unlink this showroom ID', exact: true }).click();
        /* The app's shared reason dialog is an alertdialog (a destructive
           confirm), never window.confirm. */
        const dialog = page.getByRole('alertdialog');
        await dialog.waitFor();
        assert.match((await dialog.innerText()).replace(/\s+/g, ' '), /Unlink this showroom customer ID\?[\s\S]*Customer records are never merged or deleted/);
        const confirm = dialog.getByRole('button', { name: 'Unlink', exact: true });
        assert.equal(await confirm.isDisabled(), true, 'the unlink needs a reason first');
        await dialog.getByRole('textbox').fill('Mother and daughter share one number');
        await confirm.click();
        await page.getByRole('region', { name: 'Linked showroom customer IDs', exact: true })
            .getByText('An administrator unlinked this showroom ID from the other showrooms.', { exact: false }).waitFor();
        const after = (await page.getByRole('region', { name: 'Linked showroom customer IDs', exact: true }).innerText()).replace(/\s+/g, ' ');
        assert.match(after, /Mother and daughter share one number/, 'the reason is shown back');
        assert.doesNotMatch(after, /linked automatically from the mobile number, not by a person/, 'the automatic link is gone');
        assert.equal(await page.getByRole('button', { name: 'Unlink this showroom ID', exact: true }).count(), 0, 'an unlinked record offers no second unlink');
        report.checks.push({ width, notice: 'pass', linkedList: 'pass', customerSince: 'pass', unlink: 'pass', noOverflow: 'pass' });
    }
    assert.equal(report.unlinkWrites.length, 2, 'one unlink POST per width, and nothing else');
    assert.deepEqual(report.unlinkWrites[0], { entityType: 'customer_identity', entityKey: KEY, action: 'unlink', reason: 'Mother and daughter share one number', hasKey: true });

    /* ── 2. A placeholder mobile never links, and says why ── */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/crm/customer/${JUNK_KEY}`);
    const junkBlock = page.getByRole('region', { name: 'Linked showroom customer IDs', exact: true });
    await junkBlock.waitFor();
    const junkText = (await junkBlock.innerText()).replace(/\s+/g, ' ');
    assert.match(junkText, /The mobile number is a placeholder \(every digit the same\), so this ID never links to another showroom\./, junkText);
    assert.doesNotMatch(junkText, /linked automatically from the mobile number, not by a person/, 'no automatic-link claim');
    assert.equal(await page.getByRole('button', { name: 'Unlink this showroom ID', exact: true }).count(), 0, 'nothing to unlink');
    report.checks.push({ case: 'placeholder mobile', saysWhy: 'pass', noUnlink: 'pass' });

    /* ── OB-19: WhatsApp consent is ASSUMED, never recorded ── */
    for (const width of [1440, 390]) {
        whatsappOptedOut = false;
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/customer/${KEY}`);
        const facts = page.locator('.customer360-facts--identity');
        await facts.waitFor();
        const consent = facts.locator('[data-whatsapp-consent]');
        await consent.waitFor();
        const assumed = (await consent.innerText()).replace(/\s+/g, ' ');
        assert.equal(await consent.getAttribute('data-whatsapp-consent'), 'assumed_yes', `assumed at ${width}`);
        assert.match(assumed, /^Assumed yes /, `the state reads as an assumption at ${width}: ${assumed}`);
        assert.match(assumed, /Assumed, not recorded · no consent was ever collected for this customer/, assumed);
        assert.doesNotMatch(assumed, /Recorded /, 'the assumption is never presented as a recorded consent');

        /* A staff member records the exception, with a mandatory reason in the
           app's own dialog - window.confirm is forbidden here. */
        const record = page.locator('[data-whatsapp-action="no"]');
        await record.waitFor();
        await record.click();
        const dialog = page.getByRole('alertdialog');
        await dialog.waitFor();
        const dialogText = (await dialog.innerText()).replace(/\s+/g, ' ');
        assert.match(dialogText, /Record that this customer does not want WhatsApp\?/, dialogText);
        assert.match(dialogText, /WhatsApp consent is assumed for every customer, never recorded/, dialogText);
        assert.match(dialogText, /Do not contact still applies separately/, dialogText);
        const confirm = dialog.getByRole('button', { name: 'Record opt-out', exact: true });
        assert.equal(await confirm.isDisabled(), true, 'the change needs a reason first');
        await dialog.getByRole('textbox').fill('Asked on a call not to be messaged');
        await confirm.click();
        await facts.locator('[data-whatsapp-consent="no"]').waitFor();
        const recorded = (await facts.locator('[data-whatsapp-consent]').innerText()).replace(/\s+/g, ' ');
        assert.match(recorded, /^No Asked on a call not to be messaged Recorded by Synthetic Admin on /, recorded);
        /* Only branch_manager and above may clear it; this admin may. */
        assert.equal(await page.locator('[data-whatsapp-action="assumed_yes"]').count(), 1, 'an admin is offered the clear');
        assert.equal(await page.locator('[data-whatsapp-action="no"]').count(), 0, 'and not a second opt-out');
        report.checks.push({ width, whatsappAssumed: 'pass', whatsappOptOut: 'pass', reasonDialog: 'pass' });
    }
    assert.equal(report.whatsappWrites.length, 2, 'one consent PATCH per width');
    assert.deepEqual(report.whatsappWrites[0], { customerId: KEY, next: 'no', reason: 'Asked on a call not to be messaged' });

    /* Phone layout (owner, 24-Sep-2026): the linked showroom IDs with their
       Unlink control and the WhatsApp consent fact, and the unlink reason
       dialog, at 360 / 390 / 430 on a touch screen (helpers/mobile-probe.mjs).
       Opening the dialog writes nothing; each width reloads the page. */
    for (const [label, ready, checks] of [
        ['linked ids', async () => {}],
        ['unlink dialog', async () => {
            await page.getByRole('region', { name: 'Linked showroom customer IDs', exact: true }).getByRole('button', { name: 'Unlink this showroom ID', exact: true }).click();
            await page.getByRole('alertdialog').getByRole('button', { name: 'Unlink', exact: true }).waitFor();
        }, DIALOG_CHECKS],
    ]) {
        await sweepPhoneAll(page, `customer360-identity ${label}`, {
            results: report.phoneLayout,
            shots: output,
            ...(checks ? { checks } : {}),
            open: async () => {
                unlinked = false; whatsappOptedOut = false;
                await page.goto(`${base}/crm/customer/${KEY}`);
                await page.getByRole('region', { name: 'Linked showroom customer IDs', exact: true }).waitFor();
                await page.locator('.customer360-facts--identity [data-whatsapp-consent]').waitFor();
                await ready();
            },
        });
    }
    assert.equal(report.unlinkWrites.length, 2, 'the phone probe wrote nothing');
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
    await adminContext.close();

    /* ── 3. A branch manager is offered no unlink at all ── */
    let managerIdentity = LINKED(false);
    let managerRollup = null;
    const managerContext = await browser.newContext();
    await managerContext.addInitScript((fixtureUser) => {
        localStorage.setItem('sunaar.token', 'isolated-identity-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
    }, MANAGER);
    await managerContext.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const live = answerLiveEvents(route);
        if (live) return live;
        if (route.request().method() !== 'GET') {
            report.unexpectedWrites.push(`${route.request().method()} ${url.pathname}`);
            return route.fulfill({ status: 500, json: { message: 'A branch manager must not write here.' } });
        }
        const endpoint = url.pathname.slice(4);
        if (endpoint === '/auth/me') return route.fulfill({ status: 200, json: { user: MANAGER } });
        if (endpoint.startsWith('/crm/customer/')) return route.fulfill({ status: 200, json: profileOf(KEY, { identityBlock: managerIdentity, canUnlink: false, rollup: managerRollup }) });
        return route.fulfill({ status: 200, json: emptyEnvelope });
    });
    const managerPage = await managerContext.newPage();
    managerPage.setDefaultTimeout(30_000);
    managerPage.on('pageerror', (error) => report.pageErrors.push(error.message));
    await managerPage.setViewportSize({ width: 1440, height: 900 });
    await managerPage.goto(`${base}/crm/customer/${KEY}`);
    const managerBlock = managerPage.getByRole('region', { name: 'Linked showroom customer IDs', exact: true });
    await managerBlock.waitFor();
    const managerText = (await managerBlock.innerText()).replace(/\s+/g, ' ');
    assert.match(managerText, /These showroom customer IDs were linked automatically from the mobile number, not by a person\./);
    assert.equal(await managerPage.getByRole('button', { name: 'Unlink this showroom ID', exact: true }).count(), 0,
        'only super admins and admins may unlink');
    report.checks.push({ case: 'branch manager', notice: 'pass', noUnlink: 'pass' });

    /* The scope-limited "none": customerIdentityLinks.postgres proves this case
       is real - a branch manager of one showroom reads showrooms = 1 for a
       customer who really has three linked IDs, because the identity read lists
       only records inside their own Customer 360 scope. Saying "no other
       showroom customer ID is linked" there would be missing-because-out-of-
       scope presented as an answer. */
    managerIdentity = ALONE;
    managerRollup = rollupOf(1, 2);
    await managerPage.goto(`${base}/crm/customer/${KEY}?scoped=1`);
    await managerBlock.waitFor();
    const scopedText = (await managerBlock.innerText()).replace(/\s+/g, ' ');
    assert.match(scopedText, /No other showroom customer ID is linked to this profile that you can open\./, scopedText);
    /* OB-23 (owner decision, batch 12): a rollup must never show a viewer a
       showroom they could not otherwise see - and must never pass a part off
       as the whole. This manager's totals cover their one record, and the
       profile SAYS that two linked IDs are outside their access. */
    assert.match(scopedText, /Totals below cover this showroom customer ID\./, scopedText);
    assert.match(scopedText, /2 more linked showroom IDs are outside your access and are NOT included in these figures\./, scopedText);
    assert.equal(await managerBlock.locator('[data-rollup-basis="this_showroom_customer_id_only"]').count(), 1);

    /* ONE hidden record: the whole clause must agree, not only its first verb.
       This sentence is what the OB-23 scope promise rests on, and it read
       "1 more linked showroom ID is outside your access and are NOT included"
       until 21-Sep-2026. Only the two-record case was covered, so nothing
       caught it. */
    managerRollup = rollupOf(1, 1);
    await managerPage.goto(`${base}/crm/customer/${KEY}?scoped=1&hidden=1`);
    await managerBlock.waitFor();
    const oneHiddenText = (await managerBlock.innerText()).replace(/\s+/g, ' ');
    assert.match(oneHiddenText, /1 more linked showroom ID is outside your access and is NOT included in these figures\./, oneHiddenText);
    assert.doesNotMatch(oneHiddenText, /ID is outside your access and are NOT/, 'the whole clause agrees, not just the first verb');
    assert.doesNotMatch(oneHiddenText, /1 more linked showroom IDs/, oneHiddenText);
    report.checks.push({ case: 'scope-limited viewer', scopeAwareWording: 'pass', rollupOutOfScopeStated: 'pass',
        oneHiddenRecordSentence: 'agrees in number' });
    await managerContext.close();

    /* ── 4. A full-business viewer sees the plain sentence: for them the answer
       really is "none", because nothing was filtered out. ── */
    const fullContext = await browser.newContext();
    await fullContext.addInitScript((fixtureUser) => {
        localStorage.setItem('sunaar.token', 'isolated-identity-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
    }, ADMIN);
    await fullContext.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const live = answerLiveEvents(route);
        if (live) return live;
        if (route.request().method() !== 'GET') {
            report.unexpectedWrites.push(`${route.request().method()} ${url.pathname}`);
            return route.fulfill({ status: 500, json: { message: 'No write is expected here.' } });
        }
        const endpoint = url.pathname.slice(4);
        if (endpoint === '/auth/me') return route.fulfill({ status: 200, json: { user: ADMIN } });
        if (endpoint.startsWith('/crm/customer/')) return route.fulfill({ status: 200, json: profileOf(KEY, { identityBlock: ALONE, canUnlink: true }) });
        return route.fulfill({ status: 200, json: emptyEnvelope });
    });
    const fullPage = await fullContext.newPage();
    fullPage.setDefaultTimeout(30_000);
    fullPage.on('pageerror', (error) => report.pageErrors.push(error.message));
    await fullPage.setViewportSize({ width: 1440, height: 900 });
    await fullPage.goto(`${base}/crm/customer/${KEY}`);
    const fullBlock = fullPage.getByRole('region', { name: 'Linked showroom customer IDs', exact: true });
    await fullBlock.waitFor();
    const fullText = (await fullBlock.innerText()).replace(/\s+/g, ' ');
    assert.match(fullText, /No other showroom customer ID is linked to this profile\./, fullText);
    assert.doesNotMatch(fullText, /that you can open/, 'a full-business viewer is told plainly, with nothing filtered out');
    report.checks.push({ case: 'full-business viewer', plainWording: 'pass' });
    await fullContext.close();

    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.unexpectedWrites, [], 'the only writes are the audited unlink and the audited consent change');
} finally {
    await fs.writeFile(path.join(output, 'customer360-identity-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, unlinkWrites: report.unlinkWrites, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites }, null, 2));
