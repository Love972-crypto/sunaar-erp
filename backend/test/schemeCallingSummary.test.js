/* Scheme Calling summary (owner request 2-Oct-2026): pending accounts and the
   calculated pending amount per showroom and per RSO, beside month-wise
   collection. No database: pool.query is a recording stub, and an
   unrecognised statement fails the test, so a new read cannot slip in. The
   SQL is checked as text only here; it is executed on real rows by the
   disposable PostgreSQL test "the calling order, the Call status filter, the
   summary and the call sheet" of schemeCallingService.test.js, which runs
   when SCHEME_CALLING_TEST_URL is set. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { pool } from '../src/config/db.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import { currentCycleMonth, summary } from '../src/services/schemeCalling.service.js';
import {
    appendCall as appendCallController,
    callSheet as callSheetController,
    detail as detailController,
    summary as summaryController,
} from '../src/controllers/schemeCalling.controller.js';
import crmRouter from '../src/routes/crm.routes.js';

const responseRecorder = () => {
    const state = { status: 200, body: null };
    const res = {
        status(code) { state.status = code; return res; },
        json(body) { state.body = body; return body; },
    };
    return { state, res };
};

/* rosterFor() caches per scope for 30 s (branchRoster.service.js), so the
   cache is dropped before and after every stubbed run. */
const withQueries = async (answer, work) => {
    invalidateRoster();
    const original = { query: pool.query, connect: pool.connect };
    const calls = [];
    pool.query = async (sql, params = []) => {
        const text = String(sql);
        calls.push({ sql: text, params });
        const result = await answer(text, params);
        if (!result) throw new Error(`Unexpected query: ${text}`);
        return result;
    };
    pool.connect = async () => { throw new Error('a summary read must not open a transaction'); };
    try { return await work(calls); } finally { Object.assign(pool, original); invalidateRoster(); }
};

/* ─── Months and dates, relative to the real IST month ───────────────────── */

const shiftMonth = (month, by) => {
    const [year, number] = month.split('-').map(Number);
    const index = year * 12 + (number - 1) + by;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
};
const CUR = currentCycleMonth();
const PREV = shiftMonth(CUR, -1);

/* ─── Statement matchers ─────────────────────────────────────────────────── */

const isRoster = (sql) => /FROM core\.v_active_branches/.test(sql);
const isBuilt = (sql) => /AS built/.test(sql);
const isPending = (sql) => /GROUPING SETS \(\(t\.branch_id, t\.rso_emp_code\)/.test(sql);
const isCollectionTable = (sql) => /to_regclass\('collections\.daily_performance'\)/.test(sql);
const isCollection = (sql) => /FROM collections\.daily_performance d/.test(sql);
const isBranchSync = (sql) => /FROM kitty\.scheme_calling_branch_sync/.test(sql);
const isSyncLog = (sql) => /FROM kitty\.scheme_calling_sync_log/.test(sql);
const isBranchLookup = (sql) => /FROM core\.branches\b/.test(sql);

/* PostgreSQL refuses a statement with a bound value it never references
   (42P18), and one that references a value that is not bound. */
const assertParametersMatch = (calls) => {
    for (const { sql, params } of calls) {
        const referenced = [...new Set([...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])))].sort((a, b) => a - b);
        assert.deepEqual(referenced, params.map((_, index) => index + 1), `every bound value is referenced: ${sql}`);
    }
};

/* ─── Synthetic roster ───────────────────────────────────────────────────── */

const ROSTER = [
    { id: 7, code: 'CHK', name: 'Synthetic showroom one', city: 'Synthetic', active_since: '2022-03-31', sells: true },
    { id: 8, code: 'DLK', name: 'Synthetic showroom two', city: 'Synthetic', active_since: '2023-01-01', sells: true },
    /* Opened this month: last month is "not open" for it. */
    { id: 9, code: 'GBA', name: 'Opened this month', city: 'Synthetic', active_since: `${CUR}-01`, sells: true },
    { id: 10, code: 'MC3', name: 'Missing with last-known rows', city: 'Synthetic', active_since: '2024-01-01', sells: true },
    { id: 11, code: 'NEW', name: 'Registered, not trading', city: 'Synthetic', active_since: null, sells: true },
    { id: 12, code: 'FUT', name: 'Opens later', city: 'Synthetic', active_since: '2099-01-01', sells: true },
    /* Two non-selling branches: one with no figures, one with collection rows. */
    { id: 13, code: 'WHS', name: 'Synthetic warehouse', city: 'Synthetic', active_since: '2020-01-01', sells: false },
    { id: 14, code: 'WH2', name: 'Second synthetic warehouse', city: 'Synthetic', active_since: '2020-01-01', sells: false },
];
const BRANCH_SYNC = [
    { branch_id: 7, coverage_state: 'covered' }, { branch_id: 8, coverage_state: 'covered' },
    { branch_id: 9, coverage_state: 'missing' }, { branch_id: 10, coverage_state: 'missing' },
    { branch_id: 13, coverage_state: 'missing' },
];
const OFF_ROSTER = [
    { id: 20, code: 'OTH', name: 'Showroom outside the roster', is_active: true, sells: true },
    { id: 21, code: 'OLD', name: 'Closed showroom', is_active: false, sells: true },
];
const SYNC_ROW = {
    status: 'running', started_at: '2026-10-02T05:20:00.000Z', finished_at: null, raw_rows: null, normalized_rows: null,
    actionable_rows: null, missing_branch_ids: null, error: null, last_good_at: '2026-10-02T05:11:10.000Z',
};

/* Canned rows in the shape of the two GROUPING SETS statements. Figures:
   [accounts, customers, installments, amount, amount_accounts, called]. */
