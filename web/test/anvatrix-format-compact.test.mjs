/* formatMoney({ compact: true }) must never shrink an amount: the thousands
   band printed ₹10,000 as "₹1K" because the zero-trim ran on whole numbers
   (found by sales fixtures, 24-Sep-2026). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMoney } from '../src/anvatrix/format.js';

test('compact money keeps the whole-number zeros of the thousands band', () => {
    assert.equal(formatMoney(10000, { compact: true }), '₹10K');
    assert.equal(formatMoney(20000, { compact: true }), '₹20K');
    assert.equal(formatMoney(50000, { compact: true }), '₹50K');
    assert.equal(formatMoney(-20000, { compact: true }), '−₹20K');
});

test('compact money still trims a decimal part', () => {
    assert.equal(formatMoney(1000, { compact: true }), '₹1K');
    assert.equal(formatMoney(1500, { compact: true }), '₹1.5K');
    assert.equal(formatMoney(100000, { compact: true }), '₹1L');
    assert.equal(formatMoney(1000000, { compact: true }), '₹10L');
    assert.equal(formatMoney(10000000, { compact: true }), '₹1Cr');
    assert.equal(formatMoney(100000000, { compact: true }), '₹10Cr');
});

test('compact money under a thousand is shown to the paisa at most', () => {
    /* An average per bill arrives unrounded from the sales API. */
    assert.equal(formatMoney(50.0833333333, { compact: true }), '₹50.08');
    assert.equal(formatMoney(12.5, { compact: true }), '₹12.5');
    assert.equal(formatMoney(400, { compact: true }), '₹400');
    assert.equal(formatMoney(0, { compact: true }), '₹0');
    assert.equal(formatMoney(-200, { compact: true }), '−₹200');
});
