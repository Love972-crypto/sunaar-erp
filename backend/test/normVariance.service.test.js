import crypto from 'node:crypto';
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

const withMockedVarianceQuery = async (result, run) => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        const text = String(sql);
        calls.push({ sql: text, params });
        if (/information_schema\.columns/i.test(text) && /item\|product\|article/i.test(text)) {
            return { rows: [{ column_name: 'Product' }], rowCount: 1 };
        }
        if (/information_schema\.columns/i.test(text) && /net_\?weight/i.test(text)) {
            return { rows: [{ column_name: 'NW' }], rowCount: 1 };
        }
        if (/WITH scoped_branches AS/i.test(text)) {
            return { rows: [result], rowCount: 1 };
        }
        throw new Error(`Unexpected SQL in norm variance test: ${text.slice(0, 120)}`);
    };
    try {
        return await run(calls);
    } finally {
        pool.query = originalQuery;
    }
};

test('below report remains positive-norm-only, branch-scoped, and fixed at 50 records', async () => {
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
        const main = calls.find(({ sql }) => /WITH scoped_branches AS/i.test(sql));

        assert.ok(main);
        assert.match(main.sql, /FROM inventory\.stock_norm_values v/);
        assert.match(main.sql, /AND v\.norm_pcs > 0/);
        assert.match(main.sql, /WHERE actual_pcs < norm_pcs/);
        assert.match(main.sql, /AS "shortagePcs"/);
        assert.doesNotMatch(main.sql, /AS "excessPcs"/);
        assert.match(main.sql, /\$3::boolean OR b\.id = ANY\(\$4::int\[\]\)/);
        assert.deepEqual(main.params, ['gold-plain', '2026-07-21', false, [7], '', 50, 50]);
        assert.equal(response.perPage, 50);
        assert.equal(response.pages, 1);
        assert.equal(response.summary.shortagePcs, 3);
        assert.equal(Object.hasOwn(response.summary, 'excessPcs'), false);
        assert.deepEqual(response.coverage, result.coverage);
    });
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
        const main = calls.find(({ sql }) => /WITH scoped_branches AS/i.test(sql));

        assert.ok(main);
        assert.match(main.sql, /FROM inventory\.stock_norm_values v/,
            'missing norm rows must not be synthesized by a slab × branch cross join');
        assert.match(main.sql, /AND v\.norm_pcs >= 0/);
        assert.match(main.sql, /WHERE actual_pcs > norm_pcs/);
        assert.doesNotMatch(main.sql, /WHERE actual_pcs >= norm_pcs/);
        assert.match(main.sql, /\(actual_pcs - norm_pcs\)::int AS "excessPcs"/);
        assert.match(main.sql, /stock\.item_weight < ec\.max_weight/);
        assert.match(main.sql, /ec\.top_rank = 1 AND stock\.item_weight = ec\.max_weight/);
        assert.match(main.sql, /ec\.min_weight = ec\.max_weight AND stock\.item_weight = ec\.max_weight/);
        assert.deepEqual(main.params, ['pjws', '2026-07-21', false, [9], '', 50, 100]);
        assert.equal(response.perPage, 50);
        assert.equal(response.total, 0);
        assert.equal(response.pages, 0);
        assert.equal(response.summary.excessPcs, 0);
    });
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

    await withMockedVarianceQuery(result, async () => {
        const output = await buildProductNormOveragesXlsx({
            user: { role: 'admin' },
            cat: 'gold-plain',
            date: '2026-07-21',
        });
        const workbook = XLSX.read(output.buffer, { type: 'buffer' });
        assert.equal(output.filename, 'above-norm-gold-plain-2026-07-21.xlsx');
        assert.deepEqual(workbook.SheetNames, ['Summary', 'Above Norm', 'By Showroom']);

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
    });
});

