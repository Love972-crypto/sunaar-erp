/* OB-23 (owner decision 20-Sep-2026, OWNER_DECISIONS batch 12), the clause
 * "the same check is reused wherever a mobile is treated as reachable".
 *
 * The gap hunt found THREE divergent copies of "a valid mobile" in this
 * repository. This suite proves each one is gone and that its caller now asks
 * the one module that owns the rule:
 *
 *   1. backend/src/services/crmDataFill.service.js  the all-same-digit
 *      "dummy" filter, hand-written as !~ '^(\d)\1{9}$'. It is pinned by
 *      owner decision 2026-06-13 to that ONE named pattern, so it asks for
 *      that pattern by name (junkPatternSql) instead of the whole junk rule:
 *      widening it would change every showroom's Data Fill Rate.
 *   2. backend/db/customer-reference-schema.sql  '^[6-9][0-9]{9}$' plus a
 *      repeated-digit loop inside customer_reference.ingest_referral(). A
 *      referral is a lead somebody will CALL, so it now asks
 *      crm.linkable_mobile() (the SQL side of the module) and, separately,
 *      crm.valid_mobile() for the Data Fill Rate rule.
 *   3. web/src/pages/crm/CustomerReferences.jsx  the same regex in
 *      JavaScript. It now asks web/src/utils/mobileIdentity.js, the browser
 *      mirror, which web/test/mobile-identity-parity.test.mjs executes
 *      against the backend module.
 *
 * crm.valid_mobile() is KEPT SEPARATE on purpose and asserted to be: it also
 * rejects any digit repeated six or more times, which is the Data Fill Rate
 * SCORING rule and would split a real person's profile if used for linking.
 *
 * Every junk form the owner named is asserted here by literal, against the
 * backend module and against the browser mirror at the same time, so the two
 * cannot answer the same number differently. No database is opened.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    junkMobilePattern, junkMobileReason, junkPatternNumbers, junkPatternNumbersSql, junkPatternSql,
    linkableMobile, mobileDigitsSql, MOBILE_JUNK_NUMBERS,
} from '../src/services/mobileIdentity.service.js';
import * as web from '../../web/src/utils/mobileIdentity.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

/* ─── Every junk form the owner listed, by literal ─────────────────────
   Each row is [value, the reason the rule must give, what it must normalise
   to when it IS reachable]. Asserted against the backend module and the
   browser mirror together. */
const CASES = [
    /* all-same-digit */
    ['9999999999', 'all_same_digit', null],
    ['0000000000', 'all_same_digit', null],
    ['1111111111', 'all_same_digit', null],
    /* ascending and descending runs, including the wrap */
    ['1234567890', 'straight_run', null],
    ['0123456789', 'straight_run', null],
    ['9876543210', 'straight_run', null],
    ['6789012345', 'straight_run', null],
    ['7654321098', 'straight_run', null],
    /* 11+ digits: the LAST ten decide */
    ['919876543210', 'straight_run', null],
    /* 11 digits whose LAST ten are a straight run: the run is the reason, not
       the leading zero - the rule normalises before it judges. */
    ['09876543210', 'straight_run', null],
    ['05432109876', 'straight_run', null],
    ['919812345678', null, '9812345678'],
    ['00919812345678', null, '9812345678'],
    /* +91 prefixes, spaces and dashes */
    ['+919812345678', null, '9812345678'],
    ['+91 98123 45678', null, '9812345678'],
    ['98-123-456-78', null, '9812345678'],
    ['+91-99999-99999', 'all_same_digit', null],
    /* leading zeros */
    ['09812345678', null, '9812345678'],
    ['0000009812', 'does_not_start_6_to_9', null],
    /* blank and shorter than 10 */
    ['', 'blank', null],
    ['   ', 'blank', null],
    ['98123', 'shorter_than_10_digits', null],
    ['981234567', 'shorter_than_10_digits', null],
    ['abcdefghij', 'blank', null],
    /* real numbers, including ones the Data Fill Rate rule refuses */
    ['9812345678', null, '9812345678'],
    ['9922000000', null, '9922000000'],
    ['9182888888', null, '9182888888'],
];

test('every junk form the owner named is refused, and by the same reason, on both sides', () => {
    for (const [value, reason, linked] of CASES) {
        assert.equal(junkMobileReason(value), reason, `backend reason for ${JSON.stringify(value)}`);
        assert.equal(linkableMobile(value), linked, `backend link key for ${JSON.stringify(value)}`);
        assert.equal(web.junkMobileReason(value), reason, `browser reason for ${JSON.stringify(value)}`);
        assert.equal(web.linkableMobile(value), linked, `browser link key for ${JSON.stringify(value)}`);
    }
});

