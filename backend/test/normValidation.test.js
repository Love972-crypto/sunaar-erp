import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { upsertValues, saveMfgValues, saveCategoryValues, createSlab, updateSlab, deleteSlab, updateProduct,
    createProduct, bulkCreateProducts, listProducts, getProductGrid, getMfgTypeGrid, listProductSuggestions,
    listMfgTypeSuggestions, buildProductNormShortagesXlsx, buildProductNormOveragesXlsx, getProductNormShortages,
    getProductNormOverages, normSlabLayout, approveNormProposal, rejectNormProposal, listNormProposals, saveSlabLayout,
    normBranchState, isNormIncrease, normChangeNeedsApproval, getCategoryGrid, NORM_PROPOSAL_EVENT,
    NORM_PROPOSAL_RESOLUTION_EVENTS } from '../src/services/norm.service.js';
import { slabContainsSql as sharedSlabContainsSql } from '../src/services/normSlab.rules.js';
import orgRoutes from '../src/routes/org.routes.js';
import { saveNormValues as saveNormValuesRoute, listNormProposals as listNormProposalsRoute, getNormGrid as getNormGridRoute,
    approveNormProposal as approveNormProposalRoute, saveNormSlabLayout as saveNormSlabLayoutRoute,
    listNormProducts as listNormProductsRoute } from '../src/controllers/org.controller.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { lockCapacityTx } from '../src/services/orderCapacity.service.js';

/* Norm writes check permission before validation (the service contract), so the
 * validation cases run as an account that may edit norms: a real account, a
 * norm-editing role and the showroom being written. Inventory may also change
 * slab structure. */
const NORM_EDITOR = Object.freeze({ role: 'inventory', account_type: 'employee', sub: 1, branch_ids: [2] });
const REASON = Object.freeze({ reason: 'Validation fixture change' });
const SLAB_ROW = Object.freeze({ id: 1, product_id: 1, min_weight: '5.000', max_weight: '10.000', sort_order: 0, avg_weight: null });

const withDatabase = async (run, existing = SLAB_ROW) => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const calls = [];
    const query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/FROM inventory\.stock_norm_slabs WHERE id = \$1 FOR UPDATE/.test(sql)) return { rows: existing ? [existing] : [], rowCount: existing ? 1 : 0 };
        if (/UPDATE inventory\.stock_norm_slabs/.test(sql)) return { rows: [{ ...existing, min_weight: params[0], max_weight: params[1], avg_weight: params[3] }], rowCount: 1 };
        if (/ROUND\(requested\.norm_value, 3\)/.test(sql)) {
            const rows = JSON.parse(params[0]).map((row) => ({ ...row, norm_value: row.norm_value.toFixed(3) }));
            return { rows, rowCount: rows.length };
        }
        return { rows: [], rowCount: 0 };
    };
    pool.query = query;
    pool.connect = async () => { calls.push({ sql: 'CONNECT' }); return { query, release() {} }; };
    try { await run(calls); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};

test('all norm writes reject invalid values instead of persisting zero or negative values', async () => {
    for (const [save, field, extra] of [[upsertValues, 'norm_pcs', {}], [saveMfgValues, 'norm_pcs', { mfg_type_id: 3 }], [saveCategoryValues, 'norm_value', { product_id: 3 }]]) {
        for (const value of ['', 'bad', -1, null, undefined, true, Infinity, ...(field === 'norm_pcs' ? [1.5, 2147483648] : [])]) {
            await withDatabase(async (calls) => {
                await assert.rejects(save([{ slab_id: 1, branch_id: 2, ...extra, [field]: value }], NORM_EDITOR, REASON), (err) => err.status === 422);
                assert.equal(calls.length, 0, 'invalid input must fail before schema helpers or writes');
            });
        }
    }
});

test('an account without norm edit rights gets the permission error before validation', async () => {
    for (const principal of [undefined, { role: 'manager', account_type: 'employee', sub: 2 }]) {
        await withDatabase(async (calls) => {
            /* The payload is invalid too: a 422 here would mean validation ran before the permission check. */
            await assert.rejects(
                saveMfgValues([{ mfg_type_id: 3, slab_id: 1, branch_id: 2, norm_pcs: -1 }], principal),
                (err) => err.status === 403 && err.code === 'MFG_EDIT_FORBIDDEN',
            );
            await assert.rejects(
                upsertValues([{ slab_id: 1, branch_id: 2, norm_pcs: -1 }], principal, REASON),
                (err) => err.status === 403 && err.code === 'NORM_EDIT_FORBIDDEN',
            );
            await assert.rejects(
                saveCategoryValues([{ product_id: 1, branch_id: 2, norm_value: -1 }], principal, REASON),
                (err) => err.status === 403 && err.code === 'NORM_EDIT_FORBIDDEN',
            );
            assert.equal(calls.length, 0, 'a forbidden write must not reach the database');
        });
    }
});

test('a role string without a real account, or a showroom outside the account, cannot write norm values', async () => {
    await withDatabase(async (calls) => {
        await assert.rejects(upsertValues([{ slab_id: 1, branch_id: 2, norm_pcs: 1 }], { role: 'inventory', branch_ids: [2] }, REASON),
            (err) => err.status === 403 && err.code === 'NORM_EDIT_FORBIDDEN');
        const manager = { role: 'branch_manager', account_type: 'employee', sub: 4, branch_ids: [3] };
        await assert.rejects(upsertValues([{ slab_id: 1, branch_id: 2, norm_pcs: 1 }], manager, REASON),
            (err) => err.status === 403 && err.code === 'NORM_BRANCH_FORBIDDEN');
        await assert.rejects(saveCategoryValues([{ product_id: 1, branch_id: 2, norm_value: 1 }], manager, REASON),
            (err) => err.status === 403 && err.code === 'NORM_BRANCH_FORBIDDEN');
        assert.equal(calls.length, 0);
    });
});

test('a bad later norm row or a repeated cell rejects the complete batch before any write', async () => {
    await withDatabase(async (calls) => {
        await assert.rejects(upsertValues([{ slab_id: 1, branch_id: 2, norm_pcs: 5 }, { slab_id: 2, branch_id: 2, norm_pcs: -1 }], NORM_EDITOR, REASON), (err) => err.status === 422);
        await assert.rejects(upsertValues([{ slab_id: 1, branch_id: 2, norm_pcs: 5 }, { slab_id: 1, branch_id: 2, norm_pcs: 6 }], NORM_EDITOR, REASON),
            (err) => err.status === 422 && err.code === 'NORM_DUPLICATE_CELL');
        assert.equal(calls.length, 0);
    });
});

test('explicit zero PCS and fractional category weight remain valid', async () => {
    await withDatabase(async (calls) => {
        assert.deepEqual(await upsertValues([{ slab_id: 1, branch_id: 2, norm_pcs: 0 }], NORM_EDITOR, REASON), { saved: 1, changed: 1, unchanged: 0 });
        assert.deepEqual(await saveCategoryValues([{ product_id: 1, branch_id: 2, norm_value: 0.125 }], NORM_EDITOR, REASON), { saved: 1, changed: 1, unchanged: 0 });
        const written = calls.filter(({ sql }) => /INSERT INTO inventory\.stock_(norm|cat_norm)_values/.test(sql)).map(({ params }) => JSON.parse(params[0])[0]);
        assert.deepEqual(written.map((row) => row.norm_pcs ?? row.norm_value), [0, '0.125']);
        assert.equal(calls.filter(({ sql }) => /INSERT INTO audit\.stock_order_events/.test(sql)).length, 2, 'each changed save is audited');
    });
});

test('malformed norm IDs are rejected instead of silently skipping rows', async () => {
    for (const badId of [0, -1, 1.5, null, '', true]) {
        await withDatabase(async (calls) => {
            await assert.rejects(upsertValues([{ slab_id: badId, branch_id: 2, norm_pcs: 1 }], NORM_EDITOR, REASON), (err) => err.status === 422);
            assert.equal(calls.length, 0);
        });
    }
});

test('partial slab edits validate against locked existing bounds and preserve the old row on failure', async () => {
    for (const patch of [{ min_weight: 11 }, { max_weight: 4 }]) {
        await withDatabase(async (calls) => {
            await assert.rejects(updateSlab(1, { ...patch, ...REASON }, NORM_EDITOR), (err) => err.status === 422);
            assert.ok(calls.some(({ sql }) => /FOR UPDATE/.test(sql)));
            assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
            assert.ok(!calls.some(({ sql }) => /UPDATE inventory\.stock_norm_slabs/.test(sql)));
        });
    }
    await withDatabase(async () => {
        const updated = await updateSlab(1, { max_weight: 12, ...REASON }, NORM_EDITOR);
        assert.equal(Number(updated.min_weight), 5);
        assert.equal(updated.max_weight, 12);
    });
});

test('missing, negative and nonfinite slab boundaries fail before SQL', async () => {
    for (const value of [null, '', -1, 'bad', Infinity]) {
        await withDatabase(async (calls) => {
            await assert.rejects(createSlab({ product_id: 1, min_weight: value, max_weight: 10, ...REASON }, NORM_EDITOR), (err) => err.status === 422);
            await assert.rejects(updateSlab(1, { max_weight: value, ...REASON }, NORM_EDITOR), (err) => err.status === 422);
            assert.equal(calls.length, 0);
        });
    }
});

test('slab averages cannot fall outside the merged interval or coerce a boolean to a number', async () => {
    for (const avg_weight of [4, 11, true]) await withDatabase(async calls => {
        await assert.rejects(createSlab({ product_id: 1, min_weight: 5, max_weight: 10, avg_weight, ...REASON }, NORM_EDITOR), error => error.status === 422);
        assert.equal(calls.length, 0);
    });
    await withDatabase(async calls => {
        await assert.rejects(updateSlab(1, { max_weight: 7, ...REASON }, NORM_EDITOR), error => error.status === 422);
        assert.equal(calls.some(call => /UPDATE inventory\.stock_norm_slabs/.test(call.sql)), false);
    }, { ...SLAB_ROW, min_weight: 5, max_weight: 10, avg_weight: 8 });
});

test('retrying a slab create after an uncertain response reuses its exact range and rejects changed values', async () => {
    const oldQuery = pool.query, oldConnect = pool.connect;
    let stored = null, inserts = 0, audits = 0;
    const query = async (sql, params = []) => {
        if (sql.includes('FROM inventory.stock_norm_products WHERE id = $1 FOR SHARE')) return { rows: [{ id: params[0] }], rowCount: 1 };
        if (sql.includes('FROM inventory.stock_norm_slabs WHERE product_id=')) return { rows: stored ? [stored] : [], rowCount: stored ? 1 : 0 };
        if (sql.includes('INSERT INTO inventory.stock_norm_slabs')) { inserts++; stored = { id: 8, product_id: params[0], min_weight: params[1], max_weight: params[2], sort_order: params[3], avg_weight: params[4] }; return { rows: [stored], rowCount: 1 }; }
        if (sql.includes('INSERT INTO audit.stock_order_events')) { audits++; return { rows: [], rowCount: 1 }; }
        return { rows: [], rowCount: 0 };
    };
    pool.query = query; pool.connect = async () => ({ query, release() {} });
    try {
        const payload = { product_id: 1, min_weight: 5, max_weight: 10, avg_weight: 7, ...REASON };
        assert.equal((await createSlab(payload, NORM_EDITOR)).id, 8);
        const { reason, ...retry } = payload;
        assert.equal((await createSlab(retry, NORM_EDITOR)).id, 8, 'a retry that changes nothing needs no reason');
        assert.equal(inserts, 1);
        assert.equal(audits, 1);
        await assert.rejects(createSlab({ ...payload, avg_weight: 8 }, NORM_EDITOR), error => error.status === 409);
        assert.equal(inserts, 1);
    } finally { pool.query = oldQuery; pool.connect = oldConnect; }
});

/* ─── W3-02: slab integrity, stranded commitments, read-only GETs ─────── */

const rowsOf = (list) => ({ rows: list, rowCount: list.length });
const PRODUCT_ROW = Object.freeze({ id: 1, main_category: 'gold-plain', name: 'RING', norm_type: 'product', parent_product_id: null,
    is_active: true, is_hidden: false, sort_order: 0, stock_turn_divisor: null });
const slabRow = (id, min, max, avg = null) => ({ id, product_id: 1, min_weight: min.toFixed(3), max_weight: max.toFixed(3), sort_order: 0,
    avg_weight: avg === null ? null : avg.toFixed(3) });
const scopeRow = (id, slabId, min, max, upperInclusive, outstanding, state = 'active') => ({ id: String(id), norm_slab_id: slabId,
    norm_product_id: 1, min_weight: min.toFixed(3), max_weight: max.toFixed(3), upper_inclusive: upperInclusive, state, outstanding_pcs: outstanding });

/* In-memory norm structure behind the shared pool: one product, its slabs and
   the capacity scopes that reference them. Every statement is logged. */
