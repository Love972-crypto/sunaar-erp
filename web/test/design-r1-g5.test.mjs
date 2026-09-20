/* DESIGN-R1-G5: approved-canvas deviations fixed in the shared styles, the
 * norm order drawer and the vendor cart. Reads source files only, and unit
 * tests the cart's norm-scope lookup (normCartScopes.js) with an in-memory
 * localStorage. Nothing is written to disk.
 *   node --test web/test/design-r1-g5.test.mjs
 * The rendered twin (computed sizes, colours and the cart's norm-cap block in
 * a real browser) is web/test/design-r1-g5.browser.mjs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** The declarations of the first rule whose selector list is exactly `selector`. */
const rule = (css, selector) => {
    const source = code(css);
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const match = source.match(new RegExp(`(^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(match, `rule ${selector} exists`);
    return match[2];
};

const shared = read('src/components/shared/shared.css');
const sectionCard = read('src/components/shared/section-card.css');
const responsive = read('src/styles/responsive-system.css');
const training = read('src/styles/training-pages.css');
const vendorsCss = read('src/styles/vendors-pages.css');
const normCss = read('src/components/stock/NormOrderDrawer.css');
const normJsx = read('src/components/stock/NormOrderDrawer.jsx');
const cartJsx = read('src/components/vendor/VendorCartDrawer.jsx');

test('D-Norm-coverage-to-order-t-3: text buttons stay box-less on hover; Refresh allowance no longer stretches', () => {
    const base = rule(shared, '.app-button.app-button--text');
    assert.match(base, /background:\s*none;/);
    assert.match(base, /box-shadow:\s*none;/);
    assert.match(base, /color:\s*var\(--color-accent-hover\);/);
    const hover = rule(shared, '.app-button.app-button--text:not(:disabled):hover');
    assert.match(hover, /text-decoration:\s*underline;/);
    assert.match(hover, /background:\s*none;/);
    assert.match(rule(normCss, '.norm-order > .app-button'), /justify-self:\s*start;/);
});

test('D-Norm-coverage-to-order-t-4: one Vendor item column, the drawer table has no 64rem minimum', () => {
    assert.match(normJsx, /\{ key: 'item', label: 'Vendor item'/);
    for (const old of ["key: 'vendor_name', label: 'Vendor'", "label: 'Product'", "label: 'Vendor pieces'"]) {
        assert.ok(!normJsx.includes(old), `old column ${old} is gone`);
    }
    assert.match(normJsx, /aria-label=\{`Pieces for \$\{row\.name\}`\}/, 'the pieces field keeps its accessible name');
    assert.match(normJsx, />Add to cart<\/AppButton>/);
    assert.match(normJsx, /`\$\{Number\(value\)\.toFixed\(3\)\} g net`/);
    assert.match(normJsx, /mobileCard=\{row => \(\{ title: itemTitle\(row\), meta: vendorItemMeta\(row, selection\.unit\), fields: \[\] \}\)\}/);
    assert.match(rule(normCss, '.norm-order__table .app-data-table__table'), /min-width:\s*0;/);
    assert.match(rule(normCss, '.norm-order__selection'), /grid-template-columns:\s*minmax\(0, 1fr\) auto;/);
    assert.match(rule(normCss, '.norm-order__selection .app-input-shell'), /min-height:\s*var\(--touch-target\);/);
    assert.match(rule(normCss, '.norm-order__selection > .app-button'), /min-height:\s*var\(--touch-target\);/);
});

test('D-tokens-5: the training resource drawer has no emerald', () => {
    const source = code(training);
    assert.doesNotMatch(source, /\.drawer\.training-resource-drawer \.app-button--primary/);
    assert.doesNotMatch(source, /var\(--color-primary(-soft|-border|-hover)?\)/);
    const step = rule(training, '.training-resource-step__index');
    assert.match(step, /color:\s*var\(--color-text\);/);
    assert.match(step, /background:\s*var\(--color-surface-inset\);/);
    assert.match(step, /border:\s*var\(--app-border-width\) solid var\(--color-border\);/);
});

test('D-Main-Dashboard-desktop-1-11: expand, page and collapse controls are 44px at every width', () => {
    const expand = rule(shared, '.app-data-table__expand-button.app-button');
    assert.match(expand, /min-width:\s*var\(--touch-target\);/);
    assert.match(expand, /min-height:\s*var\(--touch-target\);/);
    const pager = rule(shared, '.app-pagination__btn');
    for (const property of ['width', 'min-width', 'height', 'min-height']) {
        assert.match(pager, new RegExp(`(^|\\s)${property}:\\s*var\\(--touch-target\\);`), `.app-pagination__btn ${property}`);
    }
    assert.match(rule(shared, '.app-pagination__cluster'), /repeat\(2, var\(--touch-target\)\) minmax\(max-content, auto\) repeat\(2, var\(--touch-target\)\)/);
    assert.match(rule(sectionCard, '.sov-card__toggle'), /min-height:\s*var\(--touch-target\);/);
});

test('D-Main-Dashboard-mobile-39-10: card title outranks its meta; rows and phone cells are 13px', () => {
    const title = rule(shared, '.mobile-data-card__title');
    assert.match(title, /font-size:\s*var\(--fs-md\);/);
    assert.match(title, /font-weight:\s*var\(--font-weight-heading\);/);
    assert.match(rule(shared, '.mobile-data-card__meta'), /font-size:\s*var\(--fs-helper\);/);
    assert.match(rule(shared, '.mobile-data-card__row dt,\n.mobile-data-card__row dd'), /font-size:\s*var\(--fs-table-cell-compact\);/);
    const phone = responsive.slice(responsive.indexOf('@media (max-width: 767px)'));
    assert.match(phone.slice(0, phone.indexOf('}')), /--fs-table-cell-compact:\s*0\.8125rem;/);
    assert.match(rule(sectionCard, '.sov-card__state-copy strong'), /font-size:\s*var\(--fs-body-sm\);/);
    assert.match(rule(shared, '.app-data-table__empty strong'), /font-size:\s*var\(--fs-card-title\);/);
});

test('D-Norm-coverage-to-order-t-7: the cart reads each norm scope allowance and blocks Send over the cap', () => {
    assert.match(cartJsx, /groupNormScopes\(byVendor\)/);
    assert.match(cartJsx, /vendorOrderApi\.normVendors\(scope\.slabId, \{ branch_id: scope\.branchId, page: 1 \}\)/);
    assert.match(cartJsx, /pcs selected, but only \{pcsText\(scope\.allowance\)\} pcs can be ordered for \{scope\.label\}\./);
    assert.match(cartJsx, /Remove \{pcsText\(scope\.pcs - scope\.allowance\)\} pcs\. Nothing has been placed\./);
    assert.match(cartJsx, /readinessBlocksSend \|\| checkingReadiness \|\| normBlocksSend\(group\.vendor_id\)/);
    /* Review R1: only for a scope over its cap, a vendor group whose order
       already went through (lost send response) is read back and left out of
       the sum, so its safe replay is never blocked. Nothing extra is read
       while every scope is within its cap. */
    assert.match(cartJsx, /const slotOrders = open \? \[\.\.\.new Set\(normCaps\.filter\(overCap\)\.flatMap\(\(scope\) => scope\.vendorIds\)\)\]/);
    assert.match(cartJsx, /readOrderSlot\(orderSlotKey\(user, vendorId\)\)\?\.orderId/);
    assert.match(cartJsx, /fetcher: \(\) => vendorOrderApi\.get\(entry\.orderId\)/);
    assert.match(cartJsx, /orderCommitted\(slotOrderQueries\.results\[index\]\?\.data\?\.status\)/);
    assert.match(cartJsx, /groupNormScopes\(byVendor, \{ skipVendorIds: submittedVendors \}\)/);
    assert.match(cartJsx, /normCapQueries\.isFetching \|\| slotOrderQueries\.isFetching/);
    assert.match(normJsx, /rememberNormScope\(user, \{ scopeId, slabId: selection\.slab\.id, branchId: selection\.branch\.id \}\)/);
    /* The drawer keeps Review cart enabled whenever the cart holds pieces. */
    assert.match(normJsx, /disabled=\{!cart\.itemCount\}>Review cart · \{cart\.totalPcs\} pcs<\/AppButton>/);
});

test('D-Norm-coverage-to-order-t-8: stepper controls name their item and are 44px on phones', () => {
    for (const name of ['aria-label={`Pieces of ${p.name}`}', 'aria-label={`Fewer pieces of ${p.name}`}',
        'aria-label={`More pieces of ${p.name}`}', 'aria-label={`Remove ${p.name}`}']) {
        assert.ok(cartJsx.includes(name), name);
    }
    assert.ok(!cartJsx.includes('aria-label="Quantity"'));
    const source = code(shared);
    const block = source.slice(source.indexOf('.qty-stepper__remove:hover'));
    const media = block.slice(block.indexOf('@media (max-width: 47.9375rem)'));
    assert.match(media, /\.qty-stepper\s*\{\s*height:\s*var\(--touch-target\);/);
    assert.match(media, /\.qty-stepper__btn,\s*\.qty-stepper__remove,\s*\.qty-stepper__input\s*\{\s*min-height:\s*var\(--touch-target\);\s*min-width:\s*var\(--touch-target\);/);
    /* The catalog card's actions row wraps at the same breakpoint, so the
       186px stepper group is never clipped out of a narrow card. */
    const vendorSource = code(vendorsCss);
    const phone = vendorSource.slice(vendorSource.indexOf('.vnx .vp-card__actions-tray'));
    const catalog = phone.slice(phone.indexOf('@media (max-width: 47.9375rem)'));
    assert.ok(catalog.length < phone.length, 'the catalog card has a phone rule at the stepper breakpoint');
    assert.match(catalog, /^@media \(max-width: 47\.9375rem\) \{\s*\.vnx \.vp-card__actions \{\s*flex-wrap:\s*wrap;/);
    assert.match(catalog, /\.vnx \.vp-card__actions \.qty-stepper-wrap \{\s*flex-wrap:\s*wrap;\s*justify-content:\s*flex-end;[^}]*max-width:\s*100%;/);
});

test('D-tokens-7: selected vendor cards use the ink bar on ice, never gold', () => {
    for (const selector of ['.vnx .vaq-card.is-selected', '.vnx .vp-card.is-selected']) {
        const body = rule(vendorsCss, selector);
        assert.match(body, /box-shadow:\s*inset calc\(var\(--app-border-width\) \* 3\) 0 0 var\(--color-text\);/, selector);
        assert.match(body, /background:\s*var\(--color-row-selected\);/, selector);
    }
    for (const selector of ['.vp-card:hover', '.vp-card.is-selected', '.vp-card.is-selected:hover']) {
        assert.doesNotMatch(rule(shared, selector), /--gold/, `${selector} has no gold`);
    }
    assert.match(rule(shared, '.vp-card.is-selected'), /inset calc\(var\(--app-border-width\) \* 3\) 0 0 var\(--color-text\)/);
    assert.match(rule(shared, '.vp-card:hover'), /border-color:\s*var\(--glass-border-hi\);/);
    /* The selected vendor KPI tile (the old .vnx-kpibtn.is-on, now the shared
       SelectableKpi) gets the same recipe — and since DESIGN-R1-G5-FU2 it gets
       it from the shared kpi.css, not a .vnx-scoped override. */
    const kpi = rule(read('src/components/shared/kpi.css'), '.kpi-select.is-on .kpi');
    assert.match(kpi, /background:\s*var\(--color-row-selected\);/);
    assert.match(kpi, /border-color:\s*var\(--color-border-strong\);/);
    assert.match(kpi, /box-shadow:\s*inset calc\(var\(--app-border-width\) \* 3\) 0 0 var\(--color-text\),\s*var\(--shadow-card\);/);
    assert.doesNotMatch(kpi, /--color-accent|--gold/);
    assert.doesNotMatch(code(vendorsCss), /\.vnx \.kpi-select\.is-on/, 'the vendors-pages.css copy is deleted, not duplicated');
});

test('D-tokens-12: EntityToolbar is the tokenised white; dead cream copies are gone', () => {
    assert.match(rule(shared, '.entity-toolbar'), /background:\s*var\(--glass-fill-strong\);/);
    assert.doesNotMatch(shared, /showroom-range-toolbar/);
    assert.doesNotMatch(code(shared), /rgba\(255,\s*250,\s*240,\s*0\.97\)/);
    assert.equal(fs.existsSync(new URL('../src/pages/org/BranchesList.css', import.meta.url)), false);
});

test('D-tokens-9: order waiting states use the warn chip; ordered products are neutral', () => {
    assert.match(rule(vendorsCss, '.vnx-pill--waiting'), /background:\s*var\(--color-warning-soft\);\s*color:\s*var\(--color-warning\);/);
    /* DESIGN-R1-G5-FU4: the --accent alias is retired now that every order tone
       map says waiting, so no stylesheet or component may name it again. */
    assert.doesNotMatch(code(vendorsCss), /vnx-pill--accent/);
    assert.doesNotMatch(code(vendorsCss), /--color-accent-soft\);\s*color:\s*var\(--color-accent-active\)/);
    const list = read('src/pages/vendors/VendorOrdersList.jsx');
    const detail = read('src/pages/vendors/VendorOrderDetail.jsx');
    const peek = read('src/components/vendor/OrderPeekDrawer.jsx');
    assert.match(peek, /pending_approval:\s+'waiting'/);
    assert.doesNotMatch(peek, /'accent'/);
    assert.match(list, /pending_approval:\s+'waiting'/);
    assert.match(list, /awaiting_verification: 'waiting'/);
    assert.match(list, /awaiting_stock_proof:\s+'waiting'/);
    assert.match(detail, /pending_approval:\s+'waiting'/);
    for (const file of ['VendorProductReview.jsx', 'VendorMyProducts.jsx']) {
        assert.match(read(`src/pages/vendors/${file}`), /ordered:\s+'neutral'/, file);
    }
    for (const file of ['VendorOrdersList.jsx', 'VendorOrderDetail.jsx', 'VendorProductReview.jsx', 'VendorMyProducts.jsx']) {
        assert.doesNotMatch(read(`src/pages/vendors/${file}`), /:\s+'accent',/, `${file} maps no status to accent`);
    }
    assert.doesNotMatch(vendorsCss.slice(0, vendorsCss.indexOf('*/')), /violet|indigo/i, 'the pill legend no longer says violet');
});

/* ─── normCartScopes.js: the cart's scope → slab lookup ─────────────── */

const storage = new Map();
let storageBroken = false;
globalThis.localStorage = {
    getItem: (key) => { if (storageBroken) throw new Error('blocked'); return storage.has(key) ? storage.get(key) : null; },
    setItem: (key, value) => { if (storageBroken) throw new Error('blocked'); storage.set(key, String(value)); },
    removeItem: (key) => storage.delete(key),
};
const { rememberNormScope, normScopeSlab, groupNormScopes, orderCommitted } = await import('../src/components/vendor/normCartScopes.js');
const actor = { account_type: 'staff', id: 41, role: 'inventory', branch_ids: [4] };

test('normCartScopes: a remembered scope answers its slab for the same showroom only', () => {
    rememberNormScope(actor, { scopeId: 88, slabId: 8, branchId: 4 });
    assert.equal(normScopeSlab(actor, 88, 4), 8);
    assert.equal(normScopeSlab(actor, '88', '4'), 8, 'ids from storage or the API compare as numbers');
    assert.equal(normScopeSlab(actor, 88, 5), null, 'another showroom never borrows the slab');
    assert.equal(normScopeSlab(actor, 99, 4), null, 'an unknown scope has no slab');
    assert.equal(normScopeSlab({ ...actor, id: 42 }, 88, 4), null, 'another actor has its own lookup');
    assert.equal(normScopeSlab(null, 88, 4), null);
    for (const bad of [{ scopeId: 0, slabId: 8, branchId: 4 }, { scopeId: 90, slabId: 'x', branchId: 4 }, { scopeId: 91, slabId: 8, branchId: -1 }]) {
        rememberNormScope(actor, bad);
    }
    assert.equal(normScopeSlab(actor, 90, 4), null);
    assert.equal(normScopeSlab(actor, 91, 4), null);
    const stored = JSON.parse([...storage.entries()].find(([key]) => key.endsWith('.norm-scopes'))[1]);
    assert.deepEqual(Object.keys(stored), ['88'], 'only valid ids are stored');
    assert.deepEqual(Object.keys(stored[88]).sort(), ['at', 'branch_id', 'slab_id'], 'entries hold ids only');
});

test('normCartScopes: blocked storage still answers from this tab', () => {
    storageBroken = true;
    try {
        rememberNormScope(actor, { scopeId: 77, slabId: 7, branchId: 4 });
        assert.equal(normScopeSlab(actor, 77, 4), 7);
        assert.equal(normScopeSlab(actor, 88, 4), 8, 'earlier entries stay known');
    } finally { storageBroken = false; }
});

test('normCartScopes: norm lines are grouped by scope with their pieces and vendors; catalog lines are left out', () => {
    /* `slab` is the norm slab the line itself carries (DESIGN-R1-G5-FU5);
       a line saved before that change has none, and groups to slabId null. */
    const line = (id, vendor, scope, qty, branch = 4, slab = 7) => ({ product: { id, vendor_id: vendor, norm_scope_id: scope, order_branch_id: branch, norm_slab_id: slab }, qty });
    const byVendor = [
        { vendor_id: 21, items: [line(1, 21, 88, 6), line(2, 21, null, 3)] },
        { vendor_id: 22, items: [line(3, 22, 88, 6), line(4, 22, 89, 2)] },
        { vendor_id: 23, items: [line(5, 23, null, 1, null)] },
    ];
    assert.deepEqual(groupNormScopes(byVendor), [
        { scopeId: 88, branchId: 4, slabId: 7, pcs: 12, vendorIds: [21, 22] },
        { scopeId: 89, branchId: 4, slabId: 7, pcs: 2, vendorIds: [22] },
    ]);
    assert.deepEqual(groupNormScopes([]), []);
    assert.deepEqual(groupNormScopes(undefined), []);
    /* A vendor whose order already holds commitments is not counted again;
       ids compare as strings, as the drawer passes them. */
    assert.deepEqual(groupNormScopes(byVendor, { skipVendorIds: ['22'] }), [
        { scopeId: 88, branchId: 4, slabId: 7, pcs: 6, vendorIds: [21] },
    ]);
    /* A cart saved before the line carried its slab still groups; the drawer
       falls back to normScopeSlab's stored entry for it. */
    const legacy = [{ vendor_id: 21, items: [line(1, 21, 88, 4, 4, null)] }];
    assert.deepEqual(groupNormScopes(legacy), [{ scopeId: 88, branchId: 4, slabId: null, pcs: 4, vendorIds: [21] }]);
    /* The first non-null slab wins, and the grouping key is unchanged. */
    const mixed = [{ vendor_id: 21, items: [line(1, 21, 88, 2, 4, null), line(2, 21, 88, 3, 4, 9)] }];
    assert.deepEqual(groupNormScopes(mixed), [{ scopeId: 88, branchId: 4, slabId: 9, pcs: 5, vendorIds: [21] }]);
    assert.deepEqual(groupNormScopes(byVendor, { skipVendorIds: [] }), groupNormScopes(byVendor));
});

test('normCartScopes: only statuses that hold commitments count as already submitted', () => {
    for (const status of ['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed']) {
        assert.equal(orderCommitted(status), true, status);
    }
    for (const status of ['draft_cart', 'cancelled_by_manager', 'rejected_by_approver', undefined, null, '']) {
        assert.equal(orderCommitted(status), false, String(status));
    }
});
