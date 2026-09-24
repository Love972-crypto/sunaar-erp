import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';

import { invalidateRoster, rosterFor, sellingRosterFor } from '../src/services/branchRoster.service.js';
import { listBranches } from '../src/services/targets.service.js';
import { reportingSelection } from '../src/services/reportingScope.service.js';
import { pool } from '../src/config/db.js';

const admin = { role: 'super_admin', branch_ids: null };

const ROWS = [
    { id: 1, code: 'JMI', name: 'JMI', city: null, active_since: '2026-07-19', sells: true },
    { id: 2, code: 'KHO', name: 'Central warehouse', city: null, active_since: '2026-01-01', sells: false },
    { id: 3, code: 'N18', name: 'N18', city: null, active_since: '2026-08-15', sells: true },
];

test('listBranches omits warehouses; roster still includes them', async (t) => {
    const original = pool.query;
    t.after(() => { pool.query = original; invalidateRoster(); });
    invalidateRoster();

    pool.query = async (sql, params) => {
        assert.match(String(sql), /FROM core\.v_active_branches/i);
        if (/sells = TRUE/i.test(sql) && !/SELECT id, code, name, city, active_since, sells/i.test(sql)) {
            return { rows: ROWS.filter((row) => row.sells), rowCount: 2 };
        }
        if (/AND sells = TRUE/i.test(sql)) {
            return { rows: ROWS.filter((row) => row.sells), rowCount: 2 };
        }
        return { rows: ROWS, rowCount: ROWS.length };
    };

    const targets = await listBranches(admin);
    assert.deepEqual(targets.map((row) => row.code), ['JMI', 'N18']);
    assert.ok(!targets.some((row) => row.code === 'KHO'), 'KHO is absent from targets');

    invalidateRoster();
    const stock = await rosterFor(admin);
    assert.deepEqual(stock.map((row) => row.code), ['JMI', 'KHO', 'N18']);
    assert.equal(stock.find((row) => row.code === 'KHO').sells, false);

    const selling = await sellingRosterFor(admin);
    assert.deepEqual(selling.map((row) => row.code), ['JMI', 'N18']);
});

test('reportingSelection sellingOnly drops warehouses; stock keeps them', async (t) => {
    const original = pool.query;
    t.after(() => { pool.query = original; });

    pool.query = async (sql) => {
        assert.match(String(sql), /FROM core\.v_active_branches/i);
        if (/sells = TRUE/i.test(sql)) {
            return { rows: ROWS.filter((row) => row.sells) };
        }
        return { rows: ROWS };
    };

    const sales = await reportingSelection(admin, null, null, { sellingOnly: true });
    assert.deepEqual(sales.roster.map((row) => row.code), ['JMI', 'N18']);

    const stock = await reportingSelection(admin, null, null);
    assert.deepEqual(stock.roster.map((row) => row.code), ['JMI', 'KHO', 'N18']);
});