const figures = ([accounts, customers, installments, amount, amountAccounts, called]) => ({
    pending_accounts: accounts, pending_customers: customers, pending_installments: installments,
    pending_amount: amount, pending_amount_accounts: amountAccounts, called_accounts: called,
});
const pendingPair = (branchId, rsoEmpCode, values, rsoName = null) => ({
    branch_id: branchId, rso_emp_code: rsoEmpCode, all_showrooms: 0, all_rsos: 0, rso_name: rsoName, ...figures(values),
});
const pendingShowroom = (branchId, values) => ({
    branch_id: branchId, rso_emp_code: null, all_showrooms: 0, all_rsos: 1, rso_name: null, ...figures(values),
});
const pendingTotal = (values) => ({
    branch_id: null, rso_emp_code: null, all_showrooms: 1, all_rsos: 1, rso_name: null, ...figures(values),
});
const collectionPair = (month, branchId, rsoKey, value, rsoName = null) => ({
    month, branch_id: branchId, rso_key: rsoKey, all_showrooms: 0, all_rsos: 0, rso_name: rsoName,
    source_rows: 1, collection_value: value, synced_at: '2026-10-02T04:00:00.000Z',
});
const collectionShowroom = (month, branchId, value) => ({
    month, branch_id: branchId, rso_key: null, all_showrooms: 0, all_rsos: 1, rso_name: null,
    source_rows: 2, collection_value: value, synced_at: '2026-10-02T04:00:00.000Z',
});
const collectionTotal = (month, value, syncedAt = '2026-10-02T04:00:00.000Z') => ({
    month, branch_id: null, rso_key: null, all_showrooms: 1, all_rsos: 1, rso_name: null,
    source_rows: 9, collection_value: value, synced_at: syncedAt,
});

const PENDING_ROWS = [
    pendingPair(7, 42, [6, 5, 7, '16500.00', 6, 4], 'Aarzoo'),
    /* The real "no RSO" pair: same key columns as the showroom row below. */
    pendingPair(7, null, [2, 2, 3, '4000.00', 2, 0]),
    pendingShowroom(7, [8, 6, 10, '20500.00', 8, 4]),
    /* No account of this pair has an installment amount. */
    pendingPair(10, 50, [3, 3, 3, null, 0, 1]),
    pendingShowroom(10, [3, 3, 3, null, 0, 1]),
    pendingPair(20, 42, [1, 1, 4, '2000.00', 1, 0], 'Aarzoo'),
    pendingShowroom(20, [1, 1, 4, '2000.00', 1, 0]),
    pendingTotal([12, 10, 17, '22500.00', 9, 5]),
];
const COLLECTION_ROWS = [
    collectionPair(CUR, 7, 'E:42', 300, 'AARZOO'),
    collectionPair(CUR, 7, 'E:99', 50, 'NEWRSO'),
    collectionShowroom(CUR, 7, 350),
    /* A NULL value: the strict sum is unknown for the pair, the showroom and the month. */
    collectionPair(CUR, 8, 'E:60', null, 'FARAH'),
    collectionShowroom(CUR, 8, null),
    collectionPair(CUR, 9, 'E:55', 0, 'ESHA'),
    collectionShowroom(CUR, 9, 0),
    collectionTotal(CUR, null, '2026-10-02T05:00:00.000Z'),
    collectionPair(PREV, 7, 'E:42', 1500, 'AARZOO'),
    collectionPair(PREV, 7, null, 700, 'ADMIN'),
    collectionShowroom(PREV, 7, 2200),
    collectionPair(PREV, 8, 'E:60', 0, 'FARAH'),
    collectionShowroom(PREV, 8, 0),
    collectionPair(PREV, 14, 'E:80', 40, 'GITA'),
    collectionShowroom(PREV, 14, 40),
    collectionPair(PREV, 21, 'E:70', 900, 'HEMA'),
    collectionShowroom(PREV, 21, 900),
    /* Rows whose showroom was never resolved. */
    collectionPair(PREV, null, 'E:42', 111, 'AARZOO'),
    collectionPair(PREV, null, null, 5, 'ADMIN'),
    collectionShowroom(PREV, null, 116),
    collectionTotal(PREV, 3256),
];

const database = ({
    roster = ROSTER, built = true, pending = PENDING_ROWS, collection = COLLECTION_ROWS, collectionTable = true,
    collectionFails = false, branchSync = BRANCH_SYNC, syncLog = [SYNC_ROW], branches = OFF_ROSTER,
} = {}) => (sql, params) => {
    if (isRoster(sql)) return { rows: Array.isArray(params[0]) ? roster.filter((row) => params[0].includes(row.id)) : roster };
    if (isBuilt(sql)) return { rows: [{ built }] };
    if (isPending(sql)) return { rows: pending };
    if (isCollectionTable(sql)) return { rows: [{ present: collectionTable }] };
    if (isCollection(sql)) {
        if (collectionFails) throw new Error('synthetic collection failure');
        return { rows: collection };
    }
    if (isBranchSync(sql)) return { rows: branchSync.filter((row) => params[0].includes(row.branch_id)) };
    if (isSyncLog(sql)) return { rows: syncLog };
    if (isBranchLookup(sql)) return { rows: branches.filter((row) => params[0].includes(row.id)) };
    return undefined;
};

const admin = { role: 'super_admin', account_type: 'employee', sub: 1 };
const showroomOf = (result, code) => result.showrooms.find((row) => row.showroom_code === code);
const rsoOf = (result, branchId, empCode) => result.rsos.find((row) => row.branch_id === branchId && row.rso_emp_code === empCode && !row.unassigned);
const cell = (state, value = null) => ({ state, value });
/* What the showroom rows show, added up the way a reader adds them against
   the footer: a row without a figure adds nothing, and a month holding an
   unknown amount is unknown. */
const shownTotals = (result) => ({
    pending: Object.fromEntries(['accounts', 'customers', 'installments', 'amount', 'amount_accounts', 'called']
        .map((key) => [key, result.showrooms.reduce((sum, row) => sum + (row.pending?.[key] ?? 0), 0)])),
    collection: Object.fromEntries(result.months.map(({ month }) => {
        const shown = result.showrooms.map((row) => row.collection[month]).filter((entry) => entry.state === 'ok');
        return [month, shown.some((entry) => entry.value === null) ? null : shown.reduce((sum, entry) => sum + entry.value, 0)];
    })),
});
const totalsOf = (result) => ({
    pending: result.totals.pending,
    collection: Object.fromEntries(result.months.map(({ month }) => [month, result.totals.collection[month].value])),
});

/* ─── Scope and statements ───────────────────────────────────────────────── */

