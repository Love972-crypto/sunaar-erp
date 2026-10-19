/* Category → product rollup for vendor orders.
 *
 * The numbers here go straight onto the order screen, the Excel export and
 * the PDF a vendor receives, so the arithmetic is worth pinning: totals are
 * per-piece values × quantity (not per line), diamond leads with carat while
 * gold leads with weight, and legacy category slugs must not split one
 * product line into two summary rows.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildOrderSummary, linePieces, orderHidesWeights, summaryHasWeights, summaryWithoutWeights, withoutHiddenWeights,
} from '../src/services/vendorOrderSummary.service.js';

const item = (over = {}) => ({
    snapshot_master_category: 'gold-plain',
    snapshot_name: 'RING',
    snapshot_net_weight: 2,
    snapshot_gross_weight: 2.5,
    snapshot_diamond_carat: null,
    quantity: 1,
    ...over,
});

const categoryOf = (summary, key) => summary.categories.find((c) => c.key === key);

test('weights and pieces multiply by quantity, not by line count', () => {
    const summary = buildOrderSummary([
        item({ quantity: 3, snapshot_net_weight: 2,   snapshot_gross_weight: 2.5 }),
        item({ quantity: 2, snapshot_net_weight: 1.5, snapshot_gross_weight: 1.8 }),
    ]);

    const gold = categoryOf(summary, 'gold-plain');
    assert.equal(gold.lines, 2, 'two order lines');
    assert.equal(gold.pieces, 5, '3 pcs + 2 pcs');
    assert.equal(gold.netWeight, 9);       // 2×3 + 1.5×2
    assert.equal(gold.grossWeight, 11.1);  // 2.5×3 + 1.8×2
    assert.equal(summary.totals.pieces, 5);
    assert.equal(summary.totals.netWeight, 9);
});

test('diamond jewellery is measured in carat, gold in grams', () => {
    const summary = buildOrderSummary([
        item({ snapshot_master_category: 'gold-plain' }),
        item({
            snapshot_master_category: 'diamond-jewellery',
            snapshot_name: 'SOLITAIRE RING',
            snapshot_diamond_carat: 0.75,
            quantity: 4,
        }),
    ]);

    assert.equal(categoryOf(summary, 'gold-plain').measure, 'weight');
    assert.equal(categoryOf(summary, 'gold-plain').unit, 'g');

    const diamond = categoryOf(summary, 'diamond-jewellery');
    assert.equal(diamond.measure, 'carat');
    assert.equal(diamond.unit, 'ct');
    assert.equal(diamond.diamondCarat, 3);   // 0.75 × 4
    /* A diamond piece still has gold in it — weight is carried, not dropped. */
    assert.equal(diamond.netWeight, 8);      // 2 × 4
});

test('products roll up by name inside their category', () => {
    const summary = buildOrderSummary([
        item({ snapshot_name: 'RING',    quantity: 2 }),
        item({ snapshot_name: 'RING',    quantity: 3 }),
        item({ snapshot_name: 'BANGLE',  quantity: 1 }),
    ]);

    const gold = categoryOf(summary, 'gold-plain');
    assert.equal(gold.products.length, 2);
    /* Biggest commitment first. */
    assert.equal(gold.products[0].name, 'RING');
    assert.equal(gold.products[0].lines, 2);
    assert.equal(gold.products[0].pieces, 5);
    assert.equal(gold.products[1].name, 'BANGLE');
    assert.equal(gold.products[1].pieces, 1);
});

test('legacy category slugs fold onto the canonical row', () => {
    const summary = buildOrderSummary([
        item({ snapshot_master_category: 'gold-plain' }),
        item({ snapshot_master_category: 'gold_plain' }),   // legacy alias
        item({ snapshot_master_category: 'antique' }),      // legacy PJWS
        item({ snapshot_master_category: 'pjws' }),
    ]);

    assert.equal(summary.categories.length, 2, 'aliases must not create extra rows');
    assert.equal(categoryOf(summary, 'gold-plain').lines, 2);
    assert.equal(categoryOf(summary, 'pjws').lines, 2);
    assert.equal(categoryOf(summary, 'pjws').label, 'PJWS Jewellery');
});

test('categories come back in catalog order regardless of item order', () => {
    const summary = buildOrderSummary([
        item({ snapshot_master_category: 'others' }),
        item({ snapshot_master_category: 'pjws' }),
        item({ snapshot_master_category: 'gold-plain' }),
        item({ snapshot_master_category: 'diamond-jewellery' }),
    ]);

    assert.deepEqual(
        summary.categories.map((c) => c.key),
        ['gold-plain', 'diamond-jewellery', 'pjws', 'others'],
    );
});

