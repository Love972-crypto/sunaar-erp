/* Customer 360 profile fixture (W4-04, rebuilt for the owner-approved canvas
 * in U069). Every /api call is intercepted with synthetic data; no backend,
 * database or external service is reached, and any other origin is aborted.
 * The shell's realtime ticket POST (and its stream) is the one allowed
 * non-GET: any other write is recorded and fails the run.
 * The browser runs in Pacific/Auckland so a date-only event that shifted with
 * the viewer's time zone would show the wrong day.
 *
 * Covers: the identity card (initials, IDs, chips, 'Log a call' / 'Add
 * follow-up' / icon-only Refresh, identity facts, CRM vs source ownership);
 * "All available history" and "Current" with their own failure and retry;
 * the records tablist (roles, roving tabindex, arrow/Home/End keys, counts
 * only when known, each tab loading on first selection); the Overview's
 * recent activity, next action, Kitty and recent bills with their own
 * errors; the Bills (sale bills only, OQ-14), Payments and Kitty counts that
 * match their lists (U220), Kitty maturity_amount under its JewelDB name
 * (U209), the manual link correction timeline event (U204), the 'Log a call'
 * and 'Reschedule' hand-off into Customer Follow-ups (U069), follow-up
 * storage not configured, a failed bill status part and a profile outside the
 * viewer's access. Eight widths, 360 to 1920, without horizontal overflow. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { sweepPhoneAll } from './helpers/phone-sweep-all.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'customer360-failure.png');

/* SUNAAR_QA_WIDTHS (comma list) narrows the width loop while iterating; a check run uses all eight. */
const WIDTHS = process.env.SUNAAR_QA_WIDTHS ? process.env.SUNAAR_QA_WIDTHS.split(',').map(Number) : [360, 390, 430, 768, 1024, 1280, 1440, 1920];
const KEY = '999/00012';
const NAME = 'Synthetic Profile Customer With A Deliberately Long Display Name';
const SECTION_ERROR = 'These customer records could not load. Try again.';
const SALE_BILLS_ONLY = 'Sale bills only · advance and booking payments are under Payments';
const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin', branch_ids: [] };
const report = { fixtureOnly: true, timezone: 'Pacific/Auckland', checks: [], pageErrors: [], blockedExternal: [], unexpectedWrites: [], requests: [], appFindings: [], phoneLayout: [] };
/* An app finding is recorded here and fails the run at the end, after every other check. */
const finding = (text) => { if (!report.appFindings.includes(text)) report.appFindings.push(text); };
/* failures: request key → number of responses still to fail. The app's query
   client retries a failed load once on its own, so a visible error needs two. */
const state = { failures: new Map(), kittyFailed: false, tasksStorage: false, noActionTask: false };
const shouldFail = (key) => {
    const left = state.failures.get(key) || 0;
    if (left <= 0) return false;
    state.failures.set(key, left - 1);
    return true;
};
const modes = (values = {}) => Object.fromEntries(['cash', 'cc', 'cheque', 'cn', 'neft', 'upi', 'app', 'adv', 'bok', 'coa', 'gep', 'grn', 'ibt', 'sep', 'sls', 'credit'].map((key) => [key, values[key] ?? '0']));
const envelope = (rows, extra = {}) => ({ rows, total: rows.length, pages: rows.length ? 1 : 0, page: 1, perPage: 15, status: 'ok', ...extra });

const identity = {
    id: '41', unique_customer_id: KEY, customer_id: '00012', customer_name: NAME, branch_id: 999, branch_code: 'QA',
    branch_name: 'Synthetic showroom for browser verification', mobile: '0000000000', email: 'synthetic-profile@example.invalid',
    rso_name: 'Synthetic Owner', rso_emp_code: 9001, created_date: '2023-04-04',
    birthday: '1990-08-15', anniversary: null, birthday_source: '1990-08-16', birthday_effective: '1990-08-15', birthday_corrected: true,
    anniversary_source: null, anniversary_effective: null, anniversary_corrected: false,
    dates_corrected_by_name: 'Synthetic Manager', dates_corrected_at: '2026-08-10T06:30:00Z',
    first_synced_at: '2024-01-02T03:00:00Z', last_synced_at: '2026-08-14T02:30:00Z', last_source: 'jeweldb_customer_master',
};
const ACTION_TASK = { id: '7', due_at: '2026-08-12T12:30:00Z', reason: 'Synthetic Kitty installment reminder', workflow: 'kitty_follow_up',
    task_state: 'assigned', assignee_name: 'Synthetic Agent', overdue: true };

