import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    availabilityExhaustedMessage, availabilityShortItems, cartStorageKey, orderablePcs, sanitizeCart, validateCartLine,
} from '../src/utils/cartQuantity.js';

const product = { id: 1, vendor_id: 2, stock_pcs: 5 };
test('equivalent account IDs and showroom sets share one cart; real principal/scope changes remain isolated', () => {
    const actor = { account_type: 'admin', id: 7, role: 'branch_manager', branch_ids: [4, 5] };
    assert.equal(cartStorageKey(actor), cartStorageKey({ ...actor, id: '7', branch_ids: ['5', '4', '4'] }));
    assert.equal(cartStorageKey(actor), 'sunaar.vendor.cart.v2.admin.7.branch_manager.4-5');
    for (const difference of [{ id: 8 }, { role: 'inventory' }, { account_type: 'vendor' }, { branch_ids: [4] }, { branch_ids: [5, 6] }]) {
        assert.notEqual(cartStorageKey(actor), cartStorageKey({ ...actor, ...difference }));
    }
    assert.equal(cartStorageKey(null), null);
});
test('cart rejects missing and zero availability without inventing one piece', () => {
    for (const stock_pcs of [null, undefined, '', ' ', false, NaN, Infinity, -1, 1.5, 0]) {
        assert.equal(validateCartLine({ ...product, stock_pcs }, 1).ok, false, String(stock_pcs));
    }
});
test('cart rejects malformed, fractional, nonpositive and excessive PCS without clamping', () => {
    for (const qty of [null, undefined, '', ' ', false, 0, -1, 1.5, '1.5', NaN, Infinity, 6, '5abc', [], {}]) {
        assert.equal(validateCartLine(product, qty).ok, false, String(qty));
    }
    assert.deepEqual(validateCartLine(product, '5'), { ok: true, qty: 5, stock: 5, available: null, cap: 5 });
});
test('OQ-11 (U177): the cart caps on the pieces free to order, falling back to stock only when they are unknown', () => {
    const held = { ...product, stock_pcs: 5, available_pcs: 2 };
    assert.equal(orderablePcs(held), 2);
    assert.deepEqual(validateCartLine(held, 2), { ok: true, qty: 2, stock: 5, available: 2, cap: 2 });
    const over = validateCartLine(held, 3);
    assert.equal(over.ok, false);
    assert.equal(over.message, "Only 2 of the vendor's 5 pieces are free; the others are on open orders.");
    const allHeld = validateCartLine({ ...product, stock_pcs: 5, available_pcs: 0 }, 1);
    assert.deepEqual(allHeld, { ok: false, message: 'Every piece of this item is already on open orders.' });
    /* A missing or malformed available_pcs never invents one: stock_pcs decides. */
    for (const available_pcs of [null, undefined, '', '1.5', -1, 1.5, NaN, 'two']) {
        assert.equal(orderablePcs({ ...product, available_pcs }), 5, String(available_pcs));
        assert.deepEqual(validateCartLine({ ...product, available_pcs }, 5), { ok: true, qty: 5, stock: 5, available: null, cap: 5 }, String(available_pcs));
    }
    /* A whole available_pcs is enough even when the vendor count is missing. */
    assert.deepEqual(validateCartLine({ ...product, stock_pcs: null, available_pcs: 3 }, 3), { ok: true, qty: 3, stock: null, available: 3, cap: 3 });
    assert.equal(orderablePcs({ id: 1, vendor_id: 2 }), null);
});
test('a 409 VENDOR_AVAILABILITY_EXHAUSTED names the free pieces; any other error is left to the caller', () => {
    const exhausted = (details) => ({ response: { status: 409, data: { code: 'VENDOR_AVAILABILITY_EXHAUSTED', details } } });
    assert.equal(availabilityExhaustedMessage(exhausted({ product_name: 'Gold Ring', stock_pcs: 5, open_pcs: 3, available_pcs: 2, requested: 4 })),
        'Gold Ring: Only 2 of 4 pcs free \u2014 others are on open orders.');
    assert.equal(availabilityExhaustedMessage(exhausted({ stock_pcs: 5, open_pcs: 5, available_pcs: 0, requested: 1 })),
        'Only 0 of 1 pcs free \u2014 others are on open orders.');
    // Owner, 1-Oct-2026: say WHERE the piece went, with the vendor tag.
    assert.equal(availabilityExhaustedMessage(exhausted({ product_name: 'EARRING STUDD', vendor_tag_id: '41727EA', stock_pcs: 1, open_pcs: 1, available_pcs: 0, requested: 1,
        held_by: [{ order_no: 'VO-202609-0263', branch_code: 'KHO', status: 'confirmed_by_vendor' }, { order_no: 'VO-202610-0004', branch_code: null }, { order_no: '' }] })),
    'EARRING STUDD (41727EA): Only 0 of 1 pcs free — already on open order VO-202609-0263 (KHO), VO-202610-0004.');
    assert.equal(availabilityExhaustedMessage(exhausted({ product_name: 'Ring', stock_pcs: 1, open_pcs: 1, available_pcs: 0, requested: 1, held_by: 'nonsense' })),
        'Ring: Only 0 of 1 pcs free — others are on open orders.', 'a malformed list is ignored');
    assert.equal(availabilityExhaustedMessage(exhausted({ requested: 1 })), null, 'a missing figure is never invented');
    assert.equal(availabilityExhaustedMessage({ response: { status: 409, data: { code: 'NORM_CAPACITY_EXCEEDED' } } }), null);
    assert.equal(availabilityExhaustedMessage({ response: { status: 422, data: { code: 'VENDOR_AVAILABILITY_EXHAUSTED', details: { available_pcs: 1, requested: 2 } } } }), null);
    assert.equal(availabilityExhaustedMessage(new Error('offline')), null);
});
// Owner, 1-Oct-2026: every duplicate at once ("50 duplicate hain to one by one dikhata hai").
test('availabilityShortItems lists every short line of one refusal; an older flat refusal is one item; anything else is none', () => {
    const exhausted = (details) => ({ response: { status: 409, data: { code: 'VENDOR_AVAILABILITY_EXHAUSTED', details } } });
    const items = [
        { product_id: 3, product_name: 'EARRING STUDD', vendor_tag_id: '41727EA', requested: 1, available_pcs: 0, held_by: [{ order_no: 'VO-1', branch_code: 'KHO' }] },
        { product_id: 4, product_name: 'Chain', vendor_tag_id: null, requested: 3, available_pcs: 2, held_by: [{ order_no: 'VO-2', branch_code: null }, { order_no: '' }] },
        { product_id: 'x', requested: 1, available_pcs: 0 },
    ];
    assert.deepEqual(availabilityShortItems(exhausted({ ...items[0], items })), [
        { productId: 3, name: 'EARRING STUDD', tag: '41727EA', requested: 1, available: 0, heldBy: ['VO-1 (KHO)'] },
        { productId: 4, name: 'Chain', tag: '', requested: 3, available: 2, heldBy: ['VO-2'] },
    ], 'a malformed entry is dropped, never guessed');
    assert.deepEqual(availabilityShortItems(exhausted({ product_id: 9, product_name: 'Ring', requested: 2, available_pcs: 1 })),
        [{ productId: 9, name: 'Ring', tag: '', requested: 2, available: 1, heldBy: [] }], 'an older server sends one flat item');
    assert.deepEqual(availabilityShortItems({ response: { status: 409, data: { code: 'NORM_CAP_EXCEEDED', details: { items } } } }), []);
    assert.deepEqual(availabilityShortItems(new Error('offline')), []);
});

