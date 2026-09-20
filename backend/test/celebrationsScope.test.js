import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    filterOptions,
    getPhoto,
    issues,
    list,
    report,
} from '../src/services/celebrations.service.js';

/* RSO ('user') scope in Celebrations uses the canonical rsoEmpNumber rule
   (first digit run of emp_code, positive safe integer) — the same rule as
   customer follow-ups and scheme calling. Number(emp_code) used to turn
   'E42' into NaN and scope that RSO to nothing. */

const withQueries = async (handler, work) => {
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        return handler(sql, params);
    };
    try {
        await work(calls);
    } finally {
        pool.query = original;
    }
};

const emptyRows = (sql) => {
    if (/count\(\*\)::int\s+AS total/i.test(sql)) return { rows: [{ total: 0, wished: 0, celebrated: 0, pending: 0 }], rowCount: 1 };
    if (/count\(\*\)::int AS affected/i.test(sql)) return { rows: [{ affected: 0, flagged: 0, corrected: 0 }], rowCount: 1 };
    if (/count\(\*\)::int AS n FROM done/i.test(sql)) return { rows: [{ n: 0 }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
};

const rso = (emp_code) => ({ role: 'user', emp_code, branch_ids: [7] });

test('zero-padded, prefixed and numeric RSO emp codes map to the integer RSO in every celebrations read', async () => {
    for (const [code, expected] of [['09', 9], ['E42', 42], ['SJ0123', 123], [201, 201]]) {
        await withQueries(emptyRows, async (calls) => {
            await filterOptions({ user: rso(code) });
            assert.equal(calls.length, 2);
            for (const { sql, params } of calls) {
                assert.match(sql, /c\.rso_emp_code = \$1/);
                assert.deepEqual(params, [expected], `filter options for emp_code ${JSON.stringify(code)}`);
            }

            calls.length = 0;
            await list({ user: rso(code), from: '2026-07-01', to: '2026-07-22' });
            assert.equal(calls.length, 2);
            for (const { sql, params } of calls) {
                assert.match(sql, /c\.rso_emp_code = \$4/);
                assert.equal(params[3], expected);
            }

            calls.length = 0;
            await issues({ user: rso(code) });
            for (const { sql, params } of calls) {
                assert.match(sql, /c\.rso_emp_code = \$1/);
                assert.equal(params[0], expected);
            }

            calls.length = 0;
            await report({ user: rso(code), from: '2026-07-01', to: '2026-07-22' });
            for (const { sql, params } of calls) {
                assert.match(sql, /c\.rso_emp_code = \$3/);
                assert.equal(params[2], expected);
            }

            calls.length = 0;
            assert.equal(await getPhoto({ user: rso(code), id: 55 }), null);
            assert.match(calls[0].sql, /c\.rso_emp_code = \$2/);
            assert.deepEqual(calls[0].params, [55, expected]);
        });
    }
});

test('an emp code without digits scopes celebrations to nothing and binds no RSO parameter', async () => {
    for (const code of ['ABC', '', null, '0']) {
        await withQueries(emptyRows, async (calls) => {
            await filterOptions({ user: rso(code) });
            for (const { sql, params } of calls) {
                assert.match(sql, /AND 1=0/);
                assert.doesNotMatch(sql, /c\.rso_emp_code = \$/);
                assert.deepEqual(params, []);
            }

            calls.length = 0;
            const result = await list({ user: rso(code), from: '2026-07-01', to: '2026-07-22' });
            assert.equal(result.total, 0);
            for (const { sql, params } of calls) {
                assert.match(sql, /AND 1=0/);
                assert.deepEqual(params.slice(0, 3), ['2026-07-01', '2026-07-22', 2026]);
                assert.equal(params.includes(NaN), false);
            }

            calls.length = 0;
            assert.equal(await getPhoto({ user: rso(code), id: 55 }), null);
            assert.match(calls[0].sql, /AND 1=0/);
            assert.deepEqual(calls[0].params, [55]);
        });
    }
});

test('an RSO update is scope-checked with the canonical number before any write', async () => {
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.CRM_CRON_TZ || 'Asia/Kolkata' })
        .format(new Date()).slice(0, 7);
    const { update } = await import('../src/services/celebrations.service.js');

    await withQueries((sql) => {
        if (/SELECT 1 FROM crm\.customers c/i.test(sql)) return { rows: [{ '?column?': 1 }], rowCount: 1 };
        if (/INSERT INTO crm\.celebrations/i.test(sql)) {
            return { rows: [{ id: 1, call_status: 'wished', celebrated: false, notes: null, has_photo: false }], rowCount: 1 };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
    }, async (calls) => {
        await update({
            user: rso('E42'), branchId: 7, custId: '0012', celebrationDate: `${month}-01`, call_status: 'wished',
        });
        assert.match(calls[0].sql, /c\.rso_emp_code = \$3/);
        assert.deepEqual(calls[0].params, [7, '0012', 42]);
    });

    await withQueries((sql) => {
        if (/SELECT 1 FROM crm\.customers c/i.test(sql)) return { rows: [], rowCount: 0 };
        throw new Error(`Write must not run: ${sql}`);
    }, async (calls) => {
        await assert.rejects(update({
            user: rso('ABC'), branchId: 7, custId: '0012', celebrationDate: `${month}-01`, call_status: 'wished',
        }), { status: 403 });
        assert.equal(calls.length, 1);
        assert.match(calls[0].sql, /AND 1=0/);
        assert.deepEqual(calls[0].params, [7, '0012']);
    });
});
