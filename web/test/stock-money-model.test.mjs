/* SK-01 / SK-02 / SKC-01 / SKC-02 (restored 25-Sep-2026): the rupees and
   exact figures behind the stock percentages and compact numbers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ageMixParts,
    ageMixText,
    healthParts,
    healthText,
    measurePart,
    moneyPart,
    partialMoneySum,
    sumMoneyPart,
} from '../src/pages/stock/stockMoneyModel.js';

const BUCKETS = [
    { key: 'normal', label: 'Normal', range: '0–90 d' },
    { key: 'dead', label: 'Dead', range: '365+ d' },
];

test('a money part keeps the exact source amount for its title; unknown is No data, a real 0 stays ₹0', () => {
    assert.deepEqual(moneyPart('1234567.89'), { text: '₹12.3L', title: '₹12,34,567.89' });
    assert.deepEqual(moneyPart('9007199254740993.27'), { text: '₹900719925.5Cr', title: '₹9,00,71,99,25,47,40,993.27' });
    assert.deepEqual(moneyPart(0), { text: '₹0', title: '₹0' });
    assert.deepEqual(moneyPart(null), { text: 'No data', title: null });
    assert.deepEqual(moneyPart(''), { text: 'No data', title: null });
});

test('a measure keeps its exact digits whenever the screen rounds or compacts it', () => {
    assert.deepEqual(measurePart('12345.678901', 'g', 2), { text: '12.35K g', title: '12345.678901 g' });
    assert.deepEqual(measurePart(1500), { text: '1.5K', title: '1500' });
    /* Rounded to 2 decimals, as the pre-batch-18 cells titled them too. */
    assert.deepEqual(measurePart('2.345678', 'g', 2), { text: '2.35 g', title: '2.345678 g' });
    assert.deepEqual(measurePart('0.123456', 'ct', 2), { text: '0.12 ct', title: '0.123456 ct' });
    assert.deepEqual(measurePart('999.996', 'g', 2), { text: '1,000 g', title: '999.996 g' });
    /* Shown in full already: no title repeats it. */
    assert.deepEqual(measurePart(12), { text: '12', title: null });
    assert.deepEqual(measurePart(null, 'g'), { text: 'No data', title: null });
});

test('each age bucket says its share and its rupees', () => {
    const parts = ageMixParts({ normal: { pct: 50, value: '1234567.89' }, dead: { pct: 50, value: null } }, BUCKETS, 'weight');
    assert.equal(ageMixText(parts), 'Normal 0–90 d: 50.0% by weight · ₹12.3L · Dead 365+ d: 50.0% by weight · No data');
    assert.equal(parts[0].money.title, '₹12,34,567.89');
    assert.equal(ageMixText(ageMixParts({}, BUCKETS)), 'No data', 'No bucket reported at all is No data.');
    assert.equal(ageMixText(ageMixParts({ normal: { pct: 0, value: 0 } }, BUCKETS)),
        'Normal 0–90 d: 0% by weight · ₹0 · Dead 365+ d: No data by weight · No data');
});

test('a total over categories adds the known rupees and says what it covers', () => {
    const all = partialMoneySum(['0.73', '0.73', '1', '0']);
    assert.deepEqual(all, { value: '2.46', known: 4, count: 4 });
    const some = partialMoneySum(['0.73', null, '1', undefined]);
    assert.deepEqual(some, { value: '1.73', known: 2, count: 4 });
    assert.deepEqual(partialMoneySum([null, null]), { value: null, known: 0, count: 2 });
    /* The overview's dead-stock total reads the same way as its Dead bucket. */
    assert.deepEqual(sumMoneyPart(partialMoneySum(['0.73', null, '0.73', '0.73'])), { text: '₹2.19', title: '₹2.19', suffix: ' (3 of 4 categories)' });
    assert.deepEqual(sumMoneyPart(all), { text: '₹2.46', title: '₹2.46', suffix: '' });
    assert.deepEqual(sumMoneyPart(partialMoneySum([null, null])), { text: 'No data', title: null, suffix: '' });
    const parts = ageMixParts({ normal: { pct: null, sum: some }, dead: { pct: 25, sum: all } }, BUCKETS, 'stock value');
    assert.equal(ageMixText(parts),
        'Normal 0–90 d: No data by stock value · ₹1.73 (2 of 4 categories) · Dead 365+ d: 25.0% by stock value · ₹2.46');
    assert.equal(ageMixText(ageMixParts({ normal: { pct: null, sum: partialMoneySum([null]) } }, BUCKETS, 'stock value')),
        'Normal 0–90 d: No data by stock value · No data · Dead 365+ d: No data by stock value · No data');
});

test('health parts carry Fresh / Aging / Dead rupees; unknown amounts are No data', () => {
    const row = { freshPct: 0, agingPct: 50, deadPct: 50, freshValue: 0, agingValue: '0.73', deadValue: null };
    const parts = healthParts(row);
    assert.equal(healthText(parts), 'Fresh 0% (₹0) · Aging 50.0% (₹0.73) · Dead 50.0% (No data)');
    assert.equal(parts[1].money.title, '₹0.73');
    assert.equal(healthText(healthParts({ deadValue: '1234567.89' })), 'Fresh No data · Aging No data · Dead No data (₹12.3L)',
        'A known amount is shown even when its share is not.');
    /* An unknown part stays listed as No data, so a missing Fresh never reads as 0. */
    const unknownFresh = healthParts({ freshPct: null, agingPct: 50, deadPct: 50, freshValue: null, agingValue: '1', deadValue: '2' });
    assert.equal(healthText(unknownFresh), 'Fresh No data · Aging 50.0% (₹1) · Dead 50.0% (₹2)');
    assert.equal(unknownFresh[0].money, null);
    assert.equal(healthText(healthParts({})), 'No data');
});
