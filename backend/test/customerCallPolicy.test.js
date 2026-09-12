import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deriveCustomerCallOpportunities as derive } from '../src/services/customerCallPolicy.js';

const KEY = '25/C-1';
const base = (changes = {}) => ({
    today: '2026-09-11', branch: { id: 25, active_since: '2020-01-01' },
    customer: { key: KEY }, coverage: { financial_complete: true, kitty_complete: true },
    ...changes,
});
const bill = (changes = {}) => ({ key: '2026/25/B-1', invoice_no: 'B-1', customer_key: KEY,
    branch_id: 25, date: '2026-09-10', gross_amount: '1000', return_amount: '100', ...changes });
const account = (changes = {}) => ({
    source_record_key: 'lifecycle-one', _branch_id: 25, customer_id: 'C-1', scheme_account_no: 'K-1',
    enrollment_date: '2026-09-10', seen_now: true, is_actionable: true,
    maturity_type: 'OPEN', group_status: 'ACTIVE', account_close_date: null,
    current_call_task_id: '101', current_call_cycle_month: '2026-09', call_editable: true,
    current_call_status: 'pending', pending_installments: 2,
    ...changes,
});
const schemeTask = (changes = {}) => ({
    source_kind: 'scheme_call', task_id: '99', source_key: 'lifecycle-one',
    customer_key: KEY, branch_id: 25, cycle_month: '2026-08', status: 'follow_up',
    follow_up_date: '2026-09-10', occurred_at: '2026-08-30T10:00:00Z', editable: false,
    ...changes,
});
const suggestions = (input, reason) => derive(base(input)).suggestions.filter((item) => item.reason === reason);
const omitted = (result, code) => result.omissions.some((item) => item.code === code);

