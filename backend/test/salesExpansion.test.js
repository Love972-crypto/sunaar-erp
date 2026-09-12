import test from 'node:test';
import assert from 'node:assert/strict';
import { createKittyRangeReader, createSalesExpansionService, parseKittyGrossRows, validateSalesRange } from '../src/services/salesExpansion.service.js';

const DATE = '2026-09-09';
const NOW = Date.parse('2026-09-09T06:30:00.000Z');
const ADMIN = { role: 'admin' };
const ROSTER = [
    { id: 1, code: 'BR1', name: 'Branch One', active_since: '2020-01-01' },
    { id: 2, code: 'BR2', name: 'Branch Two', active_since: '2020-01-01' },
    { id: 3, code: 'NEW', name: 'New Branch', active_since: '2026-09-05' },
    { id: 4, code: 'LATER', name: 'Future Branch', active_since: '2026-10-01' },
    { id: 5, code: 'REGISTERED', name: 'Registered Branch', active_since: null },
];
const normalize = (value) => String(value).trim().toUpperCase().replace(/^\d+\s*-\s*/, '');
const row = (branch = 'BR1', value = 100, rso = 'Person-7', accounts = 1) => ({
    BO_CODE: branch, RSO_NAME: rso, 'Plan A_NEWVALUE': value, 'Plan A_NEWACC': accounts,
    'Plan A_PREVALUE': 9999, GRANDVALUE: 99999, TOTAL_NEWVALUE: 99999,
});
const harness = ({ roster = ROSTER, aggregates = [], report = [row()] } = {}) => {
    const queries = [], reports = [];
    const service = createSalesExpansionService({
        now: () => NOW, normalizeBranchCode: normalize,
        query: async (sql, params) => {
            queries.push({ sql, params });
            if (/core\.v_active_branches/.test(sql)) return { rows: roster };
            if (/FROM sales\.transactions/.test(sql)) return { rows: aggregates };
            throw new Error('Unexpected query');
        },
        runKittyReport: async (args) => {
            reports.push(args);
            if (report instanceof Error) throw report;
            return { recordset: typeof report === 'function' ? report(args) : report };
        },
    });
    return { ...service, queries, reports };
};

test('rejects impossible, reversed and malformed ranges before any data access', async () => {
    assert.deepEqual(validateSalesRange(' 2024-02-29 ', '2024-03-01'), { from: '2024-02-29', to: '2024-03-01' });
    const h = harness();
    for (const date of ['2026-02-29', '2026-13-01', '2026-09-31', '', '09/09/2026']) {
        await assert.rejects(h.dailyShowrooms({ user: ADMIN, date }), { status: 400 });
    }
    await assert.rejects(h.kittyRange({ user: ADMIN, from: '2026-09-10', to: DATE }), { status: 400 });
    assert.equal(h.queries.length, 0);
    assert.equal(h.reports.length, 0);
});

test('unrecognized or unauthenticated roles cannot read data', async () => {
    const h = harness();
    for (const user of [undefined, { role: 'inventory' }, { role: 'vendor' }]) {
        await assert.rejects(h.kittyRange({ user, from: DATE, to: DATE }), { status: 403 });
    }
    assert.equal(h.queries.length, 0);
    assert.equal(h.reports.length, 0);
});

test('empty branch scope and user without employee identity fail closed', async () => {
    const h = harness();
    for (const user of [{ role: 'manager', branch_ids: [] }, { role: 'user', branch_ids: [1] }]) {
        const result = await h.kittyRange({ user, from: DATE, to: DATE });
        assert.equal(result.rows.length, 0);
        assert.equal(result.summary.value, null);
        assert.equal(result.summary.complete, false);
    }
    assert.equal(h.queries.length, 0);
    assert.equal(h.reports.length, 0);
});

test('unknown or inaccessible selected showroom does not fall back to all', async () => {
    const h = harness();
    for (const branchCode of ['BR2', 'UNKNOWN', "BR1' OR TRUE"]) {
        const result = await h.dailyShowrooms({ user: { role: 'manager', branch_ids: [1] }, date: DATE, branchCode });
        assert.deepEqual(result.rows, []);
        assert.equal(result.coverage.complete, false);
    }
    assert.equal(h.queries.filter(({ sql }) => /sales\.transactions/.test(sql)).length, 0);
});

test('daily showroom response keeps missing, future and registered roster entries', async () => {
    const h = harness({ aggregates: [
        { branch_id: 1, is_total: 1, value: 0, bills: 2, pieces: 3 },
        { branch_id: 1, is_total: 0, slug: 'gold-plain', value: 0, pieces: 3, net_weight: 4.25 },
    ] });
    const result = await h.dailyShowrooms({ user: ADMIN, date: DATE });
    assert.equal(result.rows.length, ROSTER.length);
    assert.equal(result.rows[0].sales.value, 0);
    assert.equal(result.rows[0].sales.coverage, true);
    assert.equal(result.rows[1].sales.value, null);
    assert.equal(result.rows[1].status, 'no-data');
    assert.equal(result.rows[3].status, 'not-open');
    assert.equal(result.rows[4].status, 'not-trading');
    assert.deepEqual(result.coverage, { complete: false, coveredShowrooms: 1, eligibleShowrooms: 3 });
    assert.deepEqual(h.queries[1].params, [DATE, [1, 2, 3]]);
    assert.ok(h.queries.every(({ sql }) => !/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER)\b/.test(sql)));
});

