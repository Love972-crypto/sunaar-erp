/* W1-04: norm structure authorization, norm change history and safe deletes.
 *
 * Mock-pool scenarios run everywhere. The PostgreSQL scenario runs only against
 * an EMPTY loopback database named sunaar_norm_audit_test_* (NORM_AUDIT_TEST_URL,
 * with DB_* pointing at the same database) and drops only the schemas it creates. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import orgRoutes from '../src/routes/org.routes.js';
import { deleteNormSlab, deleteNormProduct, saveNormValues, updateNormProduct, getNormSlabHistory } from '../src/controllers/org.controller.js';
import { upsertValues, saveCategoryValues, saveMfgValues, createProduct, bulkCreateProducts, updateProduct, deleteProduct,
    createSlab, updateSlab, deleteSlab, listSlabHistory } from '../src/services/norm.service.js';
import { cleanupStaleDrafts, staleDraftSelectSql } from '../src/cron/vendorDraftCleanup.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const INVENTORY = Object.freeze({ role: 'inventory', account_type: 'employee', sub: 7, full_name: 'Inventory QA', branch_ids: [2, 3] });
const ADMIN = Object.freeze({ role: 'admin', account_type: 'admin', sub: 1, full_name: 'Admin QA', branch_ids: [] });
const MANAGER = Object.freeze({ role: 'branch_manager', account_type: 'employee', sub: 9, full_name: 'Manager QA', branch_ids: [2] });
const WHY = 'Showroom demand reviewed';

const result = (rows) => ({ rows, rowCount: rows.length });
const response = () => {
    const state = { status: 200, body: null };
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return res; } };
    return { state, res };
};

/* Replaces the shared pool for one scenario; `answer` returns a result or undefined (empty). */
const withMockDb = async (answer, run) => {
    const originalQuery = pool.query, originalConnect = pool.connect;
    const calls = [];
    const query = async (sql, params = []) => {
        const text = String(sql);
        calls.push({ sql: text, params });
        return (await answer(text, params)) ?? result([]);
    };
    pool.query = query;
    pool.connect = async () => { calls.push({ sql: 'CONNECT', params: [] }); return { query, release() {} }; };
    try { return await run(calls); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};
const refuseDb = () => { throw new Error('No database call is allowed here.'); };
const auditEvents = (calls) => calls.filter(({ sql }) => /INSERT INTO audit\.stock_order_events/.test(sql)).flatMap(({ params }) => JSON.parse(params[0]));
const wrote = (calls, pattern) => calls.some(({ sql }) => pattern.test(sql));
const indexOf = (calls, pattern) => calls.findIndex(({ sql }) => pattern.test(sql));

test('norm structure routes admit only admin and inventory before any query; value and history routes keep their roles', async () => {
    const guard = (path, method, role) => {
        const layer = orgRoutes.stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
        assert.ok(layer, `${method.toUpperCase()} ${path} exists`);
        const reply = response(); let allowed = false;
        layer.route.stack[0].handle({ user: { role } }, reply.res, () => { allowed = true; });
        return { allowed, status: reply.state.status };
    };
    await withMockDb(refuseDb, async (calls) => {
        const structure = [['/norms/product-suggestions', 'get'], ['/norms/products', 'post'], ['/norms/products/bulk', 'post'],
            ['/norms/products/:id', 'put'], ['/norms/products/:id', 'delete'], ['/norms/products/:productId/slabs', 'post'],
            ['/norms/slabs/:id', 'put'], ['/norms/slabs/:id', 'delete'], ['/norms/products/:productId/mfg-type-suggestions', 'get']];
        for (const [path, method] of structure) {
            for (const role of ['super_admin', 'admin', 'inventory']) assert.equal(guard(path, method, role).allowed, true, `${role} ${method} ${path}`);
            for (const role of ['branch_manager', 'manager', 'floor_manager', 'user', 'vendor']) {
                assert.deepEqual(guard(path, method, role), { allowed: false, status: 403 }, `${role} ${method} ${path}`);
            }
        }
        for (const [path, method] of [['/norms/values', 'put'], ['/norms/mfg-values', 'put'], ['/cat-norms/values', 'put']]) {
            for (const role of ['super_admin', 'admin', 'branch_manager', 'inventory']) assert.equal(guard(path, method, role).allowed, true, `${role} ${path}`);
            for (const role of ['manager', 'floor_manager', 'user']) assert.equal(guard(path, method, role).status, 403, `${role} ${path}`);
        }
        for (const role of ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory', 'user']) {
            assert.equal(guard('/norms/slabs/:id/history', 'get', role).allowed, true, `${role} history`);
        }
        assert.equal(guard('/norms/slabs/:id/history', 'get', 'vendor').status, 403);
        assert.equal(calls.length, 0, 'role refusals happen before any query');
    });
});

test('structure writes refuse branch managers and principals without an account before any query', async () => {
    const attempts = (actor) => [
        () => createProduct({ main_category: 'gold-plain', name: 'RING', reason: WHY }, actor),
        () => bulkCreateProducts({ main_category: 'gold-plain', names: ['RING'], reason: WHY }, actor),
        () => updateProduct(6, { name: 'RING', reason: WHY }, actor),
        () => deleteProduct(6, actor, { reason: WHY }),
        () => createSlab({ product_id: 6, min_weight: 0, max_weight: 10, reason: WHY }, actor),
        () => updateSlab(3, { max_weight: 12, reason: WHY }, actor),
        () => deleteSlab(3, actor, { reason: WHY }),
    ];
    await withMockDb(refuseDb, async (calls) => {
        for (const actor of [MANAGER, { role: 'inventory' }, { role: 'admin', account_type: 'admin' }, undefined]) {
            for (const attempt of attempts(actor)) {
                await assert.rejects(attempt(), (error) => error.status === 403 && error.code === 'NORM_STRUCTURE_FORBIDDEN');
            }
        }
        const reply = response();
        await deleteNormSlab({ user: MANAGER, params: { id: '3' }, body: { reason: WHY } }, reply.res);
        assert.equal(reply.state.status, 403);
        assert.equal(reply.state.body.code, 'NORM_STRUCTURE_FORBIDDEN');
        assert.equal(calls.length, 0);
    });
});

const SLAB = Object.freeze({ id: 3, product_id: 6, min_weight: '0.000', max_weight: '10.000', sort_order: 0, avg_weight: '5.000' });
const deleteAnswers = ({ scopes = [], mappings = 0, commitments = { count: 0, outstanding_pcs: 0 }, values = [], deleteError = null } = {}) => (sql) => {
    if (/FROM inventory\.stock_norm_slabs WHERE id = \$1 FOR UPDATE/.test(sql)) return result([SLAB]);
    if (/FROM inventory\.order_capacity_scopes/.test(sql)) return result(scopes);
    if (/FROM inventory\.vendor_product_norm_mappings/.test(sql)) return result([{ count: mappings }]);
    if (/FROM inventory\.order_commitments/.test(sql)) return result([commitments]);
    if (/FROM inventory\.stock_norm_values\s+WHERE slab_id/.test(sql)) return result(values);
    if (/DELETE FROM inventory\.stock_norm_slabs/.test(sql)) {
        if (deleteError) throw deleteError;
        return { rows: [], rowCount: 1 };
    }
    return undefined;
};

test('a slab referenced by a capacity scope is refused with 409 NORM_HAS_DEPENDENCIES, never a 500, and nothing is deleted', async () => {
    await withMockDb(deleteAnswers({ scopes: [{ id: '8' }], commitments: { count: 1, outstanding_pcs: 20 } }), async (calls) => {
        const reply = response();
        await deleteNormSlab({ user: INVENTORY, params: { id: '3' }, body: { reason: WHY } }, reply.res);
        assert.equal(reply.state.status, 409);
        assert.equal(reply.state.body.code, 'NORM_HAS_DEPENDENCIES');
        assert.deepEqual(reply.state.body.details, { scopes: 1, mappings: 0, commitments: 1, outstanding_pcs: 20 });
        assert.equal(wrote(calls, /DELETE FROM/), false);
        assert.equal(auditEvents(calls).length, 0);
        assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
        assert.ok(indexOf(calls, /pg_advisory_xact_lock/) >= 0 && indexOf(calls, /pg_advisory_xact_lock/) < indexOf(calls, /FOR UPDATE/), 'capacity gate before row locks');
    });
    /* ON DELETE RESTRICT raises 23001 (the approved keys); NO ACTION raises 23503. Both are refusals. */
    for (const code of ['23001', '23503']) {
        const restricted = Object.assign(new Error('update or delete violates foreign key constraint'), { code });
        await withMockDb(deleteAnswers({ deleteError: restricted }), async () => {
            await assert.rejects(deleteSlab(3, INVENTORY, { reason: WHY }), (error) => error.status === 409 && error.code === 'NORM_HAS_DEPENDENCIES', code);
            const reply = response();
            await deleteNormSlab({ user: INVENTORY, params: { id: '3' }, body: { reason: WHY } }, reply.res);
            assert.equal(reply.state.status, 409, code);
            assert.equal(reply.state.body.code, 'NORM_HAS_DEPENDENCIES', code);
        });
    }
});

test('an unreferenced slab delete writes one audit row with its before state; saved values need their exact count', async () => {
    await withMockDb(deleteAnswers(), async (calls) => {
        const reply = response();
        await deleteNormSlab({ user: ADMIN, params: { id: '3' }, body: { reason: WHY } }, reply.res);
        assert.equal(reply.state.status, 200);
        assert.deepEqual(reply.state.body, { ok: true });
        const events = auditEvents(calls);
        assert.equal(events.length, 1);
        assert.equal(events[0].event_type, 'norm_slab_changed');
        assert.deepEqual(events[0].before_state, { action: 'deleted', slab_id: 3, product_id: 6, min_weight: 0, max_weight: 10,
            avg_weight: 5, sort_order: 0, values: [], mfg_values: [] });
        assert.equal(events[0].after_state.action, 'deleted');
        assert.deepEqual(calls.find(({ sql }) => /INSERT INTO audit/.test(sql)).params.slice(1), ['admin', 1, WHY]);
        assert.ok(indexOf(calls, /INSERT INTO audit/) < indexOf(calls, /DELETE FROM inventory\.stock_norm_slabs/), 'audit row is written in the same transaction before the delete');
    });
    const values = [{ slab_id: 3, branch_id: 2, norm_pcs: 4 }, { slab_id: 3, branch_id: 3, norm_pcs: 6 }];
    await withMockDb(deleteAnswers({ values }), async (calls) => {
        const reply = response();
        await deleteNormSlab({ user: INVENTORY, params: { id: '3' }, body: { reason: WHY } }, reply.res);
        assert.equal(reply.state.status, 422);
        assert.equal(reply.state.body.code, 'NORM_DELETE_CONFIRMATION_REQUIRED');
        assert.equal(reply.state.body.details.value_count, 2);
        await assert.rejects(deleteSlab(3, INVENTORY, { reason: WHY, confirm_value_count: 1 }), (error) => error.code === 'NORM_DELETE_CONFIRMATION_REQUIRED');
        await assert.rejects(deleteSlab(3, INVENTORY, { confirm_value_count: 2 }), (error) => error.status === 422 && error.code === 'NORM_REASON_REQUIRED');
        assert.equal(wrote(calls, /DELETE FROM/), false);
        assert.equal(auditEvents(calls).length, 0);
        assert.equal(await deleteSlab(3, INVENTORY, { reason: WHY, confirm_value_count: 2 }), true);
        const [event] = auditEvents(calls);
        assert.deepEqual(event.before_state.values, values);
        assert.equal(event.after_state.deleted_value_count, 2);
    });
});

const valueAnswers = (existing, scopes = []) => (sql) => {
    if (/FROM inventory\.stock_norm_values v/.test(sql)) return result(existing);
    if (/FROM inventory\.order_capacity_scopes s/.test(sql)) return result(scopes);
    return undefined;
};

test('saving two cells with one change writes exactly one audit row with old and new pieces; a missing reason writes nothing', async () => {
    const existing = [{ slab_id: 7, branch_id: 2, norm_pcs: 5 }, { slab_id: 7, branch_id: 3, norm_pcs: 9 }];
    const cells = [{ slab_id: 7, branch_id: 2, norm_pcs: 5 }, { slab_id: 7, branch_id: 3, norm_pcs: 12 }];
    await withMockDb(valueAnswers(existing, [{ id: '41', slab_id: 7, branch_id: 3 }]), async (calls) => {
        assert.deepEqual(await upsertValues(cells, INVENTORY, { reason: `  ${WHY}  ` }), { saved: 1, changed: 1, unchanged: 1 });
        const upsert = calls.find(({ sql }) => /INSERT INTO inventory\.stock_norm_values/.test(sql));
        assert.deepEqual(JSON.parse(upsert.params[0]), [{ slab_id: 7, branch_id: 3, norm_pcs: 12 }]);
        const events = auditEvents(calls);
        assert.equal(events.length, 1);
        assert.equal(events[0].event_type, 'norm_value_changed');
        assert.equal(events[0].scope_id, 41);
        assert.deepEqual(events[0].before_state, { slab_id: 7, branch_id: 3, norm_pcs: 9 });
        assert.deepEqual(events[0].after_state, { slab_id: 7, branch_id: 3, norm_pcs: 12, actor_name: 'Inventory QA', actor_role: 'inventory' });
        assert.deepEqual(calls.find(({ sql }) => /INSERT INTO audit/.test(sql)).params.slice(1), ['employee', 7, WHY]);
        assert.ok(indexOf(calls, /pg_advisory_xact_lock/) < indexOf(calls, /FOR UPDATE OF v/), 'capacity gate before row locks');
    });
    for (const reason of [undefined, '', '  ab ', 'x'.repeat(1001), 42]) {
        await withMockDb(valueAnswers(existing), async (calls) => {
            await assert.rejects(upsertValues(cells, INVENTORY, { reason }), (error) => error.status === 422 && error.code === 'NORM_REASON_REQUIRED');
            assert.equal(wrote(calls, /INSERT INTO/), false);
            assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
        });
    }
    await withMockDb(valueAnswers(existing), async (calls) => {
        assert.deepEqual(await upsertValues(existing, INVENTORY), { saved: 0, changed: 0, unchanged: 2 });
        assert.equal(wrote(calls, /INSERT INTO/), false, 'unchanged cells need no reason and write nothing');
    });
    await withMockDb(valueAnswers(existing), async (calls) => {
        const foreign = response();
        await saveNormValues({ user: MANAGER, body: { values: cells, reason: WHY } }, foreign.res);
        assert.equal(foreign.state.status, 403, 'a branch manager cannot write another showroom');
        /* OQ-12: a branch manager's DECREASE (5 → 4) applies at once; an increase
           would only be proposed (normValidation.test.js covers proposals). */
        const missing = response();
        await saveNormValues({ user: MANAGER, body: { values: [{ slab_id: 7, branch_id: 2, norm_pcs: 4 }] } }, missing.res);
        assert.equal(missing.state.status, 422);
        assert.equal(missing.state.body.code, 'NORM_REASON_REQUIRED');
        assert.equal(wrote(calls, /INSERT INTO/), false);
        const saved = response();
        await saveNormValues({ user: MANAGER, body: { values: [{ slab_id: 7, branch_id: 2, norm_pcs: 4 }], reason: WHY } }, saved.res);
        assert.equal(saved.state.status, 200);
        assert.deepEqual(saved.state.body, { saved: 1, changed: 1, unchanged: 0, proposed: 0, proposals: [] });
        const upsert = calls.find(({ sql }) => /INSERT INTO inventory\.stock_norm_values/.test(sql));
        assert.deepEqual(JSON.parse(upsert.params[0]), [{ slab_id: 7, branch_id: 2, norm_pcs: 4 }], 'the decrease is written');
        const events = auditEvents(calls);
        assert.equal(events.length, 1);
        assert.deepEqual([events[0].event_type, events[0].before_state.norm_pcs, events[0].after_state.norm_pcs], ['norm_value_changed', 5, 4]);
    });
});

test('category norm saves compare at the stored scale and audit only changed cells', async () => {
    await withMockDb((sql) => {
        if (/FROM inventory\.stock_cat_norm_values v/.test(sql)) return result([{ product_id: 4, branch_id: 2, norm_value: '1.234' }]);
        if (/ROUND\(requested\.norm_value, 3\)/.test(sql)) return result([{ product_id: 4, branch_id: 2, norm_value: '1.234' }, { product_id: 5, branch_id: 2, norm_value: '0.125' }]);
        return undefined;
    }, async (calls) => {
        const outcome = await saveCategoryValues([{ product_id: 4, branch_id: 2, norm_value: 1.2344 }, { product_id: 5, branch_id: 2, norm_value: 0.125 }], MANAGER, { reason: WHY });
        assert.deepEqual(outcome, { saved: 1, changed: 1, unchanged: 1 });
        const events = auditEvents(calls);
        assert.equal(events.length, 1);
        assert.equal(events[0].event_type, 'category_norm_value_changed');
        assert.deepEqual(events[0].before_state, { product_id: 5, branch_id: 2, norm_value: null });
        assert.equal(events[0].after_state.norm_value, 0.125);
    });
});

const PRODUCT = Object.freeze({ id: 6, main_category: 'gold-plain', name: 'RING', norm_type: 'product', parent_product_id: null,
    is_active: true, is_hidden: false, sort_order: 0, stock_turn_divisor: null });

test('a product visibility change needs a reason only when it changes, and records before and after', async () => {
    await withMockDb((sql, params) => {
        if (/FROM inventory\.stock_norm_products WHERE id = \$1 FOR UPDATE/.test(sql)) return result([PRODUCT]);
        if (/UPDATE inventory\.stock_norm_products/.test(sql)) return result([{ ...PRODUCT, is_hidden: params[4], stock_turn_divisor: params[5] }]);
        return undefined;
    }, async (calls) => {
        assert.equal((await updateProduct(6, { is_hidden: false }, INVENTORY)).is_hidden, false);
        assert.equal(wrote(calls, /UPDATE inventory/), false, 'an unchanged product needs no reason and writes nothing');
        await assert.rejects(updateProduct(6, { is_hidden: true }, INVENTORY), (error) => error.status === 422 && error.code === 'NORM_REASON_REQUIRED');
        await assert.rejects(updateProduct(6, { is_hidden: 'yes', reason: WHY }, INVENTORY), (error) => error.status === 422);
        const reply = response();
        await updateNormProduct({ user: INVENTORY, params: { id: '6' }, body: { is_hidden: true, reason: WHY } }, reply.res);
        assert.equal(reply.state.status, 200);
        assert.equal(reply.state.body.is_hidden, true);
        const [event] = auditEvents(calls);
        assert.equal(event.event_type, 'norm_product_changed');
        assert.equal(event.before_state.is_hidden, false);
        assert.equal(event.after_state.is_hidden, true);
        assert.deepEqual(event.after_state.changed_fields, ['is_hidden']);
    });
});

test('a product used by vendor mappings is refused with its counts, never cascaded', async () => {
    await withMockDb((sql) => {
        if (/FROM inventory\.stock_norm_products WHERE id = \$1 FOR UPDATE/.test(sql)) return result([PRODUCT]);
        if (/FROM inventory\.vendor_product_norm_mappings/.test(sql)) return result([{ count: 2 }]);
        if (/FROM inventory\.order_commitments/.test(sql)) return result([{ count: 0, outstanding_pcs: 0 }]);
        return undefined;
    }, async (calls) => {
        const reply = response();
        await deleteNormProduct({ user: ADMIN, params: { id: '6' }, body: { reason: WHY } }, reply.res);
        assert.equal(reply.state.status, 409);
        assert.equal(reply.state.body.code, 'NORM_HAS_DEPENDENCIES');
        assert.equal(reply.state.body.details.mappings, 2);
        assert.equal(wrote(calls, /DELETE FROM/), false);
    });
});

test('slab history is filtered in SQL, fixed at PAGINATION_PAGE_SIZE per page, and prunes deleted values to the viewer showrooms', async () => {
    const event = { id: '12', event_type: 'norm_slab_changed', actor_type: 'admin', actor_id: 1, scope_id: null, reason: WHY,
        created_at: '2026-09-14T05:00:00+00:00',
        before_state: { action: 'deleted', slab_id: 3, values: [{ slab_id: 3, branch_id: 2, norm_pcs: 4 }, { slab_id: 3, branch_id: 5, norm_pcs: 8 }], mfg_values: [] },
        after_state: { action: 'deleted', slab_id: 3, deleted_value_count: 2, actor_name: 'Admin QA', actor_role: 'admin' } };
    await withMockDb((sql) => (/FROM audit\.stock_order_events/.test(sql) ? result([{ total: PAGINATION_PAGE_SIZE + 1, rows: [event] }]) : undefined), async (calls) => {
        const reply = response();
        await getNormSlabHistory({ user: MANAGER, params: { id: '3' }, query: { page: '2', perPage: '100' } }, reply.res);
        assert.equal(reply.state.status, 200);
        assert.deepEqual(reply.state.body.pagination, { page: 2, perPage: PAGINATION_PAGE_SIZE, total: PAGINATION_PAGE_SIZE + 1, pages: 2 });
        const [row] = reply.state.body.data;
        assert.equal(row.action, 'deleted');
        assert.equal(row.actor_name, 'Admin QA');
        assert.equal(row.branch_id, null);
        assert.deepEqual(row.before.values, [{ slab_id: 3, branch_id: 2, norm_pcs: 4 }], 'another showroom value is not disclosed');
        assert.deepEqual(calls[0].params, ['3', ['norm_slab_changed', 'norm_value_changed', 'mfg_norm_value_changed'], false, ['2'], PAGINATION_PAGE_SIZE, PAGINATION_PAGE_SIZE]);
        const admin = await listSlabHistory(3, ADMIN, { limit: PAGINATION_PAGE_SIZE, offset: 0 });
        assert.equal(admin.rows[0].before.values.length, 2);
        assert.equal(calls[1].params[2], true);
    });
    await withMockDb(refuseDb, async () => {
        await assert.rejects(listSlabHistory('abc', ADMIN), (error) => error.status === 422);
    });
});

test('draft cleanup skips drafts with norm mappings or order lines, with guards only for deployed tables', () => {
    const guarded = staleDraftSelectSql({ hasMappings: true, hasOrderItems: true });
    assert.match(guarded, /NOT EXISTS \(SELECT 1 FROM inventory\.vendor_product_norm_mappings m\s+WHERE m\.vendor_product_id = p\.id\)/);
    assert.match(guarded, /NOT EXISTS \(SELECT 1 FROM vendors\.order_items oi\s+WHERE oi\.product_id = p\.id\)/);
    assert.match(guarded, /p\.status = 'draft'/);
    assert.match(guarded, /LIMIT 500/);
    const bare = staleDraftSelectSql({ hasMappings: false, hasOrderItems: false });
    assert.doesNotMatch(bare, /vendor_product_norm_mappings|order_items/);
});

test('a restricting reference outside the guards still lets the other stale drafts purge', async () => {
    await withMockDb((sql, params) => {
        if (/to_regclass/.test(sql)) return result([{ has_mappings: true, has_order_items: true }]);
        if (/FROM vendors\.products p/.test(sql)) return result([{ id: 11, vendor_id: 900001 }, { id: 12, vendor_id: 900001 }]);
        if (/DELETE FROM vendors\.products/.test(sql)) {
            if (params[0].includes(12)) throw Object.assign(new Error('restricted'), { code: '23001' });
            return result(params[0].map((id) => ({ id, vendor_id: 900001 })));
        }
        return undefined;
    }, async (calls) => {
        assert.deepEqual(await cleanupStaleDrafts(), { deleted: 1 });
        assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK TO SAVEPOINT draft_batch'));
        assert.ok(calls.some(({ sql }) => sql === 'COMMIT'));
        assert.ok(indexOf(calls, /pg_advisory_xact_lock/) < indexOf(calls, /FROM vendors\.products p/), 'guards are read under the capacity gate');
    });
});

test('every roster read of core.v_active_branches in the norm files filters is_active = TRUE', async () => {
    for (const file of ['../src/services/norm.service.js', '../src/controllers/org.controller.js', '../src/services/mfgNormCas.service.js']) {
        const source = await readFile(new URL(file, import.meta.url), 'utf8');
        const reads = [...source.matchAll(/core\.v_active_branches/g)];
        assert.ok(reads.length > 0, `${file} reads the roster`);
        for (const match of reads) {
            const statement = source.slice(match.index, source.indexOf('`', match.index));
            assert.match(statement, /is_active\s*=\s*TRUE/i, `${file}: ${statement.slice(0, 80)}`);
        }
    }
});

const FIXTURE_DDL = `CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA vendors; CREATE SCHEMA audit;
    CREATE TABLE core.branches(id integer PRIMARY KEY, code text, name text, city text, is_active boolean NOT NULL DEFAULT TRUE, active_since date, sells BOOLEAN NOT NULL DEFAULT TRUE);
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
    CREATE TABLE inventory.stock_snapshots(id bigserial PRIMARY KEY, snapshot_date date, _tag_id text, _branch_id integer, _main_category text);
    CREATE TABLE vendors.accounts(id integer PRIMARY KEY, is_active boolean);
    CREATE TABLE vendors.products(id integer PRIMARY KEY, vendor_id integer REFERENCES vendors.accounts(id), name text, vendor_tag_id text,
        status text NOT NULL, created_at timestamptz NOT NULL DEFAULT NOW());
    CREATE TABLE vendors.orders(id integer PRIMARY KEY, vendor_id integer, branch_id integer, status text);
    CREATE TABLE vendors.order_items(id integer PRIMARY KEY, order_id integer REFERENCES vendors.orders(id),
        product_id integer REFERENCES vendors.products(id) ON DELETE RESTRICT, quantity integer);`;

const FIXTURE_ROWS = `INSERT INTO core.branches VALUES (2,'QA','Showroom A','Fixture',TRUE,'2020-01-01'),(3,'QB','Showroom B','Fixture',TRUE,'2020-01-01'),
        (4,'QC','Closed Showroom','Fixture',FALSE,'2020-01-01');
    INSERT INTO inventory.stock_norm_products(id, main_category, name, norm_type) VALUES
        (6,'gold-plain','RING','product'),(9,'gold-plain','CHAIN','product'),(12,'gold-plain','BANGLE','product'),(20,'gold-plain','MFG A','mfg_type');
    SELECT setval(pg_get_serial_sequence('inventory.stock_norm_products','id'), 100);
    INSERT INTO inventory.stock_norm_slabs(id, product_id, min_weight, max_weight, avg_weight) VALUES (7,6,0,10,5),(8,6,10,20,15),(10,9,0,5,4),(13,12,0,50,20);
    SELECT setval(pg_get_serial_sequence('inventory.stock_norm_slabs','id'), 100);
    INSERT INTO inventory.stock_norm_values(slab_id, branch_id, norm_pcs) VALUES (7,2,5),(7,3,9),(8,2,4),(13,2,1);
    INSERT INTO vendors.accounts VALUES (900001, TRUE);
    INSERT INTO vendors.products(id, vendor_id, name, vendor_tag_id, status, created_at) VALUES
        (900011,900001,'Mapped draft','W104-1','draft',NOW()-INTERVAL '3 days'),
        (900012,900001,'Ordered draft','W104-2','draft',NOW()-INTERVAL '3 days'),
        (900013,900001,'Stale draft','W104-3','draft',NOW()-INTERVAL '3 days'),
        (900014,900001,'Fresh draft','W104-4','draft',NOW()),
        (900015,900001,'Approved product','W104-5','approved',NOW()-INTERVAL '3 days');
    INSERT INTO inventory.vendor_product_norm_mappings(id, vendor_id, vendor_product_id, norm_product_id, reviewed_by_type, reviewed_by_id, review_reason)
        VALUES (50,900001,900011,9,'admin',1,'Fixture mapping');
    INSERT INTO vendors.orders VALUES (70,900001,2,'draft_cart');
    INSERT INTO vendors.order_items VALUES (71,70,900012,1);
    INSERT INTO inventory.order_capacity_scopes(id, branch_id, norm_product_id, norm_slab_id, measurement_basis, min_weight, max_weight, upper_inclusive,
            stock_product_column, stock_product_value, stock_measurement_column, stock_category_value, reviewed_by_type, reviewed_by_id, review_reason)
        VALUES (41,3,6,7,'net_weight_g',0,10,TRUE,'Product','RING','NW','gold-plain','admin',1,'Fixture scope');`;

/* CLEANUP-R2-G6-FU5: the shared guard, not a hand-written copy of it. It
   checks the loopback host, the anchored database-name pattern, the matching
   DB_* environment (this suite drives the application pool) and that the
   database is still empty, and it hands back the reason when it refuses so the
   runner still prints why the suite did not run. */
const auditUrl = process.env.NORM_AUDIT_TEST_URL;
const auditDisposable = await requireDisposableUrl('NORM_AUDIT_TEST_URL', /^sunaar_norm_audit_test_[a-z0-9_]+$/, { appPool: pool });
test('owned PostgreSQL: norm audit rows, capacity gate, safe deletes, history paging and draft cleanup', {
    skip: auditDisposable.skip,
    timeout: 180000,
}, async (t) => {
    await auditDisposable.close();
    const db = new pg.Client({ connectionString: auditUrl });
    await db.connect();
    const one = async (sql, params) => (await db.query(sql, params)).rows[0];
    const count = async (sql, params) => Number((await one(sql, params)).count);
    const auditCount = (type) => count('SELECT COUNT(*) FROM audit.stock_order_events WHERE event_type = $1', [type]);
    const pieces = async (slab, branch) => (await one('SELECT norm_pcs FROM inventory.stock_norm_values WHERE slab_id = $1 AND branch_id = $2', [slab, branch]))?.norm_pcs ?? null;
    try {
        await db.query(FIXTURE_DDL);
        const migration = await readFile(new URL('../db/migrations/2026_09_13_order_capacity.sql', import.meta.url), 'utf8');
        await db.query(migration); await db.query(migration);
        await db.query(FIXTURE_ROWS);

        await t.test('two submitted cells with one change write exactly one audit row with old and new pieces', async () => {
            const outcome = await upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 5 }, { slab_id: 7, branch_id: 3, norm_pcs: 12 }], INVENTORY, { reason: WHY });
            assert.deepEqual(outcome, { saved: 1, changed: 1, unchanged: 1 });
            const rows = (await db.query('SELECT event_type, actor_type, actor_id, order_id, scope_id, reason, before_state, after_state FROM audit.stock_order_events')).rows;
            assert.equal(rows.length, 1);
            assert.deepEqual({ ...rows[0], scope_id: Number(rows[0].scope_id) }, { event_type: 'norm_value_changed', actor_type: 'employee', actor_id: 7,
                order_id: null, scope_id: 41, reason: WHY, before_state: { slab_id: 7, branch_id: 3, norm_pcs: 9 },
                after_state: { slab_id: 7, branch_id: 3, norm_pcs: 12, actor_name: 'Inventory QA', actor_role: 'inventory' } });
            assert.equal(await pieces(7, 3), 12);
            assert.equal(await pieces(7, 2), 5);
        });

        await t.test('a missing reason gives 422 with no write, and a failed audit insert rolls the value back', async () => {
            /* OQ-12: a branch manager's decrease (5 → 4) applies at once, so it
               writes norm_value_changed; an increase would only be proposed. */
            const reply = response();
            await saveNormValues({ user: MANAGER, body: { values: [{ slab_id: 7, branch_id: 2, norm_pcs: 4 }] } }, reply.res);
            assert.equal(reply.state.status, 422);
            assert.equal(reply.state.body.code, 'NORM_REASON_REQUIRED');
            assert.equal(await pieces(7, 2), 5);
            assert.equal(await auditCount('norm_value_changed'), 1);
            await db.query(`ALTER TABLE audit.stock_order_events ADD CONSTRAINT w1_04_refuse_value_audit CHECK (event_type <> 'norm_value_changed') NOT VALID`);
            try {
                await assert.rejects(upsertValues([{ slab_id: 7, branch_id: 2, norm_pcs: 4 }], MANAGER, { reason: WHY }), (error) => error.code === '23514');
            } finally { await db.query('ALTER TABLE audit.stock_order_events DROP CONSTRAINT w1_04_refuse_value_audit'); }
            assert.equal(await pieces(7, 2), 5, 'the norm value is unchanged when its audit row cannot be written');
            assert.equal(await auditCount('norm_value_changed'), 1);
        });

        await t.test('the value writer waits on the capacity gate before it reads or locks rows', async () => {
            await db.query('BEGIN');
            await db.query('SELECT pg_advisory_xact_lock(19860913, 1)');
            const request = upsertValues([{ slab_id: 8, branch_id: 3, norm_pcs: 2 }], INVENTORY, { reason: WHY });
            let waiting = false;
            for (let attempt = 0; attempt < 200 && !waiting; attempt++) {
                waiting = (await db.query(`SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
                    WHERE l.locktype = 'advisory' AND l.classid = 19860913 AND l.objid = 1 AND NOT l.granted AND a.datname = current_database()`)).rowCount > 0;
                if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
            }
            assert.equal(waiting, true, 'the save is observed waiting on the capacity gate');
            await db.query('COMMIT');
            assert.deepEqual(await request, { saved: 1, changed: 1, unchanged: 0 });
            assert.equal(await pieces(8, 3), 2);
        });

        await t.test('category and MFG saves audit only changed cells', async () => {
            assert.deepEqual(await saveCategoryValues([{ product_id: 6, branch_id: 2, norm_value: 1.2344 }], INVENTORY, { reason: WHY }), { saved: 1, changed: 1, unchanged: 0 });
            assert.deepEqual(await saveCategoryValues([{ product_id: 6, branch_id: 2, norm_value: 1.234 }], INVENTORY), { saved: 0, changed: 0, unchanged: 1 });
            const category = (await db.query(`SELECT before_state, after_state FROM audit.stock_order_events WHERE event_type = 'category_norm_value_changed'`)).rows;
            assert.equal(category.length, 1);
            assert.equal(category[0].before_state.norm_value, null);
            assert.equal(category[0].after_state.norm_value, 1.234);
            const first = await saveMfgValues([{ mfg_type_id: 20, slab_id: 7, branch_id: 2, norm_pcs: 3, expected_revision: null }], ADMIN, { reason: WHY });
            assert.equal(first.changed, 1);
            const same = await saveMfgValues([{ mfg_type_id: 20, slab_id: 7, branch_id: 2, norm_pcs: 3, expected_revision: first.cells[0].revision }], ADMIN);
            assert.equal(same.changed, 0);
            assert.equal(same.saved, 1);
            await assert.rejects(saveMfgValues([{ mfg_type_id: 20, slab_id: 7, branch_id: 2, norm_pcs: 4, expected_revision: same.cells[0].revision }], ADMIN),
                (error) => error.code === 'MFG_REASON_REQUIRED');
            assert.equal(await auditCount('mfg_norm_value_changed'), 1);
        });

        await t.test('slab create and update are audited; a scope-referenced slab delete is 409, not 500', async () => {
            const created = await createSlab({ product_id: 6, min_weight: 20, max_weight: 30, avg_weight: 25, reason: WHY }, INVENTORY);
            const updated = await updateSlab(8, { avg_weight: 12, reason: WHY }, INVENTORY);
            assert.equal(Number(updated.avg_weight), 12);
            assert.equal(Number((await updateSlab(8, { avg_weight: 12 }, INVENTORY)).avg_weight), 12, 'an unchanged slab needs no reason');
            const slabEvents = (await db.query(`SELECT before_state, after_state FROM audit.stock_order_events WHERE event_type = 'norm_slab_changed' ORDER BY id`)).rows;
            assert.equal(slabEvents.length, 2);
            assert.equal(slabEvents[0].before_state, null);
            assert.equal(slabEvents[0].after_state.slab_id, created.id);
            assert.equal(slabEvents[1].before_state.avg_weight, 15);
            assert.equal(slabEvents[1].after_state.avg_weight, 12);
            await assert.rejects(db.query('DELETE FROM inventory.stock_norm_slabs WHERE id = 7'), (error) => error.code === '23001', 'the approved RESTRICT scope key refuses a raw delete with restrict_violation');
            const reply = response();
            await deleteNormSlab({ user: INVENTORY, params: { id: '7' }, body: { reason: WHY } }, reply.res);
            assert.equal(reply.state.status, 409);
            assert.equal(reply.state.body.code, 'NORM_HAS_DEPENDENCIES');
            assert.equal(reply.state.body.details.scopes, 1);
            assert.equal(await count('SELECT COUNT(*) FROM inventory.stock_norm_slabs WHERE id = 7'), 1);
        });

        await t.test('deleting a slab with saved values needs the exact count and records every deleted value', async () => {
            const first = response();
            await deleteNormSlab({ user: INVENTORY, params: { id: '8' }, body: { reason: WHY } }, first.res);
            assert.equal(first.state.status, 422);
            assert.equal(first.state.body.code, 'NORM_DELETE_CONFIRMATION_REQUIRED');
            assert.equal(first.state.body.details.value_count, 2);
            assert.equal(await count('SELECT COUNT(*) FROM inventory.stock_norm_slabs WHERE id = 8'), 1);
            const confirmed = response();
            await deleteNormSlab({ user: INVENTORY, params: { id: '8' }, body: { reason: WHY, confirm_value_count: 2 } }, confirmed.res);
            assert.equal(confirmed.state.status, 200);
            assert.equal(await count('SELECT COUNT(*) FROM inventory.stock_norm_values WHERE slab_id = 8'), 0);
            const event = await one(`SELECT before_state, after_state FROM audit.stock_order_events WHERE event_type = 'norm_slab_changed' AND after_state->>'action' = 'deleted'`);
            assert.deepEqual(event.before_state.values, [{ slab_id: 8, branch_id: 2, norm_pcs: 4 }, { slab_id: 8, branch_id: 3, norm_pcs: 2 }]);
            assert.equal(event.after_state.deleted_value_count, 2);
        });

        await t.test('products used by mappings or scopes are refused; an unreferenced product deletes with its confirmed values', async () => {
            for (const [id, key] of [['9', 'mappings'], ['6', 'scopes']]) {
                const reply = response();
                await deleteNormProduct({ user: ADMIN, params: { id }, body: { reason: WHY } }, reply.res);
                assert.equal(reply.state.status, 409, `product ${id}`);
                assert.equal(reply.state.body.details[key], 1, `product ${id} ${key}`);
            }
            await assert.rejects(deleteProduct(12, ADMIN, { reason: WHY }), (error) => error.code === 'NORM_DELETE_CONFIRMATION_REQUIRED' && error.details.value_count === 1);
            assert.equal(await deleteProduct(12, ADMIN, { reason: WHY, confirm_value_count: 1 }), true);
            const event = await one(`SELECT before_state FROM audit.stock_order_events WHERE event_type = 'norm_product_changed' AND after_state->>'action' = 'deleted'`);
            assert.equal(event.before_state.slabs.length, 1);
            assert.deepEqual(event.before_state.values, [{ slab_id: 13, branch_id: 2, norm_pcs: 1 }]);
            assert.equal(await count('SELECT COUNT(*) FROM inventory.stock_norm_slabs WHERE product_id = 12'), 0);
        });

        await t.test('product create and visibility changes need a reason only when they change something', async () => {
            await assert.rejects(createProduct({ main_category: 'gold-plain', name: 'anklet' }, INVENTORY), (error) => error.code === 'NORM_REASON_REQUIRED');
            const product = await createProduct({ main_category: 'gold-plain', name: 'anklet', reason: WHY }, INVENTORY);
            assert.equal(product.name, 'ANKLET');
            assert.equal((await createProduct({ main_category: 'gold-plain', name: 'Anklet' }, INVENTORY)).id, product.id, 'a retried create needs no reason');
            const bulk = await bulkCreateProducts({ main_category: 'gold-plain', names: ['ANKLET', 'TOE RING'], reason: WHY }, INVENTORY);
            assert.equal(bulk.added, 1);
            assert.equal(bulk.skipped, 1);
            await assert.rejects(updateProduct(product.id, { is_hidden: true }, INVENTORY), (error) => error.code === 'NORM_REASON_REQUIRED');
            assert.equal((await updateProduct(product.id, { is_hidden: true, reason: WHY }, INVENTORY)).is_hidden, true);
            assert.equal((await updateProduct(product.id, { is_hidden: true }, INVENTORY)).is_hidden, true);
            assert.equal(await auditCount('norm_product_changed'), 4, 'product 12 delete, two creates and one visibility change');
        });

        await t.test('slab history is newest first, fixed at PAGINATION_PAGE_SIZE per page and branch-filtered for showroom roles', async () => {
            for (let step = 1; step <= 10; step++) await upsertValues([{ slab_id: 10, branch_id: 2, norm_pcs: step }], ADMIN, { reason: `Showroom A step ${step}` });
            for (let step = 1; step <= 6; step++) await upsertValues([{ slab_id: 10, branch_id: 3, norm_pcs: step }], ADMIN, { reason: `Showroom B step ${step}` });
            await updateSlab(10, { avg_weight: 3, reason: 'Average reviewed' }, ADMIN);
            const read = async (user, page) => {
                const reply = response();
                await getNormSlabHistory({ user, params: { id: '10' }, query: { page: String(page) } }, reply.res);
                assert.equal(reply.state.status, 200);
                return reply.state.body;
            };
            /* 17 changes, read on every fixed page the shared page size implies. */
            const pageCount = Math.ceil(17 / PAGINATION_PAGE_SIZE);
            const first = await read(ADMIN, 1);
            assert.deepEqual(first.pagination, { page: 1, perPage: PAGINATION_PAGE_SIZE, total: 17, pages: pageCount });
            assert.equal(first.data.length, Math.min(17, PAGINATION_PAGE_SIZE));
            const history = [first];
            for (let page = 2; page <= pageCount; page += 1) history.push(await read(ADMIN, page));
            assert.equal(history.at(-1).data.length, 17 - (pageCount - 1) * PAGINATION_PAGE_SIZE, 'the last page holds the remainder');
            const all = history.flatMap((body) => body.data);
            assert.equal(new Set(all.map((row) => row.id)).size, 17, 'no change repeats across pages');
            assert.equal(first.data[0].event_type, 'norm_slab_changed');
            assert.equal(first.data[0].reason, 'Average reviewed');
            assert.equal(all.at(-1).reason, 'Showroom A step 1');
            const scoped = await read(MANAGER, 1);
            assert.equal(scoped.pagination.total, 11);
            assert.ok(scoped.data.every((row) => row.branch_id === null || row.branch_id === 2));
        });

        await t.test('the draft cleanup purges the other drafts when one draft is mapped or ordered', async () => {
            assert.deepEqual(await cleanupStaleDrafts(), { deleted: 1 });
            assert.deepEqual((await db.query('SELECT id FROM vendors.products ORDER BY id')).rows.map((row) => row.id), [900011, 900012, 900014, 900015]);
            assert.deepEqual(await cleanupStaleDrafts(), { deleted: 0 });
        });
    } finally {
        await db.query('ROLLBACK').catch(() => {});
        await pool.end().catch(() => {});
        await db.query('DROP SCHEMA IF EXISTS audit, vendors, inventory, core CASCADE');
        await db.end();
    }
});
