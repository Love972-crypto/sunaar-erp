import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { showroomsByRange, showroomsByRangeExportXlsx } from '../src/services/salesInsights.service.js';
import { exportShowroomsByRangeXlsx } from '../src/controllers/sales.controller.js';
import { stubReportingConnection } from './helpers/reportingConnection.js';

const RANGE = { from: '2000-01-01', to: '2000-01-02' };
const EMPLOYEE = { role: 'user', branch_ids: [7], emp_code: 'E42' };
const FIXTURE = [
    { branch: 7, rso: 42, category: 'gold-plain', value: 100 },
    { branch: 7, rso: 43, category: 'diamond-jewellery', value: 800 },
    { branch: 8, rso: 42, category: 'pjws', value: 500 },
];

/* Evaluate only the authorization predicates under test against isolated
 * sales from two RSOs and branches. These tests never execute SQL. */
async function withFixture(work) {
    const original = pool.query;
    // withReportingSnapshot reads through one pool.connect client; route it to this fixture.
    const restoreConnection = stubReportingConnection(pool);
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if(/SELECT id, code, name, active_since/.test(sql))return {rows:[7,8].filter(id=>params[0]==null||params[0].includes(id))
            .map(id=>({id,code:`TEST${id}`,name:`Test showroom ${id}`,active_since:'1999-01-01'}))};
        if (/SELECT id FROM core.branches/.test(sql)) return { rows: [{ id: 7 }] };
        let rows = FIXTURE;
        const arrays = [...sql.matchAll(/ss\._branch_id = ANY\(\$(\d+)::int\[\]\)/g)];
        for (const match of arrays) rows = rows.filter((r) => params[Number(match[1]) - 1].includes(r.branch));
        const branch = sql.match(/(?:WHERE|AND) (?:ss\.)?_branch_id = \$(\d+)(?!\d)/);
        if (branch) rows = rows.filter((r) => r.branch === Number(params[Number(branch[1]) - 1]));
        const rso = sql.match(/\)::int = \$(\d+)::int/);
        if (rso) rows = rows.filter((r) => r.rso === Number(params[Number(rso[1]) - 1]));
        if (/AND 1=0/.test(sql)) rows = [];
        if (/AS slug/.test(sql)) return { rows: rows.map((r) => ({
            _branch_id: r.branch, slug: r.category, value: r.value, pieces: 1,
        })) };
        const branches = [...new Set(rows.map((r) => r.branch))];
        if (/SELECT \*/.test(sql)) return { rows: branches.map((id) => {
            const sales = rows.filter((r) => r.branch === id);
            return { _branch_id: id, branch_code: `TEST${id}`, branch_name: `Test showroom ${id}`,
                active_since: '1999-01-01', coverage: true, coverage_state: 'data_present',
                value: sales.reduce((sum, r) => sum + r.value, 0), bills: sales.length, pieces: sales.length,
                avg_ticket: sales.reduce((sum, r) => sum + r.value, 0) / sales.length };
        }) };
        return { rows: [{ total: branches.length, total_value: rows.reduce((sum, r) => sum + r.value, 0),
            total_bills: rows.length, total_pieces: rows.length, observed_showrooms: branches.length,
            eligible_showrooms: branches.length, missing_showrooms: 0, registered_showrooms: 0, not_open_showrooms: 0 }] };
    };
    try { return await work(calls); } finally { pool.query = original; restoreConnection(); }
}

test('employee showroom category drill-down reconciles to their own sales, excluding another RSO and branch', async () => {
    await withFixture(async (calls) => {
        const data = await showroomsByRange({ user: EMPLOYEE, ...RANGE });
        assert.equal(data.rows.length, 1);
        assert.equal(data.rows[0].value, 100);
        assert.equal(data.rows[0].by_category.reduce((sum, c) => sum + c.value, 0), 100);
        assert.equal(data.rows[0].by_category.find((c) => c.slug === 'diamond-jewellery').value, 0);
        const child = calls.find(({ sql }) => /AS slug/.test(sql));
        assert.deepEqual(child.params, [RANGE.from, RANGE.to, [7], [7], 42]);
    });
});

test('category details use searched visible IDs while retaining the RSO scope', async () => {
    await withFixture(async (calls) => {
        const data = await showroomsByRange({ user: EMPLOYEE, ...RANGE, q: 'TEST' });
        assert.equal(data.rows[0].by_category.reduce((sum, c) => sum + c.value, 0), 100);
        const child = calls.find(({ sql }) => /AS slug/.test(sql));
        assert.deepEqual(child.params, [RANGE.from, RANGE.to, [7], [7], 42]);
        assert.match(child.sql, /ss\._branch_id = ANY\(\$3::int\[\]\)/);
    });
});

test('branch managers retain authorized whole-branch category totals', async () => {
    await withFixture(async () => {
        const data = await showroomsByRange({ user: { role: 'branch_manager', branch_ids: [7] }, ...RANGE });
        assert.equal(data.rows[0].value, 900);
        assert.equal(data.rows[0].by_category.reduce((sum, c) => sum + c.value, 0), 900);
    });
});

test('employee showroom exports enforce the same RSO category scope as the screen', async () => {
    await withFixture(async () => {
        const exported = await showroomsByRangeExportXlsx({ user: EMPLOYEE, ...RANGE });
        const workbook = XLSX.read(exported.buffer, { type: 'buffer' });
        const rows = XLSX.utils.sheet_to_json(workbook.Sheets.Overall);
        assert.equal(rows.length, 1);
        assert.equal(rows[0]['Total ₹'], 100);
        assert.equal(rows[0]['Gold ₹'], 100);
        assert.equal(rows[0]['Diamond ₹'], 0);
    });
});

test('selected-showroom XLSX endpoint forwards branch and branchCode filters through to workbook rows', async () => {
    for (const filter of [{ branchCode: 'test7' }, { branch: 'TEST7' }]) {
        await withFixture(async (calls) => {
            const res = { statusCode: 200, headers: {}, setHeader(name, value) { this.headers[name] = value; },
                status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; },
                end(buffer) { this.buffer = buffer; } };
            await exportShowroomsByRangeXlsx({ user: { role: 'super_admin' }, query: { ...RANGE, ...filter } }, res);
            assert.equal(res.statusCode, 200);
            const workbook = XLSX.read(res.buffer, { type: 'buffer' });
            const rows = XLSX.utils.sheet_to_json(workbook.Sheets.Overall);
            assert.deepEqual(rows.map((row) => row.Code), ['TEST7']);
            assert.equal(rows[0]['Total ₹'], 900);
            assert.ok(calls.some(({ params }) => params[0] === 'TEST7'));
        });
    }
});