test('missing and malformed values degrade instead of poisoning the totals', () => {
    const summary = buildOrderSummary([
        item({ snapshot_net_weight: null, snapshot_gross_weight: undefined, quantity: 0 }),
        item({ snapshot_net_weight: 'not a number', quantity: -5 }),
        item({ snapshot_name: '   ', snapshot_master_category: '' }),
    ]);

    for (const category of summary.categories) {
        assert.ok(Number.isFinite(category.netWeight), 'NaN must never reach the total');
        assert.ok(Number.isFinite(category.grossWeight));
        assert.ok(Number.isFinite(category.diamondCarat));
    }
    /* An unusable quantity falls back to 1 piece rather than 0 or -5. */
    assert.equal(summary.totals.pieces, 3);
    /* A blank category is bucketed as Others, a blank name as Unnamed. */
    const others = categoryOf(summary, 'others');
    assert.ok(others, 'blank category must land somewhere visible');
    assert.equal(others.products[0].name, 'Unnamed');
});

test('float drift does not leak into the displayed weight', () => {
    /* 0.1 × 3 is 0.30000000000000004 in IEEE-754 — the summary must not
       show that to a jeweller. */
    const summary = buildOrderSummary([
        item({ snapshot_net_weight: 0.1, snapshot_gross_weight: 0.2, quantity: 3 }),
    ]);
    assert.equal(categoryOf(summary, 'gold-plain').netWeight, 0.3);
});

/* U192: vendor documents show what is still owed after per-line cancellation. */
test('pieces and weights count what is still to supply; ordered and cancelled pieces ride beside them', () => {
    const summary = buildOrderSummary([
        item({ snapshot_name: 'RING', quantity: 10, cancelled_qty: 4, snapshot_net_weight: 2, snapshot_gross_weight: 2.5 }),
        item({ snapshot_name: 'BANGLE', quantity: 3, cancelled_qty: 3 }),          // fully cancelled line
        item({ snapshot_name: 'CHAIN', quantity: 2 }),                            // nothing cancelled
        item({ snapshot_master_category: 'diamond-jewellery', snapshot_name: 'SOLITAIRE', quantity: 4, cancelled_qty: 1, snapshot_diamond_carat: 0.5 }),
    ]);
    const gold = categoryOf(summary, 'gold-plain');
    assert.deepEqual([gold.lines, gold.orderedPieces, gold.cancelledPieces, gold.pieces], [3, 15, 7, 8], 'gold: 15 ordered · 7 cancelled · 8 to supply');
    assert.equal(gold.netWeight, 16);       // 2 × (6 + 0 + 2)
    assert.equal(gold.grossWeight, 20);     // 2.5 × 8
    const ring = gold.products.find((product) => product.name === 'RING');
    assert.deepEqual([ring.orderedPieces, ring.cancelledPieces, ring.pieces], [10, 4, 6]);
    const bangle = gold.products.find((product) => product.name === 'BANGLE');
    assert.deepEqual([bangle.lines, bangle.pieces, bangle.cancelledPieces, bangle.netWeight], [1, 0, 3, 0], 'a fully cancelled line stays listed with nothing to supply');
    const diamond = categoryOf(summary, 'diamond-jewellery');
    assert.deepEqual([diamond.orderedPieces, diamond.cancelledPieces, diamond.pieces, diamond.diamondCarat], [4, 1, 3, 1.5]);
    assert.deepEqual([summary.totals.orderedPieces, summary.totals.cancelledPieces, summary.totals.pieces], [19, 8, 11]);
});

