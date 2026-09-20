import test from 'node:test';
import assert from 'node:assert/strict';
import { paymentNumber, paymentMoney, paymentMoneyTitle, paymentDifferenceDetails, mergePaymentShowrooms, paymentShowroomStatus, paymentGepRows, paymentObservedSum } from '../src/utils/paymentPresentation.js';
import { toCsv } from '../src/utils/csv.js';

test('payment presentation keeps absence, observed zero and signed amounts distinct', () => {
    for (const missing of [null, undefined, '', true, false, 'not a number']) assert.equal(paymentNumber(missing), null);
    assert.equal(paymentNumber('0.00'), 0);
    assert.equal(paymentNumber('-127.53'), -127.53);
    assert.equal(paymentMoney(null), 'No data');
    assert.equal(paymentMoney(0), '₹0');
});

test('payment difference describes the service sign without inventing a cause', () => {
    assert.match(paymentDifferenceDetails(10).body, /sales net is.*higher than.*payment vouchers/);
    assert.match(paymentDifferenceDetails(-10).body, /payment vouchers are.*higher than.*sales net/);
    assert.match(paymentDifferenceDetails(0).headline, /match/);
    assert.match(paymentDifferenceDetails(null).headline, /unavailable/);
    for (const value of [0.25, 25, 250, 2500]) {
        const copy = Object.values(paymentDifferenceDetails(value)).join(' ');
        assert.doesNotMatch(copy, /safe to ignore|No action needed|Customer paid|refund the extra/i);
    }
});

test('export retains source decimal amounts and blank unknown values', () => {
    assert.equal(toCsv([{ value: paymentNumber('1234.56') }, { value: paymentNumber(null) }, { value: paymentNumber('-0.75') }],
        [{ key: 'value', label: 'Amount (INR)' }]), 'Amount (INR)\n1234.56\n\n-0.75');
});

test('full amount tooltip preserves paise rather than rounding to whole rupees', () => {
    assert.equal(paymentMoneyTitle('1234.56'), '₹1,234.56');
    assert.equal(paymentMoneyTitle('-0.75'), '-₹0.75');
});

test('roster merge preserves missing and registered rows without fake collection or clean status', () => {
    const rows = mergePaymentShowrooms([
        { code: 'A', coverage: true, coverageState: 'data_present', value: 0 },
        { code: 'B', coverage: false, coverageState: 'registered', value: null },
    ], [
        { code: 'A', coverage: true, bills_total: 1, bills_match: 1, bills_diff_grn: 1, bills_return_differences: 0 },
        { code: 'C', coverage: true, coverageState: 'data_present', bills_total: 1, bills_only_sales: 1 },
    ]);
    assert.deepEqual(rows.map(row => row.code), ['A', 'B', 'C']);
    assert.equal(rows[2].value, null);
    assert.equal(paymentObservedSum(rows, 'value'), 0);
    assert.equal(paymentObservedSum([], 'value'), null);
    assert.equal(paymentShowroomStatus(rows[0]).key, 'matched', 'Matched cancellation is not a return mismatch');
    assert.equal(paymentShowroomStatus(rows[1]).key, 'unavailable');
    assert.equal(paymentShowroomStatus(rows[2]).key, 'unpaired');
    assert.equal(paymentShowroomStatus({}).key, 'unavailable');
});

test('GEP movement requires both source amounts and preserves negative values', () => {
    const rows = paymentGepRows([
        { branch_code: 'A', coverage: true, total_value: 10.25 },
        { branch_code: 'B', coverage: false, total_value: 123, status: 'partial' },
        { branch_code: 'C', coverage: true, total_value: 0 },
    ], [
        { code: 'A', coverage: true, method_mix: [{ mode: 'gep', value: -5.25 }] },
        { code: 'B', coverage: true, method_mix: [{ mode: 'gep', value: 20 }] },
    ]);
    assert.equal(rows[0].delta, 15.5);
    assert.equal(rows[1].total_value, null);
    assert.equal(rows[1].delta, null);
    assert.equal(rows[2].applied, null);
    assert.equal(rows[2].delta, null);
});
