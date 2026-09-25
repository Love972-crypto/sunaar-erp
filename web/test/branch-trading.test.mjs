/* BRANCH_NOT_TRADING on screen (owner report, 24-Sep-2026).
 *
 * A vendor order's Receipts section failed with "Could not load receipts —
 * This branch is registered but has not started trading." and a "Try again"
 * that can never succeed: the refusal (orderCapacity.service.js) means the
 * showroom's roster active_since is empty or still ahead — no opening date
 * and no trading record (the GZA showroom). Staff must be told what it means
 * and what to do, and must not be offered a retry that cannot work.
 *
 *   node --test web/test/branch-trading.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    BRANCH_NOT_TRADING, BRANCH_NOT_TRADING_TITLE, apiErrorCode, branchNotTradingHelp, isBranchNotTrading, loadFailureNotice,
} from '../src/utils/branchTrading.js';
import { getApiErrorMessage } from '../src/utils/errorText.js';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const refusal = (code, message = 'This branch is registered but has not started trading.') => ({
    response: { status: 409, data: { message, code, details: { branch_id: 42 } } },
});

test('the refusal is recognised by the server’s code, never by axios’s own code', () => {
    assert.equal(apiErrorCode(refusal(BRANCH_NOT_TRADING)), BRANCH_NOT_TRADING);
    assert.equal(isBranchNotTrading(refusal(BRANCH_NOT_TRADING)), true);
    assert.equal(isBranchNotTrading(refusal('BRANCH_UNMAPPED')), false);
    assert.equal(isBranchNotTrading({ code: 'ERR_BAD_REQUEST', response: { status: 409, data: {} } }), false);
    assert.equal(isBranchNotTrading(new Error('offline')), false);
    assert.equal(isBranchNotTrading(null), false);
});

test('the explanation says what it means and who can fix it, and survives the error formatter', () => {
    const text = branchNotTradingHelp('Receipts for this order');
    assert.match(text, /^Receipts for this order cannot be shown until this order’s showroom starts trading\./);
    assert.match(text, /opening date is not set/);
    assert.match(text, /still ahead/, 'both causes the server refuses on are named');
    assert.match(text, /ask head office to set its opening date/);
    assert.match(text, /Trying again will not change this/);
    /* useApiQuery passes every error through getApiErrorMessage; the sentence
       must come out unchanged, because the page recognises it by equality. */
    assert.equal(getApiErrorMessage(new Error(text), 'fallback'), text);
});

test('a not-trading refusal is information with no retry; any other failure stays an error with one', () => {
    const notTrading = loadFailureNotice({ notTrading: true, message: 'x', title: 'Could not load receipts', what: 'Receipts for this order' });
    assert.equal(notTrading.tone, 'info', 'not a danger notice — nothing broke');
    assert.equal(notTrading.retry, false, 'no Try again that can never succeed');
    assert.equal(notTrading.title, BRANCH_NOT_TRADING_TITLE);
    assert.equal(notTrading.body, branchNotTradingHelp('Receipts for this order'));

    const failed = loadFailureNotice({ notTrading: false, message: 'No connection to the server.', title: 'Could not load receipts', what: 'Receipts for this order' });
    assert.deepEqual(failed, { tone: 'danger', title: 'Could not load receipts', body: 'No connection to the server.', retry: true });
});

test('the Receipts section uses it: the refusal becomes the explanation, and Try again is conditional', () => {
    const source = read('src/pages/vendors/components/VendorOrderReceipts.jsx');
    assert.match(source, /const notTradingText = branchNotTradingHelp\('Receipts for this order'\);/);
    assert.match(source, /throw new Error\(isBranchNotTrading\(error\) \? notTradingText : getApiErrorMessage\(error, 'Receipt status could not be loaded\.'\)\)/);
    assert.match(source, /loadFailureNotice\(\{ notTrading: String\(q\.error\) === notTradingText,/);
    assert.match(source, /<Banner tone=\{loadFailure\.tone\} title=\{loadFailure\.title\} body=\{loadFailure\.body\} action=\{loadFailure\.retry \? <Button label="Try again"/);
    assert.doesNotMatch(source, /<Banner tone="danger" title="Could not load receipts"/, 'no unconditional danger banner with a retry');
});

test('ordering says the same thing where a showroom has no opening date', () => {
    const readiness = read('src/components/vendor/CapacityReadinessNotice.jsx');
    assert.match(readiness, /action: opens \? 'Ordering opens on the showroom’s first trading day\.' : BRANCH_NO_OPENING_DATE_ACTION/);
    const drawer = read('src/components/stock/NormOrderDrawer.jsx');
    assert.match(drawer, /BRANCH_NOT_TRADING'\) return \{ title: 'Showroom not trading yet', action: '[^']*ask head office to set its opening date\.' \}/);
});
