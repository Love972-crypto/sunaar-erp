/* OB-22 — the new-vs-existing rules that must not drift, read from the source.
 *
 * The behaviour itself is proved against real PostgreSQL in
 * newVsExisting.postgres.test.js. This file needs no database: it pins the
 * contract and the parts of the statement a later edit could quietly weaken -
 * the bucket names the screens and the export read, the two bases, the
 * one-hop identity resolution OB-23 chose deliberately, the SPLIT roster
 * (is_active = TRUE for the reported rows, unfiltered for the history behind
 * the buckets), and the promise that nothing here is a per-row LATERAL over
 * sales.v_transactions.
 *
 *   node --test backend/test/newVsExistingRules.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    NEW_VS_EXISTING_BASES, NEW_VS_EXISTING_BASIS_LABELS, NEW_VS_EXISTING_BUCKETS, NEW_VS_EXISTING_EXPORT_MAX,
    NEW_VS_EXISTING_GRAINS, NEW_VS_EXISTING_SCOPE_BASIS_NOTE, NEW_VS_EXISTING_SORTS, NEW_VS_EXISTING_SORT_LABELS,
} from '../src/services/crmCustomerMis.service.js';

const source = fs.readFileSync(new URL('../src/services/crmCustomerMis.service.js', import.meta.url), 'utf8');
/* MOVED 21-Sep-2026: the identity-group rule itself now lives in
   crmLinkOverrides.identityGroupCtes, because the Customer Directory's cohort
   column needs the SAME rule (OB-23 clause 5) and a second copy is what OB-23
   set out to remove. The assertions below follow it there and additionally pin
   the call this file's statement makes, so the rule is guarded at its one home
   AND at this caller. */
const rule = fs.readFileSync(new URL('../src/services/crmLinkOverrides.service.js', import.meta.url), 'utf8');
/* The function body only, so a comment elsewhere in the file cannot satisfy
   an assertion about the statement. */
const body = () => {
    const at = source.indexOf('export async function newVsExistingSummary');
    assert.notEqual(at, -1, 'newVsExistingSummary exists');
    return source.slice(at);
};

test('the three buckets and the two bases are the owner\'s, by name', () => {
    /* Owner decision, batch 11: New, Existing and a THIRD bucket, History
       unknown. The names travel to the card, the table and the export, so
       renaming one is a screen change, not a refactor. */
    assert.deepEqual([...NEW_VS_EXISTING_BUCKETS], ['new', 'existing', 'history_unknown']);
    assert.deepEqual([...NEW_VS_EXISTING_BASES], ['sunaar', 'showroom']);
    assert.equal(NEW_VS_EXISTING_BASIS_LABELS.sunaar, 'New to Sunaar');
    assert.equal(NEW_VS_EXISTING_BASIS_LABELS.showroom, 'New to this showroom');
    assert.deepEqual([...NEW_VS_EXISTING_GRAINS], ['branch', 'rso']);
    /* A viewer who cannot see the whole firm is told so beside the basis. */
    assert.equal(NEW_VS_EXISTING_SCOPE_BASIS_NOTE, 'across the showrooms you can see');
});

test('every offered sort is a whitelisted expression with a label', () => {
    /* The sort reaches the statement as text, so it may only ever come from
       this frozen map; every key also has the words the export preamble
       prints. */
    for (const [key, expression] of Object.entries(NEW_VS_EXISTING_SORTS)) {
        assert.match(expression, /^[a-z_]+ (ASC|DESC)( NULLS LAST)?(, [a-z_]+)?$/, `${key} is a plain order expression`);
        assert.ok(NEW_VS_EXISTING_SORT_LABELS[key], `${key} has a label for the export preamble`);
    }
    assert.equal(Object.keys(NEW_VS_EXISTING_SORTS).length, Object.keys(NEW_VS_EXISTING_SORT_LABELS).length);
    assert.match(body(), /const order = NEW_VS_EXISTING_SORTS\[sortBy\] \? sortBy : 'new_value_desc';/,
        'an unknown sort falls back instead of reaching the statement');
    assert.match(body(), /NEW_VS_EXISTING_BASES\.includes\(basis\) \? basis : 'sunaar'/);
    assert.match(body(), /NEW_VS_EXISTING_GRAINS\.includes\(groupBy\) \? groupBy : 'branch'/);
});

