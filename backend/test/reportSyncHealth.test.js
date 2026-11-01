import test, { mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
const released = [];
let connects = 0;
let failSales = false;
let failRollback = false;
let scaleRoster = null;
let periodSettings = null;
const availability = { sales: true, sales_queue: true, sales_log: true, kitty_month: true, kitty_period: true,
    kitty_day: true, kitty_queue: true, kitty_log: true, period_config: true };
const roster = [
    { id: 1, code: 'OBS', active_since: '2020-01-01', sells: true },
    { id: 2, code: 'NONE', active_since: '2020-01-01', sells: true },
    { id: 3, code: 'NEW', active_since: '2026-10-03', sells: true },
    { id: 4, code: 'REG', active_since: null, sells: true },
    { id: 5, code: 'WHS', active_since: '2020-01-01', sells: false },
    { id: 6, code: 'FUT', active_since: '2026-10-20', sells: true },
];
const stamp = '2026-11-01 01:00:00+00';
const query = async (sql, params = []) => {
    calls.push({ sql, params });
    assert.ok(/^(BEGIN|SET LOCAL|SELECT|ROLLBACK)/.test(sql.trim()), 'audit must never mutate data/schema or invoke source procedures');
    if (sql === 'ROLLBACK' && failRollback) throw new Error('rollback failed');
    if (/^(BEGIN|SET LOCAL|ROLLBACK)/.test(sql)) return { rows: [] };
    if (/to_regclass\('sales.transactions'\)/.test(sql)) return { rows: [{ ...availability }] };
    if (/to_regclass\('integrations.sync_jobs'\)/.test(sql)) return { rows: [{ jobs: false }] };
    if (/SELECT id,code,active_since::text/.test(sql)) return { rows: (scaleRoster || roster).map((row) => ({ ...row })) };
    if (/FROM sales.transactions/.test(sql)) {
        if (failSales) throw Object.assign(new Error('fixture query failure'), { code: '57014' });
        return { rows: [
            { branch_id: 1, date: '2026-10-01', row_count: 4, last_stored_at: stamp },
            { branch_id: 1, date: '2026-10-03', row_count: 2, last_stored_at: stamp },
            { branch_id: 3, date: '2026-10-01', row_count: 99, last_stored_at: stamp }, // pre-opening facts never count
            { branch_id: 3, date: '2026-10-03', row_count: 1, last_stored_at: stamp },
        ] };
    }
    if (/MIN\(period_start\)::text AS first_day/.test(sql)) return { rows: [{ first_day: '2026-09-24' }] };
    if (/period_start::text AS date/.test(sql)) return { rows: [{ branch_id: 1, date: '2026-10-02', row_count: 2, last_stored_at: stamp }] };
    if (/FROM kitty.monthly_performance/.test(sql)) return { rows: [{ branch_id: 1, month: '2026-10', row_count: 10, last_stored_at: stamp }] };
    if (/FROM kitty.period_performance/.test(sql)) return { rows: [{ branch_id: 1, month: '2026-10', period_no: 1,
        start: '2026-10-01', start_max: '2026-10-01', end: '2026-10-10', end_max: '2026-10-10', row_count: 5, last_stored_at: stamp }] };
    if (/FROM targets.schemes/.test(sql)) return { rows: periodSettings || [{ month: '2026-10', kitty_periods_count: 3 }] };
    if (/branch_heal_queue/.test(sql)) return { rows: sql.includes('sales.branch_heal_queue')
        ? [{ branch_code: 'NONE', status: 'pending', cells: 3, oldest_date: '2026-07-01', newest_date: '2026-10-01', next_attempt_at: stamp, max_attempt_count: 2 }] : [] };
    if (/AS runs/.test(sql)) return { rows: [{ sync_kind: 'day', status: 'success', runs: 2, first_started_at: stamp, last_started_at: stamp }] };
    if (/AS reason/.test(sql)) return { rows: [{ month_key: '2026-10-01', sync_kind: 'day', target_date: '2026-10-01', status: 'failed', started_at: stamp, finished_at: stamp, reason: 'source_incomplete' }] };
    throw new Error('Unrecognized diagnostic SQL');
};
mock.module(new URL('../src/config/db.js', import.meta.url).href, { namedExports: {
    pool: { connect: async () => { connects += 1; return { query, release: (error) => released.push(error) }; } },
} });
const { getReportSyncHealth, validateReportHealthRange } = await import('../src/services/reportSyncHealth.service.js');
const options = { from: '2026-10-01', to: '2026-10-03', today: '2026-11-01' };
beforeEach(() => {
    calls.length = 0; released.length = 0; connects = 0; failSales = false; failRollback = false;
    Object.keys(availability).forEach((key) => { availability[key] = true; });
    scaleRoster = null; periodSettings = null;
});

test('range validation rejects invalid, reversed, future and over-90-day dates before opening a connection', async () => {
    for (const invalid of [{}, { ...options, from: '2026-02-30' }, { ...options, from: '2026-10-04' },
        { ...options, to: '2026-11-02' }, { ...options, from: '2026-01-01' }, { ...options, from: "2026-10-01'; DROP TABLE sales.transactions" }]) {
        await assert.rejects(getReportSyncHealth(invalid), { code: 'INVALID_REPORT_HEALTH_RANGE' });
    }
    assert.equal(connects, 0);
    assert.equal(validateReportHealthRange({ from: '2026-08-03', to: '2026-10-31', today: '2026-11-01' }).days, 90);
});

test('audit retains every active branch, respects opening dates, and row presence never becomes source proof', async () => {
    const report = await getReportSyncHealth(options);
    assert.deepEqual(report.roster, { activeBranches: 6, sellingShowrooms: 5, tradingShowrooms: 3, notTradingShowrooms: 1, notOpenShowrooms: 1, nonSellingBranches: 1 });
    assert.equal(report.sourceProofAvailable, false);
    const byCode = Object.fromEntries(report.branches.map((branch) => [branch.code, branch]));
    assert.equal(byCode.NONE.sales.daily.state, 'no_data');
    assert.deepEqual(byCode.NONE.sales.daily.missingDates, ['2026-10-01', '2026-10-02', '2026-10-03']);
    assert.equal(byCode.OBS.sales.daily.state, 'observed');
    assert.equal(byCode.OBS.sales.daily.sourceProofAvailable, false);
    assert.deepEqual(byCode.OBS.sales.daily.missingDates, ['2026-10-02']);
    assert.equal(byCode.NEW.sales.daily.eligibleDays, 1);
    assert.equal(byCode.NEW.sales.daily.observedRows, 1, 'pre-opening source rows are ignored');
    assert.equal(byCode.REG.sales.daily.state, 'not_trading');
    assert.equal(byCode.FUT.kitty.daily.state, 'not_open');
    assert.equal(byCode.WHS.kitty.daily.state, 'not_applicable');
    assert.equal(byCode.OBS.kitty.periods.length, 1, 'future periods outside selected dates are not gaps');
    assert.equal(byCode.OBS.kitty.periods[0].storedBoundsMatch, true);
    assert.equal(byCode.NONE.kitty.monthly[0].state, 'no_data');
    assert.equal(report.summary.sales.pendingCells, 3, 'older backlog is visible outside the selected range');
    assert.equal(calls[0].sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    assert.match(calls[1].sql, /statement_timeout/);
    assert.match(calls[2].sql, /lock_timeout/);
    assert.equal(calls.at(-1).sql, 'ROLLBACK');
    assert.deepEqual(released, [undefined]);
    const salesQuery = calls.find((call) => /FROM sales.transactions/.test(call.sql));
    assert.deepEqual(salesQuery.params, ['2026-10-01', '2026-10-03', [1, 2, 3]]);
    assert.doesNotMatch(salesQuery.sql, /2026-10/);
});

test('unconfigured storage is explicit, with unknown totals rather than invented zero coverage', async () => {
    availability.sales = false;
    availability.sales_queue = false;
    const report = await getReportSyncHealth(options);
    assert.equal(report.branches.find((branch) => branch.code === 'OBS').sales.daily.state, 'not_configured');
    assert.equal(report.summary.sales.observedBranchDays, null);
    assert.equal(report.summary.sales.noDataBranchDays, null);
    assert.equal(report.summary.sales.pendingCells, null);
    assert.equal(report.summary.sales.stuckCells, null);
    assert.ok(calls.every((call) => !/FROM sales.transactions/.test(call.sql)));
});

test('invalid or ambiguous period configuration is explicit and never reported as disabled capture', async () => {
    for (const values of [[null], [0], [2.5], [32], ['invalid'], [3, 3]]) {
        periodSettings = values.map((kitty_periods_count) => ({ month: '2026-10', kitty_periods_count }));
        const report = await getReportSyncHealth(options);
        assert.deepEqual(report.kittyPeriodSettings, [{ month: '2026-10', periodsCount: null, state: 'invalid_configuration' }]);
        assert.equal(report.branches[0].kitty.periods.length, 0, 'unknown geometry must not invent expected windows');
    }
});

test('query failure rolls back; a failed rollback discards the connection and preserves the original error', async () => {
    failSales = true; failRollback = true;
    await assert.rejects(getReportSyncHealth(options), { code: '57014' });
    assert.equal(calls.at(-1).sql, 'ROLLBACK');
    assert.equal(released[0]?.message, 'rollback failed');
});

test('500-showroom audit keeps every branch and batches its reads rather than querying each missing cell', async () => {
    scaleRoster = Array.from({ length: 500 }, (_, index) => ({ id: index + 1, code: `B${index + 1}`, active_since: '2020-01-01', sells: true }));
    const report = await getReportSyncHealth({ from: '2026-08-03', to: '2026-10-31', today: '2026-11-01' });
    assert.equal(report.branches.length, 500);
    assert.equal(report.summary.sales.eligibleBranchDays, 45000);
    assert.equal(report.branches.at(-1).sales.daily.missingDates.length, 90);
    assert.equal(report.branches.at(-1).kitty.daily.state, 'no_data');
    assert.ok(calls.length < 25, 'SQL query count remains constant as roster and gaps grow');
    assert.equal(connects, 1, 'one bounded consistent snapshot');
});