test('the cart shows every duplicate in one modal and removes them before sending the rest', () => {
    const cart = fs.readFileSync(new URL('../src/components/vendor/VendorCartDrawer.jsx', import.meta.url), 'utf8');
    assert.match(cart, /const shortItems = availabilityShortItems\(err\);\s*if \(shortItems\.length\) \{\s*setDuplicates\(\{ vendorId: group\.vendor_id, items: shortItems \}\);/,
        'a refusal listing short lines opens the modal instead of a toast');
    assert.match(cart, /<ConfirmDialog[\s\S]{0,200}open=\{Boolean\(duplicates\)\}/);
    assert.match(cart, /onConfirm=\{removeDuplicatesAndSend\}/);
    assert.match(cart, /else if \(hit\.available > 0 && hit\.available < item\.qty\) \{kept\.push\(\{ \.\.\.item, qty: hit\.available \}\);lowered\.push\(item\);\}/,
        'a line with some free pieces is lowered to them');
    assert.match(cart, /await onSend\(\{ \.\.\.group, items: kept \}\);/, 'the rest is sent at once');
    assert.match(cart, /retireVendorDrafts\(\[group\.vendor_id\], REMOVED_REMARK\)/, 'nothing left: the unsent draft is cancelled');
});

test('untrusted saved and cross-tab carts retain only valid matching product entries', () => {
    assert.deepEqual(sanitizeCart([]), {});
    assert.deepEqual(sanitizeCart({ 1: { product, qty: 2 }, 3: { product, qty: 1 }, 4: null,
        5: { product: { ...product, id: 5, stock_pcs: null }, qty: 1 } }), { 1: { product: { ...product, available_pcs: null }, qty: 2 } });
    /* The pieces free to order survive a reload, and still cap the line. */
    assert.deepEqual(sanitizeCart({ 6: { product: { ...product, id: 6, available_pcs: 2 }, qty: 2 }, 7: { product: { ...product, id: 7, available_pcs: 1 }, qty: 2 } }),
        { 6: { product: { ...product, id: 6, available_pcs: 2 }, qty: 2 } });
});
