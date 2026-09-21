/* ───────────────────────────────────────────────────────────────────────
   Mobile identity: THE one rule for "is this mobile number a real, reachable
   number we may treat as the same person?" (OB-23, owner decision 20-Sep-2026,
   OWNER_DECISIONS batch 12).

   Why one rule. The gap hunt found three divergent copies of "a valid mobile"
   in this repository — crm.valid_mobile() in db/crm-schema.sql, the
   ^[6-9][0-9]{9}$ test in db/customer-reference-schema.sql and in
   web/src/pages/crm/CustomerReferences.jsx, and the all-same-digit "dummy"
   filter in crmDataFill.service.js. They disagree, and identity is the one
   place where disagreeing is dangerous: a wrong link merges two real people
   into one profile. This module is the rule; everything that links or that
   treats a mobile as reachable imports it, in JavaScript through
   `linkableMobile()` and in SQL through `linkableMobileSql()`, which are kept
   byte-for-byte equivalent by mobileIdentity.test.js.

   The rule, owner-confirmed 20-Sep-2026. A number links only when it is
     1. normalised to its LAST 10 digits, and
     2. exactly 10 digits after that (blank or shorter never links), and
     3. starting 6, 7, 8 or 9 (a real Indian mobile), and
     4. not one of the junk patterns below.

   Junk, owner-confirmed:
     - any all-same-digit number (0000000000 … 9999999999). 9999999999
       especially: showroom staff type it as a placeholder, so linking on it
       would merge thousands of unrelated customers.
     - a straight run of digits up or down (1234567890, 0123456789,
       9876543210), including the 9→0 / 0→9 wrap those three use.
     - anything blank or shorter than 10 digits.
   Such a customer simply never auto-links: the profile stays its own. It is
   never an error and never a data-quality flag here.

   NOTE what this rule is NOT. crm.valid_mobile() additionally rejects any
   number that repeats one digit six or more times (9922000000, 9182888888).
   That is the Data Fill Rate scoring rule, set by a different owner decision
   (2026-06-13), and it is deliberately NOT used for linking: rejecting a real
   customer's number there only costs a fill-rate point, while rejecting one
   here would split a real person's profile. Linking uses exactly the four
   steps above.
   ─────────────────────────────────────────────────────────────────────── */

/** Digits only, in order. */
const digitsOf = (value) => String(value ?? '').replace(/\D/g, '');

/**
 * Every adjacent digit rises by one (with the 9→0 wrap) or falls by one (with
 * the 0→9 wrap). Catches 1234567890, 0123456789 and 9876543210, and the same
 * shape started anywhere else.
 */
const isStraightRun = (digits) => {
    if (digits.length < 2) return false;
    const step = (from, to) => (Number(to) - Number(from) + 10) % 10;
    const first = step(digits[0], digits[1]);
    if (first !== 1 && first !== 9) return false;
    for (let i = 1; i < digits.length - 1; i += 1) {
        if (step(digits[i], digits[i + 1]) !== first) return false;
    }
    return true;
};

/* THE junk list, as one exported constant so it can be extended later: add a
   named pattern here (or a literal to `extra`) and BOTH the JavaScript and the
   SQL rule pick it up, because MOBILE_JUNK_NUMBERS is built FROM the patterns.

   Each pattern carries two halves that must agree: `test(digits)`, which is the
   JavaScript rule, and `enumerate()`, every 10-digit number it matches, which
   is what the SQL rule becomes. Both are REQUIRED — buildJunkNumbers() throws
   when a pattern has no enumerate(), when it enumerates something that is not
   10 digits, or when it enumerates a number its own test() rejects. Without
   that, a third pattern added here would be enforced in JavaScript and silently
   ignored in SQL, which is exactly the drift this module exists to prevent. */
