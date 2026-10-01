import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { exportLedgerXlsx, getLedger, getLedgerEvents } from '../src/controllers/ledger.controller.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const responseHarness = () => {
    const state = { status: 200, body: null, headers: {}, ended: null };
    const res = {
        status(code) {
            state.status = code;
            return res;
        },
        json(body) {
            state.body = body;
            return body;
        },
        setHeader(name, value) {
            state.headers[String(name).toLowerCase()] = value;
        },
        end(buffer) {
            state.ended = buffer;
        },
    };
    return { res, state };
};

const ledgerRows = Array.from({ length: 123 }, (_, index) => ({
    ledger_date: '2026-07-21',
    _branch_id: index + 1,
    branch_code: `B${String(index + 1).padStart(3, '0')}`,
    branch_name: `Branch ${String(index + 1).padStart(3, '0')}`,
    main_category: 'gold-plain',
    open_pcs: 1,
    open_net_weight: 2,
    close_pcs: 2,
    close_net_weight: 3,
    recon_status: 'OK',
    computed_at: '2026-07-22T00:35:00.000Z',
}));

/* The availability check: the table exists and this role may read it. */
const REGCLASS = /c\.relname = 'stock_receipt_reconciliations'/i;
const VERIFIED = /inventory\.stock_receipt_reconciliations\s+x/i;

/* Roster coverage (W5-08 / U096): the live roster read (rosterFor) and the
 * date's built showrooms, which a filtered read queries separately. */
const ROSTER_READ = /FROM core\.v_active_branches/i;
const BUILT = /FROM analytics\.daily_stock_ledger d WHERE d\.ledger_date = \$1/i;
const rosterRow = (id, code, name, activeSince = '2026-01-01') => ({ id, code, name, city: null, active_since: activeSince });
const builtRows = (rows) => [...new Map(rows.map((r) => [r._branch_id, {
    _branch_id: r._branch_id, branch_code: r.branch_code, branch_name: r.branch_name,
    /* OB-13: BUILT_BRANCHES_SQL selects b.is_active; a ledger row whose branch
       has no core.branches row gets NULL, exactly as the LEFT JOIN would. */
    branch_is_active: r.branch_is_active ?? null,
}])).values()];
/* Answers the roster read (which must filter is_active itself) and hands
 * every other statement to the test's own mock. rosterFor caches for 30 s,
 * so each install starts from an empty cache. */
const install = (mock, roster) => {
    invalidateRoster();
    pool.query = async (sql, params) => {
        if (ROSTER_READ.test(sql)) {
            assert.match(sql, /is_active = TRUE/, 'the roster read filters is_active itself');
            return { rows: roster, rowCount: roster.length };
        }
        return mock(sql, params);
    };
};
const LEDGER_ROSTER = ledgerRowsRoster();
function ledgerRowsRoster() {
    return Array.from({ length: 123 }, (_, index) => rosterRow(index + 1, `B${String(index + 1).padStart(3, '0')}`, `Branch ${String(index + 1).padStart(3, '0')}`));
}