test('daily sums and category weights preserve signed values and genuine category zero', async () => {
    const h = harness({ aggregates: [
        { branch_id: 1, is_total: 1, value: 100.25, bills: 2, pieces: 3 },
        { branch_id: 1, is_total: 0, slug: 'diamond-jewellery', value: -20.25, pieces: 1, dmd_carat: 0.75 },
        { branch_id: 1, is_total: 0, slug: 'gold-plain', value: 120.5, pieces: 2, net_weight: 4.5 },
    ] });
    const result = await h.dailyShowrooms({ user: ADMIN, date: DATE, branchCode: 'br1' });
    const sales = result.rows[0].sales;
    assert.equal(sales.avgTicket, 50.125);
    assert.deepEqual(sales.byCategory.map((category) => category.slug), ['gold-plain', 'diamond-jewellery', 'pjws', 'others']);
    assert.equal(sales.byCategory[1].value, -20.25);
    assert.equal(sales.byCategory[1].pct, -20.2);
    assert.equal(sales.byCategory[1].weight, 0.75);
    assert.equal(sales.byCategory[1].unit, 'ct');
    assert.equal(sales.byCategory[0].pct, 120.2);
    assert.equal(sales.byCategory[2].value, 0);
    assert.equal(sales.byCategory[2].pct, 0);
    assert.equal(result.coverage.complete, true);
});

test('daily own-RSO SQL uses employee identity and complete category grouping', async () => {
    const h = harness();
    const result = await h.dailyShowrooms({ user: { role: 'user', emp_code: 'E007', branch_ids: [1] }, date: DATE });
    assert.equal(result.scope.mode, 'own-rso');
    assert.equal(result.rows.length, 1);
    assert.deepEqual(h.queries[0].params, [[1]]);
    assert.deepEqual(h.queries[1].params, [DATE, [1], 7]);
    assert.match(h.queries[1].sql, /substring\(rsoname/);
    assert.match(h.queries[1].sql, /GROUPING\(COALESCE\(_main_category, 'others'\)\)/);
    assert.match(h.queries[1].sql, /COUNT\(DISTINCT invno\)/);
});

test('daily freshness reflects the oldest covered branch snapshot, not request time', async () => {
    const h = harness({ aggregates: [
        { branch_id: 1, is_total: 1, value: 100, bills: 1, pieces: 1, synced_at: '2026-09-09T05:00:00Z' },
        { branch_id: 2, is_total: 1, value: 200, bills: 1, pieces: 1, synced_at: '2026-09-09T06:00:00Z' },
    ] });
    const result = await h.dailyShowrooms({ user: ADMIN, date: DATE });
    assert.equal(result.asOf, '2026-09-09T05:00:00.000Z');
    assert.notEqual(result.asOf, new Date(NOW).toISOString());
});

test('gross parser uses dynamic scheme NEW columns, not PRE, collection or totals', () => {
    const source = { ...row('2-BR1', '1,000.25'), 'Plan B_NEWVALUE': -100.5, 'Plan B_NEWACC': 2,
        GRANDTOTAL_NEWVALUE: 100000, ALL_SCHEMES_NEWVALUE: 100000, COLLECTION: 100000 };
    const parsed = parseKittyGrossRows([source, { ...source, RSO_NAME: 'Grand Total' }], normalize);
    assert.equal(parsed.available, true);
    assert.deepEqual(parsed.rows, [{ code: 'BR1', rsoKey: 'E:7', value: 899.75, accounts: 3 }]);
});

test('Kitty missing schema, empty results, null and malformed cells never become zero', () => {
    for (const rows of [[], [{ BO_CODE: 'BR1', RSO_NAME: 'Person-7', GRANDVALUE: 100 }]]) {
        assert.equal(parseKittyGrossRows(rows, normalize).available, false);
    }
    for (const value of [null, '', ' ', 'not-a-number', Infinity]) {
        const parsed = parseKittyGrossRows([row('BR1', value)], normalize);
        assert.equal(parsed.rows[0].value, null);
    }
    assert.equal(parseKittyGrossRows([row('BR1', 0)], normalize).rows[0].value, 0);
});

test('Kitty duplicate source rows are not counted twice and missing accounts stay unknown', () => {
    const source = row();
    delete source['Plan A_NEWACC'];
    const parsed = parseKittyGrossRows([source, source], normalize);
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].value, 100);
    assert.equal(parsed.rows[0].accounts, null);
});

test('Kitty summary is an explicitly partial available subtotal', async () => {
    const h = harness({ report: [row('BR1', 250.75), row('BR2', -50.25)] });
    const result = await h.kittyRange({ user: ADMIN, from: DATE, to: DATE });
    assert.equal(result.summary.value, 200.5);
    assert.equal(result.summary.accounts, 2);
    assert.equal(result.summary.status, 'partial');
    assert.equal(result.summary.complete, false);
    assert.equal(result.summary.coveredShowrooms, 2);
    assert.equal(result.summary.eligibleShowrooms, 3);
    assert.equal(result.rows[2].kitty.value, null);
    assert.equal(result.rows[3].kitty.status, 'not-open');
    assert.equal(result.rows[4].kitty.status, 'not-trading');
    assert.equal(result.asOf, new Date(NOW).toISOString());
});