test('summary scope: admin all, a manager their showrooms, an RSO their own code on both sides; a scope that matches nothing reads nothing', async () => {
    const cycleStart = `${CUR}-01`;
    const fromDate = `${shiftMonth(CUR, -5)}-01`;
    const beforeDate = `${shiftMonth(CUR, 1)}-01`;
    const run = async (user, input = {}) => withQueries(database(), async (calls) => {
        const result = await summary({ user, ...input });
        assertParametersMatch(calls);
        return { result, pending: calls.find(({ sql }) => isPending(sql)), collection: calls.find(({ sql }) => isCollection(sql)), calls };
    });

    const all = await run(admin);
    assert.deepEqual(all.pending.params, [cycleStart], 'today is not bound: no column of the statement uses it');
    assert.doesNotMatch(all.pending.sql, /t\.branch_id=ANY|t\.rso_emp_code=\$|AND 1=0/);
    assert.deepEqual(all.collection.params, [fromDate, beforeDate], 'six months by default, from the first day of the oldest to the first day after this month');
    assert.doesNotMatch(all.collection.sql, /_branch_id=ANY|d\.rso_key=\$|AND 1=0/);
    assert.deepEqual(all.result.scope, { kind: 'all', rso_emp_code: null, resolved: true });
    assert.deepEqual(all.calls.find(({ sql }) => isBuilt(sql)).params, [cycleStart]);
    assert.match(all.calls.find(({ sql }) => isBuilt(sql)).sql,
        /SELECT EXISTS \(SELECT 1 FROM crm\.scheme_call_tasks WHERE cycle_month=\$1::date\) AS built/);

    /* The pending statement: this register's open accounts with a pending
       installment, the latest event of THIS register's tasks only, and the
       three grains told apart by GROUPING() flags. */
    assert.match(all.pending.sql, /WHERE t\.cycle_month=\$1::date AND t\.source_active=TRUE\s+AND t\.pending_installments > 0/);
    assert.match(all.pending.sql, /GROUPING\(t\.branch_id\)::int AS all_showrooms/);
    assert.match(all.pending.sql, /GROUPING\(t\.rso_emp_code\)::int AS all_rsos/);
    assert.match(all.pending.sql, /GROUP BY GROUPING SETS \(\(t\.branch_id, t\.rso_emp_code\), \(t\.branch_id\), \(\)\)/);
    assert.match(all.pending.sql, /COUNT\(DISTINCT \(t\.branch_id, t\.customer_id\)\)::int AS pending_customers/);
    assert.match(all.pending.sql, /SUM\(t\.pending_installments \* t\.installment_amount\)\s+FILTER \(WHERE t\.installment_amount IS NOT NULL\) AS pending_amount/);
    assert.match(all.pending.sql, /COUNT\(\*\) FILTER \(WHERE t\.installment_amount IS NOT NULL\)::int AS pending_amount_accounts/);
    assert.match(all.pending.sql, /COUNT\(\*\) FILTER \(WHERE ev\.call_result IS NOT NULL\)::int AS called_accounts/, 'a "No call" entry is not a call');
    assert.match(all.pending.sql, /MAX\(t\.rso_name\) AS rso_name/);
    assert.match(all.pending.sql, /SELECT DISTINCT ON \(e\.task_id\) e\.task_id, CASE WHEN e\.status_split_source IS NULL/);
    assert.match(all.pending.sql, /JOIN crm\.scheme_call_tasks ct ON ct\.id=e\.task_id AND ct\.cycle_month=\$1::date/);
    assert.doesNotMatch(all.pending.sql, /latest_event|LATERAL/, 'not the unbounded latest-event CTE of the list');

    /* The collection statement: daily rows bucketed by month, a plain date
       range, a strict sum, and the same two flags. */
    assert.match(all.collection.sql, /to_char\(d\.collection_date,'YYYY-MM'\) AS month/);
    assert.match(all.collection.sql, /WHERE d\.collection_date >= \$1::date\s+AND d\.collection_date < \$2::date/);
    assert.match(all.collection.sql, /GROUPING\(m\.branch_id\)::int AS all_showrooms/);
    assert.match(all.collection.sql, /GROUPING\(m\.rso_key\)::int AS all_rsos/);
    assert.match(all.collection.sql, /CASE WHEN COUNT\(\*\) FILTER \(WHERE m\.collection_value IS NULL\) > 0 THEN NULL\s+ELSE SUM\(m\.collection_value\) END\)::float AS collection_value/);
    assert.match(all.collection.sql, /COUNT\(\*\)::int AS source_rows/);
    assert.match(all.collection.sql, /MAX\(m\.rso_name\) AS rso_name/);
    assert.match(all.collection.sql, /MAX\(m\.synced_at\) AS synced_at/);
    assert.match(all.collection.sql, /GROUP BY GROUPING SETS \(\(m\.month, m\.branch_id, m\.rso_key\), \(m\.month, m\.branch_id\), \(m\.month\)\)/);
    assert.doesNotMatch(all.collection.sql, /emp_code/, 'the two sides are joined on the text key, never emp_code::int');
    for (const { sql } of all.calls) assert.doesNotMatch(sql, /\bNOW\(\)|CURRENT_DATE/, 'no month boundary is taken from the database clock');

    const manager = await run({ role: 'branch_manager', account_type: 'employee', sub: 20, branch_ids: [7, 8] }, { months: '3' });
    assert.match(manager.pending.sql, /AND t\.branch_id=ANY\(\$2::int\[\]\)/);
    assert.deepEqual(manager.pending.params, [cycleStart, [7, 8]]);
    assert.match(manager.collection.sql, /AND d\._branch_id=ANY\(\$3::int\[\]\)/);
    assert.deepEqual(manager.collection.params, [`${shiftMonth(CUR, -2)}-01`, beforeDate, [7, 8]]);
    assert.deepEqual(manager.result.scope, { kind: 'showrooms', rso_emp_code: null, resolved: true });
    assert.deepEqual(manager.result.showrooms.map((row) => row.showroom_code).slice(0, 2), ['CHK', 'DLK']);

    for (const role of ['manager', 'floor_manager']) {
        const other = await run({ role, branch_ids: [7] });
        assert.deepEqual(other.pending.params, [cycleStart, [7]], role);
        assert.deepEqual(other.collection.params.at(-1), [7], role);
    }

    const rso = await run({ role: 'user', account_type: 'employee', sub: 5, emp_code: 'E42', branch_ids: [7] });
    assert.match(rso.pending.sql, /AND t\.rso_emp_code=\$2/);
    assert.deepEqual(rso.pending.params, [cycleStart, 42]);
    assert.match(rso.collection.sql, /AND d\.rso_key=\$3/);
    assert.deepEqual(rso.collection.params, [fromDate, beforeDate, 'E:42'], "the RSO's stable key, from the same employee number");
    assert.doesNotMatch(rso.pending.sql, /t\.branch_id=ANY/, 'an RSO is scoped by their own code at every showroom');
    assert.doesNotMatch(rso.collection.sql, /_branch_id=ANY/);
    assert.deepEqual(rso.result.scope, { kind: 'own', rso_emp_code: 42, resolved: true });

    for (const [user, kind] of [
        [{ role: 'user', emp_code: 'ABC', branch_ids: [7], sub: 5 }, 'own'],
        [{ role: 'branch_manager', branch_ids: [] }, 'showrooms'],
        [{ role: 'vendor' }, 'own'],
    ]) {
        const none = await run(user);
        assert.match(none.pending.sql, /AND 1=0/, user.role);
        assert.deepEqual(none.pending.params, [cycleStart], user.role);
        assert.match(none.collection.sql, /AND 1=0/, user.role);
        assert.deepEqual(none.collection.params, [fromDate, beforeDate], user.role);
        assert.deepEqual(none.result.scope, { kind, rso_emp_code: null, resolved: false }, user.role);
    }
});