const withNormStore = async ({ slabs = [], scopes = [] } = {}, run) => {
    const originalQuery = pool.query, originalConnect = pool.connect;
    const calls = [];
    const query = async (sql, params = []) => {
        const text = String(sql);
        calls.push({ sql: text, params });
        if (/FROM inventory\.stock_norm_products WHERE id = \$1 FOR SHARE/.test(text)) return rowsOf(Number(params[0]) === 1 ? [{ id: 1 }] : []);
        if (/FROM inventory\.stock_norm_products WHERE id = \$1 FOR UPDATE/.test(text)) return rowsOf(Number(params[0]) === 1 ? [PRODUCT_ROW] : []);
        if (/FROM inventory\.stock_norm_slabs WHERE id = \$1 FOR UPDATE/.test(text)) return rowsOf(slabs.filter((slab) => slab.id === Number(params[0])));
        if (/WHERE product_id=\$1 AND min_weight=\$2 AND max_weight=\$3/.test(text)) {
            return rowsOf(slabs.filter((slab) => Number(slab.min_weight) === Number(params[1]) && Number(slab.max_weight) === Number(params[2])));
        }
        if (/WHERE product_id = \$1 AND id <> \$2/.test(text)) return rowsOf(slabs.filter((slab) => slab.id !== Number(params[1])));
        if (/FROM inventory\.order_capacity_scopes s WHERE s\.norm_slab_id = ANY/.test(text)) return rowsOf(scopes.filter((scope) => params[0].includes(scope.norm_slab_id)));
        if (/FROM inventory\.order_capacity_scopes s WHERE s\.norm_product_id = \$1/.test(text)) return rowsOf(scopes);
        if (/UPDATE inventory\.order_capacity_scopes/.test(text)) return rowsOf(params[0].map((id) => ({ id })));
        if (/INSERT INTO inventory\.stock_norm_slabs/.test(text)) {
            return rowsOf([{ id: 99, product_id: params[0], min_weight: params[1], max_weight: params[2], sort_order: params[3], avg_weight: params[4] }]);
        }
        if (/UPDATE inventory\.stock_norm_slabs/.test(text)) {
            return rowsOf([{ ...slabs.find((slab) => slab.id === Number(params[4])), min_weight: params[0], max_weight: params[1], avg_weight: params[3] }]);
        }
        if (/UPDATE inventory\.stock_norm_products/.test(text)) return rowsOf([{ ...PRODUCT_ROW, name: params[1], is_active: params[2] }]);
        if (/INSERT INTO inventory\.stock_norm_products/.test(text)) {
            const names = Array.isArray(params[1]) ? params[1] : [params[1]];
            return rowsOf(names.map((name, index) => ({ ...PRODUCT_ROW, id: 50 + index, name })));
        }
        return rowsOf([]);
    };
    pool.query = query;
    pool.connect = async () => { calls.push({ sql: 'CONNECT', params: [] }); return { query, release() {} }; };
    try { await run(calls); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};
const ran = (calls, pattern) => calls.some(({ sql }) => pattern.test(sql));
const position = (calls, pattern) => calls.findIndex(({ sql }) => pattern.test(sql));
const auditAfter = (calls) => JSON.parse(calls.find(({ sql }) => /INSERT INTO audit\.stock_order_events/.test(sql)).params[0])[0].after_state;
const TWO_SLABS = Object.freeze([slabRow(11, 0, 5, 4), slabRow(12, 5, 10, 8)]);

test('overlapping or tied slab ranges are refused with NORM_SLAB_OVERLAP before any write; touching ranges are allowed', async () => {
    await withNormStore({ slabs: TWO_SLABS }, async (calls) => {
        await assert.rejects(createSlab({ product_id: 1, min_weight: 4, max_weight: 6, avg_weight: 5, ...REASON }, NORM_EDITOR),
            (error) => error.status === 409 && error.code === 'NORM_SLAB_OVERLAP' && error.details.conflicting_slab_ids.join() === '11,12');
        assert.equal(ran(calls, /INSERT INTO inventory\.stock_norm_slabs/), false);
        assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
        assert.ok(position(calls, /pg_advisory_xact_lock/) < position(calls, /WHERE product_id = \$1 AND id <> \$2/), 'siblings are locked under the capacity gate');
    });
    await withNormStore({ slabs: TWO_SLABS }, async (calls) => {
        await assert.rejects(createSlab({ product_id: 1, min_weight: 7, max_weight: 10, avg_weight: 8, ...REASON }, NORM_EDITOR),
            (error) => error.code === 'NORM_SLAB_OVERLAP' && error.details.conflicting_slab_ids.join() === '12', 'a shared maximum ties for the top slab');
        const created = await createSlab({ product_id: 1, min_weight: 10, max_weight: 20, avg_weight: 12, ...REASON }, NORM_EDITOR);
        assert.equal(created.id, 99, '[10,20) touches [5,10) without overlapping');
    });
    await withNormStore({ slabs: [...TWO_SLABS, slabRow(13, 20, 20)] }, async () => {
        await assert.rejects(createSlab({ product_id: 1, min_weight: 10, max_weight: 20, avg_weight: 15, ...REASON }, NORM_EDITOR),
            (error) => error.code === 'NORM_SLAB_OVERLAP' && error.details.conflicting_slab_ids.join() === '13', 'a legacy exact-weight slab at the maximum is a tie');
    });
    await withNormStore({ slabs: TWO_SLABS }, async (calls) => {
        await assert.rejects(createSlab({ product_id: 1, min_weight: 10, max_weight: 10, ...REASON }, NORM_EDITOR),
            (error) => error.status === 422 && error.code === 'NORM_SLAB_ZERO_WIDTH');
        assert.equal(calls.length, 0, 'an exact-weight create fails before SQL');
        await assert.rejects(updateSlab(11, { max_weight: 6, ...REASON }, NORM_EDITOR),
            (error) => error.code === 'NORM_SLAB_OVERLAP' && error.details.conflicting_slab_ids.join() === '12');
        await assert.rejects(updateSlab(12, { min_weight: 7, max_weight: 7, ...REASON }, NORM_EDITOR),
            (error) => error.status === 422 && error.code === 'NORM_SLAB_ZERO_WIDTH');
        assert.equal(ran(calls, /UPDATE inventory\.stock_norm_slabs/), false);
    });
    await withNormStore({ slabs: [slabRow(11, 5, 5, 5)] }, async () => {
        const kept = await updateSlab(11, { avg_weight: 5, sort_order: 2, ...REASON }, NORM_EDITOR);
        assert.equal(kept.id, 11, 'a legacy exact-weight slab stays editable when its range does not change');
    });
});

test('a slab range change with outstanding commitments is refused and bounds stay; without them the scope becomes review_required', async () => {
    await withNormStore({ slabs: TWO_SLABS, scopes: [scopeRow(41, 12, 5, 10, true, 20)] }, async (calls) => {
        await assert.rejects(updateSlab(12, { max_weight: 12, ...REASON }, NORM_EDITOR), (error) => error.status === 409
            && error.code === 'NORM_SLAB_HAS_OBLIGATIONS'
            && JSON.stringify(error.details) === JSON.stringify({ scopes: [{ scope_id: 41, outstanding_pcs: 20 }] }));
        assert.equal(ran(calls, /UPDATE inventory\.stock_norm_slabs/), false);
        assert.equal(ran(calls, /UPDATE inventory\.order_capacity_scopes/), false);
    });
    await withNormStore({ slabs: TWO_SLABS, scopes: [scopeRow(41, 12, 5, 10, true, 0)] }, async (calls) => {
        await updateSlab(12, { max_weight: 12, ...REASON }, NORM_EDITOR);
        const park = calls.find(({ sql }) => /UPDATE inventory\.order_capacity_scopes/.test(sql));
        assert.match(park.sql, /state = 'review_required', stock_state = 'unavailable'/);
        assert.deepEqual(park.params[0], ['41']);
        assert.ok(position(calls, /UPDATE inventory\.order_capacity_scopes/) < position(calls, /UPDATE inventory\.stock_norm_slabs/));
        assert.deepEqual(auditAfter(calls).review_required_scope_ids, [41]);
    });
    await withNormStore({ slabs: TWO_SLABS, scopes: [scopeRow(41, 12, 5, 10, true, 20)] }, async (calls) => {
        await updateSlab(12, { avg_weight: 9, ...REASON }, NORM_EDITOR);
        assert.equal(ran(calls, /order_capacity_scopes/), false, 'an average-only edit leaves scopes alone');
    });
    await withNormStore({ slabs: TWO_SLABS, scopes: [scopeRow(42, 11, 0, 5, true, 0)] }, async (calls) => {
        await updateSlab(12, { max_weight: 12, ...REASON }, NORM_EDITOR);
        assert.equal(ran(calls, /UPDATE inventory\.order_capacity_scopes/), false, 'a scope that already did not match is not blamed on this change');
    });
});

test('a new top slab or a removed top slab moves upper_inclusive, and product rename or deactivation is guarded the same way', async () => {
    await withNormStore({ slabs: TWO_SLABS, scopes: [scopeRow(41, 12, 5, 10, true, 0)] }, async (calls) => {
        await createSlab({ product_id: 1, min_weight: 10, max_weight: 20, avg_weight: 12, ...REASON }, NORM_EDITOR);
        assert.deepEqual(calls.find(({ sql }) => /UPDATE inventory\.order_capacity_scopes/.test(sql)).params[0], ['41']);
    });
    await withNormStore({ slabs: TWO_SLABS, scopes: [scopeRow(41, 12, 5, 10, true, 5)] }, async (calls) => {
        await assert.rejects(createSlab({ product_id: 1, min_weight: 10, max_weight: 20, avg_weight: 12, ...REASON }, NORM_EDITOR),
            (error) => error.code === 'NORM_SLAB_HAS_OBLIGATIONS');
        assert.equal(ran(calls, /INSERT INTO inventory\.stock_norm_slabs/), false);
    });
    await withNormStore({ slabs: TWO_SLABS, scopes: [scopeRow(42, 11, 0, 5, false, 2)] }, async (calls) => {
        await assert.rejects(deleteSlab(12, NORM_EDITOR, REASON), (error) => error.code === 'NORM_SLAB_HAS_OBLIGATIONS',
            'deleting the top slab makes [0,5) the top slab, so its scope no longer matches');
        assert.equal(ran(calls, /DELETE FROM inventory\.stock_norm_slabs/), false);
    });
    await withNormStore({ scopes: [scopeRow(41, 12, 5, 10, true, 3)] }, async (calls) => {
        await assert.rejects(updateProduct(1, { is_active: false, ...REASON }, NORM_EDITOR), (error) => error.status === 409
            && error.code === 'NORM_PRODUCT_HAS_OBLIGATIONS' && error.details.scopes[0].outstanding_pcs === 3);
        assert.equal(ran(calls, /UPDATE inventory\.stock_norm_products/), false);
    });
    await withNormStore({ scopes: [scopeRow(41, 12, 5, 10, true, 0), scopeRow(43, 11, 0, 5, false, 0, 'inactive')] }, async (calls) => {
        await updateProduct(1, { name: 'RING NEW', ...REASON }, NORM_EDITOR);
        assert.deepEqual(calls.find(({ sql }) => /UPDATE inventory\.order_capacity_scopes/.test(sql)).params[0], ['41']);
        assert.deepEqual(auditAfter(calls).review_required_scope_ids, [41]);
    });
    await withNormStore({ scopes: [scopeRow(41, 12, 5, 10, true, 3)] }, async (calls) => {
        await updateProduct(1, { is_hidden: true, ...REASON }, NORM_EDITOR);
        assert.equal(ran(calls, /order_capacity_scopes/), false, 'hiding a product does not touch scopes');
    });
});

test('deleting the top slab is refused when the remaining slabs would overlap; an existing legacy overlap does not block a delete', async () => {
    const LEGACY = [slabRow(11, 0, 10, 5), slabRow(14, 10, 10), slabRow(13, 12, 20, 15)];
    await withNormStore({ slabs: LEGACY }, async (calls) => {
        await assert.rejects(deleteSlab(13, NORM_EDITOR, REASON), (error) => error.status === 409 && error.code === 'NORM_SLAB_OVERLAP'
            && error.details.conflicting_slab_ids.join() === '11,14',
        '[0,10) becomes the top slab and would own 10 together with the exact-weight slab');
        assert.equal(ran(calls, /DELETE FROM inventory\.stock_norm_slabs/), false);
        assert.equal(ran(calls, /UPDATE inventory\.order_capacity_scopes/), false);
        assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
    });
    await withNormStore({ slabs: LEGACY }, async (calls) => {
        assert.equal(await deleteSlab(11, NORM_EDITOR, REASON), true, 'deleting a lower slab moves no maximum');
        assert.ok(ran(calls, /DELETE FROM inventory\.stock_norm_slabs/));
    });
    await withNormStore({ slabs: [slabRow(11, 0, 5, 4), slabRow(12, 4, 8, 6), slabRow(13, 8, 20, 15), slabRow(15, 20, 30, 25)] }, async (calls) => {
        assert.equal(await deleteSlab(15, NORM_EDITOR, REASON), true, 'the [0,5) and [4,8) overlap already existed and is unchanged');
        assert.ok(ran(calls, /DELETE FROM inventory\.stock_norm_slabs/));
    });
});

test('slab layout reports gaps, overlaps, top ties and exact-weight slabs', () => {
    assert.deepEqual(normSlabLayout([slabRow(12, 5, 10), slabRow(11, 0, 5), slabRow(13, 12, 20)]),
        { topSlabId: 13, slabGaps: [{ from: 10, to: 12 }], slabOverlaps: [], zeroWidthSlabIds: [] });
    const messy = normSlabLayout([slabRow(1, 0, 10), slabRow(2, 5, 10), slabRow(3, 2, 2)]);
    assert.equal(messy.topSlabId, null, 'two slabs share the top maximum');
    assert.deepEqual(messy.slabOverlaps, [{ slab_ids: [1, 3], from: 2, to: 2 }, { slab_ids: [1, 2], from: 5, to: 10 }],
        'an exact-weight slab inside another range and a tie for the top both overlap');
    assert.deepEqual(messy.slabGaps, []);
    assert.deepEqual(messy.zeroWidthSlabIds, [3]);
});

const pastDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - 86400000));
const FORBIDDEN_WRITE = /\b(ALTER|CREATE|DROP|INSERT|UPDATE|DELETE|TRUNCATE|GRANT)\b/i;