test('stock routes allow report viewing but keep both variance exports above bottom-tier user', () => {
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
        assert.equal(callGuard(guard, 'user').nextCalled, true);
        assert.equal(callGuard(guard, 'inventory').nextCalled, true);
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

const strictProductColumn = (client) => client.query(`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'inventory'
       AND table_name = 'stock_snapshots'
       AND column_name ~* '^(item|product|article)(_?(name|type|desc|description|category))?$'
     ORDER BY length(column_name)
     LIMIT 1
`);

const netWeightColumn = (client) => client.query(`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'inventory'
       AND table_name = 'stock_snapshots'
       AND column_name ~* '^(nw|n_?wt|net_?wt|net_?weight|netwt|wt|weight|gw|g_?wt|gross_?wt|gross_?weight)$'
     ORDER BY
        CASE
          WHEN column_name ~* '^(nw|n_?wt|net_?wt|net_?weight|netwt)$' THEN 1
          WHEN column_name ~* '^(wt|weight)$' THEN 2
          ELSE 3
        END,
        length(column_name)
     LIMIT 1
`);

const quoteIdent = (value) => `"${String(value).replace(/"/g, '""')}"`;

test('PostgreSQL variance query proves explicit zero, equality, RBAC, coverage, and slab boundaries', async (t) => {
    let client;
    try {
        client = await pool.connect();
    } catch (err) {
        t.skip(`PostgreSQL unavailable (${err.code || err.message})`);
        return;
    }

    const originalQuery = pool.query;
    const prefix = `NV${crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
    let began = false;
    try {
        await client.query('BEGIN');
        began = true;
        let productColumn = (await strictProductColumn(client)).rows[0]?.column_name;
        if (!productColumn) {
            await client.query('ALTER TABLE inventory.stock_snapshots ADD COLUMN "Product" TEXT');
            productColumn = 'Product';
        }
        let weightColumn = (await netWeightColumn(client)).rows[0]?.column_name;
        if (!weightColumn) {
            await client.query('ALTER TABLE inventory.stock_snapshots ADD COLUMN "NW" NUMERIC');
            weightColumn = 'NW';
        }
        await client.query(`
            ALTER TABLE inventory.stock_norm_slabs
                ADD COLUMN IF NOT EXISTS avg_weight NUMERIC(14,3)
        `);

        const branchRows = (await client.query(`
            INSERT INTO core.branches (code, name, city, is_active)
            VALUES ($1, 'Covered', 'Test', TRUE),
                   ($2, 'Missing Snapshot', 'Test', TRUE),
                   ($3, 'Outside Scope', 'Test', TRUE)
            RETURNING id, code, name
        `, [`${prefix}C`, `${prefix}M`, `${prefix}O`])).rows;
        const [covered, missing, outside] = branchRows;

        const insertProduct = async (suffix, { hidden = false } = {}) =>
            (await client.query(`
                INSERT INTO inventory.stock_norm_products
                    (main_category, name, is_active, is_hidden, norm_type, parent_product_id)
                VALUES ('gold-plain', $1, TRUE, $2, 'product', NULL)
                RETURNING id, name
            `, [`${suffix}_${prefix}`, hidden])).rows[0];
        const boundaryProduct = await insertProduct('=BOUNDARY', { hidden: true });
        const zeroProduct = await insertProduct('ZERO');
        const missingValueProduct = await insertProduct('MISSING_VALUE');
        const belowProduct = await insertProduct('BELOW');

        const insertSlab = async (productId, min, max, order, avg) =>
            (await client.query(`
                INSERT INTO inventory.stock_norm_slabs
                    (product_id, min_weight, max_weight, sort_order, avg_weight)
                VALUES ($1, $2, $3, $4, $5)
                RETURNING id
            `, [productId, min, max, order, avg])).rows[0].id;
        const boundaryLow = await insertSlab(boundaryProduct.id, 0, 5, 1, 4);
        const boundaryTop = await insertSlab(boundaryProduct.id, 5, 10, 2, 8);
        const zeroWidth = await insertSlab(zeroProduct.id, 15, 15, 1, 15);
        await insertSlab(missingValueProduct.id, 20, 25, 1, 22);
        const belowSlab = await insertSlab(belowProduct.id, 0, 2, 1, 1);

        await client.query(`
            INSERT INTO inventory.stock_norm_values (slab_id, branch_id, norm_pcs)
            VALUES ($1, $5, 1), ($2, $5, 1), ($3, $5, 0), ($4, $5, 2),
                   ($2, $6, 1), ($3, $7, 0)
        `, [boundaryLow, boundaryTop, zeroWidth, belowSlab,
            covered.id, missing.id, outside.id]);

        const productQ = quoteIdent(productColumn);
        const weightQ = quoteIdent(weightColumn);
        const snapshotRows = [
            [covered, boundaryProduct, 4],
            [covered, boundaryProduct, 5],
            [covered, boundaryProduct, 10],
            [covered, zeroProduct, 15],
            [covered, missingValueProduct, 22],
            [outside, zeroProduct, 15],
        ];
        for (const [branch, product, weight] of snapshotRows) {
            await client.query(`
                INSERT INTO inventory.stock_snapshots
                    (snapshot_date, _tag_id, _branch_code, _branch_id,
                     _main_category, ${productQ}, ${weightQ})
                VALUES (make_date(2098, 1, 2), $1, $2, $3, 'gold-plain', $4, $5)
            `, [`${prefix}_${branch.code}_${product.id}_${weight}`, branch.code,
                branch.id, product.name, weight]);
        }

        pool.query = client.query.bind(client);
        const actor = { role: 'manager', branch_ids: [covered.id, missing.id] };
        const below = await getProductNormShortages({
            user: actor, cat: 'gold-plain', date: '2098-01-02', perPage: 1,
        });
        const above = await getProductNormOverages({
            user: actor, cat: 'gold-plain', date: '2098-01-02', perPage: 1,
        });
        const emptyBelow = await getProductNormShortages({
            user: actor,
            cat: 'gold-plain',
            date: '2098-01-02',
            q: `${prefix}_NO_MATCH`,
        });

        assert.equal(below.perPage, 50);
        assert.equal(below.total, 1);
        assert.equal(below.rows[0].slabId, belowSlab);
        assert.equal(below.rows[0].shortagePcs, 2);
        assert.equal(emptyBelow.total, 0);
        assert.equal(emptyBelow.pages, 0);
        assert.equal(above.perPage, 50);
        assert.equal(above.total, 2);
        assert.equal(above.summary.excessPcs, 2);
        assert.ok(above.rows.every((row) => row.actualPcs > row.normPcs));
        assert.equal(above.rows.some((row) => row.slabId === boundaryLow), false,
            'actual PCS equal to norm must be excluded');
        const top = above.rows.find((row) => row.slabId === boundaryTop);
        assert.equal(top.actualPcs, 2,
            '5 belongs to the second slab and the top maximum 10 remains inclusive');
        const zero = above.rows.find((row) => row.slabId === zeroWidth);
        assert.equal(zero.normPcs, 0);
        assert.equal(zero.excessPcs, 1);
        assert.equal(above.rows.some((row) => row.productId === missingValueProduct.id), false,
            'stock without an explicit norm-value row must not imply a zero norm');
        assert.equal(above.rows.some((row) => row.branchId === outside.id), false);
        assert.deepEqual(above.coverage, {
            eligibleShowrooms: 2,
            coveredShowrooms: 1,
            missingShowrooms: [{
                branchId: missing.id,
                branchCode: missing.code,
                branchName: missing.name,
            }],
            complete: false,
        });

        const exported = await buildProductNormOveragesXlsx({
            user: actor, cat: 'gold-plain', date: '2098-01-02',
        });
        const belowExported = await buildProductNormShortagesXlsx({
            user: actor, cat: 'gold-plain', date: '2098-01-02',
        });
        const workbook = XLSX.read(exported.buffer, { type: 'buffer' });
        const belowWorkbook = XLSX.read(belowExported.buffer, { type: 'buffer' });
        assert.equal(exported.filename, 'above-norm-gold-plain-2098-01-02.xlsx');
        assert.deepEqual(workbook.SheetNames, ['Summary', 'Above Norm', 'By Showroom']);
        assert.equal(belowExported.filename, 'below-norm-gold-plain-2098-01-02.xlsx');
        assert.deepEqual(belowWorkbook.SheetNames, ['Summary', 'Below Norm', 'By Showroom']);
        const belowDetails = XLSX.utils.sheet_to_json(belowWorkbook.Sheets['Below Norm'], {
            header: 1, raw: true,
        });
        assert.ok(belowDetails[0].includes('Shortage PCS'));
        assert.equal(belowDetails[0].includes('Excess PCS'), false);
        const details = XLSX.utils.sheet_to_json(workbook.Sheets['Above Norm'], {
            header: 1, raw: true,
        });
        const productIndex = details[0].indexOf('Product');
        assert.ok(details.slice(1).some((row) => String(row[productIndex]).startsWith("'=")));
    } finally {
        pool.query = originalQuery;
        if (began) await client.query('ROLLBACK').catch(() => {});
        client.release();
    }
});
