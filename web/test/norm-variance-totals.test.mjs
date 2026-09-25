/* SKC-05 (restored 25-Sep-2026): the Below / Above Product Norm totals
   line — affected slabs, gap or excess pieces, exposure pieces — with its
   coverage and stock-only qualifiers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { normVarianceTotals, normVarianceTotalsText } from '../src/pages/stock/components/normVarianceTotals.js';

const BELOW = { metricKey: 'shortagePcs', metricTitle: 'PCS physical gap' };
const ABOVE = { metricKey: 'excessPcs', metricTitle: 'PCS over', exposure: true };
const complete = { eligibleShowrooms: 1, coveredShowrooms: 1, missingShowrooms: [], unknownMeasurementCells: 0, complete: true };

test('below norm: slabs and physical gap pieces, singular and plural', () => {
    assert.equal(normVarianceTotals(null, BELOW), null, 'Nothing before the report loads.');
    assert.equal(normVarianceTotalsText(normVarianceTotals({ summary: { affectedCells: 1, shortagePcs: 30 }, coverage: complete }, BELOW)),
        'Total: 1 slab · 30 PCS physical gap');
    const big = normVarianceTotals({ summary: { affectedCells: 1250, shortagePcs: 123456 }, coverage: complete }, BELOW, { searched: true });
    assert.equal(normVarianceTotalsText(big), 'Total for this search: 1.25K slabs · 1.23L PCS physical gap');
    assert.deepEqual(big.parts.map((part) => part.title), ['1,250 slabs', '1,23,456 PCS physical gap']);
    assert.equal(normVarianceTotalsText(normVarianceTotals({ summary: { affectedCells: 0, shortagePcs: 0 }, coverage: complete }, BELOW)),
        'Total: 0 slabs · 0 PCS physical gap', 'A real zero stays 0.');
});

test('a figure the server did not send reads No data, never 0', () => {
    assert.equal(normVarianceTotalsText(normVarianceTotals({ coverage: complete }, BELOW)), 'Total: slabs No data · PCS physical gap No data');
    assert.equal(normVarianceTotalsText(normVarianceTotals({ summary: { affectedCells: 1, excessPcs: 1, exposurePcs: null }, coverage: complete }, ABOVE)),
        'Total: 1 slab · 1 PCS over · PCS exposure No data');
});

test('above norm adds exposure and says how many slabs count stock only', () => {
    const summary = { affectedCells: 2, excessPcs: 2, commitmentsPcs: 30, commitmentsUnknownCells: 1, exposurePcs: 12 };
    const totals = normVarianceTotals({ summary, coverage: complete }, ABOVE);
    assert.equal(normVarianceTotalsText(totals), 'Total: 2 slabs · 2 PCS over · 12 PCS exposure (1 slab counts stock only)');
    assert.equal(totals.parts[2].title, '12 PCS exposure = stock + incoming − norm (1 slab counts stock only)');
    assert.equal(normVarianceTotalsText(normVarianceTotals({ summary: { ...summary, commitmentsUnknownCells: 0 }, coverage: complete }, ABOVE)),
        'Total: 2 slabs · 2 PCS over · 12 PCS exposure');
});

test('incomplete stock coverage labels the totals partial', () => {
    const coverage = { eligibleShowrooms: 4, coveredShowrooms: 3, missingShowrooms: [{ branchCode: 'D04' }], unknownMeasurementCells: 2, complete: false };
    assert.equal(normVarianceTotalsText(normVarianceTotals({ summary: { affectedCells: 1, shortagePcs: 30 }, coverage }, BELOW)),
        'Total: 1 slab · 30 PCS physical gap · partial: stock for 3 of 4 showrooms, 2 showroom products with an unknown weight left out');
});
