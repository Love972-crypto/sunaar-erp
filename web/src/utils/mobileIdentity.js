/* The one "is this mobile reachable?" rule, on the browser side.
 *
 * OB-23 (owner decision 20-Sep-2026, OWNER_DECISIONS_2026-09-14.md batch 12):
 * one rule, everywhere. The rule is OWNED by
 * backend/src/services/mobileIdentity.service.js; the database side is
 * crm.linkable_mobile() / crm.junk_mobile()
 * (backend/db/migrations/2026_09_26_shared_mobile_rule.sql).
 *
 * This file exists only because the browser bundle cannot import a module
 * from backend/: web/ is its own Vite root. It is a MIRROR, not a second
 * rule, and it is not allowed to drift:
 *   web/test/mobile-identity-parity.test.mjs IMPORTS BOTH this file and the
 *   backend module and executes them against every junk literal the backend
 *   module generates plus every owner-named junk form. If a pattern is added
 *   or changed there and not here, that test fails.
 * So: never edit the rule here alone. Change the backend module, then mirror
 * it, and let the parity test prove the two agree.
 *
 * Server-authoritative: the form uses this to tell a user what is wrong while
 * they type. The refusal that counts is the server's
 * (customer_reference.ingest_referral).
 *
 * NOT the Data Fill Rate rule: crm.valid_mobile() additionally rejects any
 * digit repeated six or more times (owner 2026-06-13). That is a SCORING
 * rule; 9922000000 is a real number somebody answers.
 */

const digitsOf = (value) => String(value ?? '').replace(/\D/g, '');

/* Every adjacent digit rises by one (with the 9→0 wrap) or falls by one (with
   the 0→9 wrap): 1234567890, 0123456789, 9876543210, and the same shape from
   any start. Mirrors isStraightRun in the backend module. */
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

/* Mirrors MOBILE_JUNK_PATTERNS: the name is the reason the profile and the
   form both give, so the two never describe the same number differently. */
export const MOBILE_JUNK_TESTS = Object.freeze([
    Object.freeze({ name: 'all_same_digit', test: (digits) => /^(\d)\1{9}$/.test(digits) }),
    Object.freeze({ name: 'straight_run', test: (digits) => isStraightRun(digits) }),
]);

/** The last 10 digits of a mobile, or null when it carries fewer than 10. */
export const normaliseMobile = (value) => {
    const digits = digitsOf(value);
    return digits.length >= 10 ? digits.slice(-10) : null;
};

/** True when a number is a placeholder or a straight run (10 digits assumed). */
export const isJunkMobile = (value) => {
    const digits = digitsOf(value);
    if (digits.length !== 10) return true;
    return MOBILE_JUNK_TESTS.some((pattern) => pattern.test(digits));
};

/** Why a number never links, or null when it does. Mirrors junkMobileReason. */
export const junkMobileReason = (value) => {
    const digits = digitsOf(value);
    if (digits.length < 10) return digits.length ? 'shorter_than_10_digits' : 'blank';
    const normalised = digits.slice(-10);
    const pattern = MOBILE_JUNK_TESTS.find((entry) => entry.test(normalised));
    if (pattern) return pattern.name;
    return /^[6-9]/.test(normalised) ? null : 'does_not_start_6_to_9';
};

/**
 * THE rule: the normalised 10-digit number this mobile may be treated as, or
 * null when it must never be treated as reachable.
 */
export const linkableMobile = (value) => {
    const normalised = normaliseMobile(value);
    if (!normalised) return null;
    if (!/^[6-9][0-9]{9}$/.test(normalised)) return null;
    return isJunkMobile(normalised) ? null : normalised;
};

/** True when this mobile may be treated as reachable. */
export const mobileLinkable = (value) => linkableMobile(value) !== null;

/* What to show under a field, keyed by the reason above. One sentence each,
   in the app's plain voice. */
export const MOBILE_REASON_MESSAGES = Object.freeze({
    blank: 'Mobile number required.',
    shorter_than_10_digits: '10-digit number starting 6–9.',
    does_not_start_6_to_9: '10-digit number starting 6–9.',
    all_same_digit: 'That is a placeholder number, not a real mobile.',
    straight_run: 'That is a placeholder number, not a real mobile.',
});

/** '' when the number is reachable, else the sentence to show under the field. */
export const mobileReachabilityError = (value) => {
    const reason = junkMobileReason(value);
    return reason ? (MOBILE_REASON_MESSAGES[reason] || '10-digit number starting 6–9.') : '';
};
