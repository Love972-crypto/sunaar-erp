import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

// Every query is intercepted before importing either service. No DB/source I/O.
const queries = [], syncs = [];
let connects = 0, handler = null, syncFailure = null;
const pool = {
    async query(sql, params = []) {
        queries.push({ sql, params });
        if (handler) return handler(sql, params);
        if (/SELECT 1 FROM sales\.system_flags/.test(sql)) return { rows: [{ seen: 1 }], rowCount: 1 };
        if (/SELECT id, code FROM core\.branches/.test(sql)) return { rows: [{ id: 1, code: 'GBA' }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
    },
    async connect() { connects += 1; throw new Error('Replacement must not reach a write transaction.'); },
};
mock.module(new URL('../src/config/db.js', import.meta.url).href, { namedExports: { pool } });
mock.module(new URL('../src/services/sales.service.js', import.meta.url).href, { namedExports: {
    syncDate: async (date, options) => { syncs.push({ date, options }); if (syncFailure) throw syncFailure; return { success: true }; },
} });
const { replaceDay, replaceMonth } = await import('../src/services/salesStorage.service.js');
const { processHealQueue, detectAndQueueMissing } = await import('../src/services/salesHealing.service.js');
const row = (overrides = {}) => ({ INVDATE: '2026-10-09', CODE: 'GBA', INVNO: 'FIXTURE', TAGID: 'FIXTURE', QTY: 1, ...overrides });

test('empty, summary-only, malformed and wrong-window sales cannot reach a replacement transaction', async () => {
    for (const [replace, date, invalidRows] of [
        [replaceDay, '2026-10-09', [[], [{}], [row({ CODE: 'Grand Total' })], [row({ INVDATE: '2026-10-08' })]]],
        [replaceMonth, '2026-10', [[], [{}], [row({ CODE: 'Total Sale GBA' })], [row({ INVDATE: '2026-09-30' })]]],
    ]) {
        for (const rows of invalidRows) {
            await assert.rejects(replace(date, rows), { code: 'SOURCE_REPORT_INCOMPLETE', reason: 'empty-normalised-recordset' });
        }
    }
    assert.equal(connects, 0);
    assert.equal(queries.filter(({ sql }) => /^\s*DELETE FROM sales\.transactions/.test(sql)).length, 0);
    assert.equal(queries.filter(({ sql }) => /^\s*UPDATE sales\.sync_log/.test(sql)).length, 0);
});

test('positive observed-only snapshots and failed source pulls remain pending beyond the old attempt cap', async () => {
    for (const scenario of [{ source: 'observed:report-recovery', failure: null },
        { source: 'manual-observed-recovery', failure: null },
        { source: 'legacy-success', failure: new Error('Source unavailable') }]) {
        queries.length = 0;
        syncFailure = scenario.failure;
        handler = (sql) => {
            if (/FROM sales\.branch_day_sync s/.test(sql)) {
                assert.match(sql, /COALESCE\(s\.last_source,''\) NOT ILIKE '%observed%'/);
                assert.match(sql, /s\.last_sync_at >= q\.last_attempt_at/);
            }
            if (/SELECT q\.sale_date/.test(sql)) return { rows: [{ sale_date: '2026-10-09', branch_code: 'GBA', attempt_count: 20 }], rowCount: 1 };
            if (/SELECT COALESCE\(value_total/.test(sql)) return { rows: [{ v: '123.00', last_source: scenario.source }], rowCount: 1 };
            return { rows: [], rowCount: 0 };
        };
        try {
            const result = await processHealQueue();
            assert.equal(result.healed, 0); assert.equal(result.stuck, 0); assert.equal(result.stillPending, 1);
            const changed = queries.filter(({ sql }) => /UPDATE sales\.branch_heal_queue/.test(sql) && !/FROM sales\.branch_day_sync s/.test(sql));
            assert.equal(changed.length, 1);
            assert.match(changed[0].sql, /next_attempt_at/);
            assert.equal(changed[0].params[3], 1440);
        } finally { handler = null; syncFailure = null; }
    }
});

test('sales healer keeps the queued business date unchanged in UTC and India runtimes', async () => {
    const previousTz = process.env.TZ;
    handler = (sql) => {
        if (/SELECT q\.sale_date/.test(sql)) {
            assert.match(sql, /q\.sale_date::text AS sale_date/);
            return { rows: [{ sale_date: '2026-10-09', branch_code: 'GBA', attempt_count: 0 }], rowCount: 1 };
        }
        if (/SELECT COALESCE\(value_total/.test(sql)) return { rows: [{ v: '123.00' }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
    };
    try {
        for (const timezone of ['UTC', 'Asia/Kolkata']) {
            process.env.TZ = timezone; queries.length = 0; syncs.length = 0;
            assert.equal((await processHealQueue()).healed, 1);
            assert.deepEqual(syncs, [{ date: '2026-10-09', options: { source: 'auto-heal' } }]);
            const dateQueries = queries.filter(({ params }) => params[1] === 'GBA');
            assert.equal(dateQueries.length, 2);
            assert.ok(dateQueries.every(({ params }) => params[0] === '2026-10-09'));
        }
    } finally {
        handler = null;
        if (previousTz === undefined) delete process.env.TZ; else process.env.TZ = previousTz;
    }
});

test('source-certified empty Sales snapshots are excluded from gap detection and eligible for reaping',async()=>{
    queries.length=0;
    handler=sql=>{
        if(/WITH active_branches/.test(sql))assert.match(sql,/value_total, 0\) = 0 AND COALESCE\(s\.last_source,''\) <> 'verified-report-sync'/);
        if(/FROM sales\.branch_day_sync s/.test(sql))assert.match(sql,/s\.value_total > 0 OR s\.last_source='verified-report-sync'/);
        return {rows:[],rowCount:0};
    };
    try{await detectAndQueueMissing();await processHealQueue();}
    finally{handler=null;}
    assert.ok(queries.some(({sql})=>/WITH active_branches/.test(sql)));
});