test('Kitty true zero is covered while wholly absent/failed sources remain unavailable', async () => {
    const zero = harness({ report: [row('BR1', 0, 'Person-7', 0)] });
    const result = await zero.kittyRange({ user: ADMIN, branchCode: 'BR1', from: DATE, to: DATE });
    assert.equal(result.summary.value, 0);
    assert.equal(result.summary.complete, true);
    for (const report of [[], new Error('upstream unavailable')]) {
        const h = harness({ report });
        const unavailable = await h.kittyRange({ user: ADMIN, from: DATE, to: DATE });
        assert.equal(unavailable.summary.value, null);
        assert.equal(unavailable.summary.status, 'unavailable');
        assert.equal(unavailable.rows[0].status, 'unavailable');
    }
});

test('Kitty own-RSO scope filters private raw cache after lookup', async () => {
    const h = harness({ report: [row('BR1', 100, 'Person-7'), row('BR1', 900, 'Other-8'), row('BR2', 500, 'Person-7')] });
    const admin = await h.kittyRange({ user: ADMIN, from: DATE, to: DATE });
    const own = await h.kittyRange({ user: { role: 'user', emp_code: '007', branch_ids: [1] }, from: DATE, to: DATE });
    assert.equal(admin.summary.value, 1500);
    assert.equal(own.summary.value, 100);
    assert.equal(own.rows.length, 1);
    assert.equal(own.scope.mode, 'own-rso');
    assert.equal(h.reports.length, 1);
    assert.equal(JSON.stringify(own).includes('Other-8'), false);
});

test('Kitty opening-window clamps prevent requests before activeSince', async () => {
    const h = harness({ report: ({ fromDate }) => fromDate === '05/09/2026' ? [row('NEW', 75)] : [row('BR1', 100), row('NEW', 999)] });
    const result = await h.kittyRange({ user: ADMIN, from: '2026-09-01', to: DATE });
    assert.equal(result.rows[2].kitty.value, 75);
    assert.deepEqual(h.reports.map((args) => args.fromDate).sort(), ['01/09/2026', '05/09/2026']);
    assert.ok(h.reports.every((args) => args.toDate === '09/09/2026' && args.prematuredInstNo === 6));
});

test('Kitty never calls the SP for denied selection or a not-yet-open-only roster', async () => {
    const h = harness();
    for (const branchCode of ['UNKNOWN', 'LATER', 'REGISTERED']) {
        const result = await h.kittyRange({ user: ADMIN, from: DATE, to: DATE, branchCode });
        assert.equal(result.summary.value, null);
        assert.equal(result.summary.complete, false);
        assert.equal(result.summary.eligibleShowrooms, 0);
    }
    assert.equal(h.reports.length, 0);
});

test('Kitty source cache deduplicates in-flight reads and preserves true fetch time', async () => {
    let clock = NOW, calls = 0, release;
    const gate = new Promise((resolve) => { release = resolve; });
    const read = createKittyRangeReader({ now: () => clock, ttlMs: 60_000, runReport: async () => { calls += 1; await gate; return { recordset: [row()] }; } });
    const first = read(DATE, DATE), second = read(DATE, DATE);
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(calls, 1);
    assert.strictEqual(a, b);
    clock += 30_000;
    assert.equal((await read(DATE, DATE)).asOf, new Date(NOW).toISOString());
    assert.equal(calls, 1);
    clock += 31_000;
    await read(DATE, DATE);
    assert.equal(calls, 2);
});

test('Kitty cache bounds queued work and runs at most two distinct requests concurrently', async () => {
    let active = 0, peak = 0;
    const releases = [];
    const read = createKittyRangeReader({ maxEntries: 3, runReport: async () => {
        active += 1; peak = Math.max(peak, active);
        await new Promise((resolve) => releases.push(resolve));
        active -= 1;
        return { recordset: [] };
    } });
    const a = read('2026-09-01', DATE), b = read('2026-09-02', DATE), c = read('2026-09-03', DATE);
    await assert.rejects(read('2026-09-04', DATE), { status: 503 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(peak, 2);
    releases.splice(0).forEach((release) => release());
    await new Promise((resolve) => setImmediate(resolve));
    releases.splice(0).forEach((release) => release());
    await Promise.all([a, b, c]);
    assert.equal(peak, 2);
});

test('Kitty report failures are not cached as successful zero data', async () => {
    let calls = 0;
    const read = createKittyRangeReader({ runReport: async () => {
        calls += 1;
        if (calls === 1) throw new Error('temporary');
        return { recordset: [row()] };
    } });
    await assert.rejects(read(DATE, DATE), /temporary/);
    assert.equal((await read(DATE, DATE)).rows.length, 1);
    assert.equal(calls, 2);
});
