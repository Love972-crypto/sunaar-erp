/* Vendor Turn — missing is never zero, and the Dead bucket (24-Sep-2026).
 *
 * Offline: pool.query is replaced, nothing reaches a database. Covers what
 * the service and controller do with the rows PostgreSQL returns:
 *   - an unreported figure (₹ stuck, revenue, sell-through, turn, stuck %,
 *     dead %, stock age, the summary averages) stays null in the API JSON;
 *     a reported 0 stays 0;
 *   - the verdict buckets: count + ₹ stuck at once, the ₹ total is the sum of
 *     the known vendors with how many that is, an empty bucket is a known ₹0,
 *     a bucket with no known value is null;
 *   - the summary reads every verdict (buckets) while the list and its totals
 *     honour the verdict filter, so selecting a bucket never moves the tiles;
 *   - 'dead' is a verdict the controller accepts, and all four = no filter;
 *   - every nullable sort parks nulls last (the relationship too: no first
 *     arrival is an unknown relationship, not 1 month);
 *   - the page banner and the workbook's Report info name the same showroom
 *     missing from the latest stock snapshot (one shared query);
 *   - the workbook leaves an unreported figure blank, writes a measured 0 as
 *     0, names the Dead verdict, and states the buckets in Report info.
 * The real SQL (the null semantics and the unchanged verdict rules) runs in
 * vendorTurnBuckets.postgres.test.js.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import { getVendorTurn } from '../src/controllers/sales.controller.js';
import { vendorTurnList, vendorTurnExportXlsx } from '../src/services/salesInsights.service.js';

after(async () => { await pool.end().catch(() => {}); });

const range = { from: '2026-09-01', to: '2026-09-24' };

/* One row the way PostgreSQL returns it once the COALESCE-to-0 is gone:
   `missing` has no stock value, no ratio (nothing net received) and no
   revenue; `zero` reports real zeros. */
const baseRow = {
    received: 20, sold_lifetime: 10, sold_window: 0, in_stock: 10, avg_rotation_days: 40,
    pieces_normal: 10, pieces_monitor: 0, pieces_push: 0, pieces_clearance: 0, pieces_dead: 0,
    first_arrival: '2025-01-01', months_rel: 20,
};
const missingRow = {
    ...baseRow, vendor: 'MISSING CO', first_arrival: null, months_rel: null,
    stock_value: null, value_lifetime: null, value_window: null,
    avg_age_today: null, sell_through_pct: null, turn_pct_per_month: null, stuck_pct: null, dead_stock_pct: null,
    verdict: 'red',
};
const zeroRow = {
    ...baseRow, vendor: 'ZERO CO', stock_value: 0, value_lifetime: 0, value_window: 0,
    avg_age_today: 0, sell_through_pct: 0, turn_pct_per_month: 0, stuck_pct: 0, dead_stock_pct: 0,
    verdict: 'red',
};
const deadRow = {
    ...baseRow, vendor: 'DEAD CO', stock_value: 800, value_lifetime: 200, value_window: 0,
    avg_age_today: 210, sell_through_pct: 20, turn_pct_per_month: 1.33, stuck_pct: 80, dead_stock_pct: 50,
    verdict: 'dead',
};

/* The summary as PostgreSQL returns it: 4 vendors, one with no ₹ stuck. */
const summaryRow = {
    vendor_count: 4, total_received: 80, total_sold: 40, total_in_stock: 40,
    total_stock_value: 5800, stock_value_vendors: 3,
    total_revenue: null, revenue_vendors: 0,
    window_revenue: 0, window_revenue_vendors: 4,
    total_normal: 30, total_monitor: 0, total_push: 0, total_clearance: 0, total_dead: 10,
    avg_turn: null, avg_rotation: null,
    count_green: 1, count_amber: 0, count_red: 2, count_dead: 1,
    bucket_all_count: 4, bucket_all_stuck: 5800, bucket_all_stuck_known: 3,
    bucket_green_count: 1, bucket_green_stuck: 5000, bucket_green_stuck_known: 1,
    bucket_amber_count: 0, bucket_amber_stuck: null, bucket_amber_stuck_known: 0,
    bucket_red_count: 2, bucket_red_stuck: 0, bucket_red_stuck_known: 1,
    bucket_dead_count: 1, bucket_dead_stuck: null, bucket_dead_stuck_known: 0,
};

const withPool = async (handler, work) => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        return handler(sql, params);
    };
    try {
        return await work(calls);
    } finally {
        pool.query = originalQuery;
    }
};

/* Two active showrooms; N18 is missing from the latest stock snapshot. */
const COVERAGE_ROWS = [{ id: 12, code: '0012', covered: true }, { id: 13, code: 'N18', covered: false }];