export const MOBILE_JUNK_PATTERNS = Object.freeze([
    Object.freeze({
        name: 'all_same_digit',
        label: 'Every digit the same',
        note: 'Staff placeholders. 9999999999 above all; 0000000000 and the rest behave the same way.',
        example: '9999999999',
        test: (digits) => /^(\d)\1{9}$/.test(digits),
        enumerate: () => Array.from({ length: 10 }, (unused, digit) => String(digit).repeat(10)),
    }),
    Object.freeze({
        name: 'straight_run',
        label: 'A straight run of digits, up or down',
        note: 'Keyboard fillers: 1234567890, 0123456789, 9876543210 and the same shape from any start.',
        example: '1234567890',
        test: (digits) => isStraightRun(digits),
        enumerate: () => {
            const runs = [];
            for (let start = 0; start <= 9; start += 1) {
                let up = '';
                let down = '';
                for (let i = 0; i < 10; i += 1) {
                    up += String((start + i) % 10);
                    down += String((start - i + 100) % 10);
                }
                runs.push(up, down);
            }
            return runs;
        },
    }),
]);

/* Room for one-off numbers the owner may add later that are not a pattern.
   Kept beside the patterns so there is still exactly one place to extend. */
export const MOBILE_JUNK_EXTRA = Object.freeze([]);

/* Every 10-digit junk number, as literals, built from the patterns above plus
   the one-off extras. Deriving them lets the SQL rule be an exact list
   membership test instead of a second, hand-written regular expression that
   could drift from the JavaScript one. Exported so a test can feed it a
   throwaway pattern and prove the SQL array really does grow with it. */
export const buildJunkNumbers = (patterns = MOBILE_JUNK_PATTERNS, extra = MOBILE_JUNK_EXTRA) => {
    const found = new Set();
    const add = (source, value) => {
        const digits = digitsOf(value);
        if (digits.length !== 10) {
            throw new Error(`Junk mobile ${source} produced "${value}", which is not 10 digits; the SQL rule can only list 10-digit literals.`);
        }
        found.add(digits);
        return digits;
    };
    for (const pattern of patterns) {
        if (typeof pattern.enumerate !== 'function') {
            throw new Error(`Junk mobile pattern "${pattern.name}" has no enumerate(); the SQL rule would silently ignore it.`);
        }
        for (const value of pattern.enumerate()) {
            const digits = add(`pattern "${pattern.name}"`, value);
            if (!pattern.test(digits)) {
                throw new Error(`Junk mobile pattern "${pattern.name}" enumerated "${digits}", which its own test() does not match.`);
            }
        }
    }
    for (const value of extra) add('extra literal', value);
    return Object.freeze([...found].sort());
};
export const MOBILE_JUNK_NUMBERS = buildJunkNumbers();

/** The last 10 digits of a mobile, or null when it carries fewer than 10. */
export const normaliseMobile = (value) => {
    const digits = digitsOf(value);
    return digits.length >= 10 ? digits.slice(-10) : null;
};

/**
 * True when a NORMALISED 10-digit number is junk. Anything that is not exactly
 * 10 digits is junk too: there is nothing to link on.
 */
export const isJunkMobile = (value) => {
    const digits = digitsOf(value);
    if (digits.length !== 10) return true;
    if (MOBILE_JUNK_NUMBERS.includes(digits)) return true;
    return MOBILE_JUNK_PATTERNS.some((pattern) => pattern.test(digits));
};

/**
 * Why a number never links, or null when it does. The junk PATTERNS are named
 * first, because "1234567890 is a straight run" is the reason the owner gave
 * and the reason a reviewer needs; "it does not start 6-9" is only how that
 * particular run also happens to fail.
 */
export const junkMobileReason = (value) => {
    const digits = digitsOf(value);
    if (digits.length < 10) return digits.length ? 'shorter_than_10_digits' : 'blank';
    const normalised = digits.slice(-10);
    const pattern = MOBILE_JUNK_PATTERNS.find((entry) => entry.test(normalised));
    if (pattern) return pattern.name;
    return /^[6-9]/.test(normalised) ? null : 'does_not_start_6_to_9';
};

/**
 * THE rule. Returns the normalised 10-digit number a customer may be linked
 * on, or null when this mobile must never link (blank, short, not an Indian
 * mobile, or junk).
 */
export const linkableMobile = (value) => {
    const normalised = normaliseMobile(value);
    if (!normalised) return null;
    if (!/^[6-9][0-9]{9}$/.test(normalised)) return null;
    return isJunkMobile(normalised) ? null : normalised;
};

