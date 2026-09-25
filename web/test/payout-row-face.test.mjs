/* PAY-01 (owner decision 25-Sep-2026): when the scorecard cannot be read, a
 * payout row's face shows "—" - never the pre-scoring ₹ - with a note that the
 * scorecard could not be read and the payout is on hold. The Cursor redesign
 * printed base_incentive (₹5,000) under "Actual" on the collapsed row.
 *   node --test web/test/payout-row-face.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { payoutRowFace, payoutRs, PAYOUT_ON_HOLD_NOTE, scorecardUnreadable } from '../src/pages/targets/payoutRowFace.js';

test('an unreadable scorecard: every amount column is "—", never the pre-scoring ₹, and the row says the payout is on hold', () => {
    /* The engine's shape (targets.service.js): total null, base_incentive kept under its own name. */
    const row = { total: null, base_incentive: 5000, scoring_unavailable: true, scoring: { unavailable: true } };
    const face = payoutRowFace(row);
    assert.deepEqual(face, { actual: '—', final: '—', incentive: '—', note: 'Scorecard could not be read · payout on hold' });
    assert.equal(Object.values(face).some((text) => /₹|5,000|5000/.test(String(text))), false, 'no rupee figure anywhere on the face');
    assert.equal(PAYOUT_ON_HOLD_NOTE, face.note);
    /* Either flag alone is enough: the row flag or the scoring block. */
    assert.equal(payoutRowFace({ total: null, base_incentive: 1200, scoring: { unavailable: true } }).actual, '—');
    assert.equal(payoutRowFace({ total: null, base_incentive: 1200, scoring_unavailable: true }).note, PAYOUT_ON_HOLD_NOTE);
    assert.equal(scorecardUnreadable({ scoring: { unavailable: true } }), true);
});

test('a scored row keeps its columns: Actual is the pre-scoring ₹, Final and Incentive the scored payable', () => {
    assert.deepEqual(payoutRowFace({ total: 4500, base_incentive: 5000, payout_pct: 90, scoring: { payout_pct: 90, params: [] } }),
        { actual: '₹5,000', final: '₹4,500', incentive: '₹4,500', note: null });
    /* A real zero payout is ₹0, not missing. */
    assert.deepEqual(payoutRowFace({ total: 0, base_incentive: 0, scoring: { payout_pct: 0, params: [] } }),
        { actual: '₹0', final: '₹0', incentive: '₹0', note: null });
});

test('scoring switched off for the showroom, or a figure the engine did not send, is named - never ₹0', () => {
    assert.deepEqual(payoutRowFace({ total: 1200, base_incentive: 1200, scoring: { skipped: true } }),
        { actual: '₹1,200', final: '₹1,200', incentive: '₹1,200', note: null });
    assert.deepEqual(payoutRowFace({ total: null, base_incentive: null, scoring: { skipped: true } }),
        { actual: 'No data', final: 'Not scored', incentive: '—', note: null });
    assert.deepEqual(payoutRowFace({}), { actual: 'No data', final: 'No data', incentive: '—', note: null });
    assert.equal(payoutRs(''), '—');
    assert.equal(payoutRs(1234.56), '₹1,235');
});