test('line_cancelled_pcs (the staff line picture) wins over cancelled_qty; cancelled never exceeds ordered or goes negative', () => {
    assert.deepEqual(linePieces({ quantity: 20, cancelled_qty: 8, line_cancelled_pcs: 8 }), { ordered: 20, cancelled: 8, toSupply: 12 });
    /* A closed order: every piece not received is no longer owed. */
    assert.deepEqual(linePieces({ quantity: 20, cancelled_qty: 0, line_cancelled_pcs: 20 }), { ordered: 20, cancelled: 20, toSupply: 0 });
    assert.deepEqual(linePieces({ quantity: 5, cancelled_qty: 2, line_cancelled_pcs: null }), { ordered: 5, cancelled: 2, toSupply: 3 }, 'unknown picture → the line record');
    assert.deepEqual(linePieces({ quantity: 5 }), { ordered: 5, cancelled: 0, toSupply: 5 }, 'no cancellation columns → nothing cancelled');
    assert.deepEqual(linePieces({ quantity: 5, cancelled_qty: 9 }), { ordered: 5, cancelled: 5, toSupply: 0 });
    assert.deepEqual(linePieces({ quantity: 5, cancelled_qty: -2 }), { ordered: 5, cancelled: 0, toSupply: 5 });
    assert.deepEqual(linePieces({ quantity: 5, cancelled_qty: 'x' }), { ordered: 5, cancelled: 0, toSupply: 5 });
    const summary = buildOrderSummary([item({ quantity: 20, cancelled_qty: 0, line_cancelled_pcs: 20 })]);
    assert.deepEqual([summary.totals.pieces, summary.totals.cancelledPieces, summary.totals.netWeight], [0, 20, 0]);
});

test('an empty order returns an empty, still-renderable summary', () => {
    const summary = buildOrderSummary([]);
    assert.deepEqual(summary.categories, []);
    assert.equal(summary.totals.pieces, 0);
    assert.equal(summary.totals.netWeight, 0);
    assert.deepEqual([summary.totals.orderedPieces, summary.totals.cancelledPieces], [0, 0]);

    /* List endpoints call decorate() without items — must not throw. */
    assert.doesNotThrow(() => buildOrderSummary(undefined));
    assert.doesNotThrow(() => buildOrderSummary(null));
});

/* Owner decision 18-Oct-2026: a What Is Sold (replacement) order reaches its
   vendor, and every document of it, without a gross or net weight; diamond
   carat stays. A catalog order is returned exactly as given. */
test('withoutHiddenWeights strips gross and net from a replacement order\'s lines and summary, never from a catalog order', () => {
    const items = [
        item({ id: 1, quantity: 2, cancelled_qty: 1, snapshot_net_weight: 4, snapshot_gross_weight: 4.4 }),
        item({ id: 2, snapshot_master_category: 'diamond-jewellery', snapshot_name: 'SOLITAIRE', snapshot_diamond_carat: 0.5 }),
    ];
    const replacement = { id: 9, order_type: 'replacement', items, summary: buildOrderSummary(items) };
    assert.equal(orderHidesWeights(replacement), true);
    const hidden = withoutHiddenWeights(replacement);

    for (const line of hidden.items) {
        assert.equal(Object.hasOwn(line, 'snapshot_net_weight'), false);
        assert.equal(Object.hasOwn(line, 'snapshot_gross_weight'), false);
    }
    assert.equal(hidden.items[1].snapshot_diamond_carat, 0.5, 'carat stays');
    assert.equal(summaryHasWeights(hidden.summary), false);
    assert.doesNotMatch(JSON.stringify(hidden.summary), /netWeight|grossWeight|"weight"|"g"/);
    assert.deepEqual(hidden.summary.totals, { lines: 2, pieces: 2, orderedPieces: 3, cancelledPieces: 1, diamondCarat: 0.5 });
    assert.deepEqual(hidden.summary.categories.map(({ key, measure, unit, pieces }) => ({ key, measure, unit, pieces })), [
        { key: 'gold-plain', measure: 'pieces', unit: 'pcs', pieces: 1 },
        { key: 'diamond-jewellery', measure: 'carat', unit: 'ct', pieces: 1 },
    ]);
    assert.deepEqual(summaryWithoutWeights(hidden.summary), hidden.summary, 'idempotent');
    assert.deepEqual(withoutHiddenWeights(hidden), hidden, 'stripping twice changes nothing');
    /* Nothing stored changes: the order passed in keeps every weight. */
    assert.equal(replacement.items[0].snapshot_net_weight, 4);
    assert.equal(replacement.summary.totals.netWeight, 6, '4 g x 1 to supply + 2 g');

    /* No summary on the order: one is built without weights. */
    assert.equal(summaryHasWeights(withoutHiddenWeights({ order_type: 'replacement', items }).summary), false);

    const catalog = { id: 10, order_type: 'catalog', items, summary: buildOrderSummary(items) };
    assert.equal(orderHidesWeights(catalog), false);
    assert.equal(withoutHiddenWeights(catalog), catalog, 'a catalog order is the same object');
    assert.equal(summaryHasWeights(catalog.summary), true);
    assert.equal(withoutHiddenWeights(null), null);
});