const listHandler = (rows = [missingRow, zeroRow, deadRow]) => (sql) => {
    if (/AS vendor_count/.test(sql)) return { rows: [summaryRow] };
    if (/SELECT \*\s+FROM labelled/.test(sql)) return { rows };
    if (/stock_snapshot_date/.test(sql)) return { rows: [{ stock_snapshot_date: '2026-09-23', sales_last_sync_at: null }] };
    if (/MAX\(snapshot_date\)::text AS d/.test(sql)) return { rows: [{ d: '2026-09-23' }] };
    if (/FROM core\.branches b/.test(sql)) return { rows: COVERAGE_ROWS };
    throw new Error(`Unexpected SQL: ${sql.slice(0, 120)}`);
};

const harness = () => {
    const state = { status: 200, body: null };
    const res = {
        status(code) { state.status = code; return res; },
        json(body) { state.body = body; return body; },
    };
    return { res, state };
};

test('an unreported figure stays null in the API JSON; a reported 0 stays 0', async () => {
    const data = await withPool(listHandler(), () => vendorTurnList({ ...range, minPieces: 0 }));
    const byVendor = Object.fromEntries(data.rows.map((row) => [row.vendor, row]));
    for (const field of ['stockValue', 'valueLifetime', 'valueWindow', 'avgAgeToday',
        'sellThroughPct', 'turnPctPerMonth', 'stuckPct', 'deadStockPct']) {
        assert.equal(byVendor['MISSING CO'][field], null, `missing ${field} is null, not 0`);
        assert.equal(byVendor['ZERO CO'][field], 0, `a reported ${field} of 0 stays 0`);
    }
    assert.equal(byVendor['MISSING CO'].monthsRel, null, 'no first arrival: the relationship is unknown, not 1 month');
    assert.equal(byVendor['ZERO CO'].monthsRel, 20);
    assert.equal(byVendor['DEAD CO'].verdict, 'dead', 'the Dead verdict reaches the page');
    assert.equal(byVendor['DEAD CO'].stockValue, 800);

    /* Summary: a partial ₹ total carries its coverage; an unknown one is null. */
    assert.equal(data.summary.totalStockValue, 5800);
    assert.equal(data.summary.stockValueVendors, 3, '3 of 4 vendors have a stock value');
    assert.equal(data.summary.totalRevenue, null, 'no vendor reported revenue: null, not ₹0');
    assert.equal(data.summary.windowRevenue, 0, 'every vendor reported ₹0 in the window: a real 0');
    assert.equal(data.summary.avgTurn, null, 'no vendor qualifies for the average: null, not 0');
    assert.equal(data.summary.avgRotation, null);
    assert.equal(data.summary.countDead, 1);
});

test('each verdict bucket carries its count and ₹ stuck at once, with coverage when partial', async () => {
    const data = await withPool(listHandler(), () => vendorTurnList({ ...range, minPieces: 0 }));
    assert.deepEqual(data.summary.buckets, {
        all:   { count: 4, stuckRs: 5800, stuckKnown: 3 },
        green: { count: 1, stuckRs: 5000, stuckKnown: 1 },
        /* An empty bucket has nothing stuck: a known ₹0. */
        amber: { count: 0, stuckRs: 0, stuckKnown: 0 },
        /* A ₹0 that is known stays ₹0, even beside an unknown member. */
        red:   { count: 2, stuckRs: 0, stuckKnown: 1 },
        /* No member reported a value: unknown, never ₹0. */
        dead:  { count: 1, stuckRs: null, stuckKnown: 0 },
    });
    const { all, ...verdicts } = data.summary.buckets;
    assert.equal(Object.values(verdicts).reduce((sum, bucket) => sum + bucket.count, 0), all.count,
        'the four verdict buckets are disjoint and add up to All');
});

test('the buckets read every verdict while the list honours the verdict filter', async () => {
    const calls = await withPool(listHandler([deadRow]), async (seen) => {
        await vendorTurnList({ ...range, minPieces: 0, verdicts: ['dead'] });
        return seen;
    });
    const summaryCall = calls.find(({ sql }) => /AS vendor_count/.test(sql));
    const rowsCall = calls.find(({ sql }) => /SELECT \*\s+FROM labelled/.test(sql));
    const where = (sql) => sql.slice(sql.lastIndexOf('FROM labelled'));
    assert.doesNotMatch(where(summaryCall.sql), /verdict = ANY/, 'the summary WHERE keeps every verdict (the tiles)');
    assert.match(summaryCall.sql, /COUNT\(\*\) FILTER \(WHERE verdict = ANY\(\$4::text\[\]\)\)::int\s+AS vendor_count/,
        'the list total honours the verdict filter');
    assert.match(summaryCall.sql, /AS bucket_all_count/);
    assert.match(where(rowsCall.sql), /AND verdict = ANY\(\$4::text\[\]\)/, 'the rows honour the verdict filter');
    assert.deepEqual(summaryCall.params, [range.from, range.to, 0, ['dead']]);
    assert.deepEqual(rowsCall.params.slice(0, 4), [range.from, range.to, 0, ['dead']]);
});