const withReadStore = async (answer, run) => {
    const originalQuery = pool.query, originalConnect = pool.connect;
    const calls = [];
    const query = async (sql, params = []) => {
        const text = String(sql);
        calls.push({ sql: text, params });
        return (await answer(text, params)) ?? rowsOf([]);
    };
    pool.query = query;
    pool.connect = async () => { calls.push({ sql: 'CONNECT', params: [] }); return { query, release() {} }; };
    try { await run(calls); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};
const readAnswers = (sql) => {
    if (/COALESCE\(s\.slab_count, 0\)/.test(sql)) return rowsOf([{ id: 1, name: 'RING', main_category: 'gold-plain', slab_count: 1, norm_total: null }]);
    if (/GROUP BY name_key/.test(sql)) return rowsOf([{ name_key: 'RING', name: 'RING', unknown_measurements: 0 }, { name_key: 'CHAIN', name: 'CHAIN', unknown_measurements: 0 }]);
    if (/FROM inventory\.stock_norm_products WHERE id = \$1/.test(sql)) return rowsOf([PRODUCT_ROW]);
    if (/FROM inventory\.stock_norm_slabs\s+WHERE product_id = \$1\s+ORDER BY/.test(sql)) return rowsOf([slabRow(7, 0, 10, 5)]);
    if (/FROM core\.v_active_branches\s+WHERE is_active = TRUE/.test(sql)) return rowsOf([{ id: 4, code: 'QA', name: 'Fixture', city: 'X', active_since: '2020-01-01' }]);
    if (/information_schema\.columns/.test(sql)) return rowsOf([{ column_name: 'Product' }, { column_name: 'MFG_Type' }, { column_name: 'NW' }]);
    if (/to_regclass\('audit\.stock_order_events'\)/.test(sql)) return rowsOf([{ available: false }]);
    return undefined;
};

test('norm GET paths read one READ ONLY snapshot and issue no DDL or DML; stock names stay unconfigured rows', async () => {
    await withReadStore(readAnswers, async (calls) => {
        const products = await listProducts({ main_category: 'gold-plain' });
        const grid = await getProductGrid(1, pastDay);
        const mfg = await getMfgTypeGrid(1, pastDay);
        await listProductSuggestions('gold-plain', 'product');
        await listMfgTypeSuggestions(1);
        const statements = calls.filter(({ sql }) => sql !== 'CONNECT');
        assert.deepEqual(statements.filter(({ sql }) => FORBIDDEN_WRITE.test(sql)).map(({ sql }) => sql.slice(0, 60)), []);
        const begins = calls.filter(({ sql }) => /^BEGIN/.test(sql)).map(({ sql }) => sql);
        assert.deepEqual(begins, Array(3).fill('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
        assert.deepEqual(products.map((row) => [row.id, row.configured, row.actual_total, row.actual_state]),
            [[1, true, null, 'incomplete'], ['unconfigured:product:CHAIN', false, null, 'not_configured']]);
        assert.equal(products[0].norm_total, null, 'no saved showroom norm is not a zero norm');
        assert.deepEqual(grid.coverage, { 4: false });
        assert.equal(grid.coverageStates[4], 'missing');
        assert.equal(grid.actuals[7][4], null, 'a showroom without proof has unknown actuals');
        assert.equal(grid.meta.capacityRelevant, true);
        assert.equal(mfg.meta.capacityRelevant, false);
        assert.deepEqual(mfg.meta.unconfiguredMfgTypes, []);
    });
    await withReadStore(readAnswers, async () => {
        await assert.rejects(getProductGrid('unconfigured:product:CHAIN', pastDay), (error) => error.status === 422 && error.code === 'NORM_PRODUCT_NOT_CONFIGURED');
    });
});

test('product creates run no schema statements', async () => {
    await withNormStore({}, async (calls) => {
        await createProduct({ main_category: 'gold-plain', name: 'bangle', ...REASON }, NORM_EDITOR);
        await bulkCreateProducts({ main_category: 'gold-plain', names: ['anklet'], ...REASON }, NORM_EDITOR);
        assert.equal(ran(calls, /\b(ALTER|CREATE|DROP)\b/), false);
    });
});

test('a failing grid query propagates and rolls back instead of returning empty actuals', async () => {
    const failure = Object.assign(new Error('column ss._main_category does not exist'), { code: '42703' });
    await withReadStore((sql) => { if (/UNION ALL/.test(sql)) throw failure; return readAnswers(sql); }, async (calls) => {
        await assert.rejects(getProductGrid(1, pastDay), (error) => error === failure);
        assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
    });
});

test('variance reads the active roster with opening dates and proven coverage, and the export writes blank unknown cells', async () => {
    const row = { _key: '7:1:7', branchId: 7, branchCode: 'BR7', branchName: 'Fixture', productId: 1, product: 'RING', slabId: 7,
        minWeight: 0, maxWeight: 10, slabLabel: '0–10 g', normPcs: 4, actualPcs: 1, shortagePcs: 3, differencePcs: -3,
        actualWeight: 2.5, avgWeight: null, normWeight: null, unit: 'g' };
    const answer = (sql) => {
        if (/WITH scoped_branches AS/.test(sql)) {
            return rowsOf([{ total: 1, rows: [row],
                coverage: { eligibleShowrooms: 2, coveredShowrooms: 1, unknownMeasurementCells: 0, complete: false,
                    missingShowrooms: [{ branchId: 8, branchCode: 'BR8', branchName: 'Unproven' }] },
                summary: { affectedCells: 1, affectedShowrooms: 1, affectedProducts: 1, shortagePcs: 3, normPcs: 4, actualPcs: 1, normWeight: null, actualWeight: 2.5 } }]);
        }
        if (/FROM core\.v_active_branches\s+WHERE is_active = TRUE AND/.test(sql)) return rowsOf([{ id: 7, code: 'BR7', name: 'Fixture', active_since: '2020-01-01' }, { id: 8, code: 'BR8', name: 'Unproven', active_since: '2020-01-01' }]);
        return readAnswers(sql);
    };
    await withReadStore(answer, async (calls) => {
        const { buffer, data } = await buildProductNormShortagesXlsx({ user: { role: 'admin' }, cat: 'gold-plain', date: pastDay });
        const main = calls.find(({ sql }) => /WITH scoped_branches AS/.test(sql));
        assert.match(main.sql, /FROM core\.v_active_branches b\s+WHERE b\.is_active = TRUE\s+AND b\.active_since IS NOT NULL\s+AND b\.active_since <= \$2::date/);
        assert.match(main.sql, /eb\.branch_id = ANY\(\$6::int\[\]\)/, 'covered showrooms are the proven-complete ids');
        assert.doesNotMatch(main.sql, /core\.categories/, 'no category-master fallback');
        const sharedRule = sharedSlabContainsSql('stock.item_weight', 'ec', 'ec.is_top');
        assert.ok(main.sql.includes(sharedRule), 'the variance report counts slabs with the capacity engine rule');
        assert.doesNotMatch(main.sql.replace(sharedRule, ''), /min_weight\s*=\s*[\w.]*max_weight/, 'no other exact-weight special case');
        assert.match(main.sql, /ss\._main_category = \$1/);
        assert.deepEqual(main.params[5], [], 'no showroom has proof in this fixture');
        assert.deepEqual(data.coverage.missingShowrooms, [{ branchId: 8, branchCode: 'BR8', branchName: 'Unproven', state: 'missing' }]);
        assert.equal(calls.filter(({ sql }) => /^BEGIN/.test(sql))[0].sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const workbook = XLSX.read(buffer, { type: 'buffer' });
        const details = XLSX.utils.sheet_to_json(workbook.Sheets['Below Norm'], { header: 1, raw: true });
        assert.equal(details[1][details[0].indexOf('Norm Weight (g)')], undefined);
        assert.equal(details[1][details[0].indexOf('Average Weight (g)')], undefined);
        assert.equal(details[1][details[0].indexOf('Physical Gap PCS (norm − stock)')], 3);
        assert.equal(details[0].includes('Shortage PCS'), false, 'the below-norm column carries the Norm Coverage label (W5-04)');
        const summary = new Map(XLSX.utils.sheet_to_json(workbook.Sheets.Summary, { header: 1, raw: true }));
        assert.equal(summary.get('Norm Weight (g)'), undefined);
        assert.equal(summary.get('Actual Weight (g)'), 2.5);
        const byShowroom = XLSX.utils.sheet_to_json(workbook.Sheets['By Showroom'], { header: 1, raw: true });
        assert.equal(byShowroom[1][byShowroom[0].indexOf('Norm Weight (g)')], undefined);
    });
});

test('variance pages hold PAGINATION_PAGE_SIZE rows, the above report is strictly greater than an explicit norm, and workbooks keep their sheets, filename and formula-safe text', async () => {
    const row = { _key: '7:10:20', branchId: 7, branchCode: 'BR7', branchName: '@Unsafe Showroom', productId: 10, product: '=1+1', slabId: 20,
        minWeight: 0, maxWeight: 5, slabLabel: '0–5 g', normPcs: 0, actualPcs: 2, excessPcs: 2, shortagePcs: 0, differencePcs: 2,
        actualWeight: 4.5, avgWeight: 2, normWeight: 0, unit: 'g' };
    const answer = (sql, params) => {
        if (/WITH scoped_branches AS/.test(sql)) {
            return rowsOf([{ total: 1, rows: [row],
                coverage: { eligibleShowrooms: 1, coveredShowrooms: 1, unknownMeasurementCells: 0, complete: true, missingShowrooms: [] },
                summary: { affectedCells: 1, affectedShowrooms: 1, affectedProducts: 1, excessPcs: 2, shortagePcs: 0, normPcs: 0, actualPcs: 2,
                    normWeight: 0, actualWeight: 4.5 } }]);
        }
        if (/FROM core\.v_active_branches\s+WHERE is_active = TRUE AND/.test(sql)) {
            return rowsOf((params[0] ? [7] : params[1]).map((id) => ({ id, code: `BR${id}`, name: 'Fixture', active_since: '2020-01-01' })));
        }
        return readAnswers(sql);
    };
    await withReadStore(answer, async (calls) => {
        const reports = () => calls.filter(({ sql }) => /WITH scoped_branches AS/.test(sql));
        const below = await getProductNormShortages({ user: { role: 'manager', branch_ids: [7], branch_id: 99 }, cat: 'gold-plain', date: pastDay, page: 2, perPage: 1 });
        const above = await getProductNormOverages({ user: { role: 'manager', branch_ids: [], branch_id: 9 }, cat: 'pjws', date: pastDay, page: 3, perPage: 500 });
        const [belowSql, aboveSql] = reports();
        assert.deepEqual(belowSql.params, ['gold-plain', pastDay, false, [7], '', [], PAGINATION_PAGE_SIZE, PAGINATION_PAGE_SIZE], 'a requested page size is ignored: the fixed page');
        assert.deepEqual(aboveSql.params, ['pjws', pastDay, false, [9], '', [], PAGINATION_PAGE_SIZE, 2 * PAGINATION_PAGE_SIZE], 'branch_id is the scope when branch_ids is empty');
        assert.match(belowSql.sql, /LIMIT \$7::int OFFSET \$8::int/);
        assert.deepEqual([below.page, below.perPage, below.pages, above.page, above.perPage, above.pages], [2, PAGINATION_PAGE_SIZE, 1, 3, PAGINATION_PAGE_SIZE, 1]);
        assert.match(belowSql.sql, /FROM inventory\.stock_norm_values v/);
        assert.match(belowSql.sql, /AND v\.norm_pcs > 0/);
        assert.match(belowSql.sql, /WHERE actual_pcs < norm_pcs/);
        assert.match(belowSql.sql, /AS "shortagePcs"/);
        assert.doesNotMatch(belowSql.sql, /AS "excessPcs"/);
        assert.match(aboveSql.sql, /FROM inventory\.stock_norm_values v/, 'a missing norm row is never synthesized as zero');
        assert.match(aboveSql.sql, /AND v\.norm_pcs >= 0/, 'an explicit zero norm is eligible for the above report');
        assert.match(aboveSql.sql, /WHERE actual_pcs > norm_pcs/);
        assert.doesNotMatch(aboveSql.sql, /actual_pcs >= norm_pcs/, 'actual equal to norm is not above norm');
        assert.match(aboveSql.sql, /\(actual_pcs - norm_pcs\)::int AS "excessPcs"/);

        const aboveBook = await buildProductNormOveragesXlsx({ user: { role: 'admin' }, cat: 'gold-plain', date: pastDay });
        const exportSql = reports().at(-1);
        assert.equal(exportSql.params.length, 6, 'the export reads every row');
        assert.doesNotMatch(exportSql.sql, /LIMIT \$7/);
        assert.equal(aboveBook.filename, `above-norm-gold-plain-${pastDay}.xlsx`);
        const workbook = XLSX.read(aboveBook.buffer, { type: 'buffer' });
        assert.deepEqual(workbook.SheetNames, ['Report info', 'Summary', 'Above Norm', 'By Showroom']);
        const info = new Map(XLSX.utils.sheet_to_json(workbook.Sheets['Report info'], { header: 1, raw: true }));
        assert.equal(info.get('Report'), 'Above Norm Stock');
        assert.equal(info.get('Filter: Category'), 'gold-plain');
        assert.equal(info.get('Filter: Search'), 'Not set');
        assert.equal(info.get('Access scope'), 'All active showrooms');
        assert.equal(info.get('Rows exported'), '1');
        assert.equal(info.get('Timezone'), 'Asia/Kolkata (IST)');
        const details = XLSX.utils.sheet_to_json(workbook.Sheets['Above Norm'], { header: 1, raw: true });
        assert.equal(details[1][details[0].indexOf('Product')], "'=1+1", 'a formula-like product name is written as text');
        assert.equal(details[1][details[0].indexOf('Showroom')], "'@Unsafe Showroom");
        assert.equal(details[1][details[0].indexOf('Excess PCS')], 2);
        assert.equal(typeof details[1][details[0].indexOf('Excess PCS')], 'number');
        const summary = new Map(XLSX.utils.sheet_to_json(workbook.Sheets.Summary, { header: 1, raw: true }));
        assert.equal(summary.get('Excess PCS'), 2);
        assert.equal(summary.has('Shortage PCS'), false);
        assert.equal(summary.has('Physical Gap PCS (norm − stock)'), false);
        const byShowroom = XLSX.utils.sheet_to_json(workbook.Sheets['By Showroom'], { header: 1, raw: true });
        assert.ok(byShowroom[0].includes('Excess PCS'));
        assert.equal(byShowroom[0].includes('Shortage PCS'), false);

        const belowBook = await buildProductNormShortagesXlsx({ user: { role: 'admin' }, cat: 'gold-plain', date: pastDay });
        assert.equal(belowBook.filename, `below-norm-gold-plain-${pastDay}.xlsx`);
        const belowWorkbook = XLSX.read(belowBook.buffer, { type: 'buffer' });
        assert.deepEqual(belowWorkbook.SheetNames, ['Report info', 'Summary', 'Below Norm', 'By Showroom']);
        const belowHeaders = XLSX.utils.sheet_to_json(belowWorkbook.Sheets['Below Norm'], { header: 1, raw: true })[0];
        assert.ok(belowHeaders.includes('Physical Gap PCS (norm − stock)'));
        assert.equal(belowHeaders.includes('Shortage PCS'), false);
        assert.equal(belowHeaders.includes('Excess PCS'), false);
        const belowSummary = new Map(XLSX.utils.sheet_to_json(belowWorkbook.Sheets.Summary, { header: 1, raw: true }));
        assert.equal(belowSummary.has('Shortage PCS Meaning'), false, 'the meaning moved to the report info sheet');
        const belowInfo = new Map(XLSX.utils.sheet_to_json(belowWorkbook.Sheets['Report info'], { header: 1, raw: true }));
        assert.equal(belowInfo.get('Report'), 'Below Norm Stock');
        assert.match(belowInfo.get('Physical gap meaning'), /^Norm − stock\. Not an orderable quantity/);
    });
});

test('norm reports and slab writes use the capacity engine slab rule, and norm totals cover the active roster', async () => {
    await withNormStore({ slabs: [slabRow(11, 0, 5, 4), slabRow(14, 5, 5)] }, async (calls) => {
        await assert.rejects(createSlab({ product_id: 1, min_weight: 5, max_weight: 10, avg_weight: 8, ...REASON }, NORM_EDITOR),
            (error) => error.code === 'NORM_SLAB_OVERLAP' && error.details.conflicting_slab_ids.join() === '14',
            'a legacy exact-weight slab owns its weight, so a range starting there overlaps it');
        assert.equal(ran(calls, /INSERT INTO inventory\.stock_norm_slabs/), false);
    });
    await withNormStore({ slabs: [slabRow(11, 0, 5, 4), slabRow(14, 5, 5), slabRow(12, 6, 10, 8)] }, async () => {
        const created = await createSlab({ product_id: 1, min_weight: 10, max_weight: 20, avg_weight: 12, ...REASON }, NORM_EDITOR);
        assert.equal(created.id, 99, '[10,20) owns no value of [0,5), [5,5] or [6,10)');
    });
    const legacy = normSlabLayout([slabRow(11, 0, 5), slabRow(14, 5, 5), slabRow(12, 5, 10)]);
    assert.deepEqual(legacy.slabOverlaps, [{ slab_ids: [14, 12], from: 5, to: 5 }]);
    assert.deepEqual(legacy.zeroWidthSlabIds, [14]);
    await withReadStore(readAnswers, async (calls) => {
        await listProducts({ main_category: 'gold-plain' });
        await getProductGrid(1, pastDay);
        const configured = calls.find(({ sql }) => /COALESCE\(s\.slab_count, 0\)/.test(sql));
        assert.match(configured.sql, /LEFT JOIN inventory\.stock_norm_values v ON v\.slab_id = sl\.id AND v\.branch_id = ANY\(\$3::int\[\]\)/);
        assert.deepEqual(configured.params[2], [4], 'only the active roster read in the same snapshot is summed');
        const shared = sharedSlabContainsSql('st.measure', 'sl', 'sl.is_top');
        assert.ok(calls.some(({ sql }) => /UNION ALL/.test(sql) && sql.includes(shared)), 'grid actuals use the shared slab SQL');
    });
});

test('roster reads in the norm files state is_active = TRUE; branch label joins are schema-qualified and HISTORICAL', async () => {
    for (const file of ['../src/services/norm.service.js', '../src/services/categoryNormRead.service.js', '../src/controllers/stock.controller.js']) {
        const source = await readFile(new URL(file, import.meta.url), 'utf8');
        const reads = [...source.matchAll(/core\.v_active_branches/g)];
        assert.ok(reads.length > 0, `${file} reads the roster`);
        for (const match of reads) {
            const statement = source.slice(match.index, source.indexOf('`', match.index));
            assert.match(statement, /is_active\s*=\s*TRUE/i, `${file}: ${statement.slice(0, 80)}`);
        }
        for (const match of source.matchAll(/\b(?:FROM|JOIN)\s+core\.branches\b/g)) {
            assert.match(source.slice(Math.max(0, match.index - 600), match.index), /HISTORICAL/, `${file}: unmarked core.branches read`);
        }
        assert.doesNotMatch(source, /\b(?:FROM|JOIN)\s+branches\b/, `${file}: branch reads are schema-qualified`);
    }
});

test('the norm service runs no schema DDL; the consolidation migration is registered, additive and never drops', async () => {
    const service = await readFile(new URL('../src/services/norm.service.js', import.meta.url), 'utf8');
    assert.doesNotMatch(service, /\b(ALTER\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|DROP\s+INDEX|CREATE\s+TABLE)\b/i);
    assert.doesNotMatch(service, /ensureMfgSchema|autoDiscoverNames/);
    const migrate = await readFile(new URL('../db/migrate.js', import.meta.url), 'utf8');
    const at = (name) => migrate.indexOf(`'${name}'`);
    assert.ok(at('schema.sql') >= 0 && at('schema.sql') < at('migrations/2026_09_16_norm_schema_consolidation.sql'));
    assert.ok(at('migrations/2026_09_16_norm_schema_consolidation.sql') < at('migrations/2026_09_13_order_capacity.sql'));
    const sql = (await readFile(new URL('../db/migrations/2026_09_16_norm_schema_consolidation.sql', import.meta.url), 'utf8')).replace(/--.*$/gm, '');
    assert.doesNotMatch(sql, /\bDROP\b/i);
    assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_norm_products_type_name/);
    assert.match(sql, /flag = 'backfill_avg_weight_v1'/);
    assert.doesNotMatch(sql, /CREATE TABLE (?!IF NOT EXISTS)/);
});

/* ─── W9-04: norm governance under owner decision OQ-12 ───────────────
   Rights: a branch manager's Product PCS norm increase is only a proposal
   until inventory or admin approves it; decreases apply at once; every change
   is audited. Strict rules: exact-weight slabs are rejected, stock names are
   read-only "not configured" suggestions, and MFG-type and category norms are
   monitoring only. Mock scenarios run everywhere; the PostgreSQL scenario at the
   end runs only on an empty loopback sunaar_norm_governance_test_w9_04*
   database (NORM_GOVERNANCE_TEST_URL). */

const MANAGER = Object.freeze({ role: 'branch_manager', account_type: 'employee', sub: 9, full_name: 'Manager QA', branch_ids: [2] });
const OTHER_MANAGER = Object.freeze({ role: 'branch_manager', account_type: 'employee', sub: 10, full_name: 'Other Manager', branch_ids: [2] });
const INVENTORY = Object.freeze({ role: 'inventory', account_type: 'employee', sub: 7, full_name: 'Inventory QA', branch_ids: [2, 3] });
const FAR_INVENTORY = Object.freeze({ role: 'inventory', account_type: 'employee', sub: 8, full_name: 'Far Inventory', branch_ids: [3] });
const ADMIN = Object.freeze({ role: 'admin', account_type: 'admin', sub: 1, full_name: 'Admin QA', branch_ids: [] });
const WHY = Object.freeze({ reason: 'Festival demand in this showroom' });

const reply = () => {
    const state = { status: 200, body: null };
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return res; } };
    return { state, res };
};

/* In-memory norm values and audit events behind the shared pool. Pending
   means a proposal event that no resolution event names by proposal_id. */
const withGovernanceStore = async ({ values = [], events = [], slabs = [7, 8, 9, 10], branches = [2, 3] } = {}, run) => {
    const originalQuery = pool.query, originalConnect = pool.connect;
    const store = { values: values.map((row) => ({ ...row })), events: events.map((row) => ({ ...row })), nextId: 500 };
    const calls = [];
    const resolutionTypes = Object.values(NORM_PROPOSAL_RESOLUTION_EVENTS);
    const resolved = (id) => store.events.some((event) => resolutionTypes.includes(event.event_type) && String(event.after_state?.proposal_id) === String(id));
    const pendingRows = () => store.events.filter((event) => event.event_type === NORM_PROPOSAL_EVENT && !resolved(event.id));
    const query = async (sql, params = []) => {
        const text = String(sql);
        calls.push({ sql: text, params });
        if (/FROM inventory\.stock_norm_values v\s+JOIN jsonb_to_recordset/.test(text)) {
            const wanted = JSON.parse(params[0]);
            return rowsOf(store.values.filter((row) => wanted.some((cell) => cell.slab_id === row.slab_id && cell.branch_id === row.branch_id)));
        }
        if (/FROM audit\.stock_order_events p\s+JOIN jsonb_to_recordset/.test(text)) {
            const wanted = JSON.parse(params[0]);
            return rowsOf(pendingRows().filter((row) => wanted.some((cell) => cell.slab_id === row.after_state.slab_id && cell.branch_id === row.after_state.branch_id)));
        }
        if (/SELECT id FROM inventory\.stock_norm_slabs WHERE id = ANY/.test(text)) return rowsOf(params[0].filter((id) => slabs.includes(id)).map((id) => ({ id })));
        if (/FROM core\.v_active_branches WHERE is_active = TRUE AND id = ANY/.test(text)) return rowsOf(params[0].filter((id) => branches.includes(id)).map((id) => ({ id })));
        if (/SELECT 1 FROM core\.v_active_branches WHERE is_active = TRUE AND id = \$1/.test(text)) return rowsOf(branches.includes(params[0]) ? [{}] : []);
        if (/SELECT 1 FROM inventory\.stock_norm_slabs WHERE id = \$1/.test(text)) return rowsOf(slabs.includes(params[0]) ? [{}] : []);
        if (/INSERT INTO inventory\.stock_norm_values/.test(text)) {
            for (const cell of JSON.parse(params[0])) {
                const row = store.values.find((value) => value.slab_id === cell.slab_id && value.branch_id === cell.branch_id);
                if (row) row.norm_pcs = cell.norm_pcs; else store.values.push({ ...cell });
            }
            return rowsOf([]);
        }
        if (/INSERT INTO audit\.stock_order_events/.test(text)) {
            const inserted = JSON.parse(params[0]).map((event) => ({ id: store.nextId++, event_type: event.event_type, actor_type: params[1],
                actor_id: params[2], reason: params[3], scope_id: event.scope_id, before_state: event.before_state, after_state: event.after_state }));
            store.events.push(...inserted);
            return rowsOf(inserted.map(({ id, event_type, after_state }) => ({ id, event_type, after_state })));
        }
        if (/FROM audit\.stock_order_events\s+WHERE id = \$1 AND event_type = \$2/.test(text)) {
            return rowsOf(store.events.filter((event) => event.id === params[0] && event.event_type === params[1]));
        }
        if (/SELECT event_type FROM audit\.stock_order_events/.test(text)) {
            return rowsOf(store.events.filter((event) => params[0].includes(event.event_type) && String(event.after_state?.proposal_id) === params[1]));
        }
        if (/SELECT norm_pcs FROM inventory\.stock_norm_values WHERE slab_id = \$1 AND branch_id = \$2/.test(text)) {
            return rowsOf(store.values.filter((row) => row.slab_id === params[0] && row.branch_id === params[1]));
        }
        if (/ROUND\(requested\.norm_value, 3\)/.test(text)) {
            return rowsOf(JSON.parse(params[0]).map((row) => ({ ...row, norm_value: Number(row.norm_value).toFixed(3) })));
        }
        return rowsOf([]);
    };
    pool.query = query;
    pool.connect = async () => { calls.push({ sql: 'CONNECT', params: [] }); return { query, release() {} }; };
    try { await run({ calls, store }); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};
const pieces = (store, slabId, branchId) => store.values.find((row) => row.slab_id === slabId && row.branch_id === branchId)?.norm_pcs ?? null;
const eventsOf = (store, type) => store.events.filter((event) => event.event_type === type);
const WRITE_SQL = /INSERT INTO|UPDATE inventory|DELETE FROM/;

test('OQ-12 rights: only a branch manager increase needs approval; a decrease or a first zero norm does not', () => {
    assert.equal(isNormIncrease(5, 6), true);
    assert.equal(isNormIncrease(null, 1), true, 'any pieces where no norm is saved grow the allowance');
    assert.equal(isNormIncrease(null, 0), false, 'a first norm of 0 allows nothing to be ordered');
    assert.equal(isNormIncrease(5, 5), false);
    assert.equal(isNormIncrease(5, 4), false);
    assert.equal(normChangeNeedsApproval(MANAGER, 5, 6), true);
    assert.equal(normChangeNeedsApproval(MANAGER, 5, 4), false);
    for (const actor of [INVENTORY, ADMIN, { ...ADMIN, role: 'super_admin' }]) assert.equal(normChangeNeedsApproval(actor, 5, 60), false, actor.role);
});

test('OQ-12 rights: a branch manager increase is saved as a pending proposal while a decrease in the same save applies at once', async () => {
    await withGovernanceStore({ values: [{ slab_id: 7, branch_id: 2, norm_pcs: 5 }, { slab_id: 8, branch_id: 2, norm_pcs: 9 }] }, async ({ calls, store }) => {
        await assert.rejects(upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 8 }], MANAGER, {}),
            (error) => error.status === 422 && error.code === 'NORM_REASON_REQUIRED', 'a proposal needs a reason too');
        assert.equal(ran(calls, WRITE_SQL), false);
        const cells = [
            { slab_id: 7, branch_id: 2, norm_pcs: 8 },   // 5 → 8: increase, proposed
            { slab_id: 8, branch_id: 2, norm_pcs: 4 },   // 9 → 4: decrease, applied
            { slab_id: 9, branch_id: 2, norm_pcs: 0 },   // not set → 0: applied
            { slab_id: 10, branch_id: 2, norm_pcs: 3 },  // not set → 3: increase, proposed
        ];
        const outcome = await upsertValues(cells, MANAGER, WHY);
        assert.deepEqual(outcome, { saved: 2, changed: 2, unchanged: 0, proposed: 2, proposals: [
            { id: 502, status: 'pending', slab_id: 7, branch_id: 2, current_pcs: 5, proposed_pcs: 8, already_pending: false },
            { id: 503, status: 'pending', slab_id: 10, branch_id: 2, current_pcs: null, proposed_pcs: 3, already_pending: false },
        ] });
        assert.deepEqual([pieces(store, 7, 2), pieces(store, 8, 2), pieces(store, 9, 2), pieces(store, 10, 2)], [5, 4, 0, null],
            'the proposed increases are not written; the allowance does not grow');
        const written = calls.filter(({ sql }) => /INSERT INTO inventory\.stock_norm_values/.test(sql)).map(({ params }) => JSON.parse(params[0]));
        assert.deepEqual(written, [[{ slab_id: 8, branch_id: 2, norm_pcs: 4 }, { slab_id: 9, branch_id: 2, norm_pcs: 0 }]]);
        assert.deepEqual(eventsOf(store, 'norm_value_changed').map((event) => [event.before_state.norm_pcs, event.after_state.norm_pcs]), [[9, 4], [null, 0]]);
        const proposals = eventsOf(store, NORM_PROPOSAL_EVENT);
        assert.deepEqual(proposals.map((event) => [event.before_state, event.after_state]), [
            [{ slab_id: 7, branch_id: 2, norm_pcs: 5 }, { slab_id: 7, branch_id: 2, norm_pcs: 8, status: 'pending', actor_name: 'Manager QA', actor_role: 'branch_manager' }],
            [{ slab_id: 10, branch_id: 2, norm_pcs: null }, { slab_id: 10, branch_id: 2, norm_pcs: 3, status: 'pending', actor_name: 'Manager QA', actor_role: 'branch_manager' }],
        ]);
        assert.deepEqual([proposals[0].actor_type, proposals[0].actor_id, proposals[0].reason], ['employee', 9, WHY.reason]);
        assert.ok(position(calls, /pg_advisory_xact_lock/) < position(calls, /FOR UPDATE OF v/), 'capacity gate before row locks');
    });
});