test('summary: months is validated before any query; a short number of months narrows the collection range', async () => {
    await withQueries(() => { throw new Error('Invalid input reached the database.'); }, async (calls) => {
        for (const months of ['0', '13', '6.0', ' 6', '6 ', 'abc', '-1', '123', 0, 13, 1.5, ['1', '2'], {}]) {
            await assert.rejects(summary({ user: admin, months }),
                (error) => error.status === 400 && error.field === 'months', `months ${JSON.stringify(months)}`);
        }
        assert.equal(calls.length, 0, 'refused before any query');
    });
    for (const [months, back] of [[undefined, 5], [null, 5], ['', 5], ['1', 0], ['06', 5], ['12', 11], [12, 11]]) {
        await withQueries(database(), async (calls) => {
            await summary({ user: admin, months });
            assert.equal(calls.find(({ sql }) => isCollection(sql)).params[0], `${shiftMonth(CUR, -back)}-01`, `months ${JSON.stringify(months)}`);
        });
    }
});

/* ─── Composition ────────────────────────────────────────────────────────── */

test('summary rows: covered zero, missing null, stale figures, warehouses, off-roster rows, rows without a showroom and the union of RSO pairs', async () => {
    await withQueries(database(), async (calls) => {
        const result = await summary({ user: admin });
        assertParametersMatch(calls);

        assert.equal(result.cycleMonth, CUR);
        assert.match(result.businessDate, new RegExp(`^${CUR}-\\d{2}$`));
        assert.equal(typeof result.timezone, 'string');
        assert.deepEqual(result.months, [{ month: CUR, so_far: true }, { month: PREV, so_far: false }],
            'newest first; the four older months have no collection row and are dropped');
        assert.deepEqual(result.register, { built: true });
        assert.deepEqual(result.sync, SYNC_ROW);
        assert.deepEqual(result.collection, { status: 'ok', synced_at: '2026-10-02T05:00:00.000Z' });
        assert.deepEqual(result.basis, { pending_amount: 'pending_installments_times_installment_amount', collection: 'collection_value_month_total' });

        /* Showroom rows start from the roster; a warehouse is a row only when it has figures. */
        assert.deepEqual(result.showrooms.map((row) => row.showroom_code), ['CHK', 'DLK', 'GBA', 'MC3', 'NEW', 'FUT', 'WH2', 'OTH', 'OLD', null]);
        assert.deepEqual(showroomOf(result, 'CHK'), {
            branch_id: 7, showroom_code: 'CHK', name: 'Synthetic showroom one', active_since: '2022-03-31', sells: true,
            on_roster: true, closed: false, state: 'covered', stale: false,
            pending: { accounts: 8, customers: 6, installments: 10, amount: 20500, amount_accounts: 8, called: 4 },
            collection: { [CUR]: cell('ok', 350), [PREV]: cell('ok', 2200) },
        });
        const covered = showroomOf(result, 'DLK');
        assert.deepEqual([covered.state, covered.stale], ['covered', false]);
        assert.deepEqual(covered.pending, { accounts: 0, customers: 0, installments: 0, amount: 0, amount_accounts: 0, called: 0 },
            'covered with no pending task is a real zero');
        assert.deepEqual(covered.collection, { [CUR]: cell('ok', null), [PREV]: cell('ok', 0) },
            'rows exist in both months: an unknown amount is null, a real zero stays 0');
        const missing = showroomOf(result, 'GBA');
        assert.deepEqual([missing.state, missing.stale, missing.pending], ['missing', false, null], 'missing with no task row has no figure, never zeros');
        assert.deepEqual(missing.collection, { [CUR]: cell('ok', 0), [PREV]: cell('not_open') }, 'not open in a month before it started trading');
        const stale = showroomOf(result, 'MC3');
        assert.deepEqual([stale.state, stale.stale], ['missing', true]);
        assert.deepEqual(stale.pending, { accounts: 3, customers: 3, installments: 3, amount: null, amount_accounts: 0, called: 1 },
            'the amount is null only because no account has an installment amount');
        assert.deepEqual(stale.collection, { [CUR]: cell('no_rows'), [PREV]: cell('no_rows') });
        assert.deepEqual([showroomOf(result, 'NEW').state, showroomOf(result, 'NEW').pending], ['not_trading', null]);
        assert.deepEqual(showroomOf(result, 'NEW').collection, { [CUR]: cell('not_open'), [PREV]: cell('not_open') });
        assert.deepEqual([showroomOf(result, 'FUT').state, showroomOf(result, 'FUT').pending], ['not_yet_open', null]);
        assert.deepEqual(showroomOf(result, 'FUT').collection, { [CUR]: cell('not_open'), [PREV]: cell('not_open') });

        assert.equal(showroomOf(result, 'WHS'), undefined, 'a warehouse with no figures is not a row');
        const warehouse = showroomOf(result, 'WH2');
        assert.deepEqual([warehouse.sells, warehouse.on_roster, warehouse.pending], [false, true, null]);
        assert.deepEqual([warehouse.state, warehouse.stale], [null, false], 'a warehouse without scheme data is not a missing showroom: it has no state');
        assert.deepEqual(warehouse.collection, { [CUR]: cell('no_rows'), [PREV]: cell('ok', 40) });

        assert.deepEqual(showroomOf(result, 'OTH'), {
            branch_id: 20, showroom_code: 'OTH', name: 'Showroom outside the roster', active_since: null, sells: true,
            on_roster: false, closed: false, state: null, stale: false,
            pending: { accounts: 1, customers: 1, installments: 4, amount: 2000, amount_accounts: 1, called: 0 },
            collection: { [CUR]: cell('no_rows'), [PREV]: cell('no_rows') },
        });
        const closed = showroomOf(result, 'OLD');
        assert.deepEqual([closed.on_roster, closed.closed, closed.state, closed.stale, closed.pending], [false, true, null, false, null]);
        assert.deepEqual(closed.collection, { [CUR]: cell('no_rows'), [PREV]: cell('ok', 900) }, 'an off-roster month is never "not open"');
        assert.deepEqual(result.showrooms.at(-1), {
            branch_id: null, showroom_code: null, name: 'Rows without a showroom', active_since: null, sells: null,
            on_roster: false, closed: false, state: null, stale: false, pending: null,
            collection: { [CUR]: cell('no_rows'), [PREV]: cell('ok', 116) },
        });

        /* Only real branch ids outside the roster are looked up. */
        const lookups = calls.filter(({ sql }) => isBranchLookup(sql));
        assert.equal(lookups.length, 1);
        assert.deepEqual(lookups[0].params, [[20, 21]], 'never the rows without a showroom, never a roster id');
        assert.match(lookups[0].sql, /SELECT id, code, name, is_active, sells FROM core\.branches WHERE id=ANY\(\$1::int\[\]\)/);
        assert.doesNotMatch(lookups[0].sql, /is_active\s*(=|IS)/i, 'a HISTORICAL lookup does not filter on the active flag');
        const branchSync = calls.find(({ sql }) => isBranchSync(sql));
        assert.deepEqual(branchSync.params, [[7, 8, 9, 10, 11, 12, 13, 14]]);

        /* RSO rows: the union of the pairs of both sides. */
        assert.deepEqual(result.rsos.map((row) => [row.branch_id, row.unassigned ? 'unassigned' : row.rso_emp_code]), [
            [7, 42], [7, 99], [7, 'unassigned'], [8, 60], [9, 55], [10, 50], [14, 80], [20, 42], [21, 70], [null, 42], [null, 'unassigned'],
        ]);
        assert.deepEqual(rsoOf(result, 7, 42), {
            branch_id: 7, showroom_code: 'CHK', showroom_name: 'Synthetic showroom one', rso_emp_code: 42, rso_name: 'Aarzoo',
            unassigned: false, on_roster: true,
            pending: { accounts: 6, customers: 5, installments: 7, amount: 16500, amount_accounts: 6, called: 4 },
            collection: { [CUR]: cell('ok', 300), [PREV]: cell('ok', 1500) },
        }, "the tasks' name wins over the collection's");
        const collectionOnly = rsoOf(result, 7, 99);
        assert.equal(collectionOnly.rso_name, 'NEWRSO', "a pair with no task takes the collection's name");
        assert.deepEqual(collectionOnly.pending, { accounts: 0, customers: 0, installments: 0, amount: 0, amount_accounts: 0, called: 0 },
            'its showroom is covered, so no pending account is a real zero');
        assert.deepEqual(collectionOnly.collection, { [CUR]: cell('ok', 50), [PREV]: cell('no_rows') });
        const unassigned = result.rsos.filter((row) => row.branch_id === 7 && row.unassigned);
        assert.equal(unassigned.length, 1, 'tasks with no RSO code and collection rows with no key share one row');
        assert.deepEqual(unassigned[0], {
            branch_id: 7, showroom_code: 'CHK', showroom_name: 'Synthetic showroom one', rso_emp_code: null, rso_name: 'Unassigned',
            unassigned: true, on_roster: true,
            pending: { accounts: 2, customers: 2, installments: 3, amount: 4000, amount_accounts: 2, called: 0 },
            collection: { [CUR]: cell('no_rows'), [PREV]: cell('ok', 700) },
        });
        assert.deepEqual(rsoOf(result, 8, 60).collection, { [CUR]: cell('ok', null), [PREV]: cell('ok', 0) });
        assert.deepEqual([rsoOf(result, 9, 55).pending, rsoOf(result, 9, 55).collection[PREV]], [null, cell('not_open')],
            'no pending cell where its showroom has none; not open as its showroom');
        assert.deepEqual([rsoOf(result, 10, 50).rso_name, rsoOf(result, 10, 50).pending.accounts], ['Emp 50', 3], 'no name on either side');
        assert.deepEqual([rsoOf(result, 14, 80).pending, rsoOf(result, 14, 80).on_roster], [null, true]);
        assert.deepEqual([rsoOf(result, 20, 42).on_roster, rsoOf(result, 20, 42).showroom_code, rsoOf(result, 20, 42).pending.amount], [false, 'OTH', 2000]);
        assert.deepEqual([rsoOf(result, 21, 70).pending, rsoOf(result, 21, 70).collection[PREV]], [null, cell('ok', 900)]);
        const noShowroom = result.rsos.filter((row) => row.branch_id === null);
        assert.deepEqual(noShowroom.map((row) => [row.showroom_code, row.showroom_name, row.on_roster, row.pending, row.collection[PREV].value]), [
            [null, 'Rows without a showroom', false, null, 111],
            [null, 'Rows without a showroom', false, null, 5],
        ]);

        /* Totals are the grouping rows of the statements, never a sum of the rows shown. */
        assert.deepEqual(result.totals.pending, { accounts: 12, customers: 10, installments: 17, amount: 22500, amount_accounts: 9, called: 5 },
            'customers is not additive across rows: the grand-total row says 10');
        assert.deepEqual(result.totals.collection, {
            [CUR]: { value: null, observed_showrooms: 3, eligible_showrooms: 4 },
            [PREV]: { value: 3256, observed_showrooms: 3, eligible_showrooms: 4 },
        }, 'this month: CHK, DLK, GBA of the four open selling showrooms; last month: CHK, DLK and the closed showroom, MC3 has no rows');
        assert.deepEqual(shownTotals(result), totalsOf(result), 'the showroom rows add up to the totals');

        /* A warehouse is never a missing showroom (two non-selling branches on the roster). */
        assert.deepEqual(result.coverage, {
            eligibleShowrooms: 4, coveredShowrooms: 2, complete: false,
            missingShowrooms: [
                { id: 9, code: 'GBA', name: 'Opened this month' },
                { id: 10, code: 'MC3', name: 'Missing with last-known rows' },
            ],
        });
    });
});

