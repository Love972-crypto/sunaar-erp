/* OB-23 (owner decision 20-Sep-2026, OWNER_DECISIONS batch 12): the ONE rule
 * that decides whether a mobile number may link two showroom customer IDs into
 * one person, and whether a mobile may be treated as reachable at all.
 *
 * A wrong link merges two real people into one profile, so every junk form the
 * owner listed is asserted here by name and by literal:
 *   - every all-same-digit number, 9999999999 above all (the staff placeholder);
 *   - the straight runs 1234567890, 0123456789 and 9876543210;
 *   - blank, and anything shorter than 10 digits;
 *   - anything that does not start 6, 7, 8 or 9.
 * The SQL form of the rule is asserted to list exactly the same numbers, so the
 * database and the service can never disagree. No database is opened.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildJunkNumbers, isJunkMobile, junkMobileReason, junkNumbersSql, linkableMobile, linkableMobileSql,
    MOBILE_JUNK_EXTRA, MOBILE_JUNK_NUMBERS, MOBILE_JUNK_NUMBERS_SQL, MOBILE_JUNK_PATTERNS, MOBILE_LINK_RULE_BASIS,
    mobileLinkable, normalisedMobileSql, normaliseMobile,
} from '../src/services/mobileIdentity.service.js';

test('normalisation keeps the last 10 digits, and nothing shorter', () => {
    assert.equal(normaliseMobile('9812345678'), '9812345678');
    assert.equal(normaliseMobile('+91 98123 45678'), '9812345678', 'country code and spacing are stripped, last 10 kept');
    assert.equal(normaliseMobile('0919812345678'), '9812345678');
    assert.equal(normaliseMobile('98-123-456-78'), '9812345678');
    assert.equal(normaliseMobile('981234567'), null, 'nine digits is not a mobile');
    assert.equal(normaliseMobile(''), null);
    assert.equal(normaliseMobile(null), null);
    assert.equal(normaliseMobile(undefined), null);
    assert.equal(normaliseMobile('   '), null);
    assert.equal(normaliseMobile('not a number'), null);
});

test('every all-same-digit number is junk, 9999999999 above all', () => {
    for (let digit = 0; digit <= 9; digit += 1) {
        const value = String(digit).repeat(10);
        assert.equal(isJunkMobile(value), true, `${value} is junk`);
        assert.equal(linkableMobile(value), null, `${value} never links`);
    }
    /* Named explicitly because staff type it as a placeholder. */
    assert.equal(linkableMobile('9999999999'), null);
    assert.equal(junkMobileReason('9999999999'), 'all_same_digit');
    assert.equal(linkableMobile('0000000000'), null);
    assert.equal(junkMobileReason('8888888888'), 'all_same_digit');
    /* Even wearing a country code. */
    assert.equal(linkableMobile('+91 99999 99999'), null);
});

test('a straight run of digits, up or down, is junk', () => {
    for (const value of ['1234567890', '0123456789', '9876543210']) {
        assert.equal(isJunkMobile(value), true, `${value} is junk`);
        assert.equal(linkableMobile(value), null, `${value} never links`);
    }
    assert.equal(junkMobileReason('1234567890'), 'straight_run');
    assert.equal(junkMobileReason('9876543210'), 'straight_run');
    /* The same shape started anywhere else, including the 9->0 wrap. */
    assert.equal(linkableMobile('6789012345'), null, 'an ascending run that happens to start 6 still never links');
    assert.equal(linkableMobile('7654321098'), null, 'a descending run that happens to start 7 still never links');
});

test('blank, short and non-Indian numbers never link', () => {
    for (const value of ['', '   ', null, undefined, '98123', '981234567', 'abcdefghij']) {
        assert.equal(linkableMobile(value), null, `${JSON.stringify(value)} never links`);
        assert.equal(mobileLinkable(value), false);
    }
    assert.equal(junkMobileReason(''), 'blank');
    assert.equal(junkMobileReason('981234567'), 'shorter_than_10_digits');
    /* Not an Indian mobile: 0-5 openers are landline / invalid series. */
    for (const opener of ['0', '1', '2', '3', '4', '5']) {
        const value = `${opener}812345678`.slice(0, 10).padEnd(10, '7');
        assert.equal(linkableMobile(value), null, `${value} does not start 6-9`);
    }
    assert.equal(junkMobileReason('5812345678'), 'does_not_start_6_to_9');
});

test('a real mobile links, on its normalised form', () => {
    for (const value of ['9812345678', '6012345987', '7042318899', '8912604571']) {
        assert.equal(linkableMobile(value), value, `${value} links`);
        assert.equal(mobileLinkable(value), true);
        assert.equal(junkMobileReason(value), null);
    }
    /* Two spellings of one number normalise to the same link key. */
    assert.equal(linkableMobile('+91-98123-45678'), linkableMobile('9812345678'));
    assert.equal(linkableMobile('0919812345678'), '9812345678');
    /* A repeated digit is NOT junk for linking: crm.valid_mobile() rejects
       9922000000 for the Data Fill Rate score, but rejecting it here would
       split a real person's profile (see the module header). */
    assert.equal(linkableMobile('9922000000'), '9922000000');
    assert.equal(linkableMobile('9182888888'), '9182888888');
});