const profileBody = ({ period }) => {
    const tasksStatus = state.tasksStorage ? 'storage_not_configured' : 'ok';
    const tasksOk = !state.tasksStorage;
    return {
        identity,
        access_scope: 'full_business',
        contact_masked: false,
        lifetime: { total_bills: 3, lifetime_gross: '350.00', lifetime_return: '50.00', lifetime_net: '300.00', first_purchase: '2024-11-09', last_purchase: '2026-01-11' },
        purchase_history: {
            eligible_bill_count: 2, first_qualifying_purchase: '2024-11-09', last_qualifying_purchase: '2026-01-11',
            eligible_gross: '320.00', eligible_returns: '20.00', eligible_net: '300.00', average_bill_value: '150.00',
            /* CLEANUP-R1-G6-FU5: the first eligible bill carries its own reference, so
               First qualifying purchase names it even with two eligible bills. */
            first_qualifying_bill_id: '2024/999/1801', first_qualifying_invoice_no: '1801',
            last_qualifying_bill_id: '2025/999/1949', last_qualifying_invoice_no: '1949', last_qualifying_net: '200.00',
            excluded_bill_count: 1, ambiguous_bill_count: 2, payment_document_count: 4,
        },
        category_mix: [{ cat: 'gold', pieces: 2, gross_value: '320.00', return_value: '20.00' }],
        summary: {
            as_of: { date: '2026-09-14', at: '2026-09-14T06:00:00Z', timezone: 'Asia/Kolkata' },
            purchase: { status: 'ok', basis: 'observed_qualifying_mis_definition', as_of: '2026-09-14', eligible_bill_count: 2, eligible_net: '300.00', average_bill_value: '150.00',
                last_bill: { unique_bill_id: '2025/999/1949', invoice_no: '1949', purchase_date: '2026-01-11', net: '200.00' } },
            kitty: state.kittyFailed
                ? { status: 'failed', basis: 'source_account_snapshots', link_basis: null, accounts_total: null, accounts_active: null, accounts_closed: null, accounts_in_latest_snapshot: null, latest_snapshot_at: null }
                /* OB-18 (1), owner 20-Sep-2026: "Kitty paid to date" is CALCULATED —
                   installment amount x paid installments — over the accounts that
                   carry both fields, never a source figure. Here 1 of 2 accounts. */
                : { status: 'ok', basis: 'source_account_snapshots', link_basis: 'source_links_then_current_manual_overrides', accounts_total: 2, accounts_active: 1, accounts_closed: 1, accounts_in_latest_snapshot: 1, latest_snapshot_at: '2026-08-14T01:00:00Z',
                    paid_to_date: '7000.00', paid_to_date_accounts: 1, paid_to_date_basis: 'installment_amount_times_paid_installments' },
            /* OB-18 (3): the relationship owner is the RSO of the MOST RECENT sale
               bill or Kitty enrolment, with that date — never permanent ownership
               and never the RSO written on the customer master. */
            relationship_owner: { status: 'ok', basis: 'rso_of_most_recent_sale_bill_or_kitty_enrolment', permanent: false,
                rso_name: 'Latest Synthetic RSO', rso_emp_code: 9002, since: '2026-01-11', source: 'sale_bill' },
            bills: { status: 'ok', basis: 'sale_bills_only_payment_documents_under_payments', link_basis: 'source_links_then_current_manual_overrides', sale_bills_total: 3 },
            payments: { status: 'ok', basis: 'recorded_payment_documents_not_an_allocation_ledger', documents_total: 3 },
            follow_up: {
                status: tasksStatus, tasks_status: tasksStatus, scheme_status: 'ok', timezone: 'Asia/Kolkata',
                next_task_due_at: tasksOk ? '2099-08-16T06:00:00Z' : null, next_task_id: tasksOk ? '9' : null,
                next_task_reason: tasksOk ? 'Synthetic callback about a chain' : null, overdue_tasks: tasksOk ? 1 : null,
                open_tasks: tasksOk ? 2 : null, current_assignee_name: tasksOk ? 'Synthetic Agent' : null,
                /* The next callback has its own assignee, not the latest task's. */
                next_task_assignee_name: tasksOk ? 'Synthetic Callback Owner' : null, open_tasks_outside_scope: tasksOk ? 0 : null,
                current_assignee_employee_id: tasksOk ? 8 : null, next_scheme_follow_up_date: '2099-08-20',
                action_task_basis: 'earliest_due_open_task_in_viewer_follow_up_scope_excluding_celebration_calls',
                action_task: tasksOk && !state.noActionTask ? ACTION_TASK : null,
            },
            segments: {
                status: state.kittyFailed ? 'failed' : 'ok', inactivity_bucket: 'months_6_12', inactivity_as_of: '2026-09-14',
                inactivity_thresholds: { months_3: '2026-06-14', months_6: '2026-03-14', months_12: '2025-09-14' },
                inactivity_basis: 'calendar_months_since_last_observed_qualifying_purchase', inactivity_reason: 'last_qualifying_purchase',
                history_start: '2023-04-01', history_start_config: 'configured', coverage_complete: true,
                repeat_buyer: true, kitty_member: state.kittyFailed ? null : true,
            },
            identifiers: { canonical_key: KEY, source_customer_code: '00012', source: 'jeweldb_customer_master', showroom_namespace: 'QA', showroom_id: 999 },
            occasions: { status: 'ok', as_of: '2026-09-14', basis: 'effective_dates_crm_correction_over_source', next_birthday: '2027-08-15', next_anniversary: null,
                next_occasion_date: '2027-08-15', next_occasion_type: 'birthday', days_until: 335 },
            dates: { birthday: { source: '1990-08-16', effective: '1990-08-15', corrected: true }, anniversary: { source: null, effective: null, corrected: false },
                corrected_by_name: 'Synthetic Manager', corrected_at: '2026-08-10T06:30:00Z' },
            period: period ? { status: 'ok', from: period.from, to: period.to, basis: 'observed_qualifying_mis_definition', as_of: period.to,
                eligible_bill_count: 1, eligible_gross: '220.00', eligible_returns: '20.00', eligible_net: '200.00' } : null,
        },
        field_ownership: { customer_name: 'source', customer_id: 'source', mobile: 'source', email: 'source', showroom: 'source', rso_name: 'source',
            created_date: 'source', birthday: 'crm_override', anniversary: 'source', follow_up_assignee: 'crm', contact_preference: 'crm',
            bills: 'source', payments: 'source', kitty_accounts: 'source' },
        /* OB-23 (owner 20-Sep-2026): this customer's showroom ID is linked to one
           other showroom's ID by the mobile number alone. The oldest of the two
           creation dates is the profile's "Customer since". */
        linked_identity: {
            status: 'ok', basis: 'normalised_last_10_digits_indian_mobile_not_junk',
            rule: 'Linked automatically on a mobile number of exactly 10 digits starting 6-9 that is not a placeholder or a straight run of digits.',
            mobile_linkable: true, not_linkable_reason: null,
            records: [
                { unique_customer_id: '998/00077', customer_id: '00077', customer_name: 'Synthetic Customer', branch_id: 998, branch_code: 'QB',
                    branch_name: 'Synthetic showroom two', created_date: '2021-06-15', rso_name: 'Other RSO', rso_emp_code: 9003,
                    link_method: 'mobile', is_self: false },
                { unique_customer_id: KEY, customer_id: '00012', customer_name: 'Synthetic Customer', branch_id: 999, branch_code: 'QA',
                    branch_name: 'Synthetic showroom', created_date: '2023-04-04', rso_name: 'Synthetic Owner', rso_emp_code: 9001,
                    link_method: 'self', is_self: true },
            ],
            auto_linked: true, manually_linked: false, linked_records: 1, showrooms: 2,
            customer_since: { date: '2021-06-15', unique_customer_id: '998/00077', branch_code: 'QB', branch_name: 'Synthetic showroom two',
                basis: 'oldest_showroom_customer_id_creation_date_across_linked_ids' },
            override: null, can_unlink: false, entity_type: 'customer_identity',
        },
        sections: { lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: state.kittyFailed ? 'failed' : 'ok', follow_up: tasksStatus,
            segments: state.kittyFailed ? 'failed' : 'ok', occasions: 'ok', bills: 'ok', payments: 'ok',
            linked_identity: 'ok', relationship_owner: 'ok', ...(period ? { period: 'ok' } : {}) },
        bills_as_of: '2026-08-13T20:00:00Z', stale: true, stale_reason: 'older_than_26h',
        history_basis: 'all_available_linked_records',
        financial_coverage: { receivable: 'source_unavailable', unallocated_credit: 'source_unavailable', kitty_collection_ledger: 'source_unavailable', full_lifetime_history: 'not_verified' },
    };
};

const line = (values) => ({ source_code: 'QA', tagno: null, mastercat: null, cat: null, gw: null, dmdwt: null, taxamount: '0', totaldiscount: '0', rso_name: 'Synthetic Agent', ...values });
const billDetails = {
    '2025/999/1949': {
        customer: { unique_customer_id: KEY }, access_scope: 'full_business',
        bill: { unique_bill_id: '2025/999/1949', fy_year: 2025, branch_id: 999, branch_code: 'QA', branch_name: 'Synthetic showroom', invoice_no: '1949',
            bill_first_date: '2026-01-11', first_document_date: '2026-01-11', last_document_date: '2026-02-01', rso_name: 'Synthetic Agent', doc_count: 2,
            gross_amt: '220.00', return_amt: '20.00', net_amt: '200.00', has_return: true, customer_identity_count: 1 },
        fy_bounds: { from: '2025-04-01', to: '2026-03-31' },
        status: { status: 'partially_returned', status_label: 'Partially returned', qualifying: true, purchase_date: '2026-01-11', last_movement: '2026-02-01',
            line_count: 2, sale_line_count: 1, return_line_count: 1, invalid_line_count: 0, line_gross: '220.00', line_returns: '20.00', line_net: '200.00' },
        reconciliation: { basis: 'sale_lines_vs_bill_row', line_gross: '220.00', bill_gross: '220.00', gross_difference: '0.00', line_returns: '20.00', bill_returns: '20.00',
            returns_difference: '0.00', tolerance: '1.00', difference_flagged: false },
        items: [line({ sale_date: '2026-01-11', tagid: '0007', tagno: 'T7', main_category: 'gold', productcat: 'Chain', design: 'Synthetic rope chain', qty: 1, nw: '9.600', gw: '9.800', finalsalepricewithtax: '220.00', taxamount: '6.41' })],
        return_lines: [line({ sale_date: '2026-02-01', tagid: '0007', main_category: 'gold', productcat: 'Chain', design: 'Synthetic rope chain', qty: -1, nw: '-0.800', finalsalepricewithtax: '-20.00' })],
        zero_quantity_lines: [],
        documents: [{ invoice_date: '2026-01-11', doc_id: 'DOC-2025-1', source_code: 'QA', invoice_amt: '220.00', ...modes({ cash: '150.00', upi: '70.00' }), rso_name: 'Synthetic Agent' }],
        sections: { lines: 'ok', documents: 'ok', status: 'ok' },
        units: { nw: 'g', gw: 'g', dmdwt: 'ct', amounts: 'INR' }, description_basis: 'invoice_line_snapshot',
        linked_order: 'not_linked_in_source', linked_exchange: 'not_linked_in_source',
        bills_as_of: '2026-08-13T20:00:00Z', stale: true, stale_reason: 'older_than_26h',
    },
    '2024/999/1949': {
        customer: { unique_customer_id: KEY }, access_scope: 'full_business',
        bill: { unique_bill_id: '2024/999/1949', fy_year: 2024, branch_id: 999, branch_code: 'QA', branch_name: 'Synthetic showroom', invoice_no: '1949',
            bill_first_date: '2024-11-09', rso_name: 'Synthetic Agent', doc_count: 1, gross_amt: '100.00', return_amt: '0', net_amt: '100.00', has_return: false, customer_identity_count: 1 },
        fy_bounds: { from: '2024-04-01', to: '2025-03-31' },
        status: { status: 'qualifying', status_label: 'Qualifying', qualifying: true, purchase_date: '2024-11-09', line_count: 1, sale_line_count: 1, return_line_count: 0,
            invalid_line_count: 0, line_gross: '100.00', line_returns: '0.00', line_net: '100.00' },
        reconciliation: { difference_flagged: false, gross_difference: '0.00', returns_difference: '0.00' },
        items: [line({ sale_date: '2024-11-09', tagid: '0003', main_category: 'gold', productcat: 'Ring', design: 'Synthetic band', qty: 1, nw: '3.100', finalsalepricewithtax: '100.00' })],
        return_lines: [], zero_quantity_lines: [],
        documents: [{ invoice_date: '2024-11-09', doc_id: 'DOC-2024-1', source_code: 'QA', invoice_amt: '100.00', ...modes({ cash: '100.00' }), rso_name: 'Synthetic Agent' }],
        sections: { lines: 'ok', documents: 'ok', status: 'ok' }, bills_as_of: '2026-08-13T20:00:00Z', stale: false, stale_reason: null,
    },
};