test('summary: a warehouse is never a missing showroom; with scheme data it is covered, and its last-known accounts are still flagged', async () => {
    /* The scheme sync records every roster branch without rows as 'missing',
       a warehouse included (WHS). Here WHS also holds two last-known accounts
       and WH2 is covered with nothing pending. */
    const pending = [
        ...PENDING_ROWS.slice(0, -1),
        pendingPair(13, 46, [2, 2, 2, '8000.00', 2, 0]), pendingShowroom(13, [2, 2, 2, '8000.00', 2, 0]),
        pendingTotal([14, 12, 19, '30500.00', 11, 5]),
    ];
    const branchSync = [...BRANCH_SYNC, { branch_id: 14, coverage_state: 'covered' }];
    await withQueries(database({ pending, branchSync }), async () => {
        const result = await summary({ user: admin });
        const lastKnown = showroomOf(result, 'WHS');
        assert.deepEqual([lastKnown.sells, lastKnown.state, lastKnown.stale], [false, null, true]);
        assert.deepEqual(lastKnown.pending, { accounts: 2, customers: 2, installments: 2, amount: 8000, amount_accounts: 2, called: 0 });
        const covered = showroomOf(result, 'WH2');
        assert.deepEqual([covered.sells, covered.state, covered.stale], [false, 'covered', false]);
        assert.deepEqual(covered.pending, { accounts: 0, customers: 0, installments: 0, amount: 0, amount_accounts: 0, called: 0 });
        /* A selling showroom in the same position keeps its state. */
        assert.deepEqual([showroomOf(result, 'GBA').state, showroomOf(result, 'MC3').state], ['missing', 'missing']);
        assert.ok(result.showrooms.every((row) => row.sells !== false || row.state !== 'missing'));
        assert.deepEqual(result.coverage.missingShowrooms.map((row) => row.code), ['GBA', 'MC3']);
        assert.deepEqual(shownTotals(result).pending, result.totals.pending, 'the rows still add up to the total');
    });
});

