/* Roster reads for the branch lookup and staff assignments (W1-05).
 *
 * core.v_active_branches has NO WHERE clause in production
 * (db/migrations/2026_08_19_branch_roster.sql); it only exposes is_active.
 * Every roster read therefore has to filter is_active = TRUE itself
 * (AGENTS.md rule 26). The fake database below applies only the filters the
 * SQL actually states, so dropping the is_active clause from a service turns
 * these tests red even without a PostgreSQL cluster. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { listAllBranches } from '../src/services/branch.service.js';
import { bulkInsertStaff, createStaff, updateStaff } from '../src/services/staff.service.js';

const ROSTER = [
    { id: 7, code: 'TEST', name: 'Trading showroom', city: 'Fixture city', is_active: true },
    { id: 9, code: 'NEW', name: 'Registered showroom', city: 'Fixture city', is_active: true },
    { id: 10, code: 'OLD', name: 'Historical showroom', city: 'Fixture city', is_active: false },
    { id: 11, code: 'CLOSED', name: 'Closed showroom', city: 'Fixture city', is_active: false },
];
const HISTORICAL_STAFF = [{ id: 301, branch_id: 10 }];

/** Rows of the production-shaped view, narrowed only by filters present in the SQL. */
const readRoster = (sql, params) => {
    let rows = ROSTER;
    if (/\bis_active\s*=\s*TRUE\b/i.test(sql)) rows = rows.filter((row) => row.is_active === true);
    if (/\b1\s*=\s*0\b/.test(sql)) rows = [];
    if (/\bid\s*=\s*ANY\(\$1(::int\[\])?\)/i.test(sql)) rows = rows.filter((row) => params[0].includes(row.id));
    else if (/\bid\s*=\s*\$1\b/i.test(sql)) rows = rows.filter((row) => row.id === params[0]);
    if (/UPPER\(code\)\s*=\s*UPPER\(\$1\)/i.test(sql)) rows = rows.filter((row) => row.code === String(params[0]).toUpperCase());
    if (/ORDER BY name ASC/i.test(sql)) rows = [...rows].sort((a, b) => a.name.localeCompare(b.name));
    return rows;
};

const fakeDatabase = (calls, { sellsColumn = false } = {}) => async (sql, params = []) => {
    calls.push({ sql, params });
    const text = String(sql).trim();
    if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(text)) return { rows: [] };
    if (/information_schema\.columns/i.test(text)) return { rows: sellsColumn ? [{ '?column?': 1 }] : [] };
    if (/FROM core\.v_active_branches/i.test(text)) return { rows: readRoster(text, params) };
    if (/FROM core\.branches WHERE id = \$1 AND UPPER\(code\) = UPPER\(\$2\)/i.test(text)) {
        return { rows: ROSTER.filter((row) => row.id === Number(params[0]) && row.code === String(params[1]).toUpperCase()).map(({ id }) => ({ id })) };
    }
    if (/FROM hr\.staff WHERE id = \$1/i.test(text)) {
        return { rows: HISTORICAL_STAFF.filter((row) => row.id === Number(params[0])).map(({ branch_id }) => ({ branch_id })) };
    }
    if (/FROM employees/i.test(text)) return { rows: [] };
    if (/^INSERT INTO staff/i.test(text)) {
        return { rowCount: 1, rows: [{ id: 501, emp_code: String(params[0]).toUpperCase(), full_name: params[1], staff_role: params[2], branch_id: params[3], is_active: true }] };
    }
    if (/^UPDATE staff/i.test(text)) {
        return { rowCount: 1, rows: [{ id: params[5], emp_code: String(params[0]).toUpperCase(), full_name: params[1], staff_role: params[2], branch_id: params[3], is_active: null }] };
    }
    // W8-05: every staff change writes one change event in its transaction.
    if (/^INSERT INTO audit\.entity_change_events/i.test(text)) return { rowCount: 1, rows: [{ id: 1 }] };
    throw new Error(`Unexpected SQL reached the roster fixture: ${text.slice(0, 80)}`);
};

const withFakeDatabase = async (work, options) => {
    const calls = [];
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const query = fakeDatabase(calls, options);
    pool.query = query;
    pool.connect = async () => ({ query, release: () => {} });
    try { await work(calls); } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
};

const rosterCalls = (calls) => calls.filter((call) => /core\.v_active_branches/i.test(call.sql));
const staffBody = { emp_code: 'NEW01', full_name: 'Fixture staff', staff_role: 'other_staff' };
const ACTOR = { sub: 1, account_type: 'admin', role: 'super_admin' };

