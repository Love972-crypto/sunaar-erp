/* Owner rule (1-Oct-2026): a branch whose Sells flag is Warehouse
 * (core.branches.sells = FALSE; today only KHO) may order ANY quantity. Its
 * norm (low, high, zero, missing), stock scope, allowance, over norm and
 * reconciliation state make no difference in the norm drawer, the cart, norm
 * coverage, the norm grid's capacity rows or Capacity Review's readiness rows.
 *
 *   The server marks every such value { warehouse: true, uncapped: true } with
 *   no block, allowance or over norm. These tests pin the web side of that
 *   contract: a warehouse reads "No limit · warehouse", is never capped, never
 *   disabled; every selling showroom keeps its caps exactly as before.
 *
 * Built with the repo's esbuild exactly as norm-coverage-window.test.mjs does
 * (CSS as empty, JSX compiled). No database, no browser, nothing written.
 *
 *   node --test web/test/warehouse-no-limit.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const { buildSync } = createRequire(import.meta.url)('esbuild');
const read = (file) => fs.readFileSync(path.resolve(here, '..', file), 'utf8');

const entry = `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CapacityReadinessNotice } from './src/components/vendor/CapacityReadinessNotice.jsx';
export { WAREHOUSE_NO_LIMIT, isUncappedWarehouse, readinessForBranch, readinessDisablesOrdering } from './src/components/vendor/CapacityReadinessNotice.jsx';
export { groupNormScopes, normScopeAllowance } from './src/components/vendor/normCartScopes.js';
export { WAREHOUSE_CAPACITY_ROWS, coverageCanOrder, coverageFigure, coverageInterim, coverageStatus } from './src/pages/stock/components/NormCoverageSection.jsx';
export const notice = (view, actionLabel) => renderToStaticMarkup(createElement(CapacityReadinessNotice, {
    query: { isFetching: false, data: {}, error: null, refetch: () => {} }, view, actionLabel }));
`;
const bundle = buildSync({
    stdin: { contents: entry, resolveDir: path.resolve(here, '..'), loader: 'jsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    /* react-dom/server's CommonJS build requires Node built-ins at run time. */
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(here, '..', 'package.json')).href)});` },
    logLevel: 'silent',
});
const {
    WAREHOUSE_NO_LIMIT, isUncappedWarehouse, readinessForBranch, readinessDisablesOrdering,
    groupNormScopes, normScopeAllowance,
    WAREHOUSE_CAPACITY_ROWS, coverageCanOrder, coverageFigure, coverageInterim, coverageStatus, notice,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const MARK = { warehouse: true, uncapped: true };

test('the marker: only an explicit, unblocked warehouse is uncapped', () => {
    assert.equal(WAREHOUSE_NO_LIMIT, 'No limit · warehouse');
    assert.equal(isUncappedWarehouse({ ...MARK, blocked: null, allowance: null, over_norm: null }), true);
    assert.equal(isUncappedWarehouse({ warehouse: true }), true, 'warehouse: true is the marker');
    for (const value of [null, undefined, {}, { uncapped: true }, { warehouse: false }, { warehouse: 'true' }, { warehouse: 1 }]) {
        assert.equal(isUncappedWarehouse(value), false, `${JSON.stringify(value)} keeps every cap`);
    }
    /* A block the server still reports (not trading, not in the roster) is kept. */
    assert.equal(isUncappedWarehouse({ ...MARK, blocked: { code: 'BRANCH_NOT_TRADING' } }), false);
    assert.equal(isUncappedWarehouse({ ...MARK, blocked_code: 'BRANCH_UNMAPPED' }), false);
    assert.equal(isUncappedWarehouse({ ...MARK, blocking_code: 'BRANCH_NOT_TRADING' }), false);
});

test('readiness: a warehouse row can order, is never a lower bound, and says No limit', () => {
    const row = { branch_id: 200, code: 'KHO', ordering_enabled: true, commitments_complete: false, ...MARK, blocking: [], warnings: [] };
    const view = readinessForBranch({ branches: [row] }, 200);
    assert.equal(view.kind, 'enabled');
    assert.equal(view.warehouse, true);
    assert.equal(view.commitmentsComplete, true, 'a warehouse is never "a lower bound until reconciled"');
    assert.equal(readinessDisablesOrdering(view), false);
    for (const actionLabel of [undefined, 'send']) {
        const html = notice(view, actionLabel);
        assert.match(html, /No limit · warehouse/);
        assert.match(html, /KHO is a warehouse, so it may order any quantity\./);
        assert.doesNotMatch(html, /lower bound|disabled|Resolve in Capacity Review/);
    }
});

test('readiness: a block the server still reports for a warehouse is kept', () => {
    const row = { branch_id: 200, code: 'KHO', ordering_enabled: false, ...MARK,
        blocking: [{ code: 'BRANCH_UNMAPPED', message: 'Not in the active roster.' }], warnings: [] };
    const view = readinessForBranch({ branches: [row] }, 200);
    assert.equal(view.kind, 'disabled');
    assert.equal(readinessDisablesOrdering(view), true);
    assert.match(notice(view, 'send'), /Send stays disabled until each reason below is resolved\./);
});

test('readiness: a selling showroom is unchanged', () => {
    const lower = readinessForBranch({ branches: [{ branch_id: 1, code: 'S01', ordering_enabled: true, commitments_complete: false, blocking: [] }] }, 1);
    assert.deepEqual({ kind: lower.kind, warehouse: lower.warehouse, commitmentsComplete: lower.commitmentsComplete },
        { kind: 'enabled', warehouse: false, commitmentsComplete: false });
    assert.match(notice(lower), /Incoming pieces for S01 are a lower bound until existing orders are reconciled\./);
    assert.doesNotMatch(notice(lower), /No limit/);
    const ready = readinessForBranch({ branches: [{ branch_id: 1, code: 'S01', ordering_enabled: true, commitments_complete: true, blocking: [] }] }, 1);
    assert.equal(notice(ready), '', 'a ready showroom shows no notice');
    const disabled = readinessForBranch({ branches: [{ branch_id: 1, code: 'S01', ordering_enabled: false,
        blocking: [{ code: 'STOCK_COVERAGE_UNVERIFIED', message: 'Not certified.' }] }] }, 1);
    assert.equal(readinessDisablesOrdering(disabled), true);
    assert.match(notice(disabled), /Ordering disabled for S01/);
    assert.match(notice(disabled), /Adding pieces stays disabled/);
    /* The marker is read only as an explicit true. */
    const notMarked = readinessForBranch({ branches: [{ branch_id: 1, code: 'S01', ordering_enabled: true, commitments_complete: false, warehouse: 'yes', blocking: [] }] }, 1);
    assert.equal(notMarked.warehouse, false);
    assert.equal(notMarked.commitmentsComplete, false);
});

test('cart: a warehouse never caps Send; a selling showroom keeps its allowance', () => {
    assert.equal(normScopeAllowance({ capacity: { scope_id: 8, allowance: 8 } }, 8), 8);
    assert.equal(normScopeAllowance({ capacity: { scope_id: 8, allowance: 0 } }, 8), 0, 'a real zero is a cap');
    assert.equal(normScopeAllowance({ capacity: { scope_id: '8', allowance: '5' } }, 8), 5);
    assert.equal(normScopeAllowance({ capacity: { scope_id: 9, allowance: 8 } }, 8), null, 'another scope never caps this one');
    assert.equal(normScopeAllowance({ capacity: { scope_id: 8, allowance: null } }, 8), null);
    assert.equal(normScopeAllowance({ capacity: null, blocked: { code: 'NORM_ZERO' } }, 8), null);
    assert.equal(normScopeAllowance(null, 8), null);
    /* Whatever figure comes with it, the warehouse marker is never a cap. */
    assert.equal(normScopeAllowance({ ...MARK, blocked: null, capacity: { scope_id: 8, allowance: 3 } }, 8), null);
    assert.equal(normScopeAllowance({ capacity: { scope_id: 8, allowance: 0, ...MARK } }, 8), null);
    /* The norm drawer gives a warehouse line no norm scope, so the cart never groups (or checks) it. */
    const byVendor = [{ vendor_id: 2, items: [
        { qty: 500, product: { id: 3, vendor_id: 2, order_branch_id: 200, norm_scope_id: null, norm_slab_id: 7 } },
        { qty: 4, product: { id: 4, vendor_id: 2, order_branch_id: 1, norm_scope_id: 8, norm_slab_id: 7 } },
    ] }];
    assert.deepEqual(groupNormScopes(byVendor), [{ scopeId: 8, branchId: 1, slabId: 7, pcs: 4, vendorIds: [2] }]);
});

const warehouseRow = (extra = {}) => ({ ...MARK, branch_id: 200, branch_code: 'KHO', data_health: 'ready', blocking_code: null,
    blocking_message: null, norm_pcs: null, stock_pcs: null, active_commitment_pcs: null, commitments_complete: null,
    orderable_allowance_pcs: null, over_norm_pcs: null, matching_vendor_items: 3, ...extra });

test('norm coverage: a warehouse row says No limit and offers Order whatever its norm or stock', () => {
    for (const extra of [{}, { norm_pcs: 0 }, { norm_pcs: 2, stock_pcs: 50 }, { norm_pcs: 500, stock_pcs: 0 },
        { data_health: 'norm_missing' }, { data_health: 'unreviewed' }, { commitments_complete: false }]) {
        const row = warehouseRow(extra);
        assert.deepEqual(coverageStatus(row), { tone: 'success', text: 'Can order' }, JSON.stringify(extra));
        assert.equal(coverageFigure(row), 'No limit · warehouse', JSON.stringify(extra));
        assert.equal(coverageCanOrder(row), true, JSON.stringify(extra));
    }
    const noItems = warehouseRow({ matching_vendor_items: 0 });
    assert.deepEqual(coverageStatus(noItems), { tone: 'danger', text: 'No vendor items' });
    assert.equal(coverageCanOrder(noItems), true, 'Order still opens the drawer, which says why nothing is listed');
    const blocked = warehouseRow({ data_health: 'blocked', blocking_code: 'BRANCH_NOT_TRADING' });
    assert.deepEqual(coverageStatus(blocked), { tone: 'danger', text: 'Blocked · not trading yet' }, 'a server block is kept');
    assert.equal(coverageFigure(blocked), 'No data');
    assert.equal(coverageCanOrder(blocked), false);
});

test('norm coverage: interim warehouse rows never raise the interim banner; an interim showroom row still does', () => {
    // Owner rule 1-Oct-2026: a warehouse's stock source never limits it, so its stock proof is not a warning.
    const branches = [{ id: 200, code: 'KHO' }, { id: 1, code: 'S01' }];
    const onlyWarehouse = coverageInterim({ branches, coverage_warnings: [], rows: [warehouseRow({ source_coverage_state: 'interim' })] });
    assert.equal(onlyWarehouse.interim, false);
    const withShowroom = coverageInterim({ branches, coverage_warnings: [], rows: [
        warehouseRow({ source_coverage_state: 'interim' }),
        { branch_id: 1, branch_code: 'S01', data_health: 'ready', blocking_code: null, source_coverage_state: 'interim' },
    ] });
    assert.equal(withShowroom.interim, true);
    assert.doesNotMatch(withShowroom.message || '', /KHO/);
});

test('norm coverage: selling showroom rows are unchanged', () => {
    const row = (extra) => ({ branch_code: 'S01', data_health: 'ready', blocking_code: null, orderable_allowance_pcs: 5,
        over_norm_pcs: 0, matching_vendor_items: 2, ...extra });
    assert.deepEqual(coverageStatus(row()), { tone: 'success', text: 'Can order' });
    assert.equal(coverageFigure(row()), '5 orderable');
    assert.equal(coverageCanOrder(row()), true);
    assert.deepEqual(coverageStatus(row({ orderable_allowance_pcs: 0 })), { tone: 'warning', text: 'Allowance used' });
    assert.equal(coverageFigure(row({ orderable_allowance_pcs: 0 })), '0 orderable');
    assert.equal(coverageCanOrder(row({ orderable_allowance_pcs: 0 })), false);
    assert.deepEqual(coverageStatus(row({ orderable_allowance_pcs: 0, over_norm_pcs: 4 })), { tone: 'warning', text: 'Over norm by 4' });
    assert.deepEqual(coverageStatus(row({ orderable_allowance_pcs: 3, matching_vendor_items: 0 })), { tone: 'danger', text: 'No vendor items' });
    const zero = row({ data_health: 'norm_zero', blocking_code: 'NORM_ZERO', orderable_allowance_pcs: null });
    assert.deepEqual(coverageStatus(zero), { tone: 'neutral', text: 'Norm set to zero' });
    assert.equal(coverageFigure(zero), '0 orderable');
    assert.equal(coverageCanOrder(zero), false);
    const missing = row({ data_health: 'norm_missing', blocking_code: 'NORM_MISSING', orderable_allowance_pcs: null });
    assert.deepEqual(coverageStatus(missing), { tone: 'danger', text: 'No norm configured' });
    assert.equal(coverageFigure(missing), 'No data');
    assert.equal(coverageCanOrder(missing), false);
    const legacy = row({ data_health: 'blocked', blocking_code: 'LEGACY_COMMITMENTS_UNRECONCILED', orderable_allowance_pcs: null });
    assert.deepEqual(coverageStatus(legacy), { tone: 'danger', text: 'Blocked · orders unreconciled' });
    assert.equal(coverageCanOrder(legacy), false);
    /* An explicit warehouse: false is a selling showroom. */
    assert.equal(coverageFigure(row({ warehouse: false, orderable_allowance_pcs: 7 })), '7 orderable');
});

test('norm grid: a warehouse cell reads No limit, never Unknown or a block', () => {
    assert.deepEqual(WAREHOUSE_CAPACITY_ROWS.map(([label]) => label), ['INCOMING', 'ALLOWANCE', 'OVER NORM']);
    const byLabel = Object.fromEntries(WAREHOUSE_CAPACITY_ROWS);
    assert.equal(byLabel.ALLOWANCE.text, 'No limit · warehouse');
    assert.equal(byLabel['OVER NORM'].text, 'No limit · warehouse');
    assert.equal(byLabel.INCOMING.text, 'Not counted · warehouse');
    for (const [, value] of WAREHOUSE_CAPACITY_ROWS) assert.doesNotMatch(`${value.text} ${value.title}`, /Unknown|blocked|not reviewed|unreconciled/i);
});

test('wiring: the drawer, cart, grid and Capacity Review use the marker and leave showroom caps in place', () => {
    const drawer = read('src/components/stock/NormOrderDrawer.jsx');
    assert.match(drawer, /const warehouse = !refused && \(isUncappedWarehouse\(result\) \|\| \(!result\?\.blocked && isUncappedWarehouse\(capacity\)\)\);/);
    assert.match(drawer, /const canAdd = ready && \(warehouse \|\| \(Boolean\(capacity\) && capacity\.allowance >= 1\)\);/);
    assert.match(drawer, /if \(!message && !warehouse && planned \+ validation\.qty > capacity\.allowance\)/, 'the allowance check stays for showrooms');
    assert.match(drawer, /norm_scope_id: warehouse \? null : capacity\.scope_id/, 'a warehouse line carries no norm scope');
    assert.match(drawer, /\{capacity && !warehouse && planned > capacity\.allowance && <Banner/, 'no over-allowance banner for a warehouse');
    assert.match(drawer, /\['Orderable', WAREHOUSE_NO_LIMIT, /);
    assert.equal(drawer.match(/disabled=\{!canAdd\}/g)?.length, 2, 'Pieces and Add to cart share the one canAdd gate');
    assert.doesNotMatch(drawer, /<TextField[^>]*\bmax=/, 'the Pieces field has no maximum');
    const cart = read('src/components/vendor/VendorCartDrawer.jsx');
    assert.match(cart, /const allowance = normScopeAllowance\(result, scope\.scopeId\);/);
    const grid = read('src/pages/stock/StockNorms.jsx');
    assert.match(grid, /\} else if \(isUncappedWarehouse\(cell\)\) \{[\s\S]{0,120}?rows = WAREHOUSE_CAPACITY_ROWS;/);
    const review = read('src/pages/vendors/CapacityReview.jsx');
    assert.match(review, /figure: branch\.warehouse === true \? WAREHOUSE_NO_LIMIT : /);
});