test('summary: figures of a showroom that is not trading or not open yet are shown, so the rows add up to the totals', async () => {
    /* Accounts and a collection that exist before the showroom's opening date
       (or with no opening date entered): the grouping rows count them, and
       the Calling list shows the accounts. */
    const pending = [
        ...PENDING_ROWS.slice(0, -1),
        pendingPair(11, 61, [2, 2, 2, '1000.00', 2, 1], 'Isha'), pendingShowroom(11, [2, 2, 2, '1000.00', 2, 1]),
        pendingPair(12, 48, [1, 1, 1, '700.00', 1, 0]), pendingShowroom(12, [1, 1, 1, '700.00', 1, 0]),
        pendingTotal([15, 13, 20, '24200.00', 12, 6]),
    ];
    const collection = [
        ...COLLECTION_ROWS.slice(0, -1),
        collectionPair(PREV, 11, 'E:61', 30, 'ISHA'), collectionShowroom(PREV, 11, 30),
        collectionPair(PREV, 12, 'E:48', 70, 'HEMA'), collectionShowroom(PREV, 12, 70),
        collectionTotal(PREV, 3356),
    ];
    await withQueries(database({ pending, collection }), async () => {
        const result = await summary({ user: admin });

        const notTrading = showroomOf(result, 'NEW');
        assert.deepEqual([notTrading.state, notTrading.stale], ['not_trading', false], 'the state still says what the showroom is');
        assert.deepEqual(notTrading.pending, { accounts: 2, customers: 2, installments: 2, amount: 1000, amount_accounts: 2, called: 1 });
        assert.deepEqual(notTrading.collection, { [CUR]: cell('not_open'), [PREV]: cell('ok', 30) },
            'a month with rows is shown; a month without rows is still "not open"');
        const notYetOpen = showroomOf(result, 'FUT');
        assert.deepEqual([notYetOpen.state, notYetOpen.stale], ['not_yet_open', false]);
        assert.deepEqual(notYetOpen.pending, { accounts: 1, customers: 1, installments: 1, amount: 700, amount_accounts: 1, called: 0 });
        assert.deepEqual(notYetOpen.collection, { [CUR]: cell('not_open'), [PREV]: cell('ok', 70) });

        /* Their RSO pairs follow the showroom row. */
        assert.deepEqual(rsoOf(result, 11, 61), {
            branch_id: 11, showroom_code: 'NEW', showroom_name: 'Registered, not trading', rso_emp_code: 61, rso_name: 'Isha',
            unassigned: false, on_roster: true,
            pending: { accounts: 2, customers: 2, installments: 2, amount: 1000, amount_accounts: 2, called: 1 },
            collection: { [CUR]: cell('not_open'), [PREV]: cell('ok', 30) },
        });
        assert.deepEqual([rsoOf(result, 12, 48).rso_name, rsoOf(result, 12, 48).pending, rsoOf(result, 12, 48).collection], [
            'HEMA', { accounts: 1, customers: 1, installments: 1, amount: 700, amount_accounts: 1, called: 0 },
            { [CUR]: cell('not_open'), [PREV]: cell('ok', 70) },
        ]);

        assert.deepEqual(result.totals.pending, { accounts: 15, customers: 13, installments: 20, amount: 24200, amount_accounts: 12, called: 6 });
        assert.deepEqual(result.totals.collection, {
            [CUR]: { value: null, observed_showrooms: 3, eligible_showrooms: 4 },
            [PREV]: { value: 3356, observed_showrooms: 5, eligible_showrooms: 6 },
        }, 'a showroom with rows in a month is counted for that month, open or not; without rows it is not expected');
        assert.deepEqual(shownTotals(result), totalsOf(result), 'no figure of the totals is missing from the rows');

        /* Showing the figures does not make either one a missing showroom. */
        assert.deepEqual(result.coverage.missingShowrooms.map((row) => row.code), ['GBA', 'MC3']);
    });
});

