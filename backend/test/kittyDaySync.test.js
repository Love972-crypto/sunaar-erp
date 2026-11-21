/* Kitty day windows in the sync (kitty.service.js syncActive / syncDayWindows).
   Owner decision 24-Sep-2026 ("Haan, roz ka record lo"): every sync also runs
   the Kitty SP over today and yesterday — IST calendar days, while the server
   clock is UTC — and stores each day beside the RSO periods for FTD. A day
   failure must never fail or roll back the month/period sync.

   MSSQL and the Kitty storage writer are module mocks and the application
   pool is stubbed: nothing connects anywhere and nothing is written. The real
   storage (DELETE → INSERT per day, sync_log, CHECK) is covered by
   kittyDayWindows.postgres.test.js. The runner adds
   --experimental-test-module-mocks for this file. */
import test, { mock, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';

const spCalls = [];                 // { from, to, cutoff }
const sp = { fail: new Set(), empty: new Set(), warnings: new Set(), failedRanges: new Set(), failMonth: false };
const rowsFor = () => [
    { BO_CODE: 'CHK', RSO_NAME: 'AARZOO-153', 'BDN 20_NEWACC': 2, 'BDN 20_NEWVALUE': 40000, 'BDN 20_PREACC': 0, 'BDN 20_PREVALUE': 0 },
    { BO_CODE: 'DLK', RSO_NAME: 'MEERA-9', 'BDN 20_NEWACC': 1, 'BDN 20_NEWVALUE': 15000, 'BDN 20_PREACC': 1, 'BDN 20_PREVALUE': 5000 },
];
mock.module(new URL('../src/config/mssql.js', import.meta.url).href, { namedExports: {
    sql: { VarChar: (length) => ({ type: 'VarChar', length }), Int: 'Int' },
    resetPool: () => {},
    getPool: async () => ({
        request: () => {
            const inputs = {};
            const request = {
                on: (_name, listener) => { inputs.info = listener; return request; },
                removeListener: () => request,
                input: (name, _type, value) => { inputs[name] = value; return request; },
                execute: async () => {
                    const call = { from: inputs.FromDateInpuT, to: inputs.ToDateInput, cutoff: inputs.PreMaturedINSTNO };
                    spCalls.push(call);
                    const range = `${call.from}..${call.to}`;
                    if (call.from !== call.to && (sp.failMonth || sp.failedRanges.has(range))) throw Object.assign(new Error('JewelDB month range timed out'), { code: 'EREQUEST' });
                    if (call.from === call.to && sp.fail.has(call.from)) throw Object.assign(new Error('JewelDB timeout'), { code: 'EREQUEST' });
                    if (call.from === call.to && sp.empty.has(call.from)) return { recordset: [] };
                    if (sp.warnings.has(range)) inputs.info({ message: 'Error executing dynamic SQL: linked server login timeout expired' });
                    return { recordset: rowsFor() };
                },
            };
            return request;
        },
    }),
} });

const events = [];                  // storage calls in order
const store = { ready: true, failDayWrite: new Set(), repairs: [], windows: [], k: 1, historical: null, configError: null, missingConfig: false };
mock.module(new URL('../src/services/kittyStorage.service.js', import.meta.url).href, { namedExports: {
    DEFAULT_CUTOFF: 6,
    ensureSchema: async () => {},
    getSchemeCutoffs: async (yyyyMM) => { events.push({ kind: 'cutoffs', yyyyMM }); return { default: 6, perScheme: {} }; },
    upsertSchemes: async () => {},
    replaceMonth: async (yyyyMM, rows, options) => { events.push({ kind: 'month', yyyyMM, rows: rows.length, source: options.source }); return { yyyyMM, inserted: rows.length, deleted: 0 }; },
    replacePeriod: async (yyyyMM, window) => { events.push({ kind: 'period', yyyyMM, no: window.no }); return { inserted: 2, deleted: 0 }; },
    prunePeriodsAbove: async (yyyyMM, keep) => { events.push({ kind: 'prune', yyyyMM, keep }); },
    getStoredPeriodWindows: async () => store.windows,
    getDayRepairCandidates: async () => store.repairs,
    getHistoricalPeriodRepair: async () => store.historical,
    logWindowSyncFailure: async (key, opts) => { events.push({ kind: 'window-failed', key, ...opts }); },
    logActiveSyncOutcome: async (day, opts) => { events.push({ kind: 'cycle', day, ...opts }); },
    dayWindowStorageReady: async () => store.ready,
    replaceDay: async (day, rows, options) => {
        if (store.failDayWrite.has(day)) throw new Error('column "window_kind" does not exist');
        events.push({ kind: 'day', day, rows: rows.map((r) => [r.store_code, r.new_value_total, r.new_acc_total]), source: options.source, spCalls: options.spCalls });
        return { day, inserted: rows.length, deleted: 0 };
    },
    logDaySyncFailure: async (day, { source, error }) => { events.push({ kind: 'day-failed', day, source, error }); },
} });

/* K lookup (targets.incentive_settings) → no row → K = 1, so periods are off. */
const originalQuery = pool.query;
pool.query = async (sql) => {
    if (/targets\.incentive_settings/.test(sql)) {
        if (store.configError) { const error = store.configError; store.configError = null; throw error; }
        return { rows: store.missingConfig ? [] : [{ k: store.k }] };
    }
    throw new Error(`Unexpected SQL in the Kitty day sync test: ${String(sql).slice(0, 80)}`);
};
after(async () => { pool.query = originalQuery; await pool.end(); });

const { istDayWindows, syncActive, syncDayWindows, syncPeriodsIntraday, syncPeriods, syncMonth, syncDay } = await import('../src/services/kitty.service.js');

/* 00:15 IST on 1-Oct-2026 is 18:45 UTC on 30-Sep: today and yesterday straddle a month end. */
const MIDNIGHT_IST_OCT_1 = new Date('2026-09-30T18:45:00Z');
const dayCalls = () => spCalls.filter((c) => c.from === c.to);
const kinds = () => events.map((e) => e.kind);

beforeEach(() => {
    spCalls.length = 0; events.length = 0;
    sp.fail.clear(); sp.empty.clear(); sp.warnings.clear(); sp.failedRanges.clear(); sp.failMonth = false;
    store.ready = true; store.failDayWrite.clear(); store.repairs = []; store.windows = []; store.k = 1; store.historical = null; store.configError = null; store.missingConfig = false;
    delete process.env.KITTY_DAY_WINDOWS;
});

test('today and yesterday are IST calendar days, whatever the UTC clock says', () => {
    const at = (iso) => istDayWindows(new Date(iso));
    assert.deepEqual(at('2026-09-24T00:00:00Z'), ['2026-09-24', '2026-09-23'], 'midnight UTC is 05:30 IST, same day');
    assert.deepEqual(at('2026-09-24T18:29:59Z'), ['2026-09-24', '2026-09-23'], '23:59:59 IST');
    assert.deepEqual(at('2026-09-24T18:30:00Z'), ['2026-09-25', '2026-09-24'], '00:00 IST is already the next day, although UTC is still the 24th');
    assert.deepEqual(at('2026-09-30T18:45:00Z'), ['2026-10-01', '2026-09-30'], 'across a month end');
    assert.deepEqual(at('2025-12-31T18:30:00Z'), ['2026-01-01', '2025-12-31'], 'across a year end');
    assert.deepEqual(at('2028-02-29T20:00:00Z'), ['2028-03-01', '2028-02-29'], 'a leap day is yesterday');
});

test('every sync also records today and yesterday: the SP over one day each (from = to), after the month', async () => {
    const result = await syncActive({ source: 'midnight-cron', now: MIDNIGHT_IST_OCT_1 });
    assert.deepEqual(dayCalls().map((c) => [c.from, c.to, c.cutoff]), [['01/10/2026', '01/10/2026', 6], ['30/09/2026', '30/09/2026', 6]]);
    const days = events.filter((e) => e.kind === 'day');
    assert.deepEqual(days.map((e) => [e.day, e.source, e.spCalls]), [['2026-10-01', 'midnight-cron', 1], ['2026-09-30', 'midnight-cron', 1]]);
    assert.deepEqual(days[0].rows, [['CHK', 40000, 2], ['DLK', 15000, 1]], 'the stitched day rows reach the writer');
    /* Each day uses ITS month's cut-offs: 1-Oct is an October day. */
    const cutoffMonths = events.filter((e) => e.kind === 'cutoffs').map((e) => e.yyyyMM);
    assert.deepEqual(cutoffMonths.slice(-2), ['2026-10', '2026-09']);
    /* The month (and its period pass) ran first and is untouched by the days. */
    const firstDay = kinds().indexOf('day');
    assert.ok(kinds().indexOf('month') >= 0 && kinds().indexOf('month') < firstDay, 'month sync first');
    assert.ok(result.months.length >= 1 && result.inserted === 2 * result.months.length, 'the month totals count month rows only');
    assert.deepEqual(result.days.map((d) => [d.day, d.inserted]), [['2026-10-01', 2], ['2026-09-30', 2]]);
});

test('running the same tick again replaces the same two days (no new days, no month or period change)', async () => {
    await syncActive({ source: 'midnight-cron', now: MIDNIGHT_IST_OCT_1 });
    await syncActive({ source: 'midnight-cron', now: MIDNIGHT_IST_OCT_1 });
    assert.deepEqual(events.filter((e) => e.kind === 'day').map((e) => e.day), ['2026-10-01', '2026-09-30', '2026-10-01', '2026-09-30']);
    const prunes = events.filter((e) => e.kind === 'prune');
    assert.ok(prunes.length >= 2 && prunes.every((e) => e.keep === 0), 'K = 1 months still prune their periods exactly as before');
});

test('a failed day fetch is logged and isolated: the month stands, the other day is written, nothing throws', async () => {
    sp.fail.add('30/09/2026');
    const result = await syncActive({ source: 'midnight-cron', now: MIDNIGHT_IST_OCT_1 });
    assert.ok(events.some((e) => e.kind === 'month'), 'the month sync was written');
    assert.deepEqual(events.filter((e) => e.kind === 'day').map((e) => e.day), ['2026-10-01']);
    assert.deepEqual(events.filter((e) => e.kind === 'day-failed'), [{ kind: 'day-failed', day: '2026-09-30', source: 'midnight-cron', error: 'JewelDB timeout' }],
        'one failed sync_log row for the day, so Sync history shows it');
    assert.deepEqual(result.days.find((d) => d.day === '2026-09-30'), { day: '2026-09-30', failed: true, error: 'JewelDB timeout' });
    assert.equal(result.complete, false, 'the month stands but midnight must not certify the whole pass');
    assert.equal(events.find((event) => event.kind === 'cycle').complete, false);
});

test('a failed month sync still records the days, then fails the run with the month error (the midnight retry ladder fires)', async () => {
    sp.failMonth = true;
    await assert.rejects(syncActive({ source: 'midnight-cron', now: MIDNIGHT_IST_OCT_1 }), /JewelDB month range timed out/);
    assert.equal(events.some((e) => e.kind === 'month'), false, 'no month was written');
    assert.deepEqual(events.filter((e) => e.kind === 'day').map((e) => e.day), ['2026-10-01', '2026-09-30'],
        'the cheap one-day calls still ran, so FTD does not wait for the month');
    assert.deepEqual(spCalls.filter((c) => c.from !== c.to).map((c) => [c.from, c.to]),
        [['01/09/2026', '30/09/2026'], ['01/10/2026', '31/10/2026']], 'both active months are attempted independently');
});

test('previous-month outage does not starve the current month or its periods during grace', async () => {
    sp.failedRanges.add('01/10/2026..31/10/2026');
    store.k = 3;
    await assert.rejects(syncActive({ source: 'intraday-cron', now: new Date('2026-11-02T05:10:00Z') }), /month range timed out/);
    assert.deepEqual(events.filter((event) => event.kind === 'month').map((event) => event.yyyyMM), ['2026-11']);
    assert.deepEqual(events.filter((event) => event.kind === 'period').map((event) => [event.yyyyMM, event.no]),
        [['2026-10', 1], ['2026-10', 3], ['2026-11', 1]], 'each eligible period runs even after a failed month');
    assert.deepEqual(events.filter((event) => event.kind === 'day').map((event) => event.day), ['2026-11-02', '2026-11-01']);
    assert.deepEqual(events.find((event) => event.kind === 'cycle'), {
        kind: 'cycle', day: '2026-11-02', source: 'intraday-cron', complete: false, issues: ['2026-10: month sync failed'],
    }, 'successful current work stands while the failed previous month keeps the cycle incomplete');
});

for (const [period, firstDay, lastDay, previousDay] of [[2, '11', '20', '10'], [3, '21', '30', '20']]) {
    test(`a November monthly report timeout on P${period}'s first day still publishes that period and both IST days`, async () => {
        store.k = 3;
        store.windows = [
            { period_no: 1, period_start: '2026-11-01', period_end: '2026-11-10', row_count: 2 },
            { period_no: 2, period_start: '2026-11-11', period_end: '2026-11-20', row_count: 2 },
        ].slice(0, period - 1);
        sp.warnings.add('01/11/2026..30/11/2026');
        const now = new Date(`2026-11-${firstDay}T03:00:00Z`);
        await assert.rejects(syncActive({ source: 'intraday-cron', now }), { code: 'SOURCE_REPORT_INCOMPLETE' });

        assert.deepEqual(spCalls.map(c => [c.from, c.to]), [
            ['01/11/2026', '30/11/2026'], [`${firstDay}/11/2026`, `${lastDay}/11/2026`],
            [`${firstDay}/11/2026`, `${firstDay}/11/2026`], [`${previousDay}/11/2026`, `${previousDay}/11/2026`],
        ]);
        assert.equal(events.some(e => e.kind === 'month'), false, 'a partial monthly response cannot replace existing figures');
        assert.deepEqual(events.filter(e => e.kind === 'period'), [{ kind: 'period', yyyyMM: '2026-11', no: period }]);
        assert.deepEqual(events.filter(e => e.kind === 'day').map(e => e.day), [`2026-11-${firstDay}`, `2026-11-${previousDay}`]);
        assert.deepEqual(events.filter(e => e.kind === 'window-failed').map(e => [e.key, e.error.code]), [['2026-11', 'SOURCE_REPORT_INCOMPLETE']]);
        assert.deepEqual(events.find(e => e.kind === 'cycle'), {
            kind: 'cycle', day: `2026-11-${firstDay}`, source: 'intraday-cron', complete: false, issues: ['2026-11: month sync failed'],
        });
    });
}

test('a period with its own linked-server timeout keeps its stored figures when the monthly report also fails', async () => {
    store.k = 3;
    store.windows = [1, 2, 3].map((period, i) => ({
        period_no: period, period_start: `2026-11-${['01', '11', '21'][i]}`, period_end: `2026-11-${period * 10}`, row_count: 2,
    }));
    sp.failedRanges.add('01/11/2026..30/11/2026');
    sp.warnings.add('21/11/2026..30/11/2026');
    await assert.rejects(syncActive({ source: 'intraday-cron', now: new Date('2026-11-21T03:00:00Z') }), /JewelDB month range timed out/);
    assert.deepEqual(events.filter(e => e.kind === 'window-failed').map(e => [e.key, e.error.code]), [
        ['2026-11', 'EREQUEST'], ['2026-11#P3', 'SOURCE_REPORT_INCOMPLETE'],
    ]);
    assert.equal(events.some(e => e.kind === 'period' || e.kind === 'month'), false);
    assert.deepEqual(events.filter(e => e.kind === 'day').map(e => e.day), ['2026-11-21', '2026-11-20']);
    assert.deepEqual(events.find(e => e.kind === 'cycle').issues, ['2026-11: month sync failed', '2026-11: period sync incomplete']);
});

test('active months and cycle date use one IST clock across year end and after grace', async () => {
    let result = await syncActive({ now: new Date('2026-12-31T18:45:00Z') });
    assert.deepEqual(result.months, ['2026-12', '2027-01']);
    assert.deepEqual(events.filter((event) => event.kind === 'month').map((event) => event.yyyyMM), result.months);
    assert.equal(events.find((event) => event.kind === 'cycle').day, '2027-01-01');
    events.length = 0;
    result = await syncActive({ now: new Date('2027-01-04T00:00:00Z') });
    assert.deepEqual(result.months, ['2027-01']);
    assert.equal(events.find((event) => event.kind === 'cycle').day, '2027-01-04');
});

test('a failed day write is isolated too, and logged once (by the writer, not again by the sync)', async () => {
    store.failDayWrite.add('2026-10-01');
    const result = await syncActive({ source: 'intraday-cron', now: MIDNIGHT_IST_OCT_1 });
    assert.deepEqual(events.filter((e) => e.kind === 'day').map((e) => e.day), ['2026-09-30']);
    assert.equal(events.filter((e) => e.kind === 'day-failed').length, 0, 'replaceDay marks its own sync_log row failed');
    assert.equal(result.days[0].failed, true);
});

test('an empty SP answer for a day keeps the stored day (no replace), like months and periods', async () => {
    sp.empty.add('01/10/2026');
    const result = await syncDayWindows({ source: 'intraday-cron', now: MIDNIGHT_IST_OCT_1 });
    assert.deepEqual(events.filter((e) => e.kind === 'day').map((e) => e.day), ['2026-09-30']);
    assert.deepEqual(result[0], { day: '2026-10-01', skipped: true, reason: 'sp-empty' });
});

test('before the migration, or with KITTY_DAY_WINDOWS=off, no day SP call is made and the month still syncs', async () => {
    store.ready = false;
    const unmigrated = await syncActive({ source: 'intraday-cron', now: MIDNIGHT_IST_OCT_1 });
    assert.equal(dayCalls().length, 0, 'no SP call for a day that could not be stored');
    assert.ok(events.some((e) => e.kind === 'month'));
    assert.deepEqual(unmigrated.days.map((d) => d.reason), ['not-migrated', 'not-migrated']);

    spCalls.length = 0; events.length = 0; store.ready = true;
    process.env.KITTY_DAY_WINDOWS = 'off';
    const off = await syncActive({ source: 'intraday-cron', now: MIDNIGHT_IST_OCT_1 });
    assert.equal(dayCalls().length, 0);
    assert.deepEqual(off.days, []);
    assert.ok(events.some((e) => e.kind === 'month'));
});

test('resolved partial SP rows accompanied by failure PRINT are logged and never replace a stored day', async () => {
    sp.warnings.add('30/09/2026..30/09/2026');
    const result = await syncDayWindows({ now: MIDNIGHT_IST_OCT_1 });
    assert.equal(result.find((day) => day.day === '2026-09-30').failed, true);
    assert.deepEqual(events.filter((event) => event.kind === 'day').map((event) => event.day), ['2026-10-01']);
    assert.match(events.find((event) => event.kind === 'day-failed').error, /incomplete/);
});

test('due historical day gaps are retried beside today and yesterday, and a failure remains incomplete', async () => {
    store.repairs = ['2026-09-02', '2026-09-04'];
    sp.fail.add('02/09/2026');
    const result = await syncActive({ now: MIDNIGHT_IST_OCT_1 });
    assert.deepEqual(result.days.map((day) => day.day), ['2026-10-01', '2026-09-30', '2026-09-02', '2026-09-04']);
    assert.equal(result.complete, false);
    assert.equal(result.days[2].failed, true);
    assert.equal(result.days[3].inserted, 2);
});

test('period freshness sees a missing roster branch despite peer rows; only one due historical period runs per tick', async () => {
    store.k = 3;
    store.windows = [1, 2, 3].map((no) => ({ period_no: no, period_start: `2026-09-${no === 1 ? '01' : no === 2 ? '11' : '21'}`,
        period_end: `2026-09-${no * 10}`, row_count: 70, missing_branch_ids: [475], repair_due: true }));
    await syncPeriodsIntraday('2026-09');
    assert.deepEqual(events.filter((event) => event.kind === 'period').map((event) => event.no), [1, 3]);
    events.length = 0; store.windows[0].repair_due = false;
    await syncPeriodsIntraday('2026-09');
    assert.deepEqual(events.filter((event) => event.kind === 'period').map((event) => event.no), [2, 3]);
    events.length = 0; store.windows[1].repair_due = false;
    await syncPeriodsIntraday('2026-09');
    assert.deepEqual(events.filter((event) => event.kind === 'period').map((event) => event.no), [3], 'persistent zero-activity absences respect cooldown');
});

test('period source failures are persisted without blocking the other period attempts', async () => {
    store.k = 3; sp.failMonth = true;
    const result = await syncPeriods('2026-09');
    assert.equal(result.synced.length, 3);
    assert.ok(result.synced.every((window) => window.failed));
    assert.deepEqual(events.filter((event) => event.kind === 'window-failed').map((event) => event.key), ['2026-09#P1', '2026-09#P2', '2026-09#P3']);
    assert.equal(events.some((event) => event.kind === 'period'), false);
});

test('future period windows are not fetched or mislabelled failed by midnight closure', async () => {
    store.k = 3;
    const result = await syncPeriods('2026-11', { source: 'midnight-cron', today: '2026-11-01' });
    assert.deepEqual(spCalls.map((call) => [call.from, call.to]), [['01/11/2026', '10/11/2026']]);
    assert.deepEqual(result.synced.map((window) => window.no), [1]);
    assert.equal(events.some((event) => event.kind === 'window-failed'), false);
});

test('one old unresolved period is still attempted after an active-month failure', async () => {
    store.k = 3; sp.failMonth = true;
    store.historical = { month: '2026-08', period_no: 1, first_open_date: '2024-01-01' };
    await assert.rejects(syncActive({ now: MIDNIGHT_IST_OCT_1 }), /month range timed out/);
    assert.ok(spCalls.some((call) => call.from === '01/08/2026' && call.to === '10/08/2026'));
    assert.equal(spCalls.filter((call) => call.from.endsWith('/08/2026')).length, 1);
    assert.ok(events.some((event) => event.kind === 'window-failed' && event.key === '2026-08#P1'));
    assert.equal(events.find((event) => event.kind === 'cycle').complete, false);
});

test('configuration read failure followed by recovery cannot prune stored periods as if K were one', async () => {
    store.k = 3;
    for (const code of ['57014', '42P01', '42703']) {
        events.length = 0;
        store.configError = Object.assign(new Error('fixture settings lookup unavailable'), { code });
        await assert.rejects(syncPeriods('2026-09'), { code });
        assert.equal(events.some((event) => event.kind === 'prune'), false, 'neither timeout nor missing schema/column means disabled periods');
        await syncPeriods('2026-09');
        assert.deepEqual(events.filter((event) => event.kind === 'prune').map((event) => event.keep), [3], 'the next valid lookup keeps K=3');
    }
});

test('invalid persisted period counts cannot prune, but a successful absent configuration remains monthly mode', async () => {
    for (const k of [null, 0, -1, 2.5, 32, 'invalid']) {
        store.k = k; events.length = 0;
        await assert.rejects(syncPeriods('2026-09'), { code: 'KITTY_PERIOD_CONFIG_INVALID' });
        assert.equal(events.some((event) => event.kind === 'prune'), false);
    }
    store.missingConfig = true;
    const result = await syncPeriods('2026-09');
    assert.equal(result.reason, 'k<=1');
    assert.deepEqual(events.filter((event) => event.kind === 'prune').map((event) => event.keep), [0]);
});

test('authoritative mode blocks legacy entrypoints before source calls or log creation', async () => {
    process.env.REPORT_VERIFIED_SYNC_ENABLED = '1';
    try {
        for (const invoke of [() => syncActive(), () => syncDay('2026-10-15'), () => syncMonth('2026-10'),
            () => syncPeriods('2026-10'), () => syncPeriodsIntraday('2026-10'), () => syncDayWindows()])
            await assert.rejects(invoke(), { code: 'REPORT_LEGACY_PUBLICATION_DISABLED' });
        assert.equal(spCalls.length, 0); assert.equal(events.length, 0);
    } finally { delete process.env.REPORT_VERIFIED_SYNC_ENABLED; }
});