test('daily-ledger pages distinct branches at the fixed PAGINATION_PAGE_SIZE without paging totals or anomalies', async () => {
    const originalQuery = pool.query;

    try {
        install(async (sql) => {
            if (REGCLASS.test(sql)) return { rows: [{ available: false }], rowCount: 1 };
            if (/FROM\s+analytics\.daily_stock_ledger\s+l/i.test(sql)) {
                return { rows: ledgerRows, rowCount: ledgerRows.length };
            }
            if (/FROM\s+analytics\.ledger_recon_failures/i.test(sql)) {
                return { rows: [{ n: 7 }], rowCount: 1 };
            }
            if (/FROM\s+analytics\.tag_movement_events\s+e/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/FROM\s+analytics\.tag_movement_events/i.test(sql)) {
                return {
                    rows: [{ event_type: 'unknown_out', pcs: 5, weight: 6, value: 7 }],
                    rowCount: 1,
                };
            }
            throw new Error(`Unexpected SQL in ledger pagination test: ${sql}`);
        }, LEDGER_ROSTER);

        for (const expected of [
            { page: 1, perPage: undefined },
            { page: 2, perPage: 10 },
            { page: 3, perPage: 200 },
        ]) {
            const offset = (expected.page - 1) * PAGINATION_PAGE_SIZE;
            const branchCode = (n) => `B${String(n).padStart(3, '0')}`;
            expected.rows = Math.min(PAGINATION_PAGE_SIZE, 123 - offset);
            expected.first = branchCode(offset + 1);
            expected.last = branchCode(offset + expected.rows);
            const query = { date: '2026-07-21', page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getLedger({ query }, res);

            assert.equal(state.status, 200);
            assert.equal(state.body.page, expected.page);
            assert.equal(state.body.perPage, PAGINATION_PAGE_SIZE);
            assert.equal(state.body.total, 123);
            assert.equal(state.body.pages, Math.ceil(123 / PAGINATION_PAGE_SIZE));
            assert.equal(state.body.branch_total, 123);
            assert.equal(state.body.branches.length, expected.rows);
            assert.equal(state.body.branches[0]?.branch_code, expected.first);
            assert.equal(state.body.branches.at(-1)?.branch_code, expected.last);
            assert.equal(state.body.branch_options.length, 123);
            assert.equal(state.body.totals.open_pcs, 123);
            assert.equal(state.body.totals.close_pcs, 246);
            assert.equal(state.body.totals.recon_failures_count, 7);
            assert.equal(state.body.anomalies.unknown_out_pcs, 5);
            assert.equal(state.body.anomalies.recon_failures_count, 7);
            assert.equal(state.body.coverage.complete, true, 'every roster showroom has rows');
            assert.equal(state.body.coverage.eligibleShowrooms, 123);
            assert.ok(state.body.branch_options.every((option) => option.no_data === false));
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('daily-ledger branch search spans the full register while totals stay global', async () => {
    const originalQuery = pool.query;

    try {
        install(async (sql) => {
            if (REGCLASS.test(sql)) return { rows: [{ available: false }], rowCount: 1 };
            if (/FROM\s+analytics\.daily_stock_ledger\s+l/i.test(sql)) {
                return { rows: ledgerRows, rowCount: ledgerRows.length };
            }
            if (/FROM\s+analytics\.ledger_recon_failures/i.test(sql)) {
                return { rows: [{ n: 0 }], rowCount: 1 };
            }
            if (/FROM\s+analytics\.tag_movement_events/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            throw new Error(`Unexpected SQL in ledger search test: ${sql}`);
        }, LEDGER_ROSTER);

        const { res, state } = responseHarness();
        await getLedger({ query: { date: '2026-07-21', q: 'B123', page: '1', perPage: '10' } }, res);

        assert.equal(state.status, 200);
        assert.equal(state.body.perPage, PAGINATION_PAGE_SIZE);
        assert.equal(state.body.total, 1);
        assert.equal(state.body.branches.length, 1);
        assert.equal(state.body.branches[0].branch_code, 'B123');
        assert.equal(state.body.branch_total, 123);
        assert.equal(state.body.totals.open_pcs, 123);
        assert.equal(state.body.filters.q, 'b123');
    } finally {
        pool.query = originalQuery;
    }
});

/* ─── RCPT-24: verified inward vs unverified arrivals ───────────────── */

const splitRows = [
    { _branch_id: 1, branch_code: 'A01', branch_name: 'Alpha', main_category: 'gold-plain', new_arrival_pcs: 3, new_arrival_weight: 6, open_pcs: 10, close_pcs: 13, recon_status: 'OK', computed_at: '2026-09-13T19:05:00.000Z' },
    { _branch_id: 1, branch_code: 'A01', branch_name: 'Alpha', main_category: 'pjws', new_arrival_pcs: 1, new_arrival_weight: 2, open_pcs: 4, close_pcs: 5, recon_status: 'OK', computed_at: '2026-09-13T19:05:00.000Z' },
    { _branch_id: 2, branch_code: 'B02', branch_name: 'Beta', main_category: 'gold-plain', new_arrival_pcs: 0, new_arrival_weight: 0, open_pcs: 7, close_pcs: 7, recon_status: 'OK', computed_at: '2026-09-13T19:05:00.000Z' },
];

const splitMock = ({ available, verifiedRows = [], calls = [], rows = splitRows }) => async (sql, params) => {
    calls.push({ sql, params });
    if (REGCLASS.test(sql)) return { rows: [{ available }], rowCount: 1 };
    if (VERIFIED.test(sql)) {
        assert.ok(available, 'the reconciliation table is never read while it does not exist');
        return { rows: verifiedRows, rowCount: verifiedRows.length };
    }
    if (/FROM\s+analytics\.daily_stock_ledger\s+l/i.test(sql)) return { rows, rowCount: rows.length };
    if (BUILT.test(sql)) return { rows: builtRows(rows), rowCount: builtRows(rows).length };
    if (/FROM\s+analytics\.ledger_recon_failures/i.test(sql)) return { rows: [{ n: 0 }], rowCount: 1 };
    if (/FROM\s+analytics\.tag_movement_events/i.test(sql)) return { rows: [], rowCount: 0 };
    throw new Error(`Unexpected SQL in ledger verification test: ${sql}`);
};
/* A01 and B02 are both active: the split tests see a complete build. */
const SPLIT_ROSTER = [rosterRow(1, 'A01', 'Alpha'), rosterRow(2, 'B02', 'Beta')];
/* OB-13: the same date, with B02 closed (is_active = FALSE) and still holding
   its historical ledger rows. A01 stays open. */
const CLOSED_B02_ROWS = splitRows.map((r) => ({ ...r, branch_is_active: r._branch_id !== 2 }));

test('verified inward splits arrivals per cell, rolls up, and flags more receipts than arrivals', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        install(splitMock({
            available: true,
            calls,
            verifiedRows: [
                { branch_id: 1, main_category: 'gold-plain', pcs: 2, weight: 3.5 },
                { branch_id: 2, main_category: 'gold-plain', pcs: 1, weight: 1 },
                { branch_id: 9, main_category: 'others', pcs: 1, weight: 1 },
            ],
        }), SPLIT_ROSTER);
        const { res, state } = responseHarness();
        await getLedger({ query: { date: '2026-09-13' } }, res);

        assert.equal(state.status, 200);
        assert.equal(state.body.receipt_verification.available, true);
        const alpha = state.body.branches.find((b) => b.branch_code === 'A01');
        const alphaGold = alpha.categories.find((c) => c.main_category === 'gold-plain');
        assert.equal(alphaGold.verified_inward_pcs, 2);
        assert.equal(alphaGold.unverified_arrival_pcs, 1);
        assert.equal(alphaGold.unverified_arrival_weight, 2.5);
        assert.equal(alphaGold.arrival_verification_conflict, false);
        const alphaPjws = alpha.categories.find((c) => c.main_category === 'pjws');
        assert.equal(alphaPjws.verified_inward_pcs, 0);
        assert.equal(alphaPjws.unverified_arrival_pcs, 1);
        const alphaOthers = alpha.categories.find((c) => c.main_category === 'others');
        assert.equal(alphaOthers.verified_inward_pcs, 0, 'a zero-filled category is verified 0, not null, while verification is available');
        assert.equal(alpha.verified_inward_pcs, 2);
        assert.equal(alpha.unverified_arrival_pcs, 2);

        const betaGold = state.body.branches.find((b) => b.branch_code === 'B02').categories.find((c) => c.main_category === 'gold-plain');
        assert.equal(betaGold.unverified_arrival_pcs, -1, 'more reflected receipts than arrivals stays negative');
        assert.equal(betaGold.arrival_verification_conflict, true);

        assert.equal(state.body.totals.new_arrival_pcs, 4);
        assert.equal(state.body.totals.verified_inward_pcs, 3);
        assert.equal(state.body.totals.unverified_arrival_pcs, 1);
        assert.equal(state.body.totals.verified_inward_pcs + state.body.totals.unverified_arrival_pcs, state.body.totals.new_arrival_pcs,
            'verified + unverified = arrivals: the split never double-counts');
        assert.equal(state.body.anomalies.arrival_verification_conflicts, 2, 'the negative cell plus a verified cell with no ledger row');
        assert.equal(state.body.computed_at, '2026-09-13T19:05:00.000Z');

        const verifiedSql = calls.find((call) => VERIFIED.test(call.sql)).sql;
        assert.match(verifiedSql, /event_type = 'arrival'/);
        assert.match(verifiedSql, /x\.state = 'reflected'/);
        assert.match(verifiedSql, /UPPER\(BTRIM\(x\.stock_tag_id\)\) = UPPER\(BTRIM\(a\._tag_id\)\)/);
        assert.match(verifiedSql, /x\.snapshot_date > a\.event_date/, 'only a proof after the arrival verifies it');
        assert.match(verifiedSql, /later\.event_type = 'arrival'[\s\S]*later\.event_date > a\.event_date[\s\S]*later\.event_date < x\.snapshot_date/,
            'a later arrival before the proof claims that proof');
        assert.match(verifiedSql, /x\.stock_evidence->>'branch_id' = a\.to_branch_id::text/, 'the proof names the arrival showroom');
        assert.match(verifiedSql, /GROUP BY a\.to_branch_id, a\.main_category/);
        assert.doesNotMatch(verifiedSql, /snapshot_date\s*=/, 'the proof snapshot date is not the arrival date');
        assert.doesNotMatch(verifiedSql, /LATERAL/i);
        const availabilitySql = calls.find((call) => REGCLASS.test(call.sql)).sql;
        assert.match(availabilitySql, /has_schema_privilege\(n\.oid, 'USAGE'\)/);
        assert.match(availabilitySql, /has_table_privilege\(c\.oid, 'SELECT'\)/);
        assert.doesNotMatch(availabilitySql, /to_regclass/, 'to_regclass raises without schema USAGE');
    } finally {
        pool.query = originalQuery;
    }
});

test('verified inward is unknown, never zero, while the reconciliation table does not exist', async () => {
    const originalQuery = pool.query;
    try {
        install(splitMock({ available: false }), SPLIT_ROSTER);
        const { res, state } = responseHarness();
        await getLedger({ query: { date: '2026-09-13', branchId: '1', mainCategory: 'gold-plain' } }, res);

        assert.equal(state.status, 200);
        assert.equal(state.body.receipt_verification.available, false);
        assert.equal(state.body.totals.verified_inward_pcs, null);
        assert.equal(state.body.totals.unverified_arrival_pcs, null);
        assert.equal(state.body.anomalies.arrival_verification_conflicts, null);
        for (const branch of state.body.branches) {
            assert.equal(branch.verified_inward_pcs, null);
            for (const c of branch.categories) {
                assert.equal(c.verified_inward_pcs, null);
                assert.equal(c.unverified_arrival_pcs, null);
                assert.equal(c.arrival_verification_conflict, null);
            }
        }
        assert.deepEqual(state.body.filters, { branchId: 1, mainCategory: 'gold-plain', q: null });
    } finally {
        pool.query = originalQuery;
    }
});

test('verified inward drill lists receipt tags and reports unavailability instead of an empty list', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        pool.query = async (sql, params) => {
            calls.push({ sql, params });
            if (REGCLASS.test(sql)) return { rows: [{ available: true }], rowCount: 1 };
            return { rows: [{ _tag_id: 'T1', receipt_reference: 'RCPT-1' }, { _tag_id: 'T2', receipt_reference: 'RCPT-2' }], rowCount: 2 };
        };
        const { res, state } = responseHarness();
        await getLedgerEvents({ query: { date: '2026-09-13', type: 'verified_inward', branchId: '1', mainCategory: 'gold-plain' } }, res);
        assert.equal(state.status, 200);
        assert.equal(state.body.available, true);
        assert.equal(state.body.eventType, 'verified_inward');
        assert.equal(state.body.rowCount, 2);
        const drill = calls.at(-1);
        assert.match(drill.sql, /JOIN inventory\.stock_receipt_reconciliations x\s+ON x\.state = 'reflected'/);
        assert.match(drill.sql, /x\.snapshot_date > e\.event_date/, 'the drill uses the same time bound as the split');
        assert.match(drill.sql, /later\.event_date < x\.snapshot_date/);
        assert.match(drill.sql, /e\.event_type = 'arrival'/);
        assert.deepEqual(drill.params, ['2026-09-13', 1, 'gold-plain', 100]);

        pool.query = async (sql) => {
            if (REGCLASS.test(sql)) return { rows: [{ available: true }], rowCount: 1 };
            assert.match(sql, /NOT EXISTS \(\s*SELECT 1\s+FROM inventory\.stock_receipt_reconciliations x\s+WHERE x\.state = 'reflected'/);
            assert.match(sql, /x\.snapshot_date > e\.event_date/, 'an old proof leaves a re-arrival unverified');
            return { rows: [], rowCount: 0 };
        };
        const unverified = responseHarness();
        await getLedgerEvents({ query: { date: '2026-09-13', eventType: 'unverified_arrival' } }, unverified.res);
        assert.equal(unverified.state.body.available, true);

        pool.query = async (sql) => {
            if (REGCLASS.test(sql)) return { rows: [{ available: true }], rowCount: 1 };
            throw Object.assign(new Error('permission denied for table stock_receipt_reconciliations'), { code: '42501' });
        };
        const denied = responseHarness();
        await getLedgerEvents({ query: { date: '2026-09-13', eventType: 'verified_inward' } }, denied.res);
        assert.equal(denied.state.status, 200, 'a revoked privilege is unavailable, not a 500');
        assert.equal(denied.state.body.available, false);
        assert.deepEqual(denied.state.body.rows, []);

        pool.query = async (sql) => {
            if (REGCLASS.test(sql)) return { rows: [{ available: false }], rowCount: 1 };
            throw new Error(`The drill must not read a missing table: ${sql}`);
        };
        const missing = responseHarness();
        await getLedgerEvents({ query: { date: '2026-09-13', eventType: 'verified_inward' } }, missing.res);
        assert.equal(missing.state.status, 200);
        assert.equal(missing.state.body.available, false);
        assert.deepEqual(missing.state.body.rows, []);
    } finally {
        pool.query = originalQuery;
    }
});

test('a reconciliation table this role cannot read makes verification unavailable instead of failing the ledger', async () => {
    const originalQuery = pool.query;
    try {
        const base = splitMock({ available: true });
        install(async (sql, params) => {
            if (VERIFIED.test(sql)) {
                throw Object.assign(new Error('permission denied for table stock_receipt_reconciliations'), { code: '42501' });
            }
            return base(sql, params);
        }, SPLIT_ROSTER);
        const { res, state } = responseHarness();
        await getLedger({ query: { date: '2026-09-13' } }, res);
        assert.equal(state.status, 200, JSON.stringify(state.body));
        assert.equal(state.body.receipt_verification.available, false);
        assert.equal(state.body.totals.verified_inward_pcs, null);
        assert.equal(state.body.anomalies.arrival_verification_conflicts, null);

        /* Any other failure still fails loudly. */
        install(async (sql, params) => {
            if (VERIFIED.test(sql)) throw Object.assign(new Error('relation "x" does not exist'), { code: '42P01' });
            return base(sql, params);
        }, SPLIT_ROSTER);
        const broken = responseHarness();
        const originalError = console.error;
        console.error = () => {};
        try {
            await getLedger({ query: { date: '2026-09-13' } }, broken.res);
        } finally {
            console.error = originalError;
        }
        assert.equal(broken.state.status, 500);
    } finally {
        pool.query = originalQuery;
    }
});

test('a filtered 404 says whether the date is built, so an empty slice is not reported as an unbuilt date', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        let built = true;
        /* Showroom 4 (D04) is on the active roster, open, and the build
           missed it; A01 has rows. */
        install(async (sql, params) => {
            calls.push({ sql, params });
            if (/FROM\s+analytics\.daily_stock_ledger\s+l/i.test(sql)) return { rows: [], rowCount: 0 };
            if (BUILT.test(sql)) {
                const rows = built ? [{ _branch_id: 1, branch_code: 'A01', branch_name: 'Alpha' }] : [];
                return { rows, rowCount: rows.length };
            }
            throw new Error(`Unexpected SQL in ledger 404 test: ${sql}`);
        }, [rosterRow(1, 'A01', 'Alpha'), rosterRow(4, 'D04', 'Delta')]);
        const filtered = responseHarness();
        await getLedger({ query: { date: '2026-09-13', branchId: '4', mainCategory: 'pjws' } }, filtered.res);
        assert.equal(filtered.state.status, 404);
        assert.equal(filtered.state.body.ledger_built, true);
        assert.deepEqual(filtered.state.body.filters, { branchId: 4, mainCategory: 'pjws' });
        assert.match(filtered.state.body.error, /filter/);
        assert.deepEqual(calls.find((call) => BUILT.test(call.sql)).params, ['2026-09-13']);
        /* The filtered showroom is a roster showroom the build missed:
           the body says so, so the page shows "No data for this date". */
        assert.deepEqual(filtered.state.body.coverage.missingShowrooms, [{ id: 4, code: 'D04', name: 'Delta' }]);
        assert.equal(filtered.state.body.coverage.complete, false);
        assert.deepEqual(filtered.state.body.branch_options.map((o) => [o._branch_id, o.no_data]), [[1, false], [4, true]]);

        built = false;
        const unbuilt = responseHarness();
        await getLedger({ query: { date: '2026-09-20', mainCategory: 'pjws' } }, unbuilt.res);
        assert.equal(unbuilt.state.status, 404);
        assert.equal(unbuilt.state.body.ledger_built, false);
        assert.equal(unbuilt.state.body.error, 'Ledger not yet computed for this date');
        assert.equal(unbuilt.state.body.coverage, undefined, 'an unbuilt date reports no showroom as missing');

        calls.length = 0;
        const plain = responseHarness();
        await getLedger({ query: { date: '2026-09-20' } }, plain.res);
        assert.equal(plain.state.status, 404);
        assert.equal(plain.state.body.ledger_built, false);
        assert.equal(calls.length, 1, 'an unfiltered empty date needs no second query');
    } finally {
        pool.query = originalQuery;
    }
});

/* W5-08 / U096: a roster showroom that is open on the date but missing
   from its build is reported, listed and shown as no data, never as 0. */
test('a roster showroom missing from the build is reported in coverage, branch_options and the register, never as zeros', async () => {
    const originalQuery = pool.query;
    try {
        /* A01 and B02 have rows. C03 is active and open: missing. D04 opens
           after the date and E05 has never traded: neither is expected. B02
           is not on the active roster (closed) but keeps its historical rows. */
        install(splitMock({ available: false, rows: CLOSED_B02_ROWS }), [
            rosterRow(1, 'A01', 'Alpha'),
            rosterRow(3, 'C03', 'Gamma'),
            rosterRow(4, 'D04', 'Delta', '2026-10-01'),
            rosterRow(5, 'E05', 'Epsilon', null),
        ]);
        const { res, state } = responseHarness();
        await getLedger({ query: { date: '2026-09-13' } }, res);
        assert.equal(state.status, 200, JSON.stringify(state.body));
        assert.deepEqual(state.body.coverage.missingShowrooms, [{ id: 3, code: 'C03', name: 'Gamma' }]);
        assert.equal(state.body.coverage.eligibleShowrooms, 2, 'A01 and C03; D04 opens later and E05 never traded');
        assert.equal(state.body.coverage.coveredShowrooms, 1);
        assert.equal(state.body.coverage.complete, false);
        assert.deepEqual(state.body.branch_options.map((o) => [o.branch_code, o.no_data]),
            [['A01', false], ['B02', false], ['C03', true]], 'built showrooms (closed ones too) plus the missing roster showroom');
        // OB-13: the date is past, so closed B02 stays in the dropdown and says it is closed.
        assert.deepEqual(state.body.branch_options.map((o) => [o.branch_code, o.closed]),
            [['A01', false], ['B02', true], ['C03', false]]);

        /* The register lists C03 in code order with no figures at all. */
        assert.deepEqual(state.body.branches.map((b) => b.branch_code), ['A01', 'B02', 'C03']);
        assert.equal(state.body.total, 3);
        assert.equal(state.body.branch_total, 2, 'branch_total counts showrooms with ledger rows');
        const gamma = state.body.branches.find((b) => b.branch_code === 'C03');
        assert.equal(gamma.no_data, true);
        assert.deepEqual(gamma.categories, []);
        for (const key of ['open_pcs', 'close_pcs', 'sale_pcs', 'new_arrival_pcs']) {
            assert.equal(key in gamma, false, `${key} is absent, not 0`);
        }
        assert.equal(state.body.totals.open_pcs, 21, 'totals come from ledger rows only');

        /* A search finds the missing showroom too. */
        const searched = responseHarness();
        await getLedger({ query: { date: '2026-09-13', q: 'gamma' } }, searched.res);
        assert.deepEqual(searched.state.body.branches.map((b) => [b.branch_code, b.no_data]), [['C03', true]]);

        /* A showroom filter narrows coverage to that showroom, while the
           dropdown still lists every option for the date. */
        const alphaOnly = responseHarness();
        await getLedger({ query: { date: '2026-09-13', branchId: '1' } }, alphaOnly.res);
        assert.equal(alphaOnly.state.status, 200);
        assert.equal(alphaOnly.state.body.coverage.complete, true);
        assert.equal(alphaOnly.state.body.coverage.eligibleShowrooms, 1);
        assert.deepEqual(alphaOnly.state.body.branch_options.map((o) => o.branch_code), ['A01', 'B02', 'C03']);

        /* A category filter does not make a built showroom "missing". */
        const pjws = responseHarness();
        await getLedger({ query: { date: '2026-09-13', mainCategory: 'pjws' } }, pjws.res);
        assert.deepEqual(pjws.state.body.coverage.missingShowrooms.map((m) => m.code), ['C03']);
    } finally {
        pool.query = originalQuery;
    }
});

/* OB-13 (owner batch 10, 20-Sep): a closed showroom that has historical Daily
   Ledger rows stays in the Showroom dropdown for PAST dates, flagged closed so
   the screen can label it "Closed showroom" - the same rule the past-period
   Customer MIS uses. It must never be offered for today or a future date, and
   it is never expected, so it never counts towards coverage or ordering scope
   (both read rosterFor, is_active = TRUE). */
test('OB-13: a closed showroom with ledger rows is offered for past dates only, flagged closed, and is never expected', async () => {
    const originalQuery = pool.query;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    /* B02 is closed, so rosterFor (is_active = TRUE) does not return it; it has
       ledger rows for 2026-09-13 all the same. */
    const roster = [rosterRow(1, 'A01', 'Alpha')];
    try {
        install(splitMock({ available: false, rows: CLOSED_B02_ROWS }), roster);

        const past = responseHarness();
        await getLedger({ query: { date: '2026-09-13' } }, past.res);
        assert.equal(past.state.status, 200, JSON.stringify(past.state.body));
        assert.deepEqual(past.state.body.branch_options.map((o) => [o.branch_code, o.closed, o.no_data]),
            [['A01', false, false], ['B02', true, false]], 'the closed showroom is offered for a past date, flagged');
        assert.equal(past.state.body.coverage.eligibleShowrooms, 1, 'only the active roster is expected');
        assert.equal(past.state.body.coverage.complete, true);
        assert.deepEqual(past.state.body.coverage.missingShowrooms, [], 'a closed showroom is never a gap');
        assert.deepEqual(past.state.body.branches.map((b) => b.branch_code), ['A01', 'B02'], 'its historical rows are still shown');

        /* Today and any future date: the closed showroom is not offered at all,
           so no current ledger date can be filed against it. */
        for (const date of [today, '2099-01-01']) {
            const current = responseHarness();
            await getLedger({ query: { date } }, current.res);
            assert.equal(current.state.status, 200, `${date}: ${JSON.stringify(current.state.body)}`);
            assert.deepEqual(current.state.body.branch_options.map((o) => o.branch_code), ['A01'],
                `${date}: a closed showroom is never offered for today or later`);
        }

        /* Picking the closed showroom explicitly on a past date still works and
           still keeps the whole dropdown, so the user can get back out of it. */
        const filtered = responseHarness();
        await getLedger({ query: { date: '2026-09-13', branchId: '2' } }, filtered.res);
        assert.equal(filtered.state.status, 200);
        assert.deepEqual(filtered.state.body.branch_options.map((o) => [o.branch_code, o.closed]), [['A01', false], ['B02', true]]);

        /* A ledger row whose _branch_id matches no branch row is unknown, not
           closed: it keeps its place in the dropdown on every date. */
        install(splitMock({ available: false, rows: splitRows.map((r) => ({ ...r, branch_is_active: null })) }), roster);
        const unknown = responseHarness();
        await getLedger({ query: { date: today } }, unknown.res);
        assert.deepEqual(unknown.state.body.branch_options.map((o) => [o.branch_code, o.closed]), [['A01', false], ['B02', false]]);
    } finally {
        pool.query = originalQuery;
    }
});

test('the XLSX export applies the showroom and category filters and adds the verified split', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        install(async (sql, params) => {
            calls.push({ sql, params });
            if (REGCLASS.test(sql)) return { rows: [{ available: true }], rowCount: 1 };
            if (VERIFIED.test(sql)) return { rows: [{ branch_id: 1, main_category: 'gold-plain', pcs: 2, weight: 3 }], rowCount: 1 };
            if (/FROM\s+analytics\.daily_stock_ledger\s+l/i.test(sql)) return { rows: [splitRows[0]], rowCount: 1 };
            if (BUILT.test(sql)) return { rows: builtRows(splitRows), rowCount: 2 };
            if (/FROM\s+analytics\.tag_movement_events\s+e/i.test(sql)) return { rows: [], rowCount: 0 };
            throw new Error(`Unexpected SQL in ledger export test: ${sql}`);
        }, [rosterRow(1, 'A01', 'Alpha'), rosterRow(3, 'C03', 'Gamma')]);
        const { res, state } = responseHarness();
        await exportLedgerXlsx({ query: { date: '2026-09-13', branchId: '1', mainCategory: 'gold-plain' } }, res);

        assert.ok(Buffer.isBuffer(state.ended), 'the workbook was sent');
        const ledgerCall = calls.find((call) => /FROM\s+analytics\.daily_stock_ledger\s+l/i.test(call.sql));
        assert.deepEqual(ledgerCall.params, ['2026-09-13', 1, 'gold-plain']);
        const verifiedCall = calls.find((call) => VERIFIED.test(call.sql));
        assert.deepEqual(verifiedCall.params, ['2026-09-13', 1, 'gold-plain']);
        assert.match(state.headers['content-disposition'], /stock-ledger-2026-09-13-branch-1-gold-plain\.xlsx/);

        const workbook = XLSX.read(state.ended, { type: 'buffer' });
        const overall = XLSX.utils.sheet_to_json(workbook.Sheets.Overall, { header: 1 });
        const header = overall[0];
        const row = overall[1];
        assert.equal(row[header.indexOf('+Arrivals')], 3);
        assert.equal(row[header.indexOf('Verified Inward')], 2);
        assert.equal(row[header.indexOf('Unverified Arrivals')], 1);
        assert.ok(header.includes('-Unexplained Out (adjustment candidate)'));
        assert.equal(overall[2][0], 'TOTAL');
        assert.equal(overall[2][header.indexOf('Verified Inward')], 2);

        /* The Report info sheet compares the date's build with the roster:
           the selected showroom is built, and the whole date misses C03. */
        const info = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
        const infoValue = (label) => info.find((row) => row[0] === label)?.[1];
        assert.match(infoValue('Coverage'), /Built for 1 of 1 expected showrooms \(the selected showroom\)/);
        assert.match(infoValue('Missing showrooms'), /^None/);
        assert.doesNotMatch(JSON.stringify(info), /does not compare against the live roster/);

        const whole = responseHarness();
        await exportLedgerXlsx({ query: { date: '2026-09-13' } }, whole.res);
        const wholeBook = XLSX.read(whole.state.ended, { type: 'buffer' });
        const wholeInfo = XLSX.utils.sheet_to_json(wholeBook.Sheets[wholeBook.SheetNames[0]], { header: 1 });
        const wholeValue = (label) => wholeInfo.find((row) => row[0] === label)?.[1];
        assert.match(wholeValue('Coverage'), /Built for 1 of 2 expected showrooms/);
        assert.match(wholeValue('Missing showrooms'), /C03 — Gamma: no ledger rows for 2026-09-13/);
    } finally {
        pool.query = originalQuery;
    }
});