test('the controller accepts the Dead verdict; all four verdicts are no filter', async () => {
    for (const [verdicts, expected] of [
        ['dead', ['dead']],
        ['red,dead', ['red', 'dead']],
        ['green,amber,red,dead', ['green', 'amber', 'red', 'dead']],
        ['DEAD,bogus', ['dead']],
    ]) {
        const calls = await withPool(listHandler(), async (seen) => {
            const { res, state } = harness();
            await getVendorTurn({ user: { role: 'super_admin', branch_ids: [] }, query: { ...range, verdicts } }, res);
            assert.equal(state.status, 200, JSON.stringify(state.body));
            assert.deepEqual(state.body.verdicts, expected);
            assert.ok(state.body.summary.buckets.dead, 'the Dead bucket is in the response');
            assert.deepEqual(state.body.stockCoverage, {
                eligibleShowrooms: 2, coveredShowrooms: 1, missingShowrooms: [{ id: 13, code: 'N18' }], complete: false,
            }, 'the page banner still gets the missing showroom');
            return seen;
        });
        const summaryCall = calls.find(({ sql }) => /AS vendor_count/.test(sql));
        const filtered = expected.length < 4;
        assert.equal(/verdict = ANY/.test(summaryCall.sql), filtered, `${verdicts}: filtered=${filtered}`);
        assert.deepEqual(summaryCall.params, filtered ? [range.from, range.to, 50, expected] : [range.from, range.to, 50]);
    }
});

test('every nullable sort parks unreported figures last', async () => {
    for (const [sortBy, column] of [
        ['stockvalue', 'stock_value'], ['revenue', 'value_lifetime'], ['window', 'value_window'],
        ['sellthru', 'sell_through_pct'], ['turn', 'turn_pct_per_month'], ['stuck', 'stuck_pct'],
        ['dead', 'dead_stock_pct'], ['rotation', 'avg_rotation_days'], ['relationship', 'months_rel'],
    ]) {
        const calls = await withPool(listHandler(), async (seen) => {
            await vendorTurnList({ ...range, sortBy });
            return seen;
        });
        const rowsCall = calls.find(({ sql }) => /SELECT \*\s+FROM labelled/.test(sql));
        assert.match(rowsCall.sql, new RegExp(`ORDER BY ${column} (DESC|ASC) NULLS LAST`), `${sortBy} sorts nulls last`);
    }
});

test('the workbook leaves an unreported figure blank, keeps a measured 0, and names the Dead verdict', async () => {
    const file = await withPool(listHandler(), () => vendorTurnExportXlsx({
        ...range, user: { role: 'admin' }, minPieces: 0, generatedAt: new Date('2026-09-24T06:30:00Z'),
    }));
    const book = XLSX.read(file.buffer, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(book.Sheets.Overall, { header: 1, raw: true, defval: null });
    const head = rows[0];
    const rowOf = (vendor) => rows.find((row) => row[0] === vendor);
    const cell = (vendor, header) => {
        const column = head.indexOf(header);
        assert.ok(column >= 0, `column ${header}`);
        return rowOf(vendor)[column];
    };
    for (const header of ['Stuck capital (₹)', 'Sell-through %', "Turn % / month (Sir's formula)", 'Dead stock %',
        'Stuck %', 'Avg age — current stock', 'Lifetime revenue (₹)', 'Revenue in window (₹)']) {
        assert.equal(cell('MISSING CO', header), null, `unreported ${header} is a blank cell, not 0`);
        assert.equal(cell('ZERO CO', header), 0, `a measured ${header} of 0 is written as 0`);
    }
    assert.equal(cell('DEAD CO', 'Verdict'), 'Dead');
    assert.equal(cell('MISSING CO', 'Verdict'), 'Slow');
    const info = new Map(XLSX.utils.sheet_to_json(book.Sheets['Report info'], { header: 1, raw: true }).slice(1));
    assert.equal(info.get('Verdict buckets (Overall sheet filters, every verdict)'),
        'All: 4 vendors, ₹5,800 stuck (3 of 4 vendors have a stock value) · Fast: 1 vendor, ₹5,000 stuck · '
        + 'OK: 0 vendors, ₹0 stuck · Slow: 2 vendors, ₹0 stuck (1 of 2 vendors have a stock value) · '
        + 'Dead: 1 vendor, ₹ stuck not reported');
    assert.match(info.get('Blank cells'), /not zero/);
    assert.equal(cell('MISSING CO', 'Relationship (months)'), null, 'no first arrival: the relationship is a blank cell');
    assert.equal(cell('ZERO CO', 'Relationship (months)'), 20);
    /* The page's missing-showroom banner reaches the workbook. */
    assert.match(info.get('Stock snapshot coverage'),
        /^1 of 2 active showrooms are in the latest stock snapshot; missing: N18\. Their stock is not in In stock, Stuck capital/);
    assert.match(info.get('Verdict with blank figures'), /nothing net received shows Slow/);
    assert.match(info.get('Verdict names'), /Fast, OK, Slow and Dead/);
});
