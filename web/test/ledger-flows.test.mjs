/* LED-01 / LED-02 (restored 25-Sep-2026): per-showroom, per-category
   movement on the Daily Stock Ledger and the showroom's total across the
   categories shown. Unknown figures stay No data; the total is the plain sum
   of what is known and says "partial" with its coverage. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    branchMovement,
    branchMovementTotal,
    branchMovementTotalText,
    categoryMovement,
    movementLineText,
    signedPcs,
} from '../src/pages/stock/ledger/ledgerFlows.js';

const row = (slug, extra = {}) => ({
    main_category: slug,
    open_pcs: 10, close_pcs: 11,
    new_arrival_pcs: 3, verified_inward_pcs: 2, unverified_arrival_pcs: 1,
    transfer_in_pcs: 0, customer_return_pcs: 1,
    sale_pcs: 2, transfer_out_pcs: 0, unknown_out_pcs: 1,
    ...extra,
});

test('signed pieces keep an explicit zero and never turn unknown into 0', () => {
    assert.equal(signedPcs(3), '+3');
    assert.equal(signedPcs(-1234), '−1,234');
    assert.equal(signedPcs(0), '0');
    assert.equal(signedPcs(null), 'No data');
    assert.equal(signedPcs(''), 'No data');
    assert.equal(signedPcs(undefined), 'No data');
});

test('a category lists its in and out flows, verified or not, with the unexplained out flagged', () => {
    const cell = categoryMovement(row('gold-plain'), 'gold-plain', { verificationAvailable: true });
    assert.equal(cell.label, 'Gold Plain');
    assert.equal(cell.inSum, 4, 'arrivals + transfers in + returns');
    assert.equal(cell.outSum, 3, 'sales + transfers out + unexplained out');
    assert.equal(movementLineText('In', cell.inSum, cell.inParts),
        'In +4: verified inward +2 · unverified arrivals +1 · transfers in 0 · customer returns +1');
    assert.equal(movementLineText('Out', cell.outSum, cell.outParts),
        'Out −3: sales −2 · transfers out 0 · unexplained out −1');
    assert.deepEqual(cell.outParts.filter((part) => part.risk).map((part) => part.key), ['unexp']);

    const unsplit = categoryMovement(row('pjws'), 'pjws', { verificationAvailable: false });
    assert.equal(movementLineText('In', unsplit.inSum, unsplit.inParts),
        'In +4: new arrivals +3 · transfers in 0 · customer returns +1');

    /* No unexplained out is no risk; a negative unverified count is one. */
    const clean = categoryMovement(row('others', { unknown_out_pcs: 0, unverified_arrival_pcs: -1 }), 'others', { verificationAvailable: true });
    assert.deepEqual(clean.outParts.filter((part) => part.risk), []);
    assert.deepEqual(clean.inParts.filter((part) => part.risk).map((part) => part.key), ['unv']);
});

test('an unreported flow reads No data and leaves its direction total unknown', () => {
    const cell = categoryMovement(row('diamond-jewellery', { sale_pcs: null, customer_return_pcs: undefined }), 'diamond-jewellery', { verificationAvailable: true });
    assert.equal(cell.inSum, null);
    assert.equal(cell.outSum, null);
    assert.equal(movementLineText('In', cell.inSum, cell.inParts),
        'In No data: verified inward +2 · unverified arrivals +1 · transfers in 0 · customer returns No data');
    assert.equal(movementLineText('Out', cell.outSum, cell.outParts),
        'Out No data: sales No data · transfers out 0 · unexplained out −1');
});

test('every visible category gets a cell; an absent one is missing, not zero', () => {
    const cells = branchMovement([row('gold-plain'), row('others')], ['gold-plain', 'diamond-jewellery', 'pjws', 'others']);
    assert.deepEqual(cells.map((cell) => [cell.label, cell.missing]),
        [['Gold Plain', false], ['Diamond', true], ['PJWS', true], ['Others', false]]);
    assert.equal(cells[1].inParts, undefined, 'A missing category carries no flow figures.');
});

test('the showroom total is the plain sum of what is known and says when it is partial', () => {
    const full = branchMovementTotal(branchMovement(
        ['gold-plain', 'diamond-jewellery', 'pjws', 'others'].map((slug, i) => row(slug, { open_pcs: 10 + i, close_pcs: 11 + i })),
    ));
    assert.equal(full.label, 'Total');
    assert.equal(full.partial, false);
    assert.equal(branchMovementTotalText(full), 'open 46 → close 50 pcs · +16 in · −12 out');

    /* Beta in the browser fixture: no PJWS rows. */
    const partial = branchMovementTotal(branchMovement(
        ['gold-plain', 'diamond-jewellery', 'others'].map((slug, i) => row(slug, { open_pcs: 10 + i, close_pcs: 11 + i })),
    ));
    assert.equal(partial.partial, true);
    assert.equal(branchMovementTotalText(partial), 'open 33 → close 36 pcs · +12 in · −9 out · partial: 3 of 4 categories complete');

    /* A category with an unknown sale still adds its known open / close / in. */
    const unknownSale = branchMovementTotal(branchMovement([row('gold-plain'), row('pjws', { sale_pcs: null })], ['gold-plain', 'pjws']));
    assert.equal(branchMovementTotalText(unknownSale), 'open 20 → close 22 pcs · +8 in · −3 out · partial: 1 of 2 categories complete');

    /* A category filter: one cell, labelled as the category total; zeros stay 0. */
    const one = branchMovementTotal(branchMovement([row('diamond-jewellery', { new_arrival_pcs: 0, customer_return_pcs: 0, sale_pcs: 0, unknown_out_pcs: 0 })], ['diamond-jewellery']));
    assert.equal(one.label, 'Category total');
    assert.equal(branchMovementTotalText(one), 'open 10 → close 11 pcs · 0 in · 0 out');

    /* Nothing known at all is No data, never "open 0 → close 0". */
    assert.equal(branchMovementTotalText(branchMovementTotal(branchMovement([], ['gold-plain', 'pjws']))), 'No data');
});