test('every core.branches join in the ledger controller is a commented HISTORICAL join', () => {
    const source = fs.readFileSync(new URL('../src/controllers/ledger.controller.js', import.meta.url), 'utf8');
    const lines = source.split('\n');
    const joins = lines
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => /^\s*(LEFT\s+)?JOIN\s+core\.branches\b/.test(line));
    assert.ok(joins.length >= 7, 'every branch-name join is found');
    for (const { index } of joins) {
        const context = lines.slice(Math.max(0, index - 2), index).join('\n');
        assert.match(context, /HISTORICAL/, `line ${index + 1} resolves past records and says so`);
    }
    assert.doesNotMatch(source, /JOIN\s+branches\b/i, 'no unqualified branches join');
    assert.doesNotMatch(source, /v_active_branches/, 'the ledger reads no live roster without an is_active filter');
    assert.match(source, /import \{ coverageFor, rosterFor \} from '\.\.\/services\/branchRoster\.service\.js'/,
        'the live roster is read only through rosterFor (is_active = TRUE)');
});

/* ─── Real PostgreSQL: the verified inward SQL on a disposable database ───
 * Runs only with LEDGER_TEST_URL naming a newly created empty loopback
 * database (sunaar_ledger_test_*), with DB_* pointing at the same database. */
