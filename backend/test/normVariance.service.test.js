import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import {
    buildProductNormOveragesXlsx,
    buildProductNormShortagesXlsx,
    getProductNormOverages,
    getProductNormShortages,
} from '../src/services/norm.service.js';
import { slabContainsSql } from '../src/services/normSlab.rules.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import stockRouter from '../src/routes/stock.routes.js';

after(async () => {
    await pool.end().catch(() => {});
});

const emptyCoverage = {
    eligibleShowrooms: 0,
    coveredShowrooms: 0,
    missingShowrooms: [],
    complete: true,
};

const emptySummary = (metricKey) => ({
    affectedCells: 0,
    affectedShowrooms: 0,
    affectedProducts: 0,
    [metricKey]: 0,
    normPcs: 0,
    actualPcs: 0,
    normWeight: 0,
    actualWeight: 0,
});

const rowsOf = (rows) => ({ rows, rowCount: rows.length });
const fixtureBranch = (id, name = 'Fixture') => ({ id, code: `BR${id}`, name, active_since: '2020-01-01' });
const ROSTER_SQL = /FROM core\.v_active_branches\s+WHERE is_active = TRUE AND \(\$1::boolean OR id = ANY\(\$2::int\[\]\)\)/;
const REPORT_SQL = /WITH scoped_branches AS/i;

/* The variance report reads one REPEATABLE READ READ ONLY snapshot on a pool
   client: the active roster (is_active = TRUE), the stock source proof, the
   canonical stock columns (Product, NW, Carat) and one report statement. No
   audit table is available here, so no showroom is proven complete and the
   covered-showroom parameter is empty. Every other statement fails the test. */
const withMockedVarianceQuery = async (result, run, { roster = [] } = {}) => {
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    const calls = [];
    const query = async (sql, params = []) => {
        const text = String(sql);
        calls.push({ sql: text, params });
        if (/^(BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY|COMMIT|ROLLBACK)$/.test(text)) return rowsOf([]);
        if (ROSTER_SQL.test(text)) {
            const [unrestricted, ids] = params;
            return rowsOf(roster.filter((branch) => unrestricted || ids.includes(branch.id)));
        }
        if (/to_regclass\('audit\.stock_order_events'\)/.test(text)) return rowsOf([{ available: false }]);
        if (/FROM inventory\.stock_snapshots ss WHERE ss\.snapshot_date=\$1::date AND ss\._branch_id=ANY/.test(text)) return rowsOf([]);
        if (/information_schema\.columns/i.test(text) && /table_name = 'stock_snapshots'/.test(text)) {
            return rowsOf([{ column_name: 'Product' }, { column_name: 'NW' }, { column_name: 'Carat' }]);
        }
        if (REPORT_SQL.test(text)) return rowsOf([result]);
        throw new Error(`Unexpected SQL in norm variance test: ${text.slice(0, 120)}`);
    };
    pool.connect = async () => ({ query, release() {} });
    pool.query = async (sql) => {
        throw new Error(`The variance report must read through its snapshot client: ${String(sql).slice(0, 120)}`);
    };
    try {
        return await run(calls);
    } finally {
        pool.connect = originalConnect;
        pool.query = originalQuery;
    }
};