test('OQ-12 rights: a retried proposal stays one proposal, a new value supersedes it, and an approver value supersedes what is pending', async () => {
    await withGovernanceStore({ values: [{ slab_id: 7, branch_id: 2, norm_pcs: 5 }] }, async ({ store }) => {
        const first = await upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 8 }], MANAGER, WHY);
        const retry = await upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 8 }], MANAGER, WHY);
        assert.deepEqual(retry.proposals.map((proposal) => [proposal.id, proposal.already_pending]), [[first.proposals[0].id, true]]);
        assert.equal(store.events.length, 1, 'a retry writes nothing');
        const changedMind = await upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 10 }], MANAGER, WHY);
        const [superseded] = eventsOf(store, NORM_PROPOSAL_RESOLUTION_EVENTS.superseded);
        assert.equal(superseded.after_state.proposal_id, first.proposals[0].id);
        assert.equal(superseded.after_state.superseded_by, 'new_proposal');
        assert.equal(superseded.after_state.proposed_by_name, 'Manager QA');
        assert.notEqual(changedMind.proposals[0].id, first.proposals[0].id);
        const direct = await upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 6 }], INVENTORY, WHY);
        assert.deepEqual(direct, { saved: 1, changed: 1, unchanged: 0 }, 'an approver saves directly and gets no proposal fields');
        assert.equal(pieces(store, 7, 2), 6);
        const last = eventsOf(store, NORM_PROPOSAL_RESOLUTION_EVENTS.superseded).at(-1);
        assert.deepEqual([last.after_state.proposal_id, last.after_state.superseded_by, last.after_state.norm_pcs, last.actor_id],
            [changedMind.proposals[0].id, 'value_change', 6, 7], 'the pending proposal no longer starts from the saved norm');
    });
});

