/* No database/source connections: verify the real healer's date identity in
 * UTC and IST, including the exact month-start boundary that previously shifted. */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
const pulls = [];
mock.module(new URL('../src/config/db.js', import.meta.url).href, { namedExports: {
    pool: { query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (/SELECT q\.sale_date/.test(sql)) {
            assert.match(sql, /q\.sale_date::text AS sale_date/, 'PostgreSQL DATE must cross the driver as text');
            return { rows: [{ sale_date: '2026-10-01', branch_code: 'GBA', attempt_count: 0 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    } },
} });
mock.module(new URL('../src/services/kitty.service.js', import.meta.url).href, { namedExports: {
    syncMonth: async (month) => { pulls.push(month); },
} });
const { processHealQueue } = await import('../src/services/kittyHealing.service.js');

test('Kitty repair uses the queued month and date unchanged in UTC and Asia/Kolkata', async () => {
    const originalTz = process.env.TZ;
    try {
        for (const timezone of ['UTC', 'Asia/Kolkata']) {
            process.env.TZ = timezone; calls.length = 0; pulls.length = 0;
            const result = await processHealQueue();
            assert.deepEqual(pulls, ['2026-10']);
            assert.deepEqual(calls.filter((call) => /SELECT COALESCE|SET last_attempt_at/.test(call.sql)).map((call) => call.params[0]), ['2026-10-01', '2026-10-01']);
            assert.equal(result.stillPending, 1);
        }
    } finally {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
    }
});
