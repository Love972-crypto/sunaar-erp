/* OB-23 (owner decision 20-Sep-2026, OWNER_DECISIONS batch 12): one rule for
 * "is this mobile reachable?", everywhere.
 *
 * web/src/utils/mobileIdentity.js is a MIRROR of
 * backend/src/services/mobileIdentity.service.js, and exists only because the
 * browser bundle cannot import from backend/ (web/ is its own Vite root).
 * This test is what keeps the mirror from becoming a second rule: it imports
 * BOTH and EXECUTES them against
 *   - every junk literal the backend module generates from its patterns, so a
 *     pattern added there and not here fails here;
 *   - every owner-named junk form, by literal;
 *   - a wide sweep of ordinary 10-digit numbers, so a mirror that refused MORE
 *     than the rule (and so blocked a real customer in the form) fails too.
 *
 * Not the Data Fill Rate rule: crm.valid_mobile() additionally rejects any
 * digit repeated six or more times (owner 2026-06-13). Asserted below to stay
 * out of the reachability answer.
 *
 *   node --test web/test/mobile-identity-parity.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as backend from '../../backend/src/services/mobileIdentity.service.js';
import * as web from '../src/utils/mobileIdentity.js';

/* Every junk form the owner listed, by literal. */
const OWNER_JUNK = [
    '9999999999', '0000000000', '1111111111', '8888888888',
    '1234567890', '0123456789', '9876543210', '6789012345', '7654321098',
    '', '   ', '98123', '981234567', 'abcdefghij',
    '+91 99999 99999', '+91-12345-67890',
];
const REACHABLE = [
    ['9812345678', '9812345678'],
    ['+919812345678', '9812345678'],
    ['+91 98123 45678', '9812345678'],
    ['98-123-456-78', '9812345678'],
    ['09812345678', '9812345678'],
    ['00919812345678', '9812345678'],
    /* The Data Fill Rate rule refuses these two; reachability must not. */
    ['9922000000', '9922000000'],
    ['9182888888', '9182888888'],
];

test('the browser mirror and the backend module agree on every generated junk literal', () => {
    assert.ok(backend.MOBILE_JUNK_NUMBERS.length >= 30, 'the backend list is generated and populated');
    for (const value of backend.MOBILE_JUNK_NUMBERS) {
        assert.equal(backend.linkableMobile(value), null, `${value} never links (module)`);
        assert.equal(web.linkableMobile(value), null, `${value} never links (mirror)`);
        assert.equal(web.junkMobileReason(value), backend.junkMobileReason(value), `${value}: same reason`);
    }
});

test('the two agree on every owner-named junk form and on every reachable spelling', () => {
    for (const value of OWNER_JUNK) {
        assert.equal(backend.linkableMobile(value), null, `${JSON.stringify(value)} never links (module)`);
        assert.equal(web.linkableMobile(value), null, `${JSON.stringify(value)} never links (mirror)`);
        assert.equal(web.junkMobileReason(value), backend.junkMobileReason(value), `${JSON.stringify(value)}: same reason`);
    }
    for (const [value, key] of REACHABLE) {
        assert.equal(backend.linkableMobile(value), key, `${value} links (module)`);
        assert.equal(web.linkableMobile(value), key, `${value} links (mirror)`);
        assert.equal(web.junkMobileReason(value), null);
        assert.equal(backend.junkMobileReason(value), null);
    }
});

test('the two agree across a wide sweep of 10-digit numbers, in both directions', () => {
    let linked = 0;
    let refused = 0;
    for (let n = 0; n < 6000; n += 1) {
        /* A spread that walks every opener and every shape, including the
           repdigits and the runs, without enumerating ten billion numbers. */
        const value = String(1_000_000_000 + ((n * 1_111_111_111) % 9_000_000_000));
        assert.equal(web.linkableMobile(value), backend.linkableMobile(value), `mirror and module differ on ${value}`);
        assert.equal(web.isJunkMobile(value), backend.isJunkMobile(value), `junk answer differs on ${value}`);
        if (backend.linkableMobile(value)) linked += 1; else refused += 1;
    }
    assert.ok(linked > 0 && refused > 0, `the sweep exercised both answers (${linked} linked, ${refused} refused)`);
});

/* REVIEW FOLLOW-UP, 21-Sep-2026. The Data Fill Rate rule (crm.valid_mobile)
   is counted by the References form as well, and the SERVER counts it over the
   NORMALISED number: customer_reference.ingest_referral() does
   `v_mobile := right(digits, 10)` and only then `crm.valid_mobile(v_mobile)`.
   A form that counted the raw digits would disagree with it. This is that
   disagreement, in one number, so the reason the form normalises first cannot
   be lost. */
const repeatsSixTimes = (digits) => {
    const counts = {};
    for (const digit of digits) counts[digit] = (counts[digit] || 0) + 1;
    return Object.values(counts).some((n) => n >= 6);
};

test('the Data Fill Rate count is over the NORMALISED number, as the server counts it', () => {
    const raw = '+91 9999911111';
    const digits = raw.replace(/\D/g, '');
    assert.equal(digits, '919999911111');
    assert.equal(web.normaliseMobile(raw), '9999911111');
    /* The whole twelve digits carry six 9s; the ten the server judges carry
       five. Counting the wrong string refuses a number the server accepts. */
    assert.equal(repeatsSixTimes(digits), true, 'the raw digits would be refused');
    assert.equal(repeatsSixTimes(web.normaliseMobile(raw)), false, 'the normalised ten are accepted');
    /* Reachability is a separate rule and says nothing about repeats. */
    assert.equal(web.mobileReachabilityError(raw), '');
    assert.equal(backend.linkableMobile(raw), '9999911111');
    /* A number whose normalised ten really do repeat is still refused by the
       Data Fill Rate rule - the fix widened nothing. */
    assert.equal(repeatsSixTimes(web.normaliseMobile('9999990000')), true);
});

test('the mirror never folds in the Data Fill Rate rule', () => {
    /* crm.valid_mobile() rejects a digit repeated six or more times. Folding
       that into reachability would split a real person's profile and refuse a
       real customer's referral. */
    for (const value of ['9922000000', '9182888888', '9000000001']) {
        assert.equal(web.mobileLinkable(value), true, `${value} is reachable`);
        assert.equal(backend.mobileLinkable(value), true, `${value} is reachable (module)`);
        assert.equal(web.mobileReachabilityError(value), '', `${value} draws no form error`);
    }
});