test('OQ-12 rights: inventory or admin approve an increase under the gate; branch managers and other showrooms cannot', async () => {
    await withGovernanceStore({ values: [{ slab_id: 7, branch_id: 2, norm_pcs: 5 }] }, async ({ calls, store }) => {
        const { proposals: [proposal] } = await upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 8 }], MANAGER, WHY);
        const before = calls.length;
        await assert.rejects(approveNormProposal(proposal.id, MANAGER, WHY), (error) => error.status === 403 && error.code === 'NORM_APPROVAL_FORBIDDEN');
        await assert.rejects(approveNormProposal(proposal.id, { role: 'inventory', branch_ids: [2] }, WHY),
            (error) => error.status === 403, 'a role string without an account is not an approver');
        await assert.rejects(approveNormProposal(proposal.id, INVENTORY, {}), (error) => error.status === 422 && error.code === 'NORM_REASON_REQUIRED');
        await assert.rejects(approveNormProposal('abc', INVENTORY, WHY), (error) => error.status === 422 && error.code === 'NORM_INVALID_ID');
        assert.equal(calls.length, before, 'refused before any query');
        await assert.rejects(approveNormProposal(proposal.id, FAR_INVENTORY, WHY), (error) => error.status === 403 && error.code === 'NORM_BRANCH_FORBIDDEN');
        await assert.rejects(rejectNormProposal(proposal.id, OTHER_MANAGER, WHY), (error) => error.status === 403 && error.code === 'NORM_APPROVAL_FORBIDDEN',
            'another branch manager cannot withdraw it');
        assert.equal(pieces(store, 7, 2), 5);

        const approved = await approveNormProposal(String(proposal.id), INVENTORY, { reason: 'Approved for the festival' });
        assert.deepEqual(approved, { id: proposal.id, status: 'approved', slab_id: 7, branch_id: 2, norm_pcs: 8, proposed_pcs: 8 });
        assert.equal(pieces(store, 7, 2), 8, 'the allowance grows only now');
        const [change, approval] = store.events.slice(-2);
        assert.equal(change.event_type, 'norm_value_changed');
        assert.deepEqual([change.actor_type, change.actor_id, change.reason], ['employee', 7, 'Approved for the festival']);
        assert.deepEqual(change.before_state, { slab_id: 7, branch_id: 2, norm_pcs: 5 });
        assert.deepEqual(change.after_state, { slab_id: 7, branch_id: 2, norm_pcs: 8, proposal_id: proposal.id, proposal_reason: WHY.reason,
            proposed_by_type: 'employee', proposed_by_id: 9, proposed_by_name: 'Manager QA', proposed_by_role: 'branch_manager',
            actor_name: 'Inventory QA', actor_role: 'inventory' });
        assert.deepEqual([approval.event_type, approval.after_state.resolution, approval.after_state.proposal_id],
            [NORM_PROPOSAL_RESOLUTION_EVENTS.approved, 'approved', proposal.id]);
        const approveCalls = calls.slice(calls.findLastIndex(({ sql }) => sql === 'BEGIN'));
        assert.ok(position(approveCalls, /pg_advisory_xact_lock/) < position(approveCalls, /WHERE id = \$1 AND event_type = \$2/),
            'the proposal is read under the capacity gate');
        await assert.rejects(approveNormProposal(proposal.id, ADMIN, WHY),
            (error) => error.status === 409 && error.code === 'NORM_PROPOSAL_RESOLVED' && error.details.status === 'approved');
    });
});

test('OQ-12 rights: a proposal can be rejected by an approver or withdrawn by its proposer, and never approved from a stale norm', async () => {
    await withGovernanceStore({ values: [{ slab_id: 7, branch_id: 2, norm_pcs: 5 }] }, async ({ store }) => {
        const { proposals: [first] } = await upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 8 }], MANAGER, WHY);
        assert.deepEqual(await rejectNormProposal(first.id, ADMIN, { reason: 'Stock is already high' }),
            { id: first.id, status: 'rejected', slab_id: 7, branch_id: 2, norm_pcs: 5, proposed_pcs: 8 });
        const { proposals: [second] } = await upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 9 }], MANAGER, WHY);
        assert.equal((await rejectNormProposal(second.id, MANAGER, { reason: 'Entered by mistake' })).status, 'withdrawn');
        assert.equal(pieces(store, 7, 2), 5);
        assert.deepEqual([eventsOf(store, NORM_PROPOSAL_RESOLUTION_EVENTS.rejected).length, eventsOf(store, NORM_PROPOSAL_RESOLUTION_EVENTS.withdrawn).length], [1, 1]);
        await assert.rejects(rejectNormProposal(first.id, MANAGER, WHY), (error) => error.code === 'NORM_PROPOSAL_RESOLVED');
    });
    const staleProposal = { id: 40, event_type: NORM_PROPOSAL_EVENT, actor_type: 'employee', actor_id: 9, reason: WHY.reason,
        before_state: { slab_id: 7, branch_id: 2, norm_pcs: 5 }, after_state: { slab_id: 7, branch_id: 2, norm_pcs: 8, status: 'pending', actor_name: 'Manager QA' } };
    await withGovernanceStore({ values: [{ slab_id: 7, branch_id: 2, norm_pcs: 6 }], events: [staleProposal] }, async ({ calls, store }) => {
        await assert.rejects(approveNormProposal(40, INVENTORY, WHY), (error) => error.status === 409 && error.code === 'NORM_PROPOSAL_STALE'
            && error.details.current_pcs === 6 && error.details.proposal_started_from === 5);
        assert.equal(pieces(store, 7, 2), 6);
        assert.equal(ran(calls, WRITE_SQL), false);
    });
    await withGovernanceStore({ values: [{ slab_id: 7, branch_id: 2, norm_pcs: 5 }], events: [staleProposal], branches: [3] }, async ({ calls }) => {
        await assert.rejects(approveNormProposal(40, ADMIN, WHY), (error) => error.status === 409 && error.code === 'NORM_SHOWROOM_INACTIVE');
        assert.equal(ran(calls, WRITE_SQL), false);
    });
    await withGovernanceStore({ values: [{ slab_id: 7, branch_id: 2, norm_pcs: 5 }], events: [staleProposal], slabs: [] }, async () => {
        await assert.rejects(approveNormProposal(40, ADMIN, WHY), (error) => error.status === 409 && error.code === 'NORM_CONFIGURATION_CHANGED');
    });
    await withGovernanceStore({ branches: [] }, async ({ calls }) => {
        await assert.rejects(upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 3 }], MANAGER, WHY),
            (error) => error.status === 409 && error.code === 'NORM_SHOWROOM_INACTIVE', 'no proposal for a closed showroom');
        assert.equal(ran(calls, /INSERT INTO audit/), false);
    });
});

test('OQ-12 caps: MFG-type and category norms stay monitoring only, so a branch manager saves them directly', async () => {
    await withGovernanceStore({}, async ({ calls, store }) => {
        const outcome = await saveCategoryValues([{ product_id: 4, branch_id: 2, norm_value: 12.5 }], MANAGER, WHY);
        assert.deepEqual(outcome, { saved: 1, changed: 1, unchanged: 0 });
        assert.ok(ran(calls, /INSERT INTO inventory\.stock_cat_norm_values/));
        assert.deepEqual(store.events.map((event) => [event.event_type, event.before_state.norm_value, event.after_state.norm_value]),
            [['category_norm_value_changed', null, 12.5]], 'applied and audited at once; no proposal');
    });
    await withReadStore(readAnswers, async () => {
        const mfg = await getMfgTypeGrid(1, pastDay, MANAGER);
        assert.equal(mfg.meta.capacityRelevant, false);
        assert.equal(Object.hasOwn(mfg, 'capacity'), false, 'MFG grids never carry an ordering allowance');
        assert.equal(Object.hasOwn(mfg, 'pendingProposals'), false);
    });
});

const governanceRouteGuard = (path, method, role) => {
    const layer = orgRoutes.stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
    assert.ok(layer, `${method.toUpperCase()} ${path} exists`);
    const response = reply(); let allowed = false;
    layer.route.stack[0].handle({ user: { role } }, response.res, () => { allowed = true; });
    return allowed ? 'allowed' : response.state.status;
};