/** True when this mobile may be treated as reachable / linkable. */
export const mobileLinkable = (value) => linkableMobile(value) !== null;

/* ─── The same rule in SQL ────────────────────────────────────────────────
   `column` is a trusted SQL expression naming a text mobile column. The two
   fragments below are the only SQL form of this rule; mobileIdentity.test.js
   asserts they list exactly MOBILE_JUNK_NUMBERS, and the PostgreSQL suite
   asserts the database agrees with the JavaScript for every listed case. */

const SQL_DIGITS = (column) => `regexp_replace(COALESCE(${column}, ''), '\\D', '', 'g')`;

/** The digits of a mobile column, in order, as SQL. Exported so no caller has
 *  to write that regexp_replace a second time. */
export const mobileDigitsSql = (column) => SQL_DIGITS(column);

/** The normalised last 10 digits, or NULL when there are fewer than 10. */
export const normalisedMobileSql = (column) => `(CASE WHEN length(${SQL_DIGITS(column)}) >= 10
             THEN right(${SQL_DIGITS(column)}, 10) END)`;

/** A junk-number list as a SQL array literal. Digits only, so no quoting. */
export const junkNumbersSql = (numbers) => `ARRAY[${numbers.map((value) => `'${value}'`).join(',')}]::text[]`;
/** The junk literals as a SQL array, generated from MOBILE_JUNK_NUMBERS. */
export const MOBILE_JUNK_NUMBERS_SQL = junkNumbersSql(MOBILE_JUNK_NUMBERS);

/**
 * Boolean SQL: this mobile may be linked on. Mirrors linkableMobile() exactly
 * — 10 digits after normalisation, starting 6-9, and not a junk literal.
 */
export const linkableMobileSql = (column) => `(${normalisedMobileSql(column)} ~ '^[6-9][0-9]{9}$'
           AND NOT (${normalisedMobileSql(column)} = ANY(${MOBILE_JUNK_NUMBERS_SQL})))`;

/** The value to link on, or NULL when this mobile must never link. */
export const linkableMobileValueSql = (column) => `(CASE WHEN ${linkableMobileSql(column)}
             THEN ${normalisedMobileSql(column)} END)`;

/* ─── One named pattern on its own ───────────────────────────
   Some callers are pinned by an owner decision to ONE of the patterns above
   rather than to the whole junk rule, and they must still not hand-write it.
   The Data Fill Rate population is the live example: owner decision
   2026-06-13 excludes "all 10 digits the same" from the scored population,
   and only that. Widening it to the whole junk rule would silently change a
   scored figure, so crmDataFill.service.js asks for the one named pattern
   instead — and the definition of "every digit the same" still lives here,
   in exactly one place. */

/** One named junk pattern. Throws on an unknown name, so a typo is a crash at
 *  load time, never a filter that quietly matches nothing. */
export const junkMobilePattern = (name) => {
    const pattern = MOBILE_JUNK_PATTERNS.find((entry) => entry.name === name);
    if (!pattern) throw new Error(`Unknown junk mobile pattern: ${name}`);
    return pattern;
};

/** Every 10-digit literal of ONE named pattern, built the same way as the whole list. */
export const junkPatternNumbers = (name) => buildJunkNumbers([junkMobilePattern(name)], []);

/** Those literals as a SQL array, for a caller pinned to one named pattern. */
export const junkPatternNumbersSql = (name) => junkNumbersSql(junkPatternNumbers(name));

/**
 * Boolean SQL: the WHOLE digit string of this column is one of a named
 * pattern's literals. Deliberately NOT normalised to the last 10 digits:
 * a caller pinned to one pattern is pinned to the rule its owner decision
 * wrote, and "the whole number is ten identical digits" is that rule.
 */
export const junkPatternSql = (name, column) => `(${SQL_DIGITS(column)} = ANY(${junkPatternNumbersSql(name)}))`;

/** One line for a profile or a contract doc, so the wording never drifts. */
export const MOBILE_LINK_RULE_LABEL = 'Linked automatically on a mobile number of exactly 10 digits starting 6-9 that is not a placeholder or a straight run of digits.';
export const MOBILE_LINK_RULE_BASIS = 'normalised_last_10_digits_indian_mobile_not_junk';