test('summary months: trailing months with no collection row are dropped, an empty month in between is kept', async () => {
    const back3 = shiftMonth(CUR, -3);
    const collection = [
        collectionPair(back3, 7, 'E:42', 10, 'AARZOO'), collectionShowroom(back3, 7, 10), collectionTotal(back3, 10),
    ];
    await withQueries(database({ pending: [pendingTotal([0, 0, null, null, 0, 0])], collection, branches: [] }), async () => {
        const result = await summary({ user: admin });
        assert.deepEqual(result.months.map((row) => row.month), [CUR, PREV, shiftMonth(CUR, -2), back3],
            'the current month is always kept; months older than the oldest row are dropped');
        assert.deepEqual(result.months.map((row) => row.so_far), [true, false, false, false]);
        assert.deepEqual(showroomOf(result, 'CHK').collection, {
            [CUR]: cell('no_rows'), [PREV]: cell('no_rows'), [shiftMonth(CUR, -2)]: cell('no_rows'), [back3]: cell('ok', 10),
        });
        assert.deepEqual(result.totals.collection[PREV], { value: null, observed_showrooms: 0, eligible_showrooms: 3 }, 'no row in a month is no figure, not zero');
        /* No pending account anywhere: covered showrooms and the total read real zeros. */
        const zeros = { accounts: 0, customers: 0, installments: 0, amount: 0, amount_accounts: 0, called: 0 };
        assert.deepEqual(showroomOf(result, 'CHK').pending, zeros);
        assert.deepEqual(result.totals.pending, zeros, 'the empty grand-total row has NULL sums; with no account they are 0');
        assert.equal(showroomOf(result, 'MC3').pending, null);
    });
    await withQueries(database({ collection: [], branches: OFF_ROSTER }), async () => {
        const result = await summary({ user: admin, months: '12' });
        assert.deepEqual(result.months, [{ month: CUR, so_far: true }], 'no collection row at all: the current month alone');
        assert.deepEqual(result.totals.collection, { [CUR]: { value: null, observed_showrooms: 0, eligible_showrooms: 4 } });
        assert.equal(result.collection.synced_at, null);
    });
});

test('summary: a register that is not built yet has no pending figure anywhere, never zeros', async () => {
    await withQueries(database({ built: false, pending: [pendingTotal([0, 0, null, null, 0, 0])] }), async () => {
        const result = await summary({ user: admin });
        assert.deepEqual(result.register, { built: false });
        assert.deepEqual(result.showrooms.filter((row) => row.on_roster).map((row) => [row.showroom_code, row.state]), [
            ['CHK', 'register_not_built'], ['DLK', 'register_not_built'], ['GBA', 'register_not_built'], ['MC3', 'register_not_built'],
            ['NEW', 'not_trading'], ['FUT', 'not_yet_open'], ['WH2', 'register_not_built'],
        ]);
        assert.ok(result.showrooms.every((row) => row.pending === null && row.stale === false));
        assert.ok(result.rsos.every((row) => row.pending === null));
        assert.equal(result.totals.pending, null);
        assert.equal(result.totals.collection[PREV].value, 3256, 'collection does not depend on the register');
    });
});

test('summary: a database without the collection table, or a failed collection read, leaves the pending figures intact', async () => {
    const pendingOf = (result) => [showroomOf(result, 'CHK').pending, showroomOf(result, 'DLK').pending, result.totals.pending];
    const expectedPending = [
        { accounts: 8, customers: 6, installments: 10, amount: 20500, amount_accounts: 8, called: 4 },
        { accounts: 0, customers: 0, installments: 0, amount: 0, amount_accounts: 0, called: 0 },
        { accounts: 12, customers: 10, installments: 17, amount: 22500, amount_accounts: 9, called: 5 },
    ];
    const assertNoCollection = (result, status) => {
        assert.deepEqual(result.collection, { status, synced_at: null });
        assert.deepEqual(result.months, [{ month: CUR, so_far: true }], 'the current month only');
        assert.ok(result.showrooms.every((row) => row.collection === null));
        assert.ok(result.rsos.every((row) => row.collection === null));
        assert.equal(result.totals.collection, null);
        assert.deepEqual(pendingOf(result), expectedPending);
        assert.deepEqual(result.showrooms.map((row) => row.showroom_code), ['CHK', 'DLK', 'GBA', 'MC3', 'NEW', 'FUT', 'OTH'],
            'rows that existed only for their collection are gone');
    };

    await withQueries(database({ collectionTable: false }), async (calls) => {
        assertNoCollection(await summary({ user: admin }), 'not_configured');
        assert.equal(calls.some(({ sql }) => isCollection(sql)), false, 'the table is checked for first');
    });

    const originalWarn = console.warn;
    const warnings = [];
    console.warn = (...args) => { warnings.push(args.join(' ')); };
    try {
        await withQueries(database({ collectionFails: true }), async () => {
            assertNoCollection(await summary({ user: admin }), 'failed');
        });
    } finally {
        console.warn = originalWarn;
    }
    assert.equal(warnings.length, 1, 'the failed read is logged once');
    assert.match(warnings[0], /summary collection read failed/);
});

test('summary: a scope that matches nothing gives no rows and null totals, never zeros', async () => {
    /* What PostgreSQL returns under AND 1=0: the empty grand-total row only. */
    const empty = { pending: [pendingTotal([0, 0, null, null, 0, 0])], collection: [], branches: [] };
    for (const user of [
        { role: 'user', emp_code: 'ABC', branch_ids: [7], sub: 5 },
        { role: 'user', branch_ids: [7], sub: 5 },
        { role: 'branch_manager', branch_ids: [] },
    ]) {
        await withQueries(database(empty), async (calls) => {
            const result = await summary({ user });
            assert.equal(result.scope.resolved, false, user.role);
            assert.deepEqual([result.showrooms, result.rsos, result.totals], [[], [], null], 'no row and no total, so nothing can read as zero');
            assert.deepEqual(result.months, [{ month: CUR, so_far: true }]);
            assert.equal(JSON.stringify([result.showrooms, result.rsos, result.totals]).includes('0'), false);
            assert.equal(calls.some(({ params }) => params.some((value) => Number.isNaN(value))), false);
            assert.equal(calls.some(({ sql }) => isBranchLookup(sql)), false);
        });
    }
});