test('OQ-12 routes: approve needs inventory or admin, reject also admits the proposing branch manager, and the layout editor is structure-only', () => {
    const roles = ['super_admin', 'admin', 'inventory', 'branch_manager', 'manager', 'floor_manager', 'user', 'vendor'];
    const allowedRoles = (path, method) => roles.filter((role) => governanceRouteGuard(path, method, role) === 'allowed');
    assert.deepEqual(allowedRoles('/norms/proposals/:id/approve', 'post'), ['super_admin', 'admin', 'inventory']);
    assert.deepEqual(allowedRoles('/norms/proposals/:id/reject', 'post'), ['super_admin', 'admin', 'inventory', 'branch_manager']);
    assert.deepEqual(allowedRoles('/norms/proposals', 'get'), ['super_admin', 'admin', 'inventory', 'branch_manager', 'manager', 'floor_manager', 'user']);
    assert.deepEqual(allowedRoles('/norms/products/:productId/slab-layout', 'put'), ['super_admin', 'admin', 'inventory']);
    assert.deepEqual(allowedRoles('/norms/values', 'put'), ['super_admin', 'admin', 'inventory', 'branch_manager'], 'branch managers keep value rights');
});

test('OQ-12 controller: a branch manager save answers with its pending proposals; the approve route refuses a branch manager with 403', async () => {
    await withGovernanceStore({ values: [{ slab_id: 7, branch_id: 2, norm_pcs: 5 }] }, async ({ store }) => {
        const saved = reply();
        await saveNormValuesRoute({ user: MANAGER, body: { values: [{ slab_id: 7, branch_id: 2, norm_pcs: 6 }], reason: WHY.reason } }, saved.res);
        assert.equal(saved.state.status, 200);
        assert.deepEqual([saved.state.body.changed, saved.state.body.proposed, saved.state.body.proposals[0].proposed_pcs], [0, 1, 6]);
        const refused = reply();
        await approveNormProposalRoute({ user: MANAGER, params: { id: String(saved.state.body.proposals[0].id) }, body: WHY }, refused.res);
        assert.deepEqual([refused.state.status, refused.state.body.code], [403, 'NORM_APPROVAL_FORBIDDEN']);
        assert.equal(pieces(store, 7, 2), 5);
    });
});

test('OQ-12 proposal list: fixed PAGINATION_PAGE_SIZE per page, scoped to the viewer showrooms, and what each viewer may do', async () => {
    const row = { id: 61, actor_type: 'employee', actor_id: 9, reason: WHY.reason, created_at: '2026-09-18T05:00:00+00:00',
        before_state: { slab_id: 7, branch_id: 2, norm_pcs: 5 }, after_state: { slab_id: 7, branch_id: 2, norm_pcs: 8, actor_name: 'Manager QA', actor_role: 'branch_manager' },
        slab_id: 7, branch_id: 2, product_id: 6, product_name: 'RING', main_category: 'gold-plain', min_weight: '0.000', max_weight: '10.000',
        current_pcs: 5, resolution_event: null, branch_code: 'QA', branch_name: 'Showroom A' };
    await withReadStore((sql) => (/WITH resolved AS/.test(sql) ? rowsOf([{ total: PAGINATION_PAGE_SIZE + 1, pending: 3, rows: [row] }]) : undefined), async (calls) => {
        const listed = reply();
        await listNormProposalsRoute({ user: MANAGER, query: { page: '2', perPage: '100', status: 'all', main_category: 'gold-plain' } }, listed.res);
        assert.equal(listed.state.status, 200);
        assert.deepEqual(listed.state.body.pagination, { page: 2, perPage: PAGINATION_PAGE_SIZE, total: PAGINATION_PAGE_SIZE + 1, pages: 2 });
        assert.deepEqual(listed.state.body.counts, { pending: 3 });
        const [item] = listed.state.body.data;
        assert.deepEqual([item.status, item.before_pcs, item.proposed_pcs, item.current_pcs, item.branch_code, item.can_approve, item.can_withdraw],
            ['pending', 5, 8, 5, 'QA', false, true]);
        const [call] = calls.filter(({ sql }) => /WITH resolved AS/.test(sql));
        assert.deepEqual(call.params.slice(2), [false, [2], null, null, 'gold-plain', true,
            Object.values(NORM_PROPOSAL_RESOLUTION_EVENTS), PAGINATION_PAGE_SIZE, PAGINATION_PAGE_SIZE], 'scope, filters and one fixed page');
        assert.match(call.sql, /HISTORICAL label join/);
        const approver = await listNormProposals(INVENTORY, { status: 'pending' });
        assert.deepEqual([approver.rows[0].can_approve, approver.rows[0].can_reject, approver.rows[0].can_withdraw], [true, true, false]);
        const bad = reply();
        await listNormProposalsRoute({ user: ADMIN, query: { status: 'everything' } }, bad.res);
        assert.deepEqual([bad.state.status, bad.state.body.code], [422, 'NORM_INVALID_FIELD']);
    });
});