test('policy has no database import or implicit clock, does not mutate input and is deterministic', () => {
    const source = readFileSync(new URL('../src/services/customerCallPolicy.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\bimport\s|\brequire\(|Date\.now\(|new Date\(\)/);
    const input = base({ accounts: [account()], bills: [bill()], rolloutDate: '2026-09-01' });
    const before = structuredClone(input);
    assert.deepEqual(derive(input), derive(input));
    assert.deepEqual(input, before);
    assert.ok(derive(input).suggestions.every((item) => typeof item.context.summary === 'string'));
});

test('invalid dates, foreign customer identity and unregistered trading periods cannot produce opportunities', () => {
    for (const [change, code] of [
        [{ today: '2026-02-29' }, 'invalid_business_date'],
        [{ customer: { key: '26/C-1' } }, 'source_identity_mismatch'],
        [{ branch: { id: 25, active_since: null } }, 'branch_not_trading'],
        [{ branch: { id: 25, active_since: '2026-10-01' } }, 'branch_not_yet_open'],
        [{ branch: { id: 25, active_since: '2026-02-30' } }, 'invalid_opening_date'],
        [{ branch: { id: 25, active_since: '2020-01-01', is_active: false } }, 'branch_inactive'],
    ]) {
        const result = derive(base({ bills: [bill()], rolloutDate: '2026-09-01', ...change }));
        assert.deepEqual(result.suggestions, []);
        assert.ok(omitted(result, code), code);
    }
    const preopening = derive(base({ branch: { id: 25, active_since: '2026-09-11' },
        bills: [bill()], accounts: [account()], rolloutDate: '2026-09-01' }));
    assert.deepEqual(preopening.suggestions, []);
    assert.ok(omitted(preopening, 'source_preopening'));
});

test('thank-you requires explicit rollout, positive retained purchase and exact fiscal branch/customer identity', () => {
    assert.equal(suggestions({ bills: [bill()] }, 'purchase_thank_you').length, 0);
    assert.ok(omitted(derive(base({ bills: [bill()] })), 'rollout_not_configured'));
    const input = { bills: [bill()], rolloutDate: '2026-09-01' };
    const [candidate] = suggestions(input, 'purchase_thank_you');
    assert.equal(candidate.due_date, '2026-09-11');
    assert.equal(candidate.state, 'due');
    assert.equal(candidate.context.invoice_no, 'B-1');
    for (const record of [
        bill({ customer_key: '25/OTHER' }), bill({ branch_id: 26 }), bill({ key: '2026/26/B-1' }),
        bill({ cancelled: true }), bill({ return_amount: 1000 }), bill({ return_amount: null }),
        bill({ gross_amount: 0 }), bill({ return_amount: -100 }), bill({ date: '2026-09-12' }),
        bill({ date: '2026-08-31' }), bill({ date: '2026-02-29' }),
    ]) assert.equal(suggestions({ ...input, bills: [record] }, 'purchase_thank_you').length, 0, JSON.stringify(record));
    assert.equal(suggestions({ ...input, bills: [bill(), { ...bill() }] }, 'purchase_thank_you').length, 1);
    assert.equal(suggestions({ ...input, bills: [bill(), bill({ gross_amount: 500 })] }, 'purchase_thank_you').length, 0);
    assert.equal(suggestions({ ...input, coverage: { financial_complete: false } }, 'purchase_thank_you').length, 1,
        'a verified positive bill supports its own thank-you even if older purchase coverage is incomplete');
});

test('next calendar day correctly crosses year, leap-day and month boundaries', () => {
    for (const [date, today, due] of [
        ['2026-12-31', '2026-12-31', '2027-01-01'],
        ['2024-02-28', '2024-02-28', '2024-02-29'],
        ['2025-02-28', '2025-02-28', '2025-03-01'],
        ['2026-04-30', '2026-04-30', '2026-05-01'],
    ]) {
        const [candidate] = suggestions({ today, bills: [bill({ date })], rolloutDate: date }, 'purchase_thank_you');
        assert.equal(candidate.due_date, due);
        assert.equal(candidate.state, 'upcoming');
    }
});

test('birthday and anniversary use one opportunity per customer/day including year rollover', () => {
    const rows = suggestions({ today: '2026-12-29', customer: {
        key: KEY, birthday: '1990-01-02', anniversary: '2010-01-02',
    } }, 'occasion');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event_date, '2027-01-02');
    assert.deepEqual(rows[0].context.occasions, ['birthday', 'anniversary']);
    assert.equal(suggestions({ today: '2026-09-11', customer: { key: KEY, birthday: '1990-09-18' } }, 'occasion').length, 1);
    assert.equal(suggestions({ today: '2026-09-11', customer: { key: KEY, birthday: '1990-09-19' } }, 'occasion').length, 0);
    assert.equal(suggestions({ customer: { key: KEY, birthday: '2027-09-11' } }, 'occasion').length, 0);
});

test('29 February uses real leap days and never invents a 28 February birthday', () => {
    const customer = { key: KEY, birthday: '2000-02-29' };
    assert.equal(suggestions({ today: '2024-02-22', customer }, 'occasion')[0].event_date, '2024-02-29');
    const common = derive(base({ today: '2025-02-22', customer }));
    assert.equal(common.suggestions.filter((item) => item.reason === 'occasion').length, 0);
    assert.ok(omitted(common, 'leap_day_requires_leap_year'));
    assert.equal(suggestions({ today: '2024-03-01', customer }, 'occasion').length, 0);
});

test('inactivity has exclusive 3/6/12 calendar-month bands with month-end and leap-year clamping', () => {
    for (const [today, band] of [
        ['2026-04-29', null], ['2026-04-30', '3_months'], ['2026-07-30', '3_months'],
        ['2026-07-31', '6_months'], ['2027-01-30', '6_months'], ['2027-01-31', '12_months'],
    ]) {
        const rows = suggestions({ today, customer: { key: KEY, last_purchase: '2026-01-31' } }, 'shopping_inactivity');
        assert.equal(rows.length, band ? 1 : 0, today);
        if (band) assert.equal(rows[0].context.band, band, today);
    }
    assert.equal(suggestions({ today: '2025-02-28', customer: { key: KEY, last_purchase: '2024-02-29' } },
        'shopping_inactivity')[0].context.band, '12_months');
});

test('inactivity requires its explicit coverage interval, respects newer purchases, and ignores return-only rows', () => {
    const customer = { key: KEY, last_purchase: '2026-01-01' };
    assert.equal(suggestions({ customer, coverage: { financial_complete: false } }, 'shopping_inactivity').length, 0);
    assert.equal(suggestions({ customer, coverage: { financial_complete: true, inactivity_complete: false } }, 'shopping_inactivity').length, 0);
    assert.equal(suggestions({ customer, coverage: { financial_complete: false, inactivity_complete: true } }, 'shopping_inactivity').length, 1);
    assert.equal(suggestions({ customer, bills: [bill()] }, 'shopping_inactivity').length, 0);
    const returnsOnly = suggestions({ customer, bills: [bill({ gross_amount: 0, return_amount: 100 })] }, 'shopping_inactivity');
    assert.equal(returnsOnly.length, 1);
    assert.equal(returnsOnly[0].context.last_purchase, '2026-01-01');
    assert.equal(suggestions({ customer: { key: KEY, last_purchase: '2027-01-01' } }, 'shopping_inactivity').length, 0);
    assert.equal(suggestions({ customer: { key: KEY } }, 'shopping_inactivity').length, 0, 'no purchase date is not inactivity evidence');
});

test('kitty thank-you is lifecycle-specific and only follows verified current open enrollment after rollout', () => {
    const opts = { rolloutDate: '2026-09-01', accounts: [account({ pending_installments: 0 })] };
    assert.equal(suggestions(opts, 'new_kitty_thank_you').length, 1);
    for (const changed of [
        { _branch_id: 26 }, { customer_id: 'OTHER' }, { source_record_key: '' },
        { seen_now: false }, { account_close_date: '2026-09-11' },
        { maturity_type: 'REDEEMED' }, { enrollment_date: null }, { enrollment_date: '2026-08-01' },
    ]) assert.equal(suggestions({ ...opts, accounts: [account(changed)] }, 'new_kitty_thank_you').length, 0);
    assert.equal(suggestions({ ...opts, coverage: { kitty_complete: false } }, 'new_kitty_thank_you').length, 0);
    assert.equal(suggestions({ ...opts, accounts: [account(), account({ source_record_key: 'reused-number-new-lifecycle' })] }, 'new_kitty_thank_you').length, 2);
    assert.equal(suggestions({ ...opts, accounts: [account(), account()] }, 'new_kitty_thank_you').length, 1);
});

test('draw reminders cover exactly three days before through draw day, with valid draw number and opening gate', () => {
    for (const [draw_date, expected] of [['2026-09-10', 0], ['2026-09-11', 1], ['2026-09-14', 1], ['2026-09-15', 0]]) {
        assert.equal(suggestions({ accounts: [account({ draw_date, draw_no: 3 })] }, 'draw_reminder').length, expected, draw_date);
    }
    for (const draw_no of [null, 0, 1.5, 'unknown']) {
        assert.equal(suggestions({ accounts: [account({ draw_date: '2026-09-12', draw_no })] }, 'draw_reminder').length, 0);
    }
    const [newBranch] = suggestions({ branch: { id: 25, active_since: '2026-09-11' },
        accounts: [account({ enrollment_date: '2026-09-11', draw_date: '2026-09-12', draw_no: 1 })] }, 'draw_reminder');
    assert.equal(newBranch.due_date, '2026-09-11');
    assert.equal(newBranch.state, 'due');
});

test('maturity stages remain exclusive and allow current OPEN accounts in inactive groups', () => {
    for (const [maturity_date, band] of [
        ['2026-10-12', null], ['2026-10-11', 'within_30_days'], ['2026-09-19', 'within_30_days'],
        ['2026-09-18', 'within_7_days'], ['2026-09-11', 'within_7_days'], ['2026-09-10', 'overdue'],
    ]) {
        const rows = suggestions({ accounts: [account({ maturity_date, is_actionable: false, group_status: 'INACTIVE' })] }, 'maturity');
        assert.equal(rows.length, band ? 1 : 0);
        if (band) assert.equal(rows[0].context.band, band);
    }
    for (const changed of [{ account_close_date: '2026-09-10' }, { seen_now: false }, { maturity_type: 'REDEEMED' }]) {
        assert.equal(suggestions({ accounts: [account({ maturity_date: '2026-09-18', ...changed })] }, 'maturity').length, 0);
    }
});

test('collection requires exact actionable current task and preserves a promise without inventing receipt money', () => {
    const [row] = suggestions({ accounts: [account({ current_call_status: 'payment_promised', current_follow_up_date: '2026-09-15' })] }, 'kitty_collection');
    assert.equal(row.source.task_id, '101');
    assert.equal(row.due_date, '2026-09-15');
    assert.equal(row.context.pending_installments, 2);
    assert.equal(row.state, 'upcoming');
    assert.ok(!JSON.stringify(row).includes('estimated_due_amount'));
    for (const changed of [
        { current_call_task_id: null }, { current_call_task_id: 'bad' }, { call_editable: false },
        { current_call_cycle_month: '2026-08' }, { pending_installments: null }, { pending_installments: 0 },
        { pending_installments: 1.5 }, { is_actionable: false }, { group_status: 'CLOSED' },
        { current_call_status: 'paid_resolved' }, { current_call_status: 'wrong_number' }, { current_call_status: 'refused' },
    ]) assert.equal(suggestions({ accounts: [account(changed)] }, 'kitty_collection').length, 0, JSON.stringify(changed));
});

test('historical callbacks survive a new pending monthly task, remain view-only and sort before other reasons', () => {
    const result = derive(base({ accounts: [account()], existingTasks: [schemeTask()], customer: { key: KEY, birthday: '1990-09-11' } }));
    assert.equal(result.suggestions[0].reason, 'callback');
    assert.equal(result.suggestions[0].source.task_id, '99');
    assert.equal(result.suggestions[0].state, 'overdue');
    assert.equal(result.suggestions[0].context.editable, false);
    const current = suggestions({ accounts: [account({ current_follow_up_date: '2026-09-11' })] }, 'callback');
    assert.equal(current[0].context.editable, true);
    assert.equal(current[0].source.task_id, '101');
});

test('a resolved prior-month collection does not hide the new current-month pending installments', () => {
    const priorResolved = schemeTask({ status: 'paid_resolved', follow_up_date: null });
    const currentPending = account();
    const result = derive(base({ accounts: [currentPending], existingTasks: [priorResolved] }));
    assert.equal(result.suggestions.filter((row) => row.reason === 'kitty_collection').length, 1);
    assert.equal(result.suggestions.find((row) => row.reason === 'kitty_collection').source.task_id, '101');
    assert.equal(result.suggestions.filter((row) => row.reason === 'callback').length, 0);
    assert.equal(suggestions({ accounts: [currentPending], existingTasks: [
        { ...priorResolved, task_id: '101', cycle_month: '2026-09', occurred_at: '2026-09-10T10:00:00Z' },
    ] }, 'kitty_collection').length, 0, 'current-cycle resolved state still suppresses its collection');
});

test('new explicit resolved interaction supersedes older lifecycle callback without suppressing other lifecycles', () => {
    const earlier = schemeTask();
    const resolved = schemeTask({ task_id: '101', cycle_month: '2026-09', status: 'paid_resolved',
        follow_up_date: null, occurred_at: '2026-09-10T10:00:00Z' });
    const other = schemeTask({ task_id: '88', source_key: 'other-lifecycle' });
    const result = derive(base({ accounts: [account()], existingTasks: [earlier, resolved, other] }));
    assert.equal(result.suggestions.filter((row) => row.reason === 'callback').length, 1);
    assert.equal(result.suggestions.find((row) => row.reason === 'callback').source.task_id, '88');
    assert.equal(result.suggestions.filter((row) => row.reason === 'kitty_collection').length, 0);
    assert.ok(omitted(result, 'superseded_callback'));
    const laterNoAnswer = schemeTask({ task_id: '102', cycle_month: '2026-09', status: 'no_answer',
        follow_up_date: null, occurred_at: '2026-09-11T10:00:00Z' });
    assert.equal(suggestions({ existingTasks: [earlier, resolved, laterNoAnswer] }, 'callback').length, 0,
        'a later interaction without a new callback cannot resurrect the cancelled older callback');
    const newlyScheduled = { ...laterNoAnswer, follow_up_date: '2026-09-12' };
    assert.equal(suggestions({ existingTasks: [earlier, resolved, newlyScheduled] }, 'callback').length, 1);
    assert.deepEqual(derive(base({ existingTasks: [earlier, resolved, other] })),
        derive(base({ existingTasks: [other, resolved, earlier] })), 'input ordering cannot change callback policy');
});

test('callback source scope, closed account, invalid date and latest task resolution are enforced', () => {
    for (const changed of [
        { customer_key: '25/OTHER' }, { branch_id: 26 }, { task_id: 'invalid' },
        { status: 'wrong_number' }, { status: 'paid_resolved' }, { follow_up_date: '2026-02-29' },
        { follow_up_date: '2019-12-31' }, { cycle_month: '2019-12' }, { cycle_month: '2026-10' },
    ]) assert.equal(suggestions({ existingTasks: [schemeTask(changed)] }, 'callback').length, 0, JSON.stringify(changed));
    assert.equal(suggestions({ existingTasks: [schemeTask()], accounts: [account({ account_close_date: '2026-09-10' })] }, 'callback').length, 0);
    const latest = schemeTask({ status: 'paid_resolved', occurred_at: '2026-09-11T10:00:00Z' });
    assert.equal(suggestions({ existingTasks: [schemeTask(), latest] }, 'callback').length, 0);
});

test('historical resolution survives later same-task no-answer while a new explicit promise remains eligible', () => {
    const oldPromise = schemeTask();
    const resolution = schemeTask({ task_id: '101', cycle_month: '2026-09', status: 'paid_resolved',
        occurred_at: new Date('2026-09-10T10:00:00.250Z'), follow_up_date: null });
    const latest = schemeTask({ task_id: '101', cycle_month: '2026-09', status: 'no_answer',
        occurred_at: new Date('2026-09-11T10:00:00.750Z'), follow_up_date: null });
    const inputs = { accounts: [account()], existingTasks: [oldPromise, latest], historicalInteractions: [resolution] };
    const suppressed = derive(base(inputs));
    assert.equal(suppressed.suggestions.filter((row) => row.reason === 'callback').length, 0);
    assert.ok(omitted(suppressed, 'superseded_callback'));
    assert.equal(suppressed.suggestions.filter((row) => row.reason === 'kitty_collection').length, 1,
        'historical terminal events are not current collection state');
    const newPromise = { ...latest, status: 'payment_promised', follow_up_date: '2026-09-12' };
    const resumed = suggestions({ ...inputs, existingTasks: [oldPromise, newPromise] }, 'callback');
    assert.equal(resumed.length, 1);
    assert.equal(resumed[0].source.task_id, '101');
    assert.equal(resumed[0].due_date, '2026-09-12');
    assert.equal(suggestions({ historicalInteractions: [oldPromise] }, 'callback').length, 0,
        'a historical non-terminal interaction never creates a callback by itself');
    for (const foreign of [
        { ...resolution, customer_key: '25/OTHER' }, { ...resolution, branch_id: 26 },
        { ...resolution, source_key: 'other-lifecycle' }, { ...resolution, source_kind: 'occasion' },
    ]) assert.equal(suggestions({ existingTasks: [oldPromise], historicalInteractions: [foreign] }, 'callback').length, 1);
    assert.deepEqual(derive(base({ ...inputs, historicalInteractions: [resolution, oldPromise] })),
        derive(base({ ...inputs, historicalInteractions: [oldPromise, resolution] })));
});

test('contact stops, cooldowns and explicitly disabled reasons apply before actionable suggestions', () => {
    const input = { accounts: [account()], bills: [bill()], rolloutDate: '2026-09-01' };
    for (const preferences of [
        { contact_stopped: true }, { wrong_number: true }, { do_not_call: true },
        { suppress_until: '2026-09-11' }, { cooldown_until: '2026-09-12' },
        { cooldown_until: 'not-a-date' },
    ]) assert.deepEqual(derive(base({ ...input, preferences })).suggestions, []);
    assert.ok(derive(base({ ...input, preferences: { cooldown_until: '2026-09-10' } })).suggestions.length > 0);
    const result = derive(base({ ...input, preferences: { disabled_reasons: ['purchase_thank_you'] } }));
    assert.equal(result.suggestions.filter((row) => row.reason === 'purchase_thank_you').length, 0);
    assert.equal(result.suggestions.filter((row) => row.reason === 'kitty_collection').length, 1);
});

test('existing generic source key and terminal occasion/day state suppress exact duplicates only', () => {
    const input = { bills: [bill()], rolloutDate: '2026-09-01', customer: { key: KEY, birthday: '1990-09-11', anniversary: '2010-09-11' } };
    const purchase = suggestions(input, 'purchase_thank_you')[0];
    const tracked = { key: purchase.key, customer_key: KEY, branch_id: 25, status: 'completed' };
    const occasion = { source_kind: 'occasion', event_date: '2026-09-11', status: 'completed', customer_key: KEY, branch_id: 25 };
    assert.equal(derive(base({ ...input, existingTasks: [tracked, occasion] })).suggestions.length, 0);
    const foreign = derive(base({ ...input, existingTasks: [{ ...tracked, customer_key: '25/OTHER' }, { ...occasion, event_date: '2025-09-11' }] }));
    assert.equal(foreign.suggestions.length, 2);
    assert.equal(suggestions({ ...input, existingTasks: [{ ...occasion, status: 'open' }] }, 'occasion').length, 1);
});