const pg = await requireDisposableUrl('LEDGER_TEST_URL', /^sunaar_ledger_test_[a-z0-9_]+$/, {
    appPool: process.env.LEDGER_TEST_URL ? pool : null,
});

after(async () => {
    await pg.close();
    await pool.end().catch(() => {});
});

test('PostgreSQL: 3 arrivals with 2 reflected receipts give verified inward 2 and unverified 1', { skip: pg.skip }, async () => {
    const date = '2026-09-13';
    const migration = fs.readFileSync(new URL('../db/migrations/2026_05_28_analytics_ledger.sql', import.meta.url), 'utf8');
    const partialMigration = fs.readFileSync(new URL('../db/migrations/2026_09_23_ledger_sync_log_partial.sql', import.meta.url), 'utf8');
    invalidateRoster();
    try {
        await pg.pool.query(migration);
        /* gold-plain at A01 is the acceptance cell: T1-T3 arrive, T1 and t2 are proven.
         * others at A01 holds the time-bound cases: only T9 is proven by its own receipt.
         * T8 re-arrives on 15-Sep, and its proof belongs to that later arrival. */
        await pg.pool.query(`
            CREATE SCHEMA core;
            CREATE TABLE core.branches (id integer PRIMARY KEY, code text NOT NULL, name text NOT NULL, is_active boolean NOT NULL DEFAULT TRUE,
                city text, opened_on date, sells BOOLEAN NOT NULL DEFAULT TRUE);
            -- Production shape: the view carries is_active and applies no filter.
            CREATE VIEW core.v_active_branches AS
                SELECT b.id, b.code, b.name, b.city, b.is_active, b.opened_on AS active_since, TRUE AS sells FROM core.branches b;
            -- C03 is active and open with no ledger rows (the build missed it);
            -- D04 opens after the date; F06 is closed and has no rows.
            INSERT INTO core.branches VALUES (1, 'A01', 'Alpha', TRUE, NULL, '2026-01-01'), (2, 'B02', 'Beta', FALSE, NULL, '2026-01-01'),
                (3, 'C03', 'Gamma', TRUE, NULL, '2026-01-01'), (4, 'D04', 'Delta', TRUE, NULL, '2026-10-01'),
                (6, 'F06', 'Foxtrot', FALSE, NULL, '2026-01-01');
            INSERT INTO analytics.daily_stock_ledger (ledger_date, _branch_id, main_category, open_pcs, new_arrival_pcs, new_arrival_weight, close_pcs)
            VALUES ('${date}', 1, 'gold-plain', 10, 3, 6.000, 13),
                   ('${date}', 1, 'others', 20, 5, 5.000, 25),
                   ('${date}', 2, 'gold-plain', 5, 0, 0, 5),
                   ('2026-09-15', 1, 'others', 24, 1, 1.000, 25);
            INSERT INTO analytics.tag_movement_events (event_date, _tag_id, event_type, to_branch_id, main_category, net_weight, source)
            VALUES ('${date}', 'T1', 'arrival', 1, 'gold-plain', 1.000, 'snapshot_diff'),
                   ('${date}', 'T2', 'arrival', 1, 'gold-plain', 2.000, 'snapshot_diff'),
                   ('${date}', 'T3', 'arrival', 1, 'gold-plain', 3.000, 'snapshot_diff'),
                   ('2026-09-12', 'T4', 'arrival', 1, 'gold-plain', 4.000, 'snapshot_diff'),
                   ('${date}', 'T5', 'arrival', 1, 'others', 1.000, 'snapshot_diff'),
                   ('${date}', 'T6', 'arrival', 1, 'others', 1.000, 'snapshot_diff'),
                   ('${date}', 'T7', 'arrival', 1, 'others', 1.000, 'snapshot_diff'),
                   ('${date}', 'T8', 'arrival', 1, 'others', 1.000, 'snapshot_diff'),
                   ('${date}', 'T9', 'arrival', 1, 'others', 1.000, 'snapshot_diff'),
                   ('2026-09-15', 'T8', 'arrival', 1, 'others', 1.000, 'snapshot_diff');`);

        /* Receipt tables are not created yet: verification is unknown. */
        const before = responseHarness();
        await getLedger({ query: { date } }, before.res);
        assert.equal(before.state.status, 200, JSON.stringify(before.state.body));
        assert.equal(before.state.body.receipt_verification.available, false);
        assert.equal(before.state.body.totals.verified_inward_pcs, null);

        await pg.pool.query(`
            CREATE SCHEMA inventory;
            CREATE TABLE inventory.stock_receipt_reconciliations (
                id BIGSERIAL PRIMARY KEY,
                receipt_line_id BIGINT NOT NULL,
                commitment_id BIGINT NOT NULL,
                stock_tag_id TEXT NOT NULL,
                snapshot_date DATE NOT NULL,
                source_reference TEXT NOT NULL,
                snapshot_fingerprint TEXT NOT NULL,
                stock_evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
                state TEXT NOT NULL DEFAULT 'reflected' CHECK (state IN ('reflected','reversed')),
                reconciled_by_type TEXT NOT NULL,
                reconciled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                reversed_at TIMESTAMPTZ,
                UNIQUE (receipt_line_id, stock_tag_id)
            );
            CREATE UNIQUE INDEX uq_receipt_reconciliation_reflected_tag
                ON inventory.stock_receipt_reconciliations ((UPPER(BTRIM(stock_tag_id)))) WHERE state = 'reflected';
            -- gold-plain: T1 proven two days after it arrived; t2 proven the next day and
            -- stored with different case and spaces; T3 only has a reversed reconciliation;
            -- T4 arrived on another date.
            -- others: T5 proven weeks BEFORE this arrival (an earlier stay); T6 proven in
            -- snap(D) itself, when the arrival says it was in no showroom; T7 proven at
            -- another showroom; T8's proof follows its later re-arrival on 15-Sep; T9 is
            -- proven after arrival with evidence that names no showroom.
            INSERT INTO inventory.stock_receipt_reconciliations
                (receipt_line_id, commitment_id, stock_tag_id, snapshot_date, source_reference, snapshot_fingerprint, state, reconciled_by_type, reversed_at, stock_evidence)
            VALUES (1, 1, 'T1',   '2026-09-15', 'RCPT-1', 'fp1', 'reflected', 'system', NULL,  '{"branch_id": 1}'),
                   (2, 1, ' t2 ', '2026-09-14', 'RCPT-2', 'fp2', 'reflected', 'system', NULL,  '{"branch_id": 1}'),
                   (3, 1, 'T3',   '2026-09-14', 'RCPT-3', 'fp3', 'reversed',  'system', NOW(), '{"branch_id": 1}'),
                   (4, 1, 'T4',   '${date}',    'RCPT-4', 'fp4', 'reflected', 'system', NULL,  '{"branch_id": 1}'),
                   (5, 1, 'T5',   '2026-08-20', 'RCPT-5', 'fp5', 'reflected', 'system', NULL,  '{"branch_id": 1}'),
                   (6, 1, 'T6',   '${date}',    'RCPT-6', 'fp6', 'reflected', 'system', NULL,  '{"branch_id": 1}'),
                   (7, 1, 'T7',   '2026-09-14', 'RCPT-7', 'fp7', 'reflected', 'system', NULL,  '{"branch_id": 2}'),
                   (8, 1, 'T8',   '2026-09-16', 'RCPT-8', 'fp8', 'reflected', 'system', NULL,  '{"branch_id": 1}'),
                   (9, 1, 'T9',   '2026-09-14', 'RCPT-9', 'fp9', 'reflected', 'system', NULL,  '{}');`);

        const { res, state } = responseHarness();
        await getLedger({ query: { date } }, res);
        assert.equal(state.status, 200, JSON.stringify(state.body));
        assert.equal(state.body.receipt_verification.available, true);
        const alpha = state.body.branches.find((b) => b._branch_id === 1);
        const alphaGold = alpha.categories.find((c) => c.main_category === 'gold-plain');
        assert.equal(alphaGold.new_arrival_pcs, 3);
        assert.equal(alphaGold.verified_inward_pcs, 2, 'T1 and t2 are reflected; reversed T3 is not counted');
        assert.equal(alphaGold.unverified_arrival_pcs, 1);
        assert.equal(alphaGold.verified_inward_weight, 3);
        assert.equal(alphaGold.unverified_arrival_weight, 3);
        const alphaOthers = alpha.categories.find((c) => c.main_category === 'others');
        assert.equal(alphaOthers.new_arrival_pcs, 5);
        assert.equal(alphaOthers.verified_inward_pcs, 1,
            'only T9: an older proof, a same-day proof, another showroom and a proof claimed by a later re-arrival never verify');
        assert.equal(alphaOthers.unverified_arrival_pcs, 4);
        assert.equal(state.body.totals.verified_inward_pcs, 3);
        assert.equal(state.body.totals.unverified_arrival_pcs, 5);
        assert.equal(state.body.anomalies.arrival_verification_conflicts, 0);
        assert.equal(state.body.branches.find((b) => b._branch_id === 2).branch_name, 'Beta',
            'an inactive showroom with historical ledger rows keeps its name');

        /* W5-08 / U096: roster coverage. C03 is active and open with no
           rows: missing, listed and a no-data register row. Closed B02 is
           never expected (its historical rows stay built); closed F06 and
           D04, which opens later, are not expected at all. */
        assert.deepEqual(state.body.coverage.missingShowrooms, [{ id: 3, code: 'C03', name: 'Gamma' }]);
        assert.equal(state.body.coverage.eligibleShowrooms, 2);
        assert.equal(state.body.coverage.coveredShowrooms, 1);
        assert.equal(state.body.coverage.complete, false);
        assert.deepEqual(state.body.branch_options.map((o) => [o.branch_code, o.no_data]),
            [['A01', false], ['B02', false], ['C03', true]]);
        assert.equal(state.body.coverage.missingShowrooms.some((m) => m.code === 'B02'), false, 'closed B02 is never missing');
        assert.equal(state.body.branch_options.some((o) => ['D04', 'F06'].includes(o.branch_code)), false);
        const gamma = state.body.branches.find((b) => b.branch_code === 'C03');
        assert.equal(gamma.no_data, true);
        assert.equal('open_pcs' in gamma, false, 'a missing showroom has no figures, not zeros');
        assert.equal(state.body.branch_total, 2);

        /* OB-13 on the real schema: B02 is is_active = FALSE and still has ledger
           rows for this PAST date, so it stays in the dropdown carrying
           closed: true for the screen to label "Closed showroom". Active A01 and
           C03 are not closed; closed F06 has no rows and is absent entirely. */
        assert.deepEqual(state.body.branch_options.map((o) => [o.branch_code, o.closed]),
            [['A01', false], ['B02', true], ['C03', false]]);
        /* Today: even with rows of its own for today, the closed showroom is not
           offered, so nothing current can be filed against it. Its rows are still
           reported - only the dropdown drops it. */
        const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
        await pg.pool.query(`INSERT INTO analytics.daily_stock_ledger (ledger_date, _branch_id, main_category, open_pcs, new_arrival_pcs, new_arrival_weight, close_pcs)
            VALUES ($1::date, 1, 'gold-plain', 1, 0, 0, 1), ($1::date, 2, 'gold-plain', 1, 0, 0, 1)`, [todayIst]);
        const current = responseHarness();
        await getLedger({ query: { date: todayIst } }, current.res);
        assert.equal(current.state.status, 200, JSON.stringify(current.state.body));
        assert.deepEqual(current.state.body.branch_options.map((o) => [o.branch_code, o.closed]), [['A01', false], ['C03', false]],
            'a closed showroom is never offered for today');
        assert.deepEqual(current.state.body.branches.map((b) => b.branch_code), ['A01', 'B02', 'C03'],
            "today's rows are still reported; only the dropdown drops the closed showroom");
        assert.equal(current.state.body.coverage.missingShowrooms.some((m) => m.code === 'B02'), false,
            'a closed showroom is never expected, so it never becomes new ordering scope');

        /* The missing showroom picked on its own: a built date, no rows, and
           the 404 body names it as missing. */
        const gammaOnly = responseHarness();
        await getLedger({ query: { date, branchId: '3' } }, gammaOnly.res);
        assert.equal(gammaOnly.state.status, 404);
        assert.equal(gammaOnly.state.body.ledger_built, true);
        assert.deepEqual(gammaOnly.state.body.coverage.missingShowrooms.map((m) => m.code), ['C03']);

        /* The build can now record 'partial' (U096 A). A fresh build of the
           analytics migration already allows it. */
        const { rows: [run] } = await pg.pool.query(
            `INSERT INTO analytics.ledger_sync_log (target_date, sync_kind, source) VALUES ($1, 'day', 'manual') RETURNING id`, [date]);
        const fresh = await pg.pool.query(`UPDATE analytics.ledger_sync_log SET status = 'partial' WHERE id = $1`, [run.id]);
        assert.equal(fresh.rowCount, 1, 'a fresh build accepts partial');
        /* A table built before U096 refused it, so the build's UPDATE threw
           and the missing showroom was never queued; the new migration
           widens that CHECK in place, and a re-run changes nothing. */
        await pg.pool.query(`UPDATE analytics.ledger_sync_log SET status = 'running' WHERE id = $1`, [run.id]);
        await pg.pool.query(`ALTER TABLE analytics.ledger_sync_log DROP CONSTRAINT ledger_sync_log_status_check;
            ALTER TABLE analytics.ledger_sync_log ADD CONSTRAINT ledger_sync_log_status_check
                CHECK (status IN ('running','success','failed'));`);
        await assert.rejects(pg.pool.query(`UPDATE analytics.ledger_sync_log SET status = 'partial' WHERE id = $1`, [run.id]),
            { code: '23514' }, 'the pre-U096 CHECK refuses partial');
        await pg.pool.query(partialMigration);
        await pg.pool.query(partialMigration);
        const partial = await pg.pool.query(
            `UPDATE analytics.ledger_sync_log SET status = 'partial', finished_at = NOW(), error = 'missing showrooms in closing snapshot: C03'
              WHERE id = $1 RETURNING status`, [run.id]);
        assert.deepEqual(partial.rows, [{ status: 'partial' }], 'the migrated table accepts partial');
        await assert.rejects(pg.pool.query(`UPDATE analytics.ledger_sync_log SET status = 'bogus' WHERE id = $1`, [run.id]), { code: '23514' });
        const { rows: checks } = await pg.pool.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE conrelid = 'analytics.ledger_sync_log'::regclass AND conname = 'ledger_sync_log_status_check'`);
        assert.equal(checks.length, 1);
        assert.match(checks[0].def, /'running'.*'success'.*'partial'.*'failed'/);

        /* The old CHECK under another name (a hand-built table): the
           migration finds it by column and drops it by its real name, so no
           surviving CHECK still refuses 'partial'. A CHECK that also reads
           another column, and the sync_kind CHECK, are left alone. */
        await pg.pool.query(`UPDATE analytics.ledger_sync_log SET status = 'failed', error = 'probe' WHERE id = $1`, [run.id]);
        await pg.pool.query(`ALTER TABLE analytics.ledger_sync_log DROP CONSTRAINT ledger_sync_log_status_check;
            ALTER TABLE analytics.ledger_sync_log ADD CONSTRAINT ledger_run_status_allowed
                CHECK (status IN ('running','success','failed'));
            ALTER TABLE analytics.ledger_sync_log ADD CONSTRAINT ledger_run_failed_has_error
                CHECK (status <> 'failed' OR error IS NOT NULL);`);
        await assert.rejects(pg.pool.query(`UPDATE analytics.ledger_sync_log SET status = 'partial' WHERE id = $1`, [run.id]),
            { code: '23514', constraint: 'ledger_run_status_allowed' });
        await pg.pool.query(partialMigration);
        await pg.pool.query(partialMigration);
        const renamed = await pg.pool.query(`UPDATE analytics.ledger_sync_log SET status = 'partial' WHERE id = $1 RETURNING status`, [run.id]);
        assert.deepEqual(renamed.rows, [{ status: 'partial' }], 'the differently named old CHECK no longer refuses partial');
        const { rows: remaining } = await pg.pool.query(`SELECT conname FROM pg_constraint
            WHERE conrelid = 'analytics.ledger_sync_log'::regclass AND contype = 'c' ORDER BY conname COLLATE "C"`);
        assert.deepEqual(remaining.map((row) => row.conname),
            ['ledger_run_failed_has_error', 'ledger_sync_log_status_check', 'ledger_sync_log_sync_kind_check'],
            'the stale CHECK is gone, the two-column CHECK and sync_kind stay, and the standard CHECK is back');
        await assert.rejects(pg.pool.query(`UPDATE analytics.ledger_sync_log SET status = 'bogus' WHERE id = $1`, [run.id]), { code: '23514' });

        /* T8's proof moves to the arrival it follows. */
        const later = responseHarness();
        await getLedger({ query: { date: '2026-09-15' } }, later.res);
        assert.equal(later.state.status, 200, JSON.stringify(later.state.body));
        const laterOthers = later.state.body.branches[0].categories.find((c) => c.main_category === 'others');
        assert.equal(laterOthers.verified_inward_pcs, 1, 'the 15-Sep re-arrival of T8 is the one its 16-Sep proof verifies');
        assert.equal(laterOthers.unverified_arrival_pcs, 0);

        const filtered = responseHarness();
        await getLedger({ query: { date, branchId: '2', mainCategory: 'gold-plain' } }, filtered.res);
        assert.equal(filtered.state.body.totals.verified_inward_pcs, 0);
        assert.equal(filtered.state.body.totals.unverified_arrival_pcs, 0);

        const emptySlice = responseHarness();
        await getLedger({ query: { date, branchId: '1', mainCategory: 'pjws' } }, emptySlice.res);
        assert.equal(emptySlice.state.status, 404);
        assert.equal(emptySlice.state.body.ledger_built, true, 'a filter emptied a built date');
        const unbuilt = responseHarness();
        await getLedger({ query: { date: '2026-09-20', branchId: '1' } }, unbuilt.res);
        assert.equal(unbuilt.state.status, 404);
        assert.equal(unbuilt.state.body.ledger_built, false);

        const drill = responseHarness();
        await getLedgerEvents({ query: { date, eventType: 'verified_inward', branchId: '1' } }, drill.res);
        assert.equal(drill.state.status, 200, JSON.stringify(drill.state.body));
        assert.equal(drill.state.body.available, true);
        assert.deepEqual(drill.state.body.rows.map((row) => row._tag_id), ['T1', 'T2', 'T9']);
        assert.deepEqual(drill.state.body.rows.map((row) => row.receipt_reference), ['RCPT-1', 'RCPT-2', 'RCPT-9']);
        assert.equal(drill.state.body.rows[0].proof_snapshot_date, '2026-09-15');
        assert.equal(drill.state.body.rows[0].event_date, date);

        const unverified = responseHarness();
        await getLedgerEvents({ query: { date, eventType: 'unverified_arrival' } }, unverified.res);
        assert.deepEqual(unverified.state.body.rows.map((row) => row._tag_id), ['T3', 'T5', 'T6', 'T7', 'T8']);

        const exported = responseHarness();
        await exportLedgerXlsx({ query: { date, branchId: '1', mainCategory: 'gold-plain' } }, exported.res);
        const overall = XLSX.utils.sheet_to_json(XLSX.read(exported.state.ended, { type: 'buffer' }).Sheets.Overall, { header: 1 });
        assert.equal(overall.length, 3, 'header, one filtered row, TOTAL');
        assert.equal(overall[1][overall[0].indexOf('Verified Inward')], 2);
        assert.equal(overall[1][overall[0].indexOf('Unverified Arrivals')], 1);

        /* A role that cannot read the reconciliations degrades to unavailable.
         * A superuser bypasses privileges, so this branch applies only to a
         * non-superuser test role. The loopback role sunaar_test is a
         * superuser: backend/test/ledgerReceiptPermission.postgres.test.js
         * covers the real permission-denied path under SET ROLE instead. */
        const { rows: [role] } = await pg.pool.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
        if (!role.rolsuper) {
            await pg.pool.query('REVOKE SELECT ON inventory.stock_receipt_reconciliations FROM CURRENT_USER');
            const revoked = responseHarness();
            await getLedger({ query: { date } }, revoked.res);
            assert.equal(revoked.state.status, 200, JSON.stringify(revoked.state.body));
            assert.equal(revoked.state.body.receipt_verification.available, false);
            assert.equal(revoked.state.body.totals.verified_inward_pcs, null);
            const revokedDrill = responseHarness();
            await getLedgerEvents({ query: { date, eventType: 'verified_inward' } }, revokedDrill.res);
            assert.equal(revokedDrill.state.body.available, false);
            await pg.pool.query('GRANT SELECT ON inventory.stock_receipt_reconciliations TO CURRENT_USER');
        }
    } finally {
        invalidateRoster();
        await pg.pool.query('DROP SCHEMA IF EXISTS inventory CASCADE; DROP SCHEMA IF EXISTS analytics CASCADE; DROP SCHEMA IF EXISTS core CASCADE;');
    }
});