test('branch lookup reads the canonical roster and filters is_active = TRUE in every scope', async () => {
    await withFakeDatabase(async (calls) => {
        assert.deepEqual((await listAllBranches()).map((row) => row.id), [9, 7]);
        assert.deepEqual((await listAllBranches({ ids: [9, 10] })).map((row) => row.id), [9]);
        assert.deepEqual(await listAllBranches({ ids: [10, 11] }), []);
        assert.deepEqual(await listAllBranches({ ids: [] }), []);

        const reads = rosterCalls(calls);
        assert.equal(reads.length, 4);
        for (const { sql } of reads) {
            assert.match(sql, /FROM core\.v_active_branches\s+WHERE is_active = TRUE\b/);
            assert.match(sql, /active_since::text/);
            assert.doesNotMatch(sql, /sells/);
            assert.doesNotMatch(sql, /WHERE TRUE\b/);
            assert.doesNotMatch(sql, /FROM (core\.)?branches\b/);
            assert.match(sql, /ORDER BY name ASC/);
        }
        // Scoped branch ids stay bound parameters; an empty scope never widens to all branches.
        assert.deepEqual(reads[1].params, [[9, 10]]);
        assert.match(reads[3].sql, /AND 1=0/);
        assert.deepEqual(reads[3].params, []);
    });
});

test('the showroom lookup names a warehouse once sells exists', async () => {
    await withFakeDatabase(async (calls) => {
        await listAllBranches();
        const [rosterRead] = rosterCalls(calls);
        assert.match(rosterRead.sql, /active_since::text/);
        assert.match(rosterRead.sql, /SELECT br\.sells FROM core\.branches br/);
    }, { sellsColumn: true });
});

test('new staff cannot be assigned to an inactive showroom by id or code', async () => {
    await withFakeDatabase(async (calls) => {
        for (const assignment of [{ branch_id: 10 }, { branch_id: '11' }, { branch_code: 'old' }]) {
            await assert.rejects(createStaff({ ...staffBody, ...assignment }, ACTOR),
                (error) => error.status === 422 && /active roster/.test(error.message));
        }
        assert.ok(rosterCalls(calls).length >= 3);
        for (const { sql } of rosterCalls(calls)) assert.match(sql, /\bAND is_active = TRUE\b/);
        assert.equal(calls.some((call) => /^\s*INSERT INTO staff/i.test(call.sql)), false);

        const created = await createStaff({ ...staffBody, branch_code: 'new' }, ACTOR);
        assert.equal(created.branch_id, 9);
        const byId = await createStaff({ ...staffBody, emp_code: 'NEW02', branch_id: 7 }, ACTOR);
        assert.equal(byId.branch_id, 7);
    });
});

test('an unchanged historical assignment still saves while a different inactive showroom is refused', async () => {
    await withFakeDatabase(async (calls) => {
        const edit = { emp_code: 'LEGACY01', full_name: 'Reviewed legacy staff', staff_role: 'floor_manager' };
        const keptById = await updateStaff(301, { ...edit, branch_id: 10 }, ACTOR);
        assert.equal(keptById.branch_id, 10);
        assert.equal(rosterCalls(calls).length, 0, 'the unchanged assignment needs no roster read');

        const keptByCode = await updateStaff(301, { ...edit, branch_code: 'old' }, ACTOR);
        assert.equal(keptByCode.branch_id, 10);

        await assert.rejects(updateStaff(301, { ...edit, branch_id: 11 }, ACTOR),
            (error) => error.status === 422 && /active roster/.test(error.message));
        await assert.rejects(updateStaff(301, { ...edit, branch_code: 'closed' }, ACTOR),
            (error) => error.status === 422);

        const reassigned = await updateStaff(301, { ...edit, branch_id: 9 }, ACTOR);
        assert.equal(reassigned.branch_id, 9);
        for (const { sql } of rosterCalls(calls)) assert.match(sql, /\bAND is_active = TRUE\b/);
    });
});

test('bulk staff import maps branch codes from the active roster only', async () => {
    await withFakeDatabase(async (calls) => {
        const result = await bulkInsertStaff([
            { employee_code: 'BULK01', name: 'Active assignment', branch_code: 'test', role: 'FM' },
            { employee_code: 'BULK02', name: 'Inactive assignment', branch_code: 'OLD', role: '' },
            { employee_code: 'BULK03', name: 'Closed assignment', branch_code: 'closed', role: 'Other Staff' },
        ], ACTOR);
        assert.equal(result.inserted, 1);
        assert.equal(result.skipped, 0);
        assert.deepEqual(result.errors.map((error) => error.row), [3, 4]);
        for (const error of result.errors) assert.match(error.message, /is not in the active showroom roster/);

        const [rosterRead] = rosterCalls(calls);
        assert.match(rosterRead.sql, /FROM core\.v_active_branches WHERE is_active = TRUE/);
        const inserts = calls.filter((call) => /^\s*INSERT INTO staff/i.test(call.sql));
        assert.equal(inserts.length, 1);
        assert.deepEqual(inserts[0].params, ['BULK01', 'Active assignment', 'floor_manager', 7]);
    });
});