test('the junk list is one derived constant, and the SQL rule lists exactly it', () => {
    assert.ok(Object.isFrozen(MOBILE_JUNK_PATTERNS), 'the pattern list is the single place to extend');
    assert.deepEqual(MOBILE_JUNK_PATTERNS.map((pattern) => pattern.name), ['all_same_digit', 'straight_run']);
    assert.ok(Object.isFrozen(MOBILE_JUNK_NUMBERS));
    /* 10 all-same + 10 ascending + 10 descending runs, with no overlap. */
    assert.equal(MOBILE_JUNK_NUMBERS.length, 30 + MOBILE_JUNK_EXTRA.length);
    assert.equal(new Set(MOBILE_JUNK_NUMBERS).size, MOBILE_JUNK_NUMBERS.length, 'no duplicates');
    for (const value of ['9999999999', '0000000000', '1234567890', '0123456789', '9876543210']) {
        assert.ok(MOBILE_JUNK_NUMBERS.includes(value), `${value} is listed`);
    }
    /* Every listed number must actually be rejected by the running rule. */
    for (const value of MOBILE_JUNK_NUMBERS) assert.equal(linkableMobile(value), null, `${value} never links`);
    /* The SQL array is generated from the same constant, so the two cannot drift. */
    const inSql = MOBILE_JUNK_NUMBERS_SQL.match(/'(\d{10})'/g).map((value) => value.slice(1, -1));
    assert.deepEqual(inSql, [...MOBILE_JUNK_NUMBERS], 'the SQL array is exactly the junk list');
    const sql = linkableMobileSql('c.mobile');
    assert.match(sql, /\^\[6-9\]\[0-9\]\{9\}\$/, 'the SQL rule keeps the 6-9 opener');
    assert.ok(sql.includes(MOBILE_JUNK_NUMBERS_SQL), 'the SQL rule uses the generated junk array');
    assert.ok(normalisedMobileSql('c.mobile').includes("right(regexp_replace(COALESCE(c.mobile, ''), '\\D', '', 'g'), 10)"),
        'the SQL normalisation is the last 10 digits');
});

test('the rule has one published basis string', () => {
    assert.equal(MOBILE_LINK_RULE_BASIS, 'normalised_last_10_digits_indian_mobile_not_junk');
});

/* The extension point the module header promises: "add a named pattern here and
   both the JavaScript and the SQL rule pick it up". This asserts that promise
   rather than the current two patterns, because the failure it guards against
   is silent — a pattern enforced in JavaScript and ignored in SQL would let the
   database link two people the service would refuse to link. */
test('a third junk pattern reaches the SQL rule too, or the build refuses it', () => {
    /* Every shipped pattern carries its own enumerator, and every number it
       enumerates is one its own test() rejects. */
    for (const pattern of MOBILE_JUNK_PATTERNS) {
        assert.equal(typeof pattern.enumerate, 'function', `${pattern.name} enumerates its members for the SQL rule`);
        const members = pattern.enumerate();
        assert.ok(members.length > 0, `${pattern.name} enumerates at least one number`);
        for (const value of members) {
            assert.match(value, /^\d{10}$/, `${pattern.name} enumerates 10-digit literals: ${value}`);
            assert.equal(pattern.test(value), true, `${pattern.name}.test() matches what it enumerates: ${value}`);
            assert.ok(MOBILE_JUNK_NUMBERS.includes(value), `${value} reached the derived junk list`);
        }
    }

    /* A throwaway third pattern: the derived list AND the SQL array grow with
       it, without touching either generator. */
    const throwaway = Object.freeze({
        name: 'throwaway_test_pattern',
        label: 'A test-only shape',
        test: (digits) => digits === '7000000007',
        enumerate: () => ['7000000007'],
    });
    const widened = buildJunkNumbers([...MOBILE_JUNK_PATTERNS, throwaway], MOBILE_JUNK_EXTRA);
    assert.equal(widened.length, MOBILE_JUNK_NUMBERS.length + 1, 'the derived list grew by exactly the new member');
    assert.ok(widened.includes('7000000007'));
    const widenedSql = junkNumbersSql(widened);
    assert.ok(widenedSql.includes("'7000000007'"), 'the SQL array grew with the pattern, so JS and SQL cannot drift');
    assert.ok(!MOBILE_JUNK_NUMBERS_SQL.includes("'7000000007'"), 'the shipped rule is unchanged by the throwaway');

    /* And the build refuses a pattern that would drift: no enumerator at all,
       an enumerated value that is not a 10-digit number, or one its own test()
       does not match. */
    assert.throws(() => buildJunkNumbers([{ name: 'no_enumerator', test: () => true }], []), /no enumerate/i);
    assert.throws(() => buildJunkNumbers([{ name: 'short', test: () => true, enumerate: () => ['12345'] }], []), /not 10 digits/i);
    assert.throws(
        () => buildJunkNumbers([{ name: 'disagrees', test: (digits) => digits === '9999999999', enumerate: () => ['7000000007'] }], []),
        /does not match/i,
    );
    /* An extra literal that is not a 10-digit number is refused the same way. */
    assert.throws(() => buildJunkNumbers(MOBILE_JUNK_PATTERNS, ['123']), /not 10 digits/i);
});