test('summary for an RSO: own lines only, own figures per showroom, own total; no showroom counts on the month totals', async () => {
    const rso = { role: 'user', account_type: 'employee', sub: 5, emp_code: 'E42', branch_ids: [7] };
    /* What the scoped statements return for RSO 42: own pairs at the roster
       showroom, at another showroom and on rows without a showroom. */
    const pending = [
        pendingPair(7, 42, [6, 5, 7, '16500.00', 6, 4], 'Aarzoo'), pendingShowroom(7, [6, 5, 7, '16500.00', 6, 4]),
        pendingPair(20, 42, [1, 1, 4, '2000.00', 1, 0], 'Aarzoo'), pendingShowroom(20, [1, 1, 4, '2000.00', 1, 0]),
        pendingTotal([7, 6, 11, '18500.00', 7, 4]),
    ];
    const collection = [
        collectionPair(CUR, 7, 'E:42', 300, 'AARZOO'), collectionShowroom(CUR, 7, 300), collectionTotal(CUR, 300),
        collectionPair(PREV, 7, 'E:42', 1500, 'AARZOO'), collectionShowroom(PREV, 7, 1500),
        collectionPair(PREV, 20, 'E:42', 400, 'AARZOO'), collectionShowroom(PREV, 20, 400),
        collectionPair(PREV, null, 'E:42', 111, 'AARZOO'), collectionShowroom(PREV, null, 111),
        collectionTotal(PREV, 2011),
    ];
    await withQueries(database({ pending, collection }), async (calls) => {
        const result = await summary({ user: rso });
        assertParametersMatch(calls);
        assert.deepEqual(result.scope, { kind: 'own', rso_emp_code: 42, resolved: true });
        assert.deepEqual(result.showrooms.map((row) => [row.showroom_code, row.on_roster]), [['CHK', true], ['OTH', false], [null, false]]);
        assert.ok(result.rsos.every((row) => row.rso_emp_code === 42 && row.unassigned === false), 'never another RSO, never a showroom total');
        assert.deepEqual(result.rsos.map((row) => row.branch_id), [7, 20, null]);
        assert.deepEqual(showroomOf(result, 'CHK').pending, { accounts: 6, customers: 5, installments: 7, amount: 16500, amount_accounts: 6, called: 4 });
        assert.deepEqual(result.totals.pending, { accounts: 7, customers: 6, installments: 11, amount: 18500, amount_accounts: 7, called: 4 });
        assert.deepEqual(result.totals.collection, {
            [CUR]: { value: 300, observed_showrooms: null, eligible_showrooms: null },
            [PREV]: { value: 2011, observed_showrooms: null, eligible_showrooms: null },
        });
        assert.deepEqual(calls.find(({ sql }) => isBranchLookup(sql)).params, [[20]], "the RSO's own account at a showroom outside their roster");
        assert.deepEqual(calls.find(({ sql }) => isBranchSync(sql)).params, [[7]]);
    });
});

test('summary source: the off-roster branch lookup is marked HISTORICAL and the service never reads the roster with a branch code', async () => {
    const source = await readFile(new URL('../src/services/schemeCalling.service.js', import.meta.url), 'utf8');
    const at = source.indexOf('FROM core.branches WHERE id=ANY($1::int[])');
    assert.ok(at > 0);
    assert.match(source.slice(0, at).split('\n').slice(-10).join('\n'), /HISTORICAL/);
    assert.doesNotMatch(source, /'(KHO|GBA|MC3|N18)'/, 'a warehouse is known by its sells flag, never by a code');
});

/* ─── Controllers and routes ─────────────────────────────────────────────── */

test('summary controller: 200 passes the result through, a bad months value is 400 on its field, a server error carries no database detail', async () => {
    await withQueries(database(), async (calls) => {
        const ok = responseRecorder();
        await summaryController({ user: admin, query: { months: '2' } }, ok.res);
        assert.equal(ok.state.status, 200, JSON.stringify(ok.state.body));
        assert.deepEqual(ok.state.body.months.map((row) => row.month), [CUR, PREV]);
        assert.equal(calls.find(({ sql }) => isCollection(sql)).params[0], `${PREV}-01`, 'months is forwarded');
        assert.equal(ok.state.body.totals.pending.accounts, 12);

        calls.length = 0;
        const invalid = responseRecorder();
        await summaryController({ user: admin, query: { months: '99' } }, invalid.res);
        assert.equal(invalid.state.status, 400);
        assert.deepEqual(invalid.state.body, {
            message: 'Scheme calling request failed.', detail: 'months must be a whole number from 1 to 12.', field: 'months',
        });
        assert.equal(calls.length, 0, 'refused before any query');
    });

    const originalQuery = pool.query;
    const originalError = console.error;
    const originalWarn = console.warn;
    try {
        invalidateRoster();
        pool.query = async () => { throw new Error('relation secret_table does not exist'); };
        console.error = () => {};
        console.warn = () => {};
        const failed = responseRecorder();
        await summaryController({ user: admin, query: {} }, failed.res);
        assert.equal(failed.state.status, 500);
        assert.deepEqual(failed.state.body, { message: 'Scheme calling request failed.' });
    } finally {
        pool.query = originalQuery;
        console.error = originalError;
        console.warn = originalWarn;
        invalidateRoster();
    }
});

const ROLE_UNIVERSE = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory', 'user', 'vendor'];
const REGISTER_ROLES = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'];
const admitted = (handles) => ROLE_UNIVERSE.filter((role) => handles.every((handle) => {
    let passed = false;
    const res = { status() { return res; }, json() { return res; } };
    handle({ method: 'GET', user: { role }, params: {}, query: {}, headers: {} }, res, (error) => { passed = !error; });
    return passed;
}));

test('routes: GET /scheme-calling/summary is declared before /scheme-calling/:taskId; GET /:taskId/calls sits beside the POST; both admit exactly the register roles', () => {
    const indexOf = (path, method = 'get') => crmRouter.stack.findIndex((layer) => layer.route?.path === path && layer.route.methods[method]);
    const handlesAt = (index) => crmRouter.stack[index].route.stack.map((entry) => entry.handle);

    const summaryAt = indexOf('/scheme-calling/summary');
    assert.ok(summaryAt >= 0, 'GET /scheme-calling/summary is registered');
    assert.ok(summaryAt < indexOf('/scheme-calling/:taskId'), 'a fixed path must precede /:taskId or it is read as a task id');
    assert.equal(handlesAt(summaryAt).at(-1), summaryController);
    assert.deepEqual(admitted(handlesAt(summaryAt).slice(0, -1)), REGISTER_ROLES);

    const sheetAt = indexOf('/scheme-calling/:taskId/calls');
    assert.ok(sheetAt >= 0, 'GET /scheme-calling/:taskId/calls is registered');
    assert.equal(handlesAt(sheetAt).at(-1), callSheetController);
    assert.deepEqual(admitted(handlesAt(sheetAt).slice(0, -1)), REGISTER_ROLES);

    /* The existing routes of the same paths keep their handlers. */
    assert.equal(handlesAt(indexOf('/scheme-calling/:taskId')).at(-1), detailController);
    const postAt = indexOf('/scheme-calling/:taskId/calls', 'post');
    assert.equal(handlesAt(postAt).at(-1), appendCallController);
    assert.deepEqual(admitted(handlesAt(postAt).slice(0, -1)), REGISTER_ROLES);
    assert.equal(crmRouter.stack.filter((layer) => layer.route?.path === '/scheme-calling/summary').length, 1);
});