const TIMELINE_ARM_KEYS = ['qualifying_purchases', 'return_movements', 'payment_documents', 'kitty_accounts', 'scheme_calls', 'follow_up_activity', 'follow_up_calls',
    'celebration_calls', 'rso_changes', 'customer_created', 'erp_import', 'link_overrides'];
const recordsBody = (section) => {
    /* Owner decision OQ-14: the Bills list holds sale bills only; the advance
       ADV-77 is a payment document, never a bill. */
    if (section === 'bills') return envelope([
        { unique_bill_id: '2025/999/1949', invoice_no: '1949', bill_first_date: '2026-01-11', branch_code: 'QA', rso_name: 'Synthetic Agent', gross_amt: '220.00', return_amt: '20.00', net_amt: '200.00', has_return: true, sale_net_qty: 0, ...modes({ cash: '150.00', upi: '70.00' }), link_method: 'direct' },
        { unique_bill_id: '2024/999/0333', invoice_no: '0333', bill_first_date: '2024-12-01', branch_code: 'QA', rso_name: 'Synthetic Agent', gross_amt: '30.00', return_amt: '30.00', net_amt: '0.00', has_return: true, sale_net_qty: 0, ...modes({ cn: '30.00' }), link_method: 'direct' },
        { unique_bill_id: '2024/999/1949', invoice_no: '1949', bill_first_date: '2024-11-09', branch_code: 'QA', rso_name: 'Synthetic Agent', gross_amt: '100.00', return_amt: '0', net_amt: '100.00', has_return: false, sale_net_qty: 1, ...modes({ cash: '100.00' }), link_method: 'direct' },
    ], { bills_as_of: '2026-08-13T20:00:00Z', stale: true, stale_reason: 'older_than_26h', link_overrides: 'ok', bill_basis: 'sale_bills_only_payment_documents_under_payments' });
    if (section === 'payments') return envelope([
        { invoice_date: '2026-02-01', doc_id: 'DOC-2025-R', source_branch_code: 'QA', invoice_no: '1949', bill_fy_year: 2025, unique_bill_id: '2025/999/1949', bill_first_date: '2026-01-11', invoice_amt: '-20.00', ...modes({ cn: '-20.00' }), rso_name: 'Synthetic Agent', ambiguous: true, bill_linked: true },
        { invoice_date: '2026-01-11', doc_id: 'DOC-2025-1', source_branch_code: 'QA', invoice_no: '1949', bill_fy_year: 2025, unique_bill_id: '2025/999/1949', bill_first_date: '2026-01-11', invoice_amt: '220.00', ...modes({ cash: '150.00', upi: '70.00' }), rso_name: 'Synthetic Agent', ambiguous: false, bill_linked: true },
        { invoice_date: '2025-12-20', doc_id: 'ADV-77', source_branch_code: 'QA', invoice_no: null, bill_fy_year: null, unique_bill_id: null, bill_first_date: null, invoice_amt: '500.00', ...modes({ adv: '500.00' }), rso_name: null, ambiguous: false, bill_linked: false },
    ], { basis: 'recorded_payment_documents_not_an_allocation_ledger', bills_as_of: '2026-08-13T20:00:00Z', stale: false, stale_reason: null, link_overrides: 'ok' });
    if (section === 'kitty') return envelope([
        { source_record_key: 'k1', scheme_account_no: 'KT-QA-1187', scheme_group_id: 'G1', scheme_type: 'Synthetic 11-month plan', scheme_amount: '66000.00', maturity_amount: '72000.00', enrollment_date: '2025-04-01',
            maturity_date: '2026-03-01', account_close_date: null, group_status: 'running', maturity_type: 'gold', installment_amount: '6000.00', total_installments: 11,
            paid_installments: 7, pending_installments: 4, last_payment_date: '2026-08-05', draw_date: '2026-03-10', rso_name: 'Synthetic Agent', seen_now: true,
            last_seen_at: '2026-08-14T01:00:00Z', is_actionable: true, link_method: 'direct' },
        { source_record_key: 'k2', scheme_account_no: 'KT-QA-0921', scheme_group_id: 'G0', scheme_type: 'Synthetic closed plan', scheme_amount: '33000.00', maturity_amount: null, enrollment_date: '2024-02-12',
            maturity_date: '2025-01-12', account_close_date: '2025-02-01', group_status: 'closed', maturity_type: 'gold', installment_amount: '3000.00', total_installments: 11,
            paid_installments: 11, pending_installments: 0, last_payment_date: '2025-01-10', draw_date: null, rso_name: null, seen_now: false,
            last_seen_at: '2025-02-02T01:00:00Z', is_actionable: false, link_method: 'direct' },
    ], { source_field_labels: { scheme_amount: 'Scheme amount (source)', maturity_amount: 'Maturity amount (as recorded in JewelDB)', last_payment_date: 'Last payment (source)' }, link_overrides: 'ok' });
    if (section === 'tasks') {
        if (state.tasksStorage) return { rows: [], total: 0, pages: 0, page: 1, perPage: 15, status: 'storage_not_configured', timezone: 'Asia/Kolkata' };
        return envelope([
            { id: '7', workflow: 'kitty_follow_up', reason: 'Synthetic Kitty installment reminder', task_state: 'assigned', due_at: '2026-08-12T12:30:00Z', completed_at: null,
                created_at: '2026-08-05T05:50:00Z', assignee_name: 'Synthetic Agent', overdue: true, closed: false },
            { id: '6', workflow: 'thank_you', reason: 'Synthetic thank-you call', task_state: 'completed', due_at: '2026-01-12T10:00:00Z', completed_at: '2026-01-12T09:00:00Z',
                created_at: '2026-01-11T10:00:00Z', assignee_name: null, overdue: false, closed: true },
        ], { timezone: 'Asia/Kolkata' });
    }
    if (section === 'calls') {
        const rows = [
            { event_id: 'follow_up:1', source: 'follow_up', event_at: '2026-08-13T11:35:00Z', recorded_at: '2026-08-13T11:40:00Z', actor: 'Synthetic Agent', outcome: 'no_answer',
                remark: 'Synthetic follow-up remark', callback: null, direction: 'outbound', evidence_source: 'manual', reference: 'Task 7', task_id: 7 },
            { event_id: 'scheme_calling:3', source: 'scheme_calling', event_at: '2026-07-01T06:00:00Z', recorded_at: '2026-07-01T06:00:00Z', actor: 'Synthetic Caller', outcome: 'callback_requested',
                remark: null, callback: '2026-07-05', direction: null, evidence_source: 'manual', reference: 'KT-QA-1187', task_id: 3 },
            { event_id: 'celebration:5', source: 'celebration', event_at: '2025-08-15T05:00:00Z', recorded_at: '2025-08-15T05:00:00Z', actor: 'Synthetic Wisher', outcome: 'wished',
                remark: 'Synthetic wish', callback: null, direction: null, evidence_source: 'manual', reference: '2025-08-15', task_id: null },
        ];
        if (state.tasksStorage) return envelope(rows.filter((row) => row.source !== 'follow_up'), { status: 'storage_not_configured',
            sources: { scheme_calling: { status: 'ok', total: 1 }, follow_up: { status: 'storage_not_configured', total: null }, celebration: { status: 'ok', total: 1 } } });
        return envelope(rows, { sources: { scheme_calling: { status: 'ok', total: 1 }, follow_up: { status: 'ok', total: 1 }, celebration: { status: 'ok', total: 1 } } });
    }
    if (section === 'timeline') return envelope([
        /* U204: a manual link correction, recorded by an admin. */
        { event_id: 'link_override:3', arm: 'link_overrides', event_type: 'link', source: 'customer_links', precision: 'timestamp', event_at: '2026-09-01T05:00:00Z',
            event_date: '2026-09-01', sort_key: '2026-09-01T05:00:00Z', reference: '2025/999/1949', actor: 'Synthetic Admin', amount: null, status: 'link',
            detail: 'Bill 2025/999/1949 linked to this customer · Synthetic review', link: null },
        { event_id: 'follow_up_call:1', arm: 'follow_up_calls', event_type: 'manual_call', source: 'follow_up', precision: 'timestamp', event_at: '2026-08-13T11:35:00Z',
            event_date: '2026-08-13', sort_key: '2026-08-13T11:35:00Z', reference: 'Task 7', actor: 'Synthetic Agent', amount: null, status: 'no_answer', detail: 'Synthetic follow-up remark', link: { type: 'task', task_id: 7 } },
        { event_id: 'qualifying_purchase:2025/999/1949', arm: 'qualifying_purchases', event_type: 'purchase', source: 'sales', precision: 'date', event_at: null,
            event_date: '2026-01-11', sort_key: '2026-01-10T18:30:00Z', reference: '2025/999/1949', actor: 'Synthetic Agent', amount: '200.00', status: 'partially_returned',
            detail: 'Qualifying purchase · invoice 1949', link: { type: 'bill', unique_bill_id: '2025/999/1949', invoice_no: '1949' } },
        { event_id: 'celebration_call:5', arm: 'celebration_calls', event_type: 'celebration_call', source: 'celebration', precision: 'timestamp', event_at: '2025-08-15T05:00:00Z',
            event_date: '2025-08-15', sort_key: '2025-08-15T05:00:00Z', reference: '2025-08-15', actor: 'Synthetic Wisher', amount: null, status: 'wished', detail: 'Synthetic wish',
            link: { type: 'celebration', celebration_date: '2025-08-15' } },
        { event_id: 'kitty:k1:kitty_opened', arm: 'kitty_accounts', event_type: 'kitty_opened', source: 'kitty', precision: 'date', event_at: null, event_date: '2025-04-01',
            sort_key: '2025-03-31T18:30:00Z', reference: 'KT-QA-1187', actor: 'Synthetic Agent', amount: null, status: 'running', detail: 'Kitty opened', link: { type: 'kitty_account', source_record_key: 'k1' } },
        { event_id: 'erp_import:41', arm: 'erp_import', event_type: 'imported_into_erp', source: 'crm_sync', precision: 'timestamp', event_at: '2024-01-02T03:00:00Z',
            event_date: '2024-01-02', sort_key: '2024-01-02T03:00:00Z', reference: '00012', actor: null, amount: null, status: null,
            detail: 'Imported into ERP; this is the import time, not a customer event', link: null },
        { event_id: 'customer_created:41', arm: 'customer_created', event_type: 'customer_created_source', source: 'customer_master', precision: 'date', event_at: null,
            event_date: '2023-04-04', sort_key: '2023-04-03T18:30:00Z', reference: '00012', actor: 'Synthetic Owner', amount: null, status: null, detail: 'Customer created (source)', link: null },
    ], { sources: Object.fromEntries(TIMELINE_ARM_KEYS.map((key) => [key, { status: 'ok', total: 1 }])), link_overrides: 'ok' });
    return envelope([]);
};