test('OQ-12 grid: pending increases ride on the read-only grid read and are pruned to the viewer showrooms', async () => {
    const answer = (sql) => {
        if (/to_regclass\('inventory\.order_capacity_scopes'\)/.test(sql)) return rowsOf([{ available: false }]);
        if (/to_regclass\('audit\.stock_order_events'\)/.test(sql)) return rowsOf([{ available: true }]);
        if (/FROM core\.v_active_branches\s+WHERE is_active = TRUE AND \(\$1::boolean/.test(sql)) {
            return rowsOf([{ id: 2, code: 'QA', name: 'Showroom A', city: 'X', active_since: '2020-01-01' },
                { id: 3, code: 'QB', name: 'Showroom B', city: 'X', active_since: '2020-01-01' }]);
        }
        if (/p\.event_type = \$1 AND p\.order_id IS NULL/.test(sql)) {
            return rowsOf([2, 3].map((branchId) => ({ id: 60 + branchId, actor_type: 'employee', actor_id: 9, reason: WHY.reason, created_at: '2026-09-18T05:00:00Z',
                before_state: { slab_id: 7, branch_id: branchId, norm_pcs: 5 }, after_state: { slab_id: 7, branch_id: branchId, norm_pcs: 8, actor_name: 'Manager QA' } })));
        }
        return readAnswers(sql);
    };
    await withReadStore(answer, async (calls) => {
        const response = reply();
        await getNormGridRoute({ user: MANAGER, params: { id: '1' }, query: { date: pastDay } }, response.res);
        assert.equal(response.state.status, 200);
        const grid = response.state.body;
        assert.deepEqual(Object.keys(grid.pendingProposals[7]), ['2'], 'another showroom’s proposal is pruned');
        assert.deepEqual([grid.pendingProposals[7][2].proposed_pcs, grid.pendingProposals[7][2].can_withdraw, grid.pendingProposals[7][2].can_approve], [8, true, false]);
        assert.deepEqual(grid.meta.normChangePolicy, { increasesNeedApproval: true, canApproveIncreases: false, proposalsAvailable: true });
        assert.deepEqual(grid.branches.map((branch) => branch.id), [2]);
        assert.equal(grid.capacity, null, 'capacity tables not installed');
        const statements = calls.filter(({ sql }) => sql !== 'CONNECT');
        assert.deepEqual(statements.filter(({ sql }) => FORBIDDEN_WRITE.test(sql)).map(({ sql }) => sql.slice(0, 60)), []);
        assert.equal(calls.find(({ sql }) => /^BEGIN/.test(sql)).sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const roster = calls.find(({ sql }) => /FROM core\.v_active_branches\s+WHERE is_active = TRUE AND \(\$1::boolean/.test(sql));
        assert.deepEqual(roster.params, [false, [2]], 'the service reads the viewer roster');
    });
    await withReadStore(answer, async () => {
        const grid = await getProductGrid(1, pastDay, { role: 'user', account_type: 'employee', sub: 30, branch_ids: [2] });
        assert.equal(Object.hasOwn(grid, 'capacity'), false, 'the user role sees norms but never allowances');
        assert.equal(grid.meta.normChangePolicy.increasesNeedApproval, false);
    });
});

test('OQ-12 discovery: stock names stay read-only suggestions for every viewer, and the listing reads only the viewer roster', async () => {
    await withReadStore(readAnswers, async (calls) => {
        const response = reply();
        await listNormProductsRoute({ user: MANAGER, query: { main_category: 'gold-plain' } }, response.res);
        assert.equal(response.state.status, 200);
        assert.deepEqual(response.state.body.products.map((row) => [row.id, row.configured]), [[1, true], ['unconfigured:product:CHAIN', false]]);
        assert.deepEqual(calls.filter(({ sql }) => FORBIDDEN_WRITE.test(sql)).map(({ sql }) => sql.slice(0, 60)), [], 'discovery inserts nothing on GET');
        const roster = calls.find(({ sql }) => /FROM core\.v_active_branches\s+WHERE is_active = TRUE AND \(\$1::boolean/.test(sql));
        assert.deepEqual(roster.params, [false, [2]]);
    });
    await withReadStore(readAnswers, async (calls) => {
        const grid = await getCategoryGrid('gold-plain', pastDay, 'product', MANAGER);
        assert.equal(grid.meta.capacityRelevant, false, 'category weight and carat targets never cap ordering');
        assert.deepEqual(calls.filter(({ sql }) => FORBIDDEN_WRITE.test(sql)).map(({ sql }) => sql.slice(0, 60)), []);
        assert.equal(calls.find(({ sql }) => /^BEGIN/.test(sql)).sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        assert.ok(grid.products.filter((row) => row.configured === false).every((row) => String(row.id).startsWith('unconfigured:')));
    });
});

test('W8-03: an interim-complete showroom is known coverage with its own state', () => {
    const base = { fieldsReady: true, ambiguous: false, unknownMeasurements: 0 };
    assert.equal(normBranchState({ ...base, proof: { state: 'interim', complete: true } }), 'interim');
    assert.equal(normBranchState({ ...base, proof: { state: 'complete', complete: true } }), 'complete');
    assert.equal(normBranchState({ ...base, proof: { state: 'confirmed_zero', complete: true } }), 'complete');
    assert.equal(normBranchState({ ...base, proof: { state: 'interim', complete: true }, unknownMeasurements: 2 }), 'measurement_unknown');
    assert.equal(normBranchState({ ...base, proof: { state: 'unverified', complete: false } }), 'unverified');
});

/* ─── Whole slab layout with commitment remap (W4-03 integration) ───── */
const layoutScope = (id, slabId, min, max, upper, outstanding) => ({ id, branch_id: 4, norm_product_id: 6, norm_slab_id: slabId, state: 'active',
    measurement_basis: 'net_weight_g', min_weight: min, max_weight: max, upper_inclusive: upper, stock_category_value: 'gold-plain',
    stock_product_column: 'Product', stock_product_value: 'RING', stock_measurement_column: 'NW', outstanding_pcs: outstanding });
const layoutCommitment = (id, lineId, net, remaining, scopeId) => ({ id, order_id: 1, order_line_id: lineId, scope_id: scopeId, mapping_id: 12,
    committed_pcs: remaining, cancelled_pcs: 0, reflected_pcs: 0, baseline_stock_tag_ids: null, baseline_source_reference: null,
    baseline_snapshot_fingerprint: null, product_id: 33, snapshot_vendor_tag_id: 'VT-33', source_line_key: null, snapshot_net_weight: net,
    snapshot_diamond_carat: null, order_no: 'VO-1', order_status: 'sent_to_vendor', mapping_norm_product_id: 6 });
const LAYOUT_PRODUCT = Object.freeze({ ...PRODUCT_ROW, id: 6 });
const withLayoutStore = async ({ slabs = [slabRow(7, 0, 5, 4), { ...slabRow(11, 5, 10, 8), sort_order: 1 }], scopes = [], commitments = [], values = [] } = {}, run) => {
    await withReadStore((sql, params) => {
        if (/FROM inventory\.stock_norm_products WHERE id = \$1 FOR UPDATE/.test(sql)) return rowsOf([LAYOUT_PRODUCT]);
        if (/FROM inventory\.stock_norm_slabs WHERE product_id = \$1 ORDER BY id FOR UPDATE/.test(sql)) return rowsOf(slabs.map((slab) => ({ ...slab, product_id: 6 })));
        if (/FROM inventory\.order_capacity_scopes s WHERE s\.norm_slab_id = ANY/.test(sql)) return rowsOf(scopes.filter((scope) => params[0].includes(scope.norm_slab_id)));
        if (/SELECT id FROM inventory\.order_capacity_scopes\s+WHERE norm_product_id = ANY/.test(sql)) {
            return rowsOf(scopes.filter((scope) => params[1].includes(scope.norm_slab_id)).map((scope) => ({ id: scope.id })));
        }
        if (/FROM inventory\.stock_norm_products WHERE id=\$1/.test(sql)) return rowsOf([{ id: 6, main_category: 'gold-plain' }]);
        if (/SELECT s\.\* FROM inventory\.order_capacity_scopes s JOIN inventory\.stock_norm_slabs n/.test(sql)) return rowsOf(scopes);
        if (/JOIN vendors\.order_items oi ON oi\.id=c\.order_line_id/.test(sql)) return rowsOf(commitments);
        if (/UPDATE inventory\.order_commitments SET scope_id=\$2/.test(sql)) return rowsOf(params[2].map((id) => ({ id })));
        if (/UPDATE inventory\.order_capacity_scopes/.test(sql)) return rowsOf(params[0].map((id) => ({ id })));
        if (/UPDATE inventory\.stock_norm_slabs/.test(sql)) {
            return rowsOf([{ id: params[4], product_id: 6, min_weight: params[0], max_weight: params[1], sort_order: params[2], avg_weight: params[3] }]);
        }
        if (/INSERT INTO inventory\.stock_norm_slabs/.test(sql)) {
            return rowsOf([{ id: 99, product_id: params[0], min_weight: params[1], max_weight: params[2], sort_order: params[3], avg_weight: params[4] }]);
        }
        if (/FROM inventory\.stock_norm_values\s+WHERE slab_id = ANY/.test(sql)) return rowsOf(values.filter((value) => params[0].includes(value.slab_id)));
        if (/SELECT COUNT\(\*\)::int AS count\s+FROM inventory\.vendor_product_norm_mappings/.test(sql)) return rowsOf([{ count: 0 }]);
        if (/FROM inventory\.order_commitments WHERE scope_id = ANY/.test(sql)) return rowsOf([{ count: 0, outstanding_pcs: 0 }]);
        return rowsOf([]);
    }, run);
};
const SPLIT = Object.freeze([{ id: 7, min_weight: 0, max_weight: 4, avg_weight: 3 }, { id: 11, min_weight: 4, max_weight: 10, avg_weight: 8 }]);

test('W4-03 layout: exact-weight rows, overlaps and non-structure roles are refused before anything is written', async () => {
    await withLayoutStore({}, async (calls) => {
        await assert.rejects(saveSlabLayout(6, { slabs: SPLIT, ...WHY }, MANAGER), (error) => error.status === 403 && error.code === 'NORM_STRUCTURE_FORBIDDEN');
        assert.equal(calls.length, 0, 'a branch manager is refused before any query');
        await assert.rejects(saveSlabLayout(6, { slabs: [...SPLIT, { min_weight: 10, max_weight: 10 }], ...WHY }, INVENTORY),
            (error) => error.status === 422 && error.code === 'NORM_SLAB_ZERO_WIDTH', 'OQ-12 strict: exact-weight slabs are rejected');
        await assert.rejects(saveSlabLayout(6, { slabs: [{ id: 7, min_weight: 0, max_weight: 6, avg_weight: 3 }, { id: 11, min_weight: 5, max_weight: 10, avg_weight: 8 }], ...WHY }, INVENTORY),
            (error) => error.status === 409 && error.code === 'NORM_SLAB_OVERLAP' && error.details.conflicting_slab_ids.join() === '7,11');
        await assert.rejects(saveSlabLayout(6, { slabs: [...SPLIT, { min_weight: 9, max_weight: 12, avg_weight: 10 }], ...WHY }, INVENTORY),
            (error) => error.code === 'NORM_SLAB_OVERLAP' && error.details.conflicting_rows.join() === '2', 'a new row is named by its position');
        await assert.rejects(saveSlabLayout(6, { slabs: [{ id: 7, min_weight: 0, max_weight: 4 }, { id: 7, min_weight: 4, max_weight: 10 }], ...WHY }, INVENTORY),
            (error) => error.status === 422 && error.code === 'NORM_SLAB_LAYOUT_INVALID');
        await assert.rejects(saveSlabLayout(6, { slabs: [{ id: 8, min_weight: 0, max_weight: 4 }], ...WHY }, INVENTORY),
            (error) => error.status === 409 && error.code === 'NORM_CONFIGURATION_CHANGED', 'a slab of another product');
        assert.equal(ran(calls, WRITE_SQL), false);
    });
    await withLayoutStore({}, async (calls) => {
        const same = await saveSlabLayout(6, { slabs: [{ id: 7, min_weight: 0, max_weight: 5, avg_weight: 4 }, { id: 11, min_weight: 5, max_weight: 10, avg_weight: 8 }] }, INVENTORY);
        assert.equal(same.changed, false, 'an unchanged layout needs no reason and writes nothing');
        assert.equal(ran(calls, WRITE_SQL), false);
    });
});

test('W4-03 layout: moving commitments returns the remap preview first, then applies it with the slabs in one gated transaction', async () => {
    const scopes = [layoutScope(8, 7, '0.000', '5.000', false, 3), layoutScope(12, 11, '5.000', '10.000', true, 4)];
    const commitments = [layoutCommitment(201, 2001, '3.000', 2, 8), layoutCommitment(202, 2002, '4.500', 1, 8), layoutCommitment(203, 2003, '7.000', 4, 12)];
    let fingerprint;
    await withLayoutStore({ scopes, commitments }, async (calls) => {
        await assert.rejects(saveSlabLayout(6, { slabs: SPLIT, ...WHY }, INVENTORY), (error) => {
            assert.equal(error.status, 409);
            assert.equal(error.code, 'NORM_SLAB_REMAP_REQUIRED');
            const preview = error.details.remap;
            assert.match(preview.fingerprint, /^[0-9a-f]{64}$/);
            assert.deepEqual(preview.scopes, [{ scope_id: 8, outstanding_pcs: 3 }, { scope_id: 12, outstanding_pcs: 4 }]);
            assert.deepEqual(preview.lines.map((line) => [line.commitment_id, line.moves, line.from_scope_id, line.to_scope_id]),
                [[201, false, 8, 8], [202, true, 8, 12], [203, false, 12, 12]], 'the 4.5 g line follows its measurement into [4, 10)');
            assert.deepEqual([preview.blocked_lines, preview.can_apply, preview.requires_acknowledgement], [[], true, false]);
            fingerprint = preview.fingerprint;
            return true;
        });
        assert.equal(ran(calls, WRITE_SQL), false, 'a preview writes nothing');
        assert.equal(calls.at(-1).sql, 'ROLLBACK');
    });
    await withLayoutStore({ scopes, commitments }, async (calls) => {
        await assert.rejects(saveSlabLayout(6, { slabs: SPLIT, ...WHY, remap: { expected_fingerprint: 'stale-preview' } }, INVENTORY),
            (error) => error.status === 409 && error.code === 'REMAP_PREVIEW_CHANGED');
        assert.equal(ran(calls, /UPDATE inventory\.stock_norm_slabs|SET scope_id=\$2/), false);
    });
    await withLayoutStore({ scopes, commitments }, async (calls) => {
        const saved = await saveSlabLayout(6, { slabs: SPLIT, ...WHY, remap: { expected_fingerprint: fingerprint } }, INVENTORY);
        assert.deepEqual([saved.changed, saved.updated, saved.created, saved.deleted, saved.review_required_scope_ids], [true, 2, 0, 0, [8, 12]]);
        assert.deepEqual(saved.remap, { fingerprint, moved: 1, commitment_ids: [202], acknowledge_baseline_loss: false });
        assert.deepEqual(saved.review_required_scopes, [
            { scope_id: 8, branch_id: 4, norm_slab_id: 7, interval_shrinks: true },
            { scope_id: 12, branch_id: 4, norm_slab_id: 11, interval_shrinks: false },
        ], 'the scope whose interval shrank is re-reviewed first');
        assert.deepEqual(calls.find(({ sql }) => sql.includes('SET scope_id=$2')).params, [8, 12, [202]]);
        const order = [/pg_advisory_xact_lock/, /SET scope_id=\$2/, /UPDATE inventory\.order_capacity_scopes/, /UPDATE inventory\.stock_norm_slabs/, /^COMMIT$/]
            .map((pattern) => position(calls, pattern));
        assert.deepEqual([...order].sort((a, b) => a - b), order, 'gate, remap, park, slabs, commit in one transaction');
        const slabEvents = calls.filter(({ sql }) => /INSERT INTO audit\.stock_order_events/.test(sql) && /jsonb_to_recordset/.test(sql))
            .flatMap(({ params }) => JSON.parse(params[0]));
        assert.deepEqual(slabEvents.map((event) => [event.event_type, event.before_state.max_weight, event.after_state.max_weight]),
            [['norm_slab_changed', 5, 4], ['norm_slab_changed', 10, 10]]);
        assert.deepEqual([slabEvents[0].after_state.layout, slabEvents[0].after_state.remapped_commitment_ids, slabEvents[0].after_state.review_required_scope_ids],
            [true, [202], [8, 12]]);
    });
});

test('W4-03 layout: removing a slab needs the saved value count and a slab used by a scope cannot be removed', async () => {
    const values = [{ slab_id: 11, branch_id: 2, norm_pcs: 4 }];
    await withLayoutStore({ values }, async (calls) => {
        await assert.rejects(saveSlabLayout(6, { slabs: [{ id: 7, min_weight: 0, max_weight: 10, avg_weight: 4 }], ...WHY }, INVENTORY),
            (error) => error.status === 422 && error.code === 'NORM_DELETE_CONFIRMATION_REQUIRED' && error.details.value_count === 1);
        assert.equal(ran(calls, WRITE_SQL), false);
    });
    await withLayoutStore({ values }, async (calls) => {
        const saved = await saveSlabLayout(6, { slabs: [{ id: 7, min_weight: 0, max_weight: 10, avg_weight: 4 }], ...WHY, confirm_value_count: 1 }, INVENTORY);
        assert.deepEqual([saved.updated, saved.deleted], [1, 1]);
        assert.deepEqual(calls.find(({ sql }) => /DELETE FROM inventory\.stock_norm_slabs WHERE id = ANY/.test(sql)).params, [[11]]);
        const [deleted] = calls.filter(({ sql }) => /INSERT INTO audit\.stock_order_events/.test(sql)).flatMap(({ params }) => JSON.parse(params[0]));
        assert.deepEqual(deleted.before_state.values, values, 'deleted values stay in the history');
    });
    await withLayoutStore({ scopes: [layoutScope(12, 11, '5.000', '10.000', true, 0)] }, async () => {
        await assert.rejects(saveSlabLayout(6, { slabs: [{ id: 7, min_weight: 0, max_weight: 10, avg_weight: 4 }], ...WHY }, INVENTORY),
            (error) => error.status === 409 && error.code === 'NORM_HAS_DEPENDENCIES' && error.details.scopes === 1);
    });
    await withLayoutStore({}, async () => {
        const response = reply();
        await saveNormSlabLayoutRoute({ user: INVENTORY, params: { productId: '6' },
            body: { slabs: [{ id: 7, min_weight: 0, max_weight: 5, avg_weight: 4 }, { id: 11, min_weight: 5, max_weight: 10, avg_weight: 8 }, { min_weight: 10, max_weight: 20, avg_weight: 12 }], ...WHY } }, response.res);
        assert.equal(response.state.status, 200);
        assert.deepEqual([response.state.body.created, response.state.body.slabs.map((slab) => Number(slab.id))], [1, [7, 11, 99]]);
    });
});

/* ─── Owned PostgreSQL scenario ───────────────────────────────────── */
const governanceDb = await requireDisposableUrl('NORM_GOVERNANCE_TEST_URL', /^sunaar_norm_governance_test_w9_04[a-z0-9_]*$/, { appPool: pool });
after(async () => {
    if (!governanceDb.enabled) return;
    await pool.end().catch(() => {});
    await governanceDb.close();
});

const GOVERNANCE_DDL = `CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA vendors; CREATE SCHEMA audit; CREATE SCHEMA sales;
    CREATE TABLE core.branches(id integer PRIMARY KEY, code text NOT NULL, name text, city text, is_active boolean NOT NULL DEFAULT TRUE,
        opened_on date, active_since date, sells BOOLEAN NOT NULL DEFAULT TRUE);
    CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.city, b.is_active, b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE
    CREATE TABLE inventory.stock_norm_products(id serial PRIMARY KEY, main_category varchar(40) NOT NULL, name varchar(120) NOT NULL,
        is_active boolean NOT NULL DEFAULT TRUE, sort_order integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT NOW(),
        updated_at timestamptz NOT NULL DEFAULT NOW(), is_hidden boolean NOT NULL DEFAULT FALSE, norm_type varchar(20) NOT NULL DEFAULT 'product',
        parent_product_id integer REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE, stock_turn_divisor integer);
    CREATE UNIQUE INDEX uq_norm_products_scope_name ON inventory.stock_norm_products (main_category, norm_type, name);
    CREATE TABLE inventory.stock_norm_slabs(id serial PRIMARY KEY, product_id integer NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
        min_weight numeric(12,3) NOT NULL, max_weight numeric(12,3) NOT NULL, sort_order integer NOT NULL DEFAULT 0, avg_weight numeric(14,3),
        created_at timestamptz NOT NULL DEFAULT NOW(), updated_at timestamptz NOT NULL DEFAULT NOW(), CHECK (max_weight >= min_weight));
    CREATE TABLE inventory.stock_norm_values(id serial PRIMARY KEY, slab_id integer NOT NULL REFERENCES inventory.stock_norm_slabs(id) ON DELETE CASCADE,
        branch_id integer NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE, norm_pcs integer NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT NOW(), UNIQUE (slab_id, branch_id));
    CREATE TABLE inventory.stock_norm_mfg_values(id serial PRIMARY KEY, slab_id integer NOT NULL REFERENCES inventory.stock_norm_slabs(id) ON DELETE CASCADE,
        branch_id integer NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE, mfg_type_id integer NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
        norm_pcs integer NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT NOW(), UNIQUE (slab_id, branch_id, mfg_type_id));
    CREATE TABLE inventory.stock_cat_norm_values(id serial PRIMARY KEY, product_id integer NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
        branch_id integer NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE, norm_value numeric(14,3) NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT NOW(), updated_at timestamptz NOT NULL DEFAULT NOW(), UNIQUE (product_id, branch_id));
    CREATE TABLE inventory.stock_snapshots(id bigserial PRIMARY KEY, snapshot_date date, source text, created_at timestamptz NOT NULL DEFAULT NOW(),
        _tag_id text, _branch_code text, _branch_id integer, _category text, _main_category text, "Product" text, "MFG_Type" text, "NW" text, "Carat" text);
    CREATE TABLE vendors.accounts(id integer PRIMARY KEY, is_active boolean NOT NULL DEFAULT TRUE, vendor_name text NOT NULL DEFAULT 'Fixture Vendor',
        contact_person text, main_categories text[] NOT NULL DEFAULT ARRAY[]::text[]);
    CREATE TABLE vendors.products(id integer PRIMARY KEY, vendor_id integer NOT NULL REFERENCES vendors.accounts(id), name text NOT NULL DEFAULT 'Fixture Item',
        vendor_tag_id text, master_category text, gross_weight numeric, net_weight numeric(12,3), diamond_carat numeric(12,3),
        status text NOT NULL DEFAULT 'approved', stock_pcs integer, created_at timestamptz NOT NULL DEFAULT NOW());
    CREATE TABLE vendors.orders(id integer PRIMARY KEY, vendor_id integer REFERENCES vendors.accounts(id), branch_id integer, order_type text,
        status text NOT NULL, submitted_at timestamptz);
    CREATE TABLE vendors.order_items(id integer PRIMARY KEY, order_id integer NOT NULL REFERENCES vendors.orders(id), product_id integer, quantity integer,
        snapshot_net_weight numeric(12,3), snapshot_diamond_carat numeric(12,3), snapshot_master_category text, snapshot_vendor_tag_id text);
    CREATE TABLE sales.transactions(_branch_id integer, _main_category text, sale_date date, cat text, productcat text, mfg_type text,
        qty numeric, nw numeric, dmdwt numeric);`;

const GOVERNANCE_ROWS = `INSERT INTO core.branches(id, code, name, city, is_active, active_since) VALUES
        (2,'QA','Showroom A','Fixture',TRUE,'2020-01-01'),(3,'QB','Showroom B','Fixture',TRUE,'2020-01-01'),
        (4,'QC','Closed Showroom','Fixture',FALSE,'2020-01-01');
    INSERT INTO inventory.stock_norm_products(id, main_category, name, norm_type) VALUES (6,'gold-plain','RING','product'),(12,'gold-plain','BANGLE','product');
    SELECT setval(pg_get_serial_sequence('inventory.stock_norm_products','id'), 100);
    INSERT INTO inventory.stock_norm_slabs(id, product_id, min_weight, max_weight, avg_weight) VALUES (7,6,0,10,5),(8,6,10,20,15),(13,12,0,50,20);
    SELECT setval(pg_get_serial_sequence('inventory.stock_norm_slabs','id'), 100);
    INSERT INTO inventory.stock_norm_values(slab_id, branch_id, norm_pcs) VALUES (7,2,5),(7,3,9),(8,2,4),(13,2,1);
    INSERT INTO inventory.order_capacity_scopes(id, branch_id, norm_product_id, norm_slab_id, measurement_basis, min_weight, max_weight, upper_inclusive,
            stock_product_column, stock_product_value, stock_measurement_column, stock_category_value, reviewed_by_type, reviewed_by_id, review_reason)
        VALUES (41,2,6,7,'net_weight_g',0,10,FALSE,'Product','RING','NW','gold-plain','admin',1,'Fixture scope');`;

test('owned PostgreSQL: OQ-12 proposals, approval under the capacity gate, read-only discovery and the strict slab layout rules', {
    skip: governanceDb.skip,
    timeout: 180000,
}, async (t) => {
    const db = governanceDb.pool;
    const one = async (sql, params) => (await db.query(sql, params)).rows[0];
    const count = async (sql, params) => Number((await one(sql, params)).count);
    const saved = async (slab, branch) => (await one('SELECT norm_pcs FROM inventory.stock_norm_values WHERE slab_id = $1 AND branch_id = $2', [slab, branch]))?.norm_pcs ?? null;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    /* Only the schemas this scenario creates are dropped afterwards. */
    t.after(async () => { await db.query('DROP SCHEMA IF EXISTS sales, audit, vendors, inventory, core CASCADE'); });
    await db.query(GOVERNANCE_DDL);
    const migration = await readFile(new URL('../db/migrations/2026_09_13_order_capacity.sql', import.meta.url), 'utf8');
    await db.query(migration);
    await db.query(migration);
    await db.query(GOVERNANCE_ROWS);
    await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date, _tag_id, _branch_id, _main_category, "Product", "NW")
        VALUES ($1,'G1',2,'gold-plain','RING','4'),($1,'G2',2,'gold-plain','ANKLET','3')`, [today]);

    let proposalId;
    await t.test('a branch manager increase is a proposal and its decrease applies; the allowance does not grow', async () => {
        const outcome = await upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 8 }, { slab_id: 8, branch_id: 2, norm_pcs: 3 }], MANAGER, WHY);
        assert.deepEqual([outcome.saved, outcome.proposed, outcome.proposals[0].current_pcs, outcome.proposals[0].proposed_pcs], [1, 1, 5, 8]);
        proposalId = outcome.proposals[0].id;
        assert.ok(Number.isSafeInteger(proposalId));
        assert.deepEqual([await saved(7, 2), await saved(8, 2)], [5, 3]);
        const proposal = await one(`SELECT scope_id, reason, before_state, after_state FROM audit.stock_order_events WHERE id = $1`, [proposalId]);
        assert.deepEqual([Number(proposal.scope_id), proposal.reason, proposal.before_state.norm_pcs, proposal.after_state.norm_pcs], [41, WHY.reason, 5, 8]);
        const retry = await upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 8 }], MANAGER, WHY);
        assert.deepEqual([retry.proposals[0].id, retry.proposals[0].already_pending], [proposalId, true]);
        assert.equal(await count(`SELECT COUNT(*) FROM audit.stock_order_events WHERE event_type = $1`, [NORM_PROPOSAL_EVENT]), 1);
    });

    await t.test('norm GETs stay read-only: the grid shows the pending increase and stock names stay unconfigured suggestions', async () => {
        const productsBefore = await count('SELECT COUNT(*) FROM inventory.stock_norm_products');
        const eventsBefore = await count('SELECT COUNT(*) FROM audit.stock_order_events');
        const products = await listProducts({ main_category: 'gold-plain', user: MANAGER });
        assert.deepEqual(products.filter((row) => !row.configured).map((row) => row.id), ['unconfigured:product:ANKLET']);
        const grid = await getProductGrid(6, today, MANAGER);
        assert.deepEqual([grid.pendingProposals[7][2].id, grid.pendingProposals[7][2].proposed_pcs, grid.pendingProposals[7][2].can_withdraw], [proposalId, 8, true]);
        assert.deepEqual(grid.branches.map((branch) => branch.id), [2]);
        assert.equal(grid.meta.normChangePolicy.increasesNeedApproval, true);
        assert.deepEqual([await count('SELECT COUNT(*) FROM inventory.stock_norm_products'), await count('SELECT COUNT(*) FROM audit.stock_order_events')],
            [productsBefore, eventsBefore], 'discovery and grid reads insert nothing');
    });

    await t.test('the proposal list is scoped and paged; approval waits on the capacity gate and writes the value with its history', async () => {
        const scoped = await listNormProposals(MANAGER, { status: 'pending' });
        assert.deepEqual([scoped.total, scoped.counts.pending, scoped.rows[0].branch_code, scoped.rows[0].product_name, scoped.rows[0].current_pcs],
            [1, 1, 'QA', 'RING', 5]);
        assert.equal((await listNormProposals(FAR_INVENTORY, { status: 'pending' })).total, 0, 'another showroom’s inventory user does not see it');
        await assert.rejects(approveNormProposal(proposalId, FAR_INVENTORY, WHY), (error) => error.code === 'NORM_BRANCH_FORBIDDEN');
        const gate = await db.connect();
        try {
            await gate.query('BEGIN');
            await lockCapacityTx(gate);
            const request = approveNormProposal(proposalId, INVENTORY, { reason: 'Approved for the festival' });
            let waiting = false;
            for (let attempt = 0; attempt < 200 && !waiting; attempt++) {
                waiting = (await db.query(`SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
                    WHERE l.locktype = 'advisory' AND l.classid = 19860913 AND l.objid = 1 AND NOT l.granted AND a.datname = current_database()`)).rowCount > 0;
                if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
            }
            assert.equal(waiting, true, 'the approval is observed waiting on the capacity gate');
            assert.equal(await saved(7, 2), 5);
            await gate.query('COMMIT');
            assert.equal((await request).status, 'approved');
        } finally { gate.release(); }
        assert.equal(await saved(7, 2), 8);
        const change = await one(`SELECT actor_id, scope_id, reason, after_state FROM audit.stock_order_events
            WHERE event_type = 'norm_value_changed' AND after_state->>'proposal_id' = $1`, [String(proposalId)]);
        assert.deepEqual([change.actor_id, Number(change.scope_id), change.reason, change.after_state.proposed_by_name], [7, 41, 'Approved for the festival', 'Manager QA']);
        await assert.rejects(approveNormProposal(proposalId, ADMIN, WHY), (error) => error.code === 'NORM_PROPOSAL_RESOLVED');
        const approved = await listNormProposals(ADMIN, { status: 'approved' });
        assert.deepEqual([approved.rows[0].status, approved.rows[0].resolution.actor_name, approved.rows[0].current_pcs], ['approved', 'Inventory QA', 8]);
    });

    await t.test('rejected, withdrawn and superseded proposals leave the norm alone; the full list pages at PAGINATION_PAGE_SIZE', async () => {
        const first = (await upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 12 }], MANAGER, WHY)).proposals[0];
        assert.equal((await rejectNormProposal(first.id, ADMIN, { reason: 'Stock is already high' })).status, 'rejected');
        for (let step = 1; step <= 15; step++) await upsertValues([{ slab_id: 8, branch_id: 2, norm_pcs: 3 + step }], MANAGER, { reason: `Step ${step}` });
        const pending = await listNormProposals(MANAGER, { status: 'pending' });
        assert.deepEqual([pending.total, pending.rows[0].proposed_pcs], [1, 18], 'each new value superseded the previous proposal');
        assert.equal((await rejectNormProposal(pending.rows[0].id, MANAGER, { reason: 'Entered by mistake' })).status, 'withdrawn');
        assert.deepEqual([await saved(7, 2), await saved(8, 2)], [8, 3]);
        /* 17 proposals, read on every fixed page the shared page size implies. */
        const pageCount = Math.ceil(17 / PAGINATION_PAGE_SIZE);
        const proposalPages = [];
        for (let page = 1; page <= pageCount; page += 1) {
            proposalPages.push(await listNormProposals(ADMIN, { status: 'all', limit: PAGINATION_PAGE_SIZE, offset: (page - 1) * PAGINATION_PAGE_SIZE }));
        }
        const all = proposalPages[0];
        assert.deepEqual([all.total, all.rows.length, proposalPages.at(-1).rows.length],
            [17, Math.min(17, PAGINATION_PAGE_SIZE), 17 - (pageCount - 1) * PAGINATION_PAGE_SIZE]);
        assert.equal(new Set(proposalPages.flatMap((result) => result.rows.map((proposal) => proposal.id))).size, 17, 'no proposal repeats across pages');
        assert.equal((await listNormProposals(ADMIN, { status: 'superseded' })).total, 14);
    });

    await t.test('the whole-layout save refuses exact-weight and overlapping ranges and audits an accepted layout', async () => {
        await assert.rejects(saveSlabLayout(12, { slabs: [{ id: 13, min_weight: 0, max_weight: 40, avg_weight: 20 }, { min_weight: 40, max_weight: 40 }], ...WHY }, INVENTORY),
            (error) => error.code === 'NORM_SLAB_ZERO_WIDTH');
        await assert.rejects(saveSlabLayout(12, { slabs: [{ id: 13, min_weight: 0, max_weight: 45, avg_weight: 20 }, { min_weight: 40, max_weight: 50, avg_weight: 45 }], ...WHY }, INVENTORY),
            (error) => error.code === 'NORM_SLAB_OVERLAP');
        await assert.rejects(createSlab({ product_id: 12, min_weight: 60, max_weight: 60, ...WHY }, INVENTORY), (error) => error.code === 'NORM_SLAB_ZERO_WIDTH');
        const layout = await saveSlabLayout(12, { slabs: [{ id: 13, min_weight: 0, max_weight: 40, avg_weight: 20 }, { min_weight: 40, max_weight: 50, avg_weight: 45 }], ...WHY }, INVENTORY);
        assert.deepEqual([layout.updated, layout.created, layout.slabs.map((slab) => [Number(slab.min_weight), Number(slab.max_weight)])], [1, 1, [[0, 40], [40, 50]]]);
        const events = (await db.query(`SELECT after_state FROM audit.stock_order_events WHERE event_type = 'norm_slab_changed' ORDER BY id`)).rows;
        assert.deepEqual(events.map((row) => [row.after_state.action, row.after_state.layout]), [['updated', true], ['created', true]]);
        assert.equal(await count('SELECT COUNT(*) FROM inventory.stock_norm_values WHERE slab_id = 13'), 1, 'kept slabs keep their showroom norms');
        const added = layout.slabs.find((slab) => Number(slab.min_weight) === 40);
        const removal = { slabs: [{ id: added.id, min_weight: 0, max_weight: 50, avg_weight: 25 }], ...WHY };
        await assert.rejects(saveSlabLayout(12, removal, INVENTORY),
            (error) => error.code === 'NORM_DELETE_CONFIRMATION_REQUIRED' && error.details.value_count === 1);
        const removed = await saveSlabLayout(12, { ...removal, confirm_value_count: 1 }, INVENTORY);
        assert.deepEqual([removed.deleted, removed.updated], [1, 1]);
        assert.equal(await count('SELECT COUNT(*) FROM inventory.stock_norm_slabs WHERE id = 13'), 0);
        const deletion = await one(`SELECT before_state FROM audit.stock_order_events
            WHERE event_type = 'norm_slab_changed' AND after_state->>'action' = 'deleted'`);
        assert.deepEqual(deletion.before_state.values, [{ slab_id: 13, branch_id: 2, norm_pcs: 1 }]);
    });
});