test('the browser mirror agrees with the module on every generated junk literal', () => {
    assert.ok(MOBILE_JUNK_NUMBERS.length >= 30, 'the generated list is populated');
    for (const value of MOBILE_JUNK_NUMBERS) {
        assert.equal(linkableMobile(value), null, `${value} never links (module)`);
        assert.equal(web.linkableMobile(value), null, `${value} never links (browser mirror)`);
        assert.equal(web.isJunkMobile(value), true, `${value} is junk in the mirror`);
    }
    /* And every 10-digit number the mirror calls junk is junk in the module:
       a mirror that refused MORE would reject real customers in the form. */
    for (let n = 0; n < 2000; n += 1) {
        const value = String(6_000_000_000 + n * 1_999_991);
        if (value.length !== 10) continue;
        assert.equal(web.linkableMobile(value) === null, linkableMobile(value) === null,
            `the mirror and the module agree on ${value}`);
    }
});

/* ─── 1. the Data Fill Rate population ─────────────────────────────────── */

test('crmDataFill asks the module for the one named pattern, and writes no regex of its own', () => {
    const source = read('backend/src/services/crmDataFill.service.js');
    assert.match(source, /import \{ junkPatternSql \} from '\.\/mobileIdentity\.service\.js';/,
        'it imports the rule instead of restating it');
    assert.doesNotMatch(source, /\^\(\\\\d\)\\\\1\{9\}\$/, 'the hand-written all-same-digit regex is gone');
    assert.match(source, /const NOT_DUMMY = `NOT \$\{junkPatternSql\('all_same_digit', "c\.mobile"\)\}`/,
        'the population filter is built from the named pattern');
    /* Pinned to ONE pattern on purpose: the owner's 2026-06-13 rule names
       all-same-digit and nothing else, and this is a scored figure. */
    assert.doesNotMatch(source, /linkableMobileSql|MOBILE_JUNK_NUMBERS_SQL/,
        'it is NOT widened to the whole junk rule without an owner decision');
});

test('the named pattern is exactly the ten repdigits, and its SQL is the whole digit string', () => {
    assert.deepEqual(junkPatternNumbers('all_same_digit'),
        Array.from({ length: 10 }, (unused, digit) => String(digit).repeat(10)).sort());
    assert.equal(junkMobilePattern('all_same_digit').name, 'all_same_digit');
    assert.throws(() => junkMobilePattern('no_such_pattern'), /Unknown junk mobile pattern/);
    /* The owner's rule is "all 10 digits the same", over the WHOLE number:
       an 11-digit string was not a dummy before and must not become one. */
    const sql = junkPatternSql('all_same_digit', 'c.mobile');
    assert.ok(sql.includes(mobileDigitsSql('c.mobile')), 'it compares the whole digit string, not the last 10');
    assert.ok(!sql.includes('right('), 'no last-10 normalisation, so the scored population is unchanged');
    assert.ok(sql.includes(junkPatternNumbersSql('all_same_digit')));
    for (let digit = 0; digit <= 9; digit += 1) {
        assert.ok(sql.includes(`'${String(digit).repeat(10)}'`), `${digit} repeated is listed`);
    }
    assert.ok(!sql.includes("'1234567890'"), 'a straight run is NOT excluded from the scored population');
});

/* ─── 2. the referral register ─────────────────────────────────────────── */

