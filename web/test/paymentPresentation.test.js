import test from 'node:test';
import assert from 'node:assert/strict';
import { paymentNumber, paymentMoney, paymentMoneyTitle, paymentDifferenceDetails, mergePaymentShowrooms, paymentShowroomStatus, paymentGepRows, paymentObservedSum,
    paymentExact, paymentExactCaption, paymentShowroomCsv } from '../src/utils/paymentPresentation.js';
import { toCsv, toReportCsv } from '../src/utils/csv.js';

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
    /* Paise always take two places once there are any; a whole amount stays whole. */
    assert.equal(paymentMoneyTitle(100000.5), '₹1,00,000.50', 'never ₹1,00,000.5');
    assert.equal(paymentMoneyTitle('-12.3'), '-₹12.30');
    assert.equal(paymentMoneyTitle(500), '₹500');
    /* A subtotal of paise amounts carries no binary noise. */
    assert.equal(paymentMoneyTitle(0.1 + 0.2), '₹0.30');
    assert.equal(paymentMoneyTitle(1234.56 + 0.01 + 0.02), '₹1,234.59');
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

/* PAYM-03 (restored 25-Sep-2026): every compact ₹ keeps its exact figure, paise
   included - on hover, and where a phone cannot hover (a tile caption, the
   opened card) on screen. */
test('the exact ₹ behind a compact figure keeps paise and never invents one for a missing amount', () => {
    assert.equal(paymentExact(1234.56), '₹1,234.56');
    assert.equal(paymentExact('-1234.56'), '-₹1,234.56');
    assert.equal(paymentExact(0), '₹0', 'a real zero has an exact figure: ₹0');
    for (const missing of [null, undefined, '', 'n/a']) assert.equal(paymentExact(missing), null);
    /* A tile caption leads with the exact figure only when the compact one hides something. */
    assert.equal(paymentExactCaption(1234.56, 'Before GRN · 2 bills'), 'Exact ₹1,234.56 · Before GRN · 2 bills');
    assert.equal(paymentExactCaption(617.28, 'Net ÷ 2 bills'), 'Exact ₹617.28 · Net ÷ 2 bills');
    assert.equal(paymentExactCaption(0, 'Net ÷ 2 bills'), 'Net ÷ 2 bills', '₹0 is already exact');
    assert.equal(paymentExactCaption(500, 'Net ÷ 2 bills'), 'Net ÷ 2 bills', '₹500 is already exact');
    assert.equal(paymentExactCaption(null, 'Net ÷ 2 bills'), 'Net ÷ 2 bills', 'no exact figure for a missing amount');
    assert.equal(paymentExactCaption(1234.56), 'Exact ₹1,234.56');
    assert.equal(paymentExactCaption(null), '');
    /* Measured against what the tile itself shows (its compact ₹1.2K, ₹617.28 or −₹500). */
    assert.equal(paymentExactCaption(1234.56, 'Before GRN', '₹1.2K'), 'Exact ₹1,234.56 · Before GRN');
    assert.equal(paymentExactCaption(617.28, 'Net ÷ 2 bills', '₹617.28'), 'Net ÷ 2 bills', 'the tile already shows ₹617.28');
    assert.equal(paymentExactCaption(-500, 'Net ÷ 2 bills', '−₹500'), 'Net ÷ 2 bills', 'a typographic minus is the same figure');
    assert.equal(paymentExactCaption(null, 'Net ÷ 2 bills', undefined), 'Net ÷ 2 bills');
    /* Spelt differently, still the same figure: a tile's ₹617.5 is the exact ₹617.50, and ₹-500 is −₹500. */
    assert.equal(paymentExactCaption(617.5, 'Net ÷ 2 bills', '₹617.5'), 'Net ÷ 2 bills', 'the tile already shows ₹617.5');
    assert.equal(paymentExactCaption(-500, 'Net ÷ 2 bills'), 'Net ÷ 2 bills', "compactRs's ₹-500 is exact");
    assert.equal(paymentExactCaption(100000.5, 'Before GRN', '₹1L'), 'Exact ₹1,00,000.50 · Before GRN');
    /* The opened bill states the difference exactly, beside the exact amounts it compares. */
    assert.match(paymentDifferenceDetails(-1234.56).body, /payment vouchers are ₹1,234\.56 higher than recorded sales net/);
    assert.match(paymentDifferenceDetails(10.5).body, /sales net is ₹10\.50 higher/);
});