/* Customer Follow-ups, for the 'Log a call' / 'Reschedule' hand-off. */
const followUpTask = {
    id: '7', workflow: 'kitty_follow_up', task_state: 'assigned', version: 1, source_type: 'manual', source_ref: null, branch_id: 999, branch_code: 'QA',
    due_at: '2026-08-12T12:30:00Z', attempt_count: 1, last_outcome: 'no_answer', last_attempt_at: '2026-08-13T11:35:00Z', other_active_tasks: 1, claim_active: false,
    claimed_by_name: null, claimed_at: null, overdue: true, assignee_name: 'Synthetic Agent', assigned_employee_id: 8, customer_id: '41', unique_customer_id: KEY,
    customer_code: '00012', customer_name: NAME, reason: 'Synthetic Kitty installment reminder', mobile: '0000000000', contact_masked: false, customer_profile_access: true,
};
const followUpDetail = () => ({
    task: followUpTask, history: [], total: 0, page: 1, perPage: 15, pages: 0, telephony: 'manual_logging_only', contact_preference: 'unknown',
    context: {
        other_active_tasks: [], recent_customer_calls: [], recent_scheme_calls: [], kitty_accounts: [],
        /* U275 (OQ-14): the call panel's Last purchase and Net purchase read the
           eligible sale bills, so purchase_status must say 'ok' or the card
           reads "Unavailable right now" instead of a figure. */
        bill_context: { purchase_status: 'ok', purchase_basis: 'observed_qualifying_mis_definition', purchase_as_of: '2026-09-14',
            eligible_bills: 2, eligible_net: '300.00', last_bill_date: '2026-01-11',
            last_bill: { unique_bill_id: '2025/999/001949', invoice_no: '1949', purchase_date: '2026-01-11', net: '200.00' },
            linked_status: 'ok', linked_bills: 3, linked_net: '300.00', bills_as_of: '2026-08-14T01:30:00Z', stale: false, stale_reason: null,
            access_scope: 'full_business', history_basis: 'all_available_linked_records' },
        bill_context_reason: null, recent_bills: [], recent_bills_reason: null, occasions: [], source: { type: 'manual', ref: null }, unavailable: [],
    },
    dispositions: [{ value: 'satisfied', label: 'Satisfied' }], next_actions: ['callback'], claim_lease_minutes: 30, attempt_backdate_hours: 24,
});
const followUpOptions = {
    showrooms: [{ branch_id: 999, code: 'QA', name: 'Synthetic showroom' }], assignees: [{ id: 8, full_name: 'Synthetic Agent', emp_code: '8' }], assignee_filter: true,
    bill_references: true, workflows: ['manual_follow_up', 'kitty_follow_up'], outcomes: ['interested', 'follow_up', 'no_answer', 'busy', 'wrong_number', 'not_interested', 'issue_reported', 'resolved'],
    dispositions: [{ value: 'satisfied', label: 'Satisfied' }], next_actions: ['callback'], source_types: ['manual'], claim_lease_minutes: 30, attempt_backdate_hours: 24, timezone: 'Asia/Kolkata',
};

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext({ timezoneId: 'Pacific/Auckland' });
    await context.addInitScript(({ value, origin }) => {
        /* about:blank (used between widths) has no storage access. */
        if (window.location.origin !== origin) return;
        localStorage.setItem('sunaar.token', 'isolated-customer360-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(value));
        /* window.confirm is forbidden in this app; count any use. */
        window.confirm = () => { window.__confirmCalls = (window.__confirmCalls || 0) + 1; return false; };
    }, { value: user, origin: new URL(base).origin });
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin);
            return route.abort();
        }
        /* The shell's realtime ticket POST (and its stream) is the only non-GET allowed. */
        const live = answerLiveEvents(route); if (live) return live;
        const endpoint = url.pathname.slice(4);
        if (request.method() !== 'GET') {
            report.unexpectedWrites.push({ method: request.method(), endpoint });
            return route.fulfill({ status: 405, json: { message: 'This fixture is read-only.' } });
        }
        let data = envelope([]);
        if (endpoint === '/auth/me') data = { user };
        else if (endpoint.startsWith('/crm/customer/')) {
            const id = decodeURIComponent(endpoint.slice('/crm/customer/'.length));
            const from = url.searchParams.get('from');
            const to = url.searchParams.get('to');
            report.requests.push({ kind: 'profile', id, from, to });
            if (id !== KEY) return route.fulfill({ status: 404, json: { message: 'Customer not found or outside your access.' } });
            data = profileBody({ period: from && to ? { from, to } : null });
        } else if (endpoint === '/crm/customers/records') {
            const section = url.searchParams.get('section');
            report.requests.push({ kind: 'records', section, page: url.searchParams.get('page'), customerId: url.searchParams.get('customerId') });
            if (shouldFail(section)) return route.fulfill({ status: 503, json: { message: 'Synthetic section failure' } });
            data = recordsBody(section);
        } else if (endpoint === '/crm/customers/bill') {
            const billId = url.searchParams.get('billId');
            report.requests.push({ kind: 'bill', billId, customerId: url.searchParams.get('customerId') });
            if (shouldFail(`bill:${billId}`)) return route.fulfill({ status: 503, json: { message: 'Synthetic bill failure' } });
            if (!billDetails[billId]) return route.fulfill({ status: 404, json: { message: 'Bill not found for this customer.' } });
            data = billDetails[billId];
            /* A failed status part answers 200 with the other parts intact. */
            if (shouldFail(`bill-status:${billId}`)) data = { ...data, status: null, reconciliation: null, sections: { ...data.sections, status: 'failed' } };
        } else if (endpoint === '/crm/follow-ups/filter-options') data = followUpOptions;
        else if (endpoint === '/crm/follow-ups') data = { ...envelope([followUpTask]), timezone: 'Asia/Kolkata' };
        else if (endpoint === '/crm/follow-ups/7') data = followUpDetail();
        else if (endpoint === '/crm/work-queue') data = { view: 'today', business_date: '2026-09-14', ...envelope([]), counts: { today: 0, overdue: 0 }, summary: { tasks: 0, scheme_callbacks: 0, occasions: 0 } };
        return route.fulfill({ status: 200, json: data });
    });
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const region = (name) => page.getByRole('region', { name, exact: true });
    const records = () => page.getByRole('region', { name: 'Customer records', exact: true });
    const tab = (label) => records().getByRole('tab', { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\&]/g, '\\$&')}(\\s(\\d+|—|No data))?$`) });
    const panel = (label) => page.getByRole('tabpanel', { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\&]/g, '\\$&')}(\\s(\\d+|—|No data))?$`) });
    const tabName = async (label) => (await tab(label).textContent()).replace(/\s+/g, ' ').trim();
    const openTab = async (label) => {
        await tab(label).click();
        const shown = panel(label);
        await shown.waitFor();
        return shown;
    };
    /* The anvatrix DateField is a read-only input set from its calendar, never typed. */
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const pickDate = async (input, ymd) => {
        const [year, month, day] = ymd.split('-').map(Number);
        await input.click();
        const pop = page.locator('.ax-dp-pop, .ax-modal-sheet .ax-dp').last();
        await pop.waitFor();
        for (let step = 0; step < 36; step++) {
            const [shownMonth, shownYear] = (await pop.locator('.ax-dp-switch').innerText()).trim().split(/\s+/);
            const diff = (year - Number(shownYear)) * 12 + (month - 1 - MONTHS.indexOf(shownMonth));
            if (diff === 0) break;
            await pop.getByRole('button', { name: diff > 0 ? 'Next month' : 'Previous month', exact: true }).click();
        }
        await pop.locator('.ax-dp-day:not([data-outside])').filter({ hasText: new RegExp(`^${day}$`) }).click();
        await pop.waitFor({ state: 'detached' });
    };
    const openSection = async (card) => {
        await card.locator('.ax-section-toggle').first().click();
        return card;
    };
    const noOverflow = async (label) => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (overflow > 0) {
            report.overflow = await page.evaluate(() => [...document.querySelectorAll('main *')]
                .filter((element) => element.getBoundingClientRect().right > innerWidth + 1).slice(0, 15)
                .map((element) => ({ tag: element.tagName, className: String(element.className), text: element.textContent.slice(0, 60), right: element.getBoundingClientRect().right })));
        }
        assert.ok(overflow <= 0, `${label}: page overflows by ${overflow}px`);
    };
    const recordsRequested = (section) => report.requests.filter((request) => request.kind === 'records' && request.section === section).length;
    const waitFor = async (check, label) => {
        for (let attempt = 0; attempt < 100; attempt++) {
            if (await check()) return;
            await page.waitForTimeout(100);
        }
        assert.fail(label);
    };
    /* Each section's first request fails: its own error appears, then its own retry recovers.
       Batch-18: the error is an anvatrix Banner (title + "Try again." body) with a Retry button. */
    const retrySectionErrors = async (card, expected) => {
        const [errorTitle] = SECTION_ERROR.split('. ');
        const errors = card.locator('.ax-banner').filter({ has: page.locator('.ax-banner-title', { hasText: errorTitle }) });
        await errors.first().waitFor();
        for (let attempt = 0; attempt < 50 && (await errors.count()) < expected; attempt++) await page.waitForTimeout(100);
        assert.equal(await errors.count(), expected, 'Each failed table shows its own error');
        for (let remaining = expected; remaining > 0; remaining--) {
            await errors.first().getByRole('button', { name: /^(Try again|Retry)$/ }).click();
            for (let attempt = 0; attempt < 100 && (await errors.count()) >= remaining; attempt++) await page.waitForTimeout(100);
            assert.equal(await errors.count(), remaining - 1, 'Retry recovers the failed table');
        }
    };
    /* A bill in the Bills tab is a record card: its head is the disclosure
       and its body holds the bill detail, read when the card opens. */
    const billCard = (scope, invoice, fy) => scope.locator('.ax-list-card')
        .filter({ has: page.locator('.ax-list-title', { hasText: invoice }) })
        .filter({ has: page.locator('.ax-list-title', { hasText: fy }) }).first();
    const loadProfile = async (width, failures = []) => {
        state.failures = new Map(failures.map((key) => [key, 2]));
        /* Leave the previous profile first: resizing across the 768px table
           breakpoint remounts its open rows, which would refetch into this
           width's request log. */
        await page.goto('about:blank');
        report.requests = [];
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/customer/${KEY}`);
        await region('Customer Identity').getByText('Source record', { exact: true }).waitFor({ timeout: 45000 });
        await page.evaluate(() => document.fonts.ready);
    };

    for (const width of WIDTHS) {
        state.kittyFailed = true;
        state.tasksStorage = false;
        state.noActionTask = false;
        await loadProfile(width, ['timeline', 'kitty', 'bills', 'payments', 'tasks', 'calls', 'bill:2025/999/1949']);
        const identityCard = region('Customer Identity');

        /* 1. Identity card: initials, name, IDs, chips, actions and facts as the canvas lists them. */
        const identityText = await identityCard.innerText();
        assert.equal(await identityCard.getByRole('heading', { name: NAME, exact: true }).count(), 1);
        assert.match(identityText, /Customer key 999\/00012 · Source code 00012 · JewelDB customer master/);
        assert.match(identityText, /Repeat buyer · 2 eligible bills/);
        assert.match(identityText, /No purchase in 6–12 months/);
        const headerActions = identityCard.locator('.customer360-actions');
        assert.deepEqual(await headerActions.getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') || button.textContent.trim())),
            ['Log a call', 'Add follow-up', 'Refresh profile'], 'Actions in the canvas order; Refresh is icon-only with an aria-label');
        assert.equal(await headerActions.getByRole('button', { name: 'Log a call', exact: true }).isEnabled(), true);
        assert.equal((await headerActions.getByRole('button', { name: 'Refresh profile', exact: true }).innerText()).trim(), '', 'Refresh shows an icon only');
        /* OB-18 (2), owner 20-Sep-2026: "Customer created" is now "Customer
           since" — the date that showroom's customer ID was created, with the
           OLDEST linked showroom's date leading. */
        for (const fact of ['Mobile', 'Email', 'Showroom', 'Relationship owner', 'Contact preference', 'Customer since', 'First qualifying purchase', 'Last qualifying purchase', 'Birthday', 'Anniversary']) {
            assert.equal(await identityCard.locator('dt').filter({ hasText: new RegExp(`^${fact}$`, 'i') }).count(), 1, `${fact} fact`);
        }
        /* OB-18 (3): the RSO of the most recent contact, with that date and a
           sub-line that refuses to call it permanent ownership. */
        assert.match(identityText, /Latest Synthetic RSO · RSO 9002 · since 11-Jan-2026/);
        assert.match(identityText, /The RSO of the most recent contact, not permanent ownership\. From the most recent sale bill\./);
        /* OB-18 (2) + OB-23: the oldest linked showroom ID leads, and the
           sub-line names which showroom it came from. */
        assert.match(identityText, /15-Jun-2021\s+Oldest linked showroom ID · QB 00077/);
        /* OB-23: the profile SAYS the IDs were linked automatically, and lists
           every linked showroom with its own ID and its own date. */
        assert.match(identityText, /These showroom customer IDs were linked automatically from the mobile number, not by a person\./);
        assert.match(identityText, /QB · Synthetic showroom two · ID 00077\s+Customer since 15-Jun-2021 · Linked automatically from the mobile number/);
        assert.match(identityText, /QA · Synthetic showroom · ID 00012\s+Customer since 04-Apr-2023 · This showroom/);
        /* can_unlink is false for this viewer, so no unlink control is offered. */
        assert.equal(await identityCard.getByRole('button', { name: 'Unlink this showroom ID', exact: true }).count(), 0);
        assert.match(identityText, /09-Nov-2024\s+Bill 1801 · FY 2024-25/);
        assert.match(identityText, /11-Jan-2026\s+Bill 1949 · FY 2025-26/);
        assert.match(identityText, /15-Aug-1990/);
        assert.match(identityText, /Corrected by Synthetic Manager · 10-Aug-2026 · 12:00 IST · source 16-Aug-1990/);
        assert.match(identityText, /Synced 14-Aug-2026 · 08:00 IST from JewelDB customer master/);
        assert.match(identityText, /stale/i);
        assert.match(identityText, /Editable in CRM\s+birthday \(corrected\), follow-up assignee, contact preference \(do not contact\)/);
        assert.match(identityText, /Source-owned\s+name, customer code, mobile/i);
        assert.equal(await identityCard.getByRole('link', { name: 'Correct date', exact: true }).count(), 1, 'Manager-level role sees Correct date');
        assert.equal(await page.getByRole('link', { name: 'Customer directory', exact: true }).count(), 1, 'A deep link falls back to a directory link');

        /* 2. All available history: exactly four KPIs with the canvas copy. */
        const history = region('All available history');
        const historyText = await history.innerText();
        assert.equal(await history.locator('.ax-stat').count(), 4);
        assert.match(historyText, /Since 01-Apr-2023 · older history may be missing/i);
        assert.match(historyText, /Eligible bills\s+2\s+Returns are not bills/i);
        assert.match(historyText, /Net purchase\s+₹300\s+Gross ₹320 · returns/i);
        assert.match(historyText, /Average bill\s+₹150\s+Net ÷ eligible bills/i);
        assert.match(historyText, /Last bill\s+₹200\s+11-Jan-2026 · 246 days ago/i);
        assert.match(historyText, /2 bills also carry another customer ID and are excluded until reviewed/);
        assert.doesNotMatch(historyText, /Linked invoice records/, 'Linked invoice records moved into the Bills tab');

        /* 3. Records tabs: counts only when known. The Kitty summary failed and
           its list has not loaded, so Kitty shows no count (never a 0); Calls &
           follow-ups has none until both of its lists load. */
        const tablist = records().getByRole('tablist', { name: 'Customer records', exact: true });
        const tabLabels = () => tablist.getByRole('tab').evaluateAll((tabs) => tabs.map((node) => node.textContent.replace(/\s+/g, ' ').trim()));
        assert.deepEqual(await tabLabels(), ['Overview', 'Bills 3', 'Payments 3', 'Kitty No data', 'Calls & follow-ups 2', 'Timeline']);

        /* 4. Current: a failed Kitty part leaves the other KPIs intact and offers its own retry. */
        const current = region('Current');
        assert.equal(await current.locator('.ax-stat').count(), 4);
        /* The card title is plain 'Current'; the as-of stamp is its own provenance chip. */
        assert.ok((await current.innerText()).trimStart().startsWith('Current'), 'the card title is plain Current, with no as-of clause');
        assert.match(await current.innerText(), /As of 14-Sep-2026 · \d{2}:\d{2} IST/);
        assert.match(await current.innerText(), /Outstanding receivable\s+Unavailable\s+No receivable ledger source/i);
        assert.match(await current.innerText(), /Kitty accounts\s+No data\s+Could not load/i);
        assert.doesNotMatch(await current.innerText(), /paid to date/i);
        state.kittyFailed = false;
        await current.getByRole('button', { name: 'Retry current', exact: true }).click();
        /* The Kitty sub carries the account counts and the scheme callback (U275). */
        await current.getByText('1 active · not sales · scheme callback 20-Aug-2099', { exact: true }).waitFor();
        const currentText = await current.innerText();
        assert.match(currentText, /Next callback\s+16-Aug-2099 11:30\s+IST · Synthetic Callback Owner/i,
            'the next callback shows its own assignee');
        assert.match(currentText, /Overdue tasks\s+1\s+Synthetic Kitty installment reminder/i);
        assert.match(await history.innerText(), /Eligible bills\s+2/i);

        /* Records tabs: Overview selected, one tab stop, other panels not loaded. */
        assert.equal(await tab('Overview').getAttribute('aria-selected'), 'true');
        for (const label of ['Payments', 'Calls & follow-ups', 'Timeline']) assert.equal(await tab(label).getAttribute('tabindex'), '-1');
        const overview = panel('Overview');
        const activity = overview.getByRole('region', { name: 'Recent activity', exact: true });
        await activity.getByText('Recent activity could not load', { exact: true }).waitFor();
        for (const section of ['payments', 'tasks', 'calls', 'shared_mobile']) assert.equal(recordsRequested(section), 0, `${section} must not load before its tab opens`);
        assert.equal(report.requests.filter((request) => request.kind === 'bill').length, 0);

        /* 5. Overview: each part owns its error and retry. */
        await activity.getByRole('button', { name: 'Try again', exact: true }).click();
        await activity.getByText('Manual link correction', { exact: false }).first().waitFor();
        for (const name of ['Kitty accounts', 'Recent bills']) {
            const card = overview.getByRole('region', { name, exact: true });
            await card.getByText(`${name} could not load.`, { exact: true }).waitFor();
            await card.getByRole('button', { name: 'Try again', exact: true }).click();
        }
        const activityText = await activity.innerText();
        assert.match(activityText, /Shows when each event happened, not when it was imported/);
        assert.match(activityText, /Link corrections/, 'U204: the link correction names its source');
        assert.match(activityText, /Bill 2025\/999\/1949 linked to this customer · Synthetic review/);
        assert.match(activityText, /13-Aug-2026 · 17:05 IST/, 'Timestamp events show IST time');
        assert.match(activityText, /11-Jan-2026/, 'Date-only purchase keeps its calendar day in Pacific/Auckland');
        assert.doesNotMatch(activityText, /11-Jan-2026 · \d{2}:\d{2}/, 'Date-only events show no time');
        await activity.getByRole('button', { name: 'Open full timeline · 7 events', exact: true }).waitFor();
        const nextAction = overview.getByRole('region', { name: 'Next action', exact: true });
        const nextText = await nextAction.innerText();
        assert.match(nextText, /Overdue/i);
        assert.match(nextText, /Synthetic Kitty installment reminder/);
        assert.match(nextText, /Due\s+12-Aug-2026 · 18:00 IST/);
        assert.match(nextText, /Assigned to\s+Synthetic Agent/);
        for (const name of ['Log a call', 'Reschedule']) assert.equal(await nextAction.getByRole('button', { name, exact: true }).count(), 1, name);
        const kittyCard = overview.getByRole('region', { name: 'Kitty accounts', exact: true });
        await kittyCard.getByText('KT-QA-1187', { exact: true }).waitFor();
        assert.match(await kittyCard.innerText(), /KT-QA-0921[\s\S]*Closed 01-Feb-2025/);
        assert.match(await kittyCard.innerText(), /7 of 11 installments paid \(source\)/);
        const billsCard = overview.getByRole('region', { name: 'Recent bills', exact: true });
        await billsCard.getByText('Bill 0333', { exact: true }).waitFor();
        assert.match(await billsCard.innerText(), /Bill 1949[\s\S]*₹200/);
        assert.equal(await tabName('Kitty'), 'Kitty 2', 'The Kitty count appears once its list is known');
        await noOverflow(`Overview at ${width}`);

        /* 6. Keyboard: one tab stop; arrows, Home and End move and select. */
        await tab('Overview').focus();
        const selectedIs = async (label) => {
            await waitFor(async () => (await tab(label).getAttribute('aria-selected')) === 'true'
                && await tab(label).evaluate((node) => node === document.activeElement), `${label} selected and focused`);
            assert.equal(await tab(label).getAttribute('tabindex'), '0');
            assert.equal(await page.locator('[role="tab"][tabindex="0"]').count(), 1, 'One tab stop');
            assert.equal(await panel(label).isVisible(), true);
        };
        await page.keyboard.press('ArrowRight'); await selectedIs('Bills');
        await page.keyboard.press('End'); await selectedIs('Timeline');
        await page.keyboard.press('ArrowRight'); await selectedIs('Overview');
        await page.keyboard.press('ArrowLeft'); await selectedIs('Timeline');
        await page.keyboard.press('Home'); await selectedIs('Overview');
        assert.equal(await page.locator(`#customer360-panel-bills`).getAttribute('aria-labelledby'), 'customer360-tab-bills');
        assert.equal(await tab('Bills').getAttribute('aria-controls'), 'customer360-panel-bills');

        /* 7. Bills: sale bills only (OQ-14), linked records beside, bill detail by FY. */
        const bills = await openTab('Bills');
        const fy2025Card = billCard(bills, '1949', 'FY 2025-26');
        const fy2025 = fy2025Card.locator(':scope > .ax-list-head');
        await fy2025.waitFor();
        assert.equal(await fy2025.getAttribute('aria-expanded'), 'false');
        const billsReadEarly = [...new Set(report.requests.filter((request) => request.kind === 'bill').map((request) => request.billId))];
        if (billsReadEarly.length) {
            finding(`Customer 360 Bills: every bill card mounts its bill detail while collapsed, so opening the tab reads ${billsReadEarly.length} bill detail(s) before any bill is opened (one request per bill on the page)`);
        }
        const billsText = await bills.innerText();
        assert.match(billsText, /3 sale bills · open a bill for items, returns and payment documents/);
        assert.ok(billsText.includes(SALE_BILLS_ONLY), 'The Bills caption says sale bills only');
        assert.match(billsText, /Linked invoice records\s+3\s+All available bill records · latest 11-Jan-2026/i);
        assert.match(billsText, /stale/i);
        assert.doesNotMatch(billsText, /ADV-77/, 'The advance payment is never a bill');
        await fy2025.click();
        assert.equal(await fy2025.getAttribute('aria-expanded'), 'true');
        const detail = fy2025Card.locator(':scope > .ax-list-body');
        await detail.getByText('Bill detail could not load', { exact: true }).waitFor();
        await detail.getByRole('button', { name: 'Try again', exact: true }).click();
        await detail.getByText(/DOC-2025-1/).first().waitFor();
        const detailText = await detail.innerText();
        assert.match(detailText, /0007/, 'Leading-zero tag id is preserved');
        assert.match(detailText, /partially returned/i);
        assert.match(detailText, /FY 2025-26 · 01-Apr-2025 – 31-Mar-2026/);
        assert.match(detailText, /Descriptions from invoice line snapshot/);
        assert.match(detailText, /Not linked in source/);
        assert.doesNotMatch(detailText, /DOC-2024-1|0003/, 'The FY2025 bill shows only FY2025 lines and documents');
        const billRequests = report.requests.filter((request) => request.kind === 'bill');
        assert.ok(billRequests.some((request) => request.billId === '2025/999/1949'), 'the opened bill is read');
        if (JSON.stringify([...new Set(billRequests.map((request) => request.billId))]) !== JSON.stringify(['2025/999/1949'])) {
            finding('Customer 360 Bills: bill details other than the opened bill are read');
        }
        assert.ok(billRequests.every((request) => request.customerId === KEY));
        await noOverflow(`Bills tab at ${width}`);

        /* 8. Timeline: every event; a bill reference opens its detail and Close returns focus. */
        const timeline = await openTab('Timeline');
        await timeline.getByText(/Imported into ERP/).first().waitFor();
        const timelineText = await timeline.innerText();
        assert.match(timelineText, /Manual link correction/);
        assert.match(timelineText, /import time, not a customer event/);
        assert.match(timelineText, /Customer created \(source\)/);
        /* Batch-18 record cards open to their facts; no timeline row carries its own detail expansion. */
        assert.equal(await timeline.locator('.ax-list-actions').count(), 0, 'Timeline rows carry no detail expansion');
        const timelineBill = timeline.getByRole('button', { name: 'Bill 1949 · FY 2025-26 · bill detail', exact: true });
        /* The bill reference is one of the event card's facts: open the card first. */
        const timelineCard = timeline.locator('.ax-list-card').filter({ has: page.getByRole('button', { name: 'Bill 1949 · FY 2025-26 · bill detail', exact: true }) });
        await timelineCard.locator(':scope > .ax-list-head').click();
        await timelineBill.waitFor();
        assert.equal(await timelineBill.getAttribute('aria-expanded'), 'false');
        await timelineBill.click();
        const timelinePanel = timeline.getByRole('region', { name: 'Bill detail for bill 1949 FY 2025-26', exact: true });
        await timelinePanel.getByText(/DOC-2025-1/).first().waitFor();
        assert.equal(await timelineBill.getAttribute('aria-expanded'), 'true');
        assert.ok(await timelinePanel.evaluate((node) => node.contains(document.activeElement)), 'Opening moves focus into the bill detail');
        await timelinePanel.getByRole('button', { name: 'Close bill detail', exact: true }).click();
        await timelinePanel.waitFor({ state: 'detached' });
        assert.ok(await timelineBill.evaluate((node) => node === document.activeElement), 'Close returns focus to the bill reference');
        await noOverflow(`Timeline tab at ${width}`);

        /* 9. Payments: its own error and retry; the count matches the list (U220). */
        assert.equal(recordsRequested('payments'), 0, 'Payments loads on first selection only');
        const payments = await openTab('Payments');
        await retrySectionErrors(payments, 1);
        await payments.getByText(/DOC-2025-R/).first().waitFor();
        const paymentsText = await payments.innerText();
        assert.match(paymentsText, /3 payment documents · recorded, not an allocation ledger/);
        assert.match(paymentsText, /Recorded payment documents; not an allocation ledger/);
        assert.match(paymentsText, /Ledger unavailable/);
        assert.match(paymentsText, /ambiguous link/i);
        assert.match(paymentsText, /ADV-77/, 'The advance payment is listed under Payments');
        assert.equal(await tabName('Payments'), 'Payments 3');
        await noOverflow(`Payments tab at ${width}`);

        /* 10. Kitty: count and subtitle match the list (U220); maturity_amount under its JewelDB name (U209). */
        const kitty = await openTab('Kitty');
        await kitty.getByText(/KT-QA-1187/).first().waitFor();
        const kittyText = await kitty.innerText();
        assert.match(kittyText, /2 accounts · source account snapshots/);
        assert.match(kittyText, /Opened\s+01-Apr-2025/i);
        assert.match(kittyText, /Last payment \(source\)\s+05-Aug-2026/i);
        assert.match(kittyText, /not actionable/i);
        assert.match(kittyText, /₹66/);
        assert.match(kittyText, /₹72/, 'maturity_amount is shown beside scheme_amount');
        assert.match(kittyText, /maturity_amount, as recorded in JewelDB|Maturity amount \(as recorded in JewelDB\)/);
        await noOverflow(`Kitty tab at ${width}`);

        /* 11. Calls & follow-ups: both lists own their errors; the count appears once both are known. */
        const calls = await openTab('Calls & follow-ups');
        await retrySectionErrors(calls, 2);
        /* The record card shows the task in its head and again among its facts. */
        await calls.getByRole('link', { name: 'Synthetic Kitty installment reminder', exact: true }).first().waitFor();
        const callsText = await calls.innerText();
        assert.match(callsText, /overdue/i);
        assert.match(callsText, /Scheme calling/);
        assert.match(callsText, /Celebrations/);
        assert.match(callsText, /device dial action does not confirm a connected call/);
        await waitFor(async () => (await tabName('Calls & follow-ups')) === 'Calls & follow-ups 2', 'Calls count = 2 open follow-ups');
        await noOverflow(`Calls tab at ${width}`);

        /* 12. Overview's full-timeline link switches to the Timeline tab and focuses it. */
        await tab('Overview').click();
        await panel('Overview').getByRole('button', { name: 'Open full timeline · 7 events', exact: true }).click();
        await selectedIs('Timeline');

        if ([360, 1440].includes(width)) {
            const periodCard = await openSection(region('Selected period'));
            await periodCard.getByRole('button', { name: 'Apply period', exact: true }).click();
            await periodCard.getByText('Choose both period dates.', { exact: true }).waitFor();
            await pickDate(periodCard.getByRole('textbox', { name: 'Purchase from · IST', exact: true }), '2026-01-01');
            await pickDate(periodCard.getByRole('textbox', { name: 'Purchase through · IST', exact: true }), '2026-03-31');
            await periodCard.getByRole('button', { name: 'Apply period', exact: true }).click();
            await periodCard.getByText('Selected period · 01-Jan-2026 – 31-Mar-2026', { exact: true }).waitFor();
            await periodCard.getByText(/Purchase date 01-Jan-2026 – 31-Mar-2026/).waitFor();
            assert.match(await periodCard.innerText(), /Eligible bills in period\s+1/i);
            assert.ok(report.requests.some((request) => request.kind === 'profile' && request.from === '2026-01-01' && request.to === '2026-03-31'));
            assert.match(await region('All available history').innerText(), /Eligible bills\s+2/i, 'Period does not replace all-history figures');
            await noOverflow(`Profile with period at ${width}`);
            await tab('Overview').click();
            await page.screenshot({ path: path.join(output, `customer360-profile-${width}.png`), fullPage: true });
        }
        report.checks.push({ width, identity: 'pass', history: 'pass', currentPartRetry: 'pass', tabsKeyboard: 'pass', lazyTabs: 'pass', overviewRetry: 'pass',
            saleBillsOnly: 'pass', billDetailFy: 'pass', timelineLinkCorrection: 'pass', paymentsCount: 'pass', kittyMaturity: 'pass', callsCount: 'pass', overflow: 'pass' });
    }

    /* 13. 'Log a call' and 'Reschedule' open the next open task in Customer
       Follow-ups with that action ready (U069). */
    for (const width of [360, 1440]) {
        state.kittyFailed = false;
        await loadProfile(width);
        await region('Customer Identity').locator('.customer360-actions').getByRole('button', { name: 'Log a call', exact: true }).click();
        await page.waitForURL((url) => url.pathname === '/crm/follow-ups');
        const callForm = page.getByRole('form', { name: 'Log a call form', exact: true });
        await callForm.waitFor({ timeout: 45000 });
        await callForm.getByRole('radiogroup', { name: 'Call result', exact: true }).waitFor();
        /* U275: the Customer context card reads the eligible sale bills, so it
           must show a figure rather than "Unavailable right now". */
        const contextCard = page.getByRole('region', { name: 'Customer context', exact: true }).first();
        await contextCard.getByText(/₹300 · 2 eligible bills/).waitFor();
        const contextText = await contextCard.innerText();
        assert.match(contextText, /Last purchase\s+11-Jan-2026/i);
        assert.doesNotMatch(contextText, /Unavailable right now/);
        await noOverflow(`Log a call hand-off at ${width}`);
        await loadProfile(width);
        await panel('Overview').getByRole('region', { name: 'Next action', exact: true }).getByRole('button', { name: 'Reschedule', exact: true }).click();
        await page.waitForURL((url) => url.pathname === '/crm/follow-ups');
        await page.getByRole('form', { name: 'Reschedule callback form', exact: true }).waitFor();
        report.checks.push({ width, logCallHandOff: 'pass', rescheduleHandOff: 'pass' });
    }

    /* 14. No open task (D-Customer-360-profile-web-3): with follow-ups loaded
       and nothing to log a call against, 'Log a call' is not rendered at all and
       'Add follow-up' becomes the primary action; the Next action card says so. */
    state.noActionTask = true;
    await loadProfile(1440);
    const noTaskActions = region('Customer Identity').locator('.customer360-actions');
    assert.deepEqual(await noTaskActions.getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') || button.textContent.trim())),
        ['Add follow-up', 'Refresh profile'], 'No Log a call with nothing to log against');
    assert.match(await noTaskActions.getByRole('button', { name: 'Add follow-up', exact: true }).getAttribute('class'), /\bax-btn-primary\b/,
        'Add follow-up is the primary action instead');
    const nextActionNoTask = panel('Overview').getByRole('region', { name: 'Next action', exact: true });
    assert.match(await nextActionNoTask.innerText(), /No open follow-up for this customer/);
    assert.equal(await nextActionNoTask.getByRole('button', { name: 'Add follow-up', exact: true }).count(), 1);
    state.noActionTask = false;
    report.checks.push({ noOpenTask: 'pass' });

    /* 15. Follow-up storage not configured: stated plainly, never as zero. */
    state.tasksStorage = true;
    await loadProfile(1440);
    assert.match(await region('Current').innerText(), /Next callback\s+20-Aug-2099\s+Scheme calling · date only/i);
    assert.match(await region('Current').innerText(), /Overdue tasks\s+Not set up/i);
    assert.equal(await region('Customer Identity').locator('.customer360-actions').getByRole('button', { name: 'Log a call', exact: true }).isDisabled(), true);
    assert.match(await region('Customer Identity').innerText(), /Follow-up storage is not set up on this server yet\./);
    const storageCard = await openTab('Calls & follow-ups');
    await storageCard.getByText('Follow-up storage not set up', { exact: true }).waitFor();
    await storageCard.getByText('Not shown until follow-up storage is set up: follow-up call attempts.', { exact: true }).waitFor();
    await storageCard.getByText('Synthetic Caller', { exact: true }).first().waitFor();
    assert.equal(await tabName('Calls & follow-ups'), 'Calls & follow-ups No data', 'An unknown count reads No data (never 0) while the task list is not set up');
    state.tasksStorage = false;
    report.checks.push({ storageNotConfigured: 'pass' });

    /* 16. A failed bill status part shows "—" for status, sale-line totals and
       reconciliation with its own retry, while items and documents still load. */
    for (const width of [360, 1440]) {
        await loadProfile(width);
        state.failures = new Map([['bill-status:2025/999/1949', 1]]);
        const billsTab = await openTab('Bills');
        const statusCard = billCard(billsTab, '1949', 'FY 2025-26');
        await statusCard.locator(':scope > .ax-list-head').click();
        const statusDetail = statusCard.locator(':scope > .ax-list-body');
        await statusDetail.getByText(/Bill status, sale-line totals and reconciliation could not load/).waitFor();
        const failedText = await statusDetail.innerText();
        /* Fact labels are uppercased by CSS, and innerText follows it. */
        assert.match(failedText, /Status\s+(—|Unavailable)\s+Could not load/i);
        assert.match(failedText, /Sale lines\s+(—|Unavailable)\s+Could not load/i);
        assert.match(failedText, /Reconciliation\s+(—|Unavailable)\s+Could not load/i);
        assert.doesNotMatch(failedText, /Partially returned|Sale lines match/i);
        assert.match(failedText, /0007/, 'Items still load when only the status part fails');
        assert.match(failedText, /DOC-2025-1/, 'Documents still load when only the status part fails');
        await statusDetail.getByRole('button', { name: 'Retry status', exact: true }).click();
        await statusDetail.getByText('Sale lines match the bill row', { exact: true }).waitFor();
        assert.match(await statusDetail.innerText(), /partially returned/i);
        assert.equal(await statusDetail.getByRole('alert').count(), 0);
        await noOverflow(`Bill status failure at ${width}`);
        report.checks.push({ width, billStatusPartRetry: 'pass' });
    }

    /* 16b. Phone layout (owner, 24-Sep-2026): the profile on each records
       tab - Bills with a bill opened - at 360 / 390 / 430 on a touch screen:
       nothing past the edge, one top edge and height per control line, equal
       KPI tiles, 44px targets (helpers/mobile-probe.mjs). */
    for (const [label, ready] of [
        ['overview', async () => {}],
        ['bills', async () => {
            const bills = await openTab('Bills');
            const card = billCard(bills, '1949', 'FY 2025-26');
            await card.locator(':scope > .ax-list-head').click();
            await card.locator(':scope > .ax-list-body').getByText('Sale lines match the bill row', { exact: true }).waitFor();
        }],
        ['payments', async () => { await openTab('Payments'); }],
        ['kitty', async () => { await openTab('Kitty'); }],
        ['calls', async () => { await openTab('Calls & follow-ups'); }],
        ['timeline', async () => { await openTab('Timeline'); }],
    ]) {
        await sweepPhoneAll(page, `customer360 ${label}`, {
            results: report.phoneLayout,
            shots: output,
            open: async () => {
                state.failures = new Map(); state.kittyFailed = false; state.tasksStorage = false; state.noActionTask = false;
                await page.goto('about:blank');
                await page.goto(`${base}/crm/customer/${KEY}`);
                await region('Customer Identity').getByText('Source record', { exact: true }).waitFor({ timeout: 45000 });
                await ready();
            },
        });
    }
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    /* 17. A profile the viewer cannot open shows one error with retry: no tabs, no related reads. */
    await page.goto('about:blank');
    report.requests = [];
    await page.setViewportSize({ width: 360, height: 900 });
    await page.goto(`${base}/crm/customer/999/99999`);
    const failed = region('Customer Identity');
    await failed.getByText('Customer profile could not load', { exact: true }).waitFor();
    assert.equal(await failed.getByRole('button', { name: 'Try again', exact: true }).count(), 1);
    assert.equal(await page.getByRole('tablist').count(), 0);
    assert.equal(report.requests.some((request) => request.kind === 'records'), false, 'No related record is requested for a profile that failed');
    await noOverflow('Profile error at 360');
    report.checks.push({ profileError: 'pass' });

    report.confirmCalls = await page.evaluate(() => window.__confirmCalls || 0);
    report.liveEvents = { ...liveEventsStats };
    assert.deepEqual(report.unexpectedWrites, [], 'The page only reads; the realtime ticket is the one allowed POST');
    assert.equal(report.confirmCalls, 0, 'window.confirm is never used');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
    assert.deepEqual(report.appFindings, [], 'app findings (see report.appFindings)');
} catch (error) {
    report.failure = error.message;
    if (page) {
        report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable');
        await page.screenshot({ path: path.join(output, 'customer360-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'customer360-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, unexpectedWrites: report.unexpectedWrites, liveEvents: report.liveEvents, pageErrors: report.pageErrors }, null, 2));