test('ingest_referral asks the shared SQL rule, and no longer writes it out', () => {
    const schema = read('backend/db/customer-reference-schema.sql');
    assert.doesNotMatch(schema, /\^\[6-9\]\[0-9\]\{9\}\$/, 'the hand-written Indian-mobile regex is gone');
    assert.doesNotMatch(schema, /regexp_split_to_table\(v_mobile/, 'the hand-written repeated-digit loop is gone');
    assert.match(schema, /IF NOT crm\.linkable_mobile\(v_mobile\) THEN/, 'it asks the shared reachability rule');
    assert.match(schema, /IF NOT crm\.valid_mobile\(v_mobile\) THEN/, 'and the separate Data Fill Rate rule');
    assert.match(schema, /'placeholder_mobile'/, 'a placeholder says so instead of reading as a bad format');
    assert.match(schema, /v_mobile := right\(regexp_replace\(COALESCE\(p_mobile, ''\), '\\D', '', 'g'\), 10\);/,
        'and the number is normalised to the last 10 digits first');
});

test('the SQL rule lives in one migration, registered, and crm.valid_mobile stays separate', () => {
    const migration = read('backend/db/migrations/2026_09_26_shared_mobile_rule.sql');
    assert.match(migration, /CREATE SCHEMA IF NOT EXISTS crm;/, 'idempotent and schema-qualified');
    assert.match(migration, /CREATE OR REPLACE FUNCTION crm\.junk_mobile\(p TEXT\)/);
    assert.match(migration, /CREATE OR REPLACE FUNCTION crm\.linkable_mobile\(p TEXT\)/);
    /* The literal list is generated: it must be exactly the module's. */
    const listed = (migration.match(/'(\d{10})'/g) || []).map((value) => value.slice(1, -1)).sort();
    assert.deepEqual(listed, [...MOBILE_JUNK_NUMBERS].sort(), 'the SQL literals are exactly the generated junk list');
    assert.match(read('backend/db/migrate.js'), /'migrations\/2026_09_26_shared_mobile_rule\.sql'/, 'registered in migrate.js');
    /* crm.valid_mobile is the Data Fill Rate scoring rule and keeps its own
       body: it must NOT become an alias of the linking rule. */
    const crmSchema = read('backend/db/crm-schema.sql');
    assert.match(crmSchema, /CREATE OR REPLACE FUNCTION crm\.valid_mobile\(p TEXT\)/);
    assert.match(crmSchema, />= 6 THEN RETURN FALSE/, 'it still rejects a digit repeated six or more times');
    assert.doesNotMatch(crmSchema, /CREATE OR REPLACE FUNCTION crm\.linkable_mobile/, 'the linking rule is not duplicated here');
});

/* ─── 3. the referral form ─────────────────────────────────────────────── */

test('the References form asks the browser mirror, and writes no regex of its own', () => {
    const page = read('web/src/pages/crm/CustomerReferences.jsx');
    /* PREMISE UPDATED 21-Sep-2026 (review follow-up, same OB-23 clause): the
       page now also imports normaliseMobile, so the repeated-digit half counts
       over the digits the SERVER counts over. The import assertion is widened
       to the module, not weakened: the exact named imports are asserted below. */
    assert.match(page, /from '\.\.\/\.\.\/utils\/mobileIdentity\.js';/);
    assert.doesNotMatch(page, /\^\[6-9\]\[0-9\]\{9\}\$/, 'the hand-written Indian-mobile regex is gone');
    assert.match(page, /const reachability = mobileReachabilityError\(raw\);/);
    /* The repeated-digit rule stays, separately, because the register applies
       crm.valid_mobile too - the form must warn about the same thing. */
    assert.match(page, /Same digit can.t repeat 6 times\./);
    /* ...and it must count over the SAME digit string the server counts over.
       ingest_referral normalises first (v_mobile := right(digits, 10)) and only
       then calls crm.valid_mobile(v_mobile); a form that counted the raw digits
       refused '+91 9999911111' (six 9s in twelve digits, five in the ten the
       server judges) while the server accepted it. */
    assert.match(page, /const d = normaliseMobile\(raw\) \?\? String\(raw \|\| ''\)\.replace\(\/\\D\/g, ''\);/,
        'the form counts repeated digits over the normalised last 10, as the server does');
    assert.match(page, /import \{ mobileReachabilityError, normaliseMobile \} from '\.\.\/\.\.\/utils\/mobileIdentity\.js';/);
    const schema = read('backend/db/customer-reference-schema.sql');
    const normaliseAt = schema.indexOf('v_mobile := right(');
    assert.ok(normaliseAt >= 0 && normaliseAt < schema.indexOf('crm.valid_mobile(v_mobile)'),
        'the server normalises before it applies the Data Fill Rate rule');
});

test('the form message names a placeholder as a placeholder, never as a bad format', () => {
    assert.equal(web.mobileReachabilityError('9999999999'), 'That is a placeholder number, not a real mobile.');
    assert.equal(web.mobileReachabilityError('1234567890'), 'That is a placeholder number, not a real mobile.');
    assert.equal(web.mobileReachabilityError('98123'), '10-digit number starting 6–9.');
    assert.equal(web.mobileReachabilityError(''), 'Mobile number required.');
    assert.equal(web.mobileReachabilityError('9812345678'), '');
    /* A number the Data Fill Rate rule refuses is REACHABLE: this half must
       not refuse it, or the two rules have been folded together again. */
    assert.equal(web.mobileReachabilityError('9922000000'), '');
});