test('History unknown is never new, and an earlier bill or Kitty makes a person existing', () => {
    const bucket = /person_bucket AS \(([\s\S]*?)\n    \), bill_rso/.exec(body());
    assert.ok(bucket, 'the bucket CASE is one place');
    /* The owner's order of decision: any earlier bill OR any earlier Kitty is
       EXISTING first; only then can "new" be claimed, and only when the
       history behind the person is complete. Everything else is
       History unknown - never new. */
    assert.match(bucket[1], /first_purchase IS NOT NULL AND p\.first_purchase < \$1::date/);
    assert.match(bucket[1], /first_kitty IS NOT NULL AND p\.first_kitty < \$1::date/);
    assert.match(bucket[1], /THEN 'existing'/);
    assert.match(bucket[1], /WHEN COALESCE\(pr\.history_complete,FALSE\) THEN 'new'/);
    assert.match(bucket[1], /ELSE 'history_unknown' END/);
    /* The "can we trust it" test is the shared history-start rule, not a new one. */
    assert.match(body(), /effectiveHistoryStartSql\(/, 'the shared effective history start');
    assert.match(body(), /hg\.last_gap IS NULL OR hg\.last_gap < g\.created_date/, 'and the shared coverage-gap rule');
    assert.match(body(), /bool_and\(/, 'the weakest record decides the person\'s history');
});

test('the identity group is OB-23\'s rule, resolved ONE hop', () => {
    const group = /CASE WHEN \$\{perRecordSql\}([\s\S]*?)END AS person_key/.exec(rule);
    assert.ok(group, 'the identity group CASE is one place, in crmLinkOverrides.identityGroupCtes');
    /* The per-showroom basis is the showroom's own customer ID; the MIS passes
       its basis placeholder as perRecordSql, and nothing else may. */
    assert.match(group[1], /THEN 'S:'\|\|b\.unique_customer_id/);
    assert.match(body(), /perRecordSql: "\$5::text = 'showroom'"/, 'the MIS basis toggle is the per-record key');
    /* An override takes the record out of the automatic mobile group entirely,
       and a 'link' joins the ANCHOR's group - resolved one hop, because
       merging two real people is the catastrophic failure here. */
    assert.match(group[1], /b\.override_action='link' AND a\.id IS NOT NULL/);
    assert.match(group[1], /b\.override_action IS NOT NULL THEN 'C:'\|\|b\.id::text/);
    assert.match(group[1], /b\.link_mobile IS NOT NULL THEN 'M:'\|\|b\.link_mobile/);
    /* ONE HOP is the whole safety property: exactly one self-join of the base
       CTE on the anchor, and no transitive closure anywhere. */
    assert.equal((rule.match(/LEFT JOIN \$\{baseName\} a ON a\.id = b\.anchor_id/g) || []).length, 1,
        'one hop, never a transitive closure');
    assert.doesNotMatch(rule, /RECURSIVE/, 'the identity is never resolved recursively');
    /* The mobile itself is the ONE shared rule, never a second copy: the
       helper takes it as a function and this caller hands it the shared one. */
    assert.match(body(), /linkableMobileValue: linkableMobileValueSql/);
    assert.match(rule, /\$\{linkableMobileValue\('c\.mobile'\)\} AS link_mobile/);
    assert.doesNotMatch(body(), /\[6-9\]\[0-9\]\{9\}/, 'no second hand-written mobile rule');
    assert.doesNotMatch(rule, /\[6-9\]\[0-9\]\{9\}/, 'and none in the shared rule either');
});

test('the REPORTED roster filters is_active while the HISTORY roster deliberately does not, and no lookup is a per-row LATERAL', () => {
    /* Two roster CTEs, and which one a join reads is the whole of OB-22's
       correctness. The rows and the scope must not show a closed showroom, so
       `roster` adds the is_active filter production's core.v_active_branches
       does not have. But "New to Sunaar" is the customer's first purchase
       ANYWHERE: a purchase at a showroom that has since closed must still make
       the person existing, so every history join reads `history_roster`, which
       is the same HISTORICAL join the other two roster CTEs in this file and
       qualifiedBillsSql use (owner decision 14-Sep-2026, batch 7). */
    const reported = /WITH roster AS \(([\s\S]*?)\n    \), selected AS \(/.exec(body());
    assert.ok(reported, 'the reported roster is one CTE');
    assert.match(reported[1], /FROM core\.v_active_branches\s+WHERE is_active = TRUE/,
        'production core.v_active_branches has no is_active filter, so the reported read adds it');
    const history = /\), history_roster AS \(([\s\S]*?)\n    \), \$\{purchaseHistoryCtesForRoster/.exec(body());
    assert.ok(history, 'the history roster is its own CTE');
    assert.match(history[1], /HISTORICAL join: no is_active filter/, 'and says so, in the repository\'s own words');
    /* The comment names is_active, so the SQL is read with the comments removed. */
    const historySql = history[1].replace(/^\s*--.*$/gm, '');
    assert.doesNotMatch(historySql, /is_active/, 'the history roster must NOT filter is_active');
    assert.match(historySql, /FROM core\.v_active_branches\s+WHERE cardinality\(\$3::int\[\]\)=0 OR id = ANY\(\$3::int\[\]\)/,
        'the history roster is the authorized roster, unfiltered');
    /* The three history reads, each named. */
    assert.match(body(), /purchaseHistoryCtesForRoster\(\{ rosterCte: 'history_roster'/,
        'the bill history is read from the unfiltered roster');
    assert.match(body(), /FROM kitty\.scheme_customer_accounts k\s*\n\s*JOIN history_roster r ON r\.id = k\._branch_id/,
        'the Kitty history is read from the unfiltered roster');
    assert.match(body(), /FROM identity_group g\s*\n\s*JOIN history_roster r ON r\.id = g\.branch_id/,
        'the history-completeness test weighs the closed showroom\'s records too');
    assert.doesNotMatch(body(), /JOIN roster r ON/, 'no history join may read the is_active roster');
    assert.doesNotMatch(body(), /LATERAL/, 'no LATERAL anywhere in the statement');
    /* Every person lookup is a grouped join or an IN over a key set. */
    assert.match(body(), /person_bill_first AS \(\s*\n\s*SELECT person_key,MIN\(purchase_date\)/);
    assert.match(body(), /person_kitty_first AS \(\s*\n\s*SELECT person_key,MIN\(enrollment_date\)/);
    assert.match(body(), /WHERE person_key IN \(SELECT person_key FROM window_persons\)/);
});

test('the payload states what it is, and carries no customer identity', () => {
    assert.match(body(), /containsCustomerIdentity: false/);
    assert.match(body(), /customersAdditive: false/);
    assert.match(body(), /kittyIncludedInSales: false/);
    assert.match(body(), /kittyValueBasis: 'kitty\.scheme_customer_accounts\.scheme_amount'/);
    assert.match(body(), /rosterFilter: 'rows_is_active_true__history_unfiltered'/);
    assert.match(body(), /scopeLimitsHistory: scope !== 'full_business'/);
    /* "New to Sunaar" may only be printed unqualified when the history really
       was the whole firm; anyone else is told the limit beside the basis. */
    assert.match(body(), /basisNote: scope === 'full_business' \? null : NEW_VS_EXISTING_SCOPE_BASIS_NOTE/);
    /* Only real sale bills count (OQ-14): the shared qualifying definition,
       and an unlinked bill is reported on its own so the figures reconcile. */
    assert.match(body(), /billRule: 'only_real_sale_bills_oq14_qualifying_and_linked'/);
    assert.match(body(), /unlinked AS \(/);
    assert.equal(Number.isSafeInteger(NEW_VS_EXISTING_EXPORT_MAX) && NEW_VS_EXISTING_EXPORT_MAX > 0, true);
});

test('an RSO is refused rather than shown a partial showroom figure', () => {
    assert.match(body(), /if \(scope === 'own_and_assigned_customers'\) refuse\(NEW_VS_EXISTING_SCOPE_REFUSED\);/);
    assert.match(source, /Your customer access covers only your own customers/);
    /* A showroom account with no showroom matches nothing, so it is refused
       instead of falling through to "every authorized showroom". */
    assert.match(body(), /if \(scope !== 'full_business' && allowed\.length === 0\)/);
});