test('below report remains positive-norm-only, branch-scoped, and fixed at PAGINATION_PAGE_SIZE records', async () => {
    const result = {
        coverage: {
            eligibleShowrooms: 2,
            coveredShowrooms: 1,
            missingShowrooms: [{ branchId: 8, branchCode: 'BR8', branchName: 'Missing' }],
            complete: false,
        },
        summary: {
            affectedCells: 1,
            affectedShowrooms: 1,
            affectedProducts: 1,
            shortagePcs: 3,
            normPcs: 5,
            actualPcs: 2,
            normWeight: 20,
            actualWeight: 8,
        },
        total: 1,
        rows: [{ shortagePcs: 3, differencePcs: -3 }],
    };

    await withMockedVarianceQuery(result, async (calls) => {
        const response = await getProductNormShortages({
            user: { role: 'manager', branch_ids: [7], branch_id: 99 },
            cat: 'gold-plain',
            date: '2026-07-21',
            page: 2,
            perPage: 1,
        });
        const main = calls.find(({ sql }) => REPORT_SQL.test(sql));
        const roster = calls.find(({ sql }) => ROSTER_SQL.test(sql));

        assert.equal(calls[0].sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        assert.deepEqual(roster.params, [false, [7]], 'the roster is the viewer\'s active showrooms');
        assert.ok(main);
        assert.match(main.sql, /FROM inventory\.stock_norm_values v/);
        assert.match(main.sql, /AND v\.norm_pcs > 0/);
        assert.match(main.sql, /WHERE actual_pcs < norm_pcs/);
        assert.match(main.sql, /AS "shortagePcs"/);
        assert.doesNotMatch(main.sql, /AS "excessPcs"/);
        assert.match(main.sql, /\$3::boolean OR b\.id = ANY\(\$4::int\[\]\)/);
        assert.match(main.sql, /eb\.branch_id = ANY\(\$6::int\[\]\)/, 'covered showrooms are the proven-complete ids');
        assert.deepEqual(main.params, ['gold-plain', '2026-07-21', false, [7], '', [], PAGINATION_PAGE_SIZE, PAGINATION_PAGE_SIZE]);
        assert.equal(response.perPage, PAGINATION_PAGE_SIZE);
        assert.equal(response.pages, 1);
        assert.equal(response.summary.shortagePcs, 3);
        assert.equal(Object.hasOwn(response.summary, 'excessPcs'), false);
        assert.deepEqual(response.coverage, {
            ...result.coverage,
            missingShowrooms: [{ branchId: 8, branchCode: 'BR8', branchName: 'Missing', state: 'missing' }],
        });
        assert.equal(calls.at(-1).sql, 'COMMIT');
    }, { roster: [fixtureBranch(7, 'Scoped'), fixtureBranch(8, 'Missing')] });
});

test('above report uses explicit zero-capable norm rows and strict greater-than semantics', async () => {
    const result = {
        coverage: emptyCoverage,
        summary: emptySummary('excessPcs'),
        total: 0,
        rows: [],
    };

    await withMockedVarianceQuery(result, async (calls) => {
        const response = await getProductNormOverages({
            user: { role: 'manager', branch_ids: [], branch_id: 9 },
            cat: 'pjws',
            date: '2026-07-21',
            page: 3,
            perPage: 500,
        });
        const main = calls.find(({ sql }) => REPORT_SQL.test(sql));

        assert.ok(main);
        assert.match(main.sql, /FROM inventory\.stock_norm_values v/,
            'missing norm rows must not be synthesized by a slab × branch cross join');
        assert.match(main.sql, /AND v\.norm_pcs >= 0/);
        assert.match(main.sql, /WHERE actual_pcs > norm_pcs/);
        assert.doesNotMatch(main.sql, /WHERE actual_pcs >= norm_pcs/);
        assert.match(main.sql, /\(actual_pcs - norm_pcs\)::int AS "excessPcs"/);
        assert.ok(main.sql.includes(slabContainsSql('stock.item_weight', 'ec', 'ec.is_top')),
            'slab boundaries follow the shared capacity rule: [min,max), the top slab also owns its maximum');
        assert.deepEqual(main.params, ['pjws', '2026-07-21', false, [9], '', [], PAGINATION_PAGE_SIZE, 2 * PAGINATION_PAGE_SIZE]);
        assert.equal(response.perPage, PAGINATION_PAGE_SIZE);
        assert.equal(response.total, 0);
        assert.equal(response.pages, 0);
        assert.equal(response.summary.excessPcs, 0);
    }, { roster: [fixtureBranch(9)] });
});

test('above workbook has the required sheets, filename, numeric excess, and formula-safe text', async () => {
    const row = {
        _key: '7:10:20',
        branchId: 7,
        branchCode: 'BR7',
        branchName: '@Unsafe Showroom',
        productId: 10,
        product: '=1+1',
        slabId: 20,
        minWeight: 0,
        maxWeight: 5,
        slabLabel: '0–5 g',
        normPcs: 0,
        actualPcs: 2,
        excessPcs: 2,
        differencePcs: 2,
        actualWeight: 4.5,
        avgWeight: 2,
        normWeight: 0,
        unit: 'g',
    };
    const result = {
        coverage: { ...emptyCoverage, eligibleShowrooms: 1, coveredShowrooms: 1 },
        summary: {
            affectedCells: 1,
            affectedShowrooms: 1,
            affectedProducts: 1,
            excessPcs: 2,
            normPcs: 0,
            actualPcs: 2,
            normWeight: 0,
            actualWeight: 4.5,
        },
        total: 1,
        rows: [row],
    };

    await withMockedVarianceQuery(result, async (calls) => {
        const output = await buildProductNormOveragesXlsx({
            user: { role: 'admin' },
            cat: 'gold-plain',
            date: '2026-07-21',
        });
        const main = calls.find(({ sql }) => REPORT_SQL.test(sql));
        assert.equal(main.params.length, 6, 'the export reads every row without LIMIT/OFFSET');
        const workbook = XLSX.read(output.buffer, { type: 'buffer' });
        assert.equal(output.filename, 'above-norm-gold-plain-2026-07-21.xlsx');
        /* W7-04 (SEC-19): every server workbook opens with its Report info sheet. */
        assert.deepEqual(workbook.SheetNames, ['Report info', 'Summary', 'Above Norm', 'By Showroom']);

        const details = XLSX.utils.sheet_to_json(workbook.Sheets['Above Norm'], {
            header: 1,
            raw: true,
        });
        const productIndex = details[0].indexOf('Product');
        const showroomIndex = details[0].indexOf('Showroom');
        const excessIndex = details[0].indexOf('Excess PCS');
        const summary = new Map(XLSX.utils.sheet_to_json(workbook.Sheets.Summary, {
            header: 1,
            raw: true,
        }));
        const byShowroom = XLSX.utils.sheet_to_json(workbook.Sheets['By Showroom'], {
            header: 1,
            raw: true,
        });
        assert.equal(details[1][productIndex], "'=1+1");
        assert.equal(details[1][showroomIndex], "'@Unsafe Showroom");
        assert.equal(details[1][excessIndex], 2);
        assert.equal(typeof details[1][excessIndex], 'number');
        assert.equal(summary.get('Excess PCS'), 2);
        assert.equal(summary.has('Shortage PCS'), false);
        assert.ok(byShowroom[0].includes('Excess PCS'));
        assert.equal(byShowroom[0].includes('Shortage PCS'), false);
    }, { roster: [fixtureBranch(7)] });
});

/* U194: the below-norm workbook, offline through the same mocked snapshot
   client: its filename, its sheets and the Norm Coverage column label (W5-04). */
test('below workbook has the required sheets, filename and the physical-gap column instead of shortage or excess', async () => {
    const row = {
        _key: '7:10:20',
        branchId: 7,
        branchCode: 'BR7',
        branchName: 'Fixture Showroom',
        productId: 10,
        product: 'RING',
        slabId: 20,
        minWeight: 0,
        maxWeight: 5,
        slabLabel: '0–5 g',
        normPcs: 5,
        actualPcs: 2,
        shortagePcs: 3,
        differencePcs: -3,
        actualWeight: 4.5,
        avgWeight: 2,
        normWeight: 10,
        unit: 'g',
    };
    const result = {
        coverage: { ...emptyCoverage, eligibleShowrooms: 1, coveredShowrooms: 1 },
        summary: {
            affectedCells: 1,
            affectedShowrooms: 1,
            affectedProducts: 1,
            shortagePcs: 3,
            normPcs: 5,
            actualPcs: 2,
            normWeight: 10,
            actualWeight: 4.5,
        },
        total: 1,
        rows: [row],
    };

    await withMockedVarianceQuery(result, async (calls) => {
        const output = await buildProductNormShortagesXlsx({
            user: { role: 'admin' },
            cat: 'gold-plain',
            date: '2026-07-21',
        });
        const main = calls.find(({ sql }) => REPORT_SQL.test(sql));
        assert.equal(main.params.length, 6, 'the export reads every row without LIMIT/OFFSET');
        assert.match(main.sql, /WHERE actual_pcs < norm_pcs/);
        assert.equal(output.filename, 'below-norm-gold-plain-2026-07-21.xlsx');
        const workbook = XLSX.read(output.buffer, { type: 'buffer' });
        assert.deepEqual(workbook.SheetNames, ['Report info', 'Summary', 'Below Norm', 'By Showroom']);
        const details = XLSX.utils.sheet_to_json(workbook.Sheets['Below Norm'], { header: 1, raw: true });
        /* W5-04: the below-norm column carries the Norm Coverage label. */
        assert.ok(details[0].includes('Physical Gap PCS (norm − stock)'));
        assert.equal(details[0].includes('Shortage PCS'), false);
        assert.equal(details[0].includes('Excess PCS'), false);
        assert.equal(details[1][details[0].indexOf('Physical Gap PCS (norm − stock)')], 3);
    }, { roster: [fixtureBranch(7)] });
});

test('norm shortage and overage lists and their exports admit exactly the stock screen roles, never bottom-tier user', () => {
    const callGuard = (guard, role) => {
        let nextCalled = false;
        const result = { status: 200 };
        const response = {
            status(code) { result.status = code; return this; },
            json() { return this; },
        };
        guard({ user: { role } }, response, () => { nextCalled = true; });
        return { ...result, nextCalled };
    };
    const findRoute = (path) => stockRouter.stack.find((layer) => layer.route?.path === path);

    for (const path of ['/norm-shortages/:cat', '/norm-overages/:cat']) {
        const layer = findRoute(path);
        assert.ok(layer, `${path} should be registered`);
        const guard = layer.route.stack[0].handle;
        /* U243: 'user' (RSO) has no stock screen, so the lists refuse it like
           their exports do (OQ-17, export = view). */
        assert.equal(callGuard(guard, 'user').status, 403);
        assert.equal(callGuard(guard, 'user').nextCalled, false);
        assert.equal(callGuard(guard, 'inventory').nextCalled, true);
        assert.equal(callGuard(guard, 'admin').nextCalled, true);
        assert.equal(callGuard(guard, 'vendor').status, 403);
    }

    for (const path of [
        '/norm-shortages/:cat/export.xlsx',
        '/norm-overages/:cat/export.xlsx',
    ]) {
        const layer = findRoute(path);
        assert.ok(layer, `${path} should be registered`);
        const guard = layer.route.stack[0].handle;
        assert.equal(callGuard(guard, 'user').status, 403);
        assert.equal(callGuard(guard, 'inventory').nextCalled, true);
        assert.equal(callGuard(guard, 'admin').nextCalled, true);
        assert.equal(callGuard(guard, 'super_admin').nextCalled, true);
    }

    const routePaths = stockRouter.stack.map((layer) => layer.route?.path).filter(Boolean);
    assert.ok(routePaths.indexOf('/norm-overages/:cat/export.xlsx')
        < routePaths.indexOf('/norm-overages/:cat'));
});

/* U053: the pre-W3-02 PostgreSQL variance test (source-proof and pool
   assumptions that no longer hold) is retired. Its unique real-SQL coverage
   of getProductNormOverages (strict greater-than, explicit zero, slab
   boundaries, a missing norm value, showroom scope and the above-norm
   workbook) runs in normGrid.postgres.test.js on a disposable database. */