/* PAYM-01 (restored 25-Sep-2026): the showroom CSV carries the reconciliation
   half (Sales Net, Payments Net, Diff and the bill counts per comparison group)
   and the reason a showroom is blank, as the pre-Cursor page did. */
test('the showroom CSV restores coverage, reconciliation and bill-group columns; unknown stays blank, 0 stays 0', () => {
    const { rows, cols, coverage } = paymentShowroomCsv([
        { code: 'QA1', name: 'One', coverage: true, coverageState: 'data_present', value: 1234.56, bills: 2, customers: 1,
            method_mix: [{ mode: 'cash', value: 1234.56 }, { mode: 'upi', value: 0 }] },
        { code: 'QA2', name: 'Two', coverage: false, coverageState: 'registered', value: null, bills: null, customers: null, method_mix: [] },
    ], [
        { code: 'QA1', bills_total: 2, bills_match: 1, bills_diff_other: 1, bills_diff_grn: 0, bills_return_differences: 0, bills_missing: 0,
            bills_only_pay: 0, bills_only_sales: 0, sale_net_value: 0, pay_net_value: 1234.56, value_diff: -1234.56 },
        { code: 'QA2', coverage: false, coverageState: 'registered', bills_total: null, bills_match: null },
        { code: 'QA3', name: 'Three', coverage: false, coverageState: 'source_error', bills_total: null },
    ], ['cash', 'card']);
    assert.deepEqual(cols.map((col) => col.label), ['Rank', 'Code', 'Showroom', 'Collection coverage', 'Comparison status', 'Collection (₹)',
        'Bills', 'Customers', 'Sales Net (₹)', 'Payments Net (₹)', 'Diff (₹)', 'Bills Match', 'Bills with returns', 'Return differences',
        'Bills Other Diff', 'Bills Missing', 'Voucher-only bills', 'Sales-only bills', 'CASH (₹)', 'CARD (₹)', 'UPI (₹)']);
    assert.equal(cols.find((col) => col.key === 'code').text, true, 'a showroom code stays text');
    assert.deepEqual(rows.map((row) => [row.code, row.coverage, row.comparison]), [
        ['QA1', 'Observed records · completeness unverified', 'DIFFERENCE'],
        ['QA2', 'Trading date not set', 'NOT TRADING'],
        ['QA3', 'Source unavailable', 'NO COMPARISON'],
    ]);
    assert.deepEqual([rows[0].sale_net, rows[0].pay_net, rows[0].value_diff, rows[0].bills_match, rows[0].bills_diff_oth, rows[0].bills_missing],
        [0, 1234.56, -1234.56, 1, 1, 0], 'reported figures, a real 0 kept');
    assert.deepEqual([rows[0].mode_CASH, rows[0].mode_UPI, rows[0].mode_CARD], [1234.56, 0, undefined], 'a method the showroom never recorded is blank');
    for (const key of ['collection', 'bills', 'customers', 'sale_net', 'pay_net', 'value_diff', 'bills_match']) {
        assert.equal(rows[1][key], null, `QA2 ${key} is unknown, never 0`);
        assert.equal(rows[2][key], null, `QA3 ${key} is unknown, never 0`);
    }
    assert.equal(coverage, '1 of 3 selected showrooms have observed collection records · source completeness unverified');
    const csv = toReportCsv({ report: 'Payments — showroom collection and reconciliation', coverage }, rows, cols);
    const lines = csv.split('\n');
    assert.ok(lines.includes(`2,QA2,Two,Trading date not set,NOT TRADING${','.repeat(16)}`), 'QA2 exports its reason and 16 blank figures');
    assert.ok(lines.includes('1,QA1,One,Observed records · completeness unverified,DIFFERENCE,1234.56,2,1,0,1234.56,-1234.56,1,0,0,1,0,0,0,1234.56,,0'),
        `QA1 exports its reconciliation: ${lines.find((line) => line.startsWith('1,QA1'))}`);
    assert.match(csv, /# Coverage,1 of 3 selected showrooms have observed collection records · source completeness unverified/);
});
