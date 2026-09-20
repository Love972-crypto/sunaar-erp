import test from 'node:test';
import assert from 'node:assert/strict';
import { seedRsoIncentive, incentiveFingerprint, validateRsoIncentive, specialTagCsv } from '../src/pages/targets/rsoIncentiveModel.js';
import {
    buildStoreRows, clearedStoreBranches, fieldId, istDateTime, istTime, kittyCutoffSaveValue, nextCustomParamKey,
    reviewKittyCutoffs, savedRowNotes, seedStoreTargets, validMonthParam,
} from '../src/pages/targets/targetEditorModel.js';

const fixture = () => seedRsoIncentive({ settings: { kitty_negative_deduct_pct: '10.0000', kitty_periods_count: '3', kitty_negative_basis: 'prev_period_slab', kitty_basis: 'net_after_refund' }, slabs: { kitty: [{ threshold_pct: 0, rate: 2, rate_type: 'pct' }, { threshold_pct: 80, rate: 12, rate_type: 'pct' }] }, tagBonuses: [], gates: [{ head_slug: 'kitty', gate_metric: 'collection', threshold_pct: 100, slabs_down: 1, direction: 'up' }], specialTags: [{ tag_id: '0012,"quoted"\nnext', main_category: 'pjws', rate: 2.5, rate_type: 'pct' }] });

test('normalization preserves period basis, ordered ladders, upward gates and leading-zero tag identity', () => {
    const config = fixture(); assert.equal(config.settings.kitty_periods_count, 3); assert.equal(config.settings.kitty_negative_basis, 'prev_period_slab');
    assert.deepEqual(config.slabs.kitty.map((row) => row.threshold_pct), [0, 80]); assert.equal(config.gates[0].direction, 'up');
    assert.equal(config.specialTags[0].tag_id, '0012,"quoted"\nnext');
    const typed = structuredClone(config); typed.slabs.kitty[0].rate = '2.00';
    assert.equal(incentiveFingerprint(typed), incentiveFingerprint(config));
    typed.slabs.kitty[0].rate = '2.5'; assert.notEqual(incentiveFingerprint(typed), incentiveFingerprint(config));
});

test('validation prevents silent omitted rows and invalid period counts without inventing a rate ceiling', () => {
    const config = fixture(); assert.deepEqual(validateRsoIncentive(config), {});
    config.slabs.kitty[0].rate = ''; config.specialTags[0].tag_id = ' '; config.settings.kitty_periods_count = 11;
    assert.deepEqual(Object.keys(validateRsoIncentive(config)), ['inc-periods', 'inc-slab-kitty-0-rate', 'inc-special-0-tag']);
    config.settings.kitty_periods_count = 1; config.slabs.kitty[0].rate = 150.5; config.specialTags[0].tag_id = '0012';
    assert.deepEqual(validateRsoIncentive(config), {});
});

/* Negative slab thresholds, rates, bonus % and gate thresholds are still
   accepted: whether a negative RSO incentive value is ever valid is an owner
   question routed to W10-05. This pins today's behaviour so that package
   changes it deliberately rather than by accident. */
test('negative incentive values are accepted today (owner decision pending, W10-05)', () => {
    const config = fixture();
    config.slabs.kitty[0].rate = -1;
    config.slabs.kitty[0].threshold_pct = -5;
    config.gates[0].threshold_pct = -10;
    config.specialTags[0].rate = -2;
    assert.deepEqual(validateRsoIncentive(config), {});
    config.settings.kitty_negative_deduct_pct = -1;
    assert.deepEqual(Object.keys(validateRsoIncentive(config)), ['inc-negative-cut']);
});

test('CSV uses canonical escaping, preserves zero IDs and numeric rates, and neutralizes formula-like text', () => {
    const config = fixture(); config.specialTags.push({ tag_id: '=SyntheticFormula', main_category: '', rate: -2, rate_type: 'flat' });
    const csv = specialTagCsv(config.specialTags);
    assert.match(csv, /"0012,""quoted""\nnext",2.5,%/); assert.match(csv, /'=SyntheticFormula,-2,₹/);
    assert.equal(csv.split('\n')[0], 'Main Category,Tag ID,Rate,Type');
});

/* ─── W6-06: the target-editor model pieces this package added ───────────
   These cover targetEditorModel.js helpers introduced for W6-06. They live
   here because web/test/target-editor-model.test.mjs belongs to W1-09 and is
   not owned by this package; the two files together cover that module. */

const BRANCHES = [{ id: 1, code: 'QA1', name: 'Synthetic One' }, { id: 2, code: 'QA2', name: 'Synthetic Two' }];

test('a showroom emptied since it was loaded is cleared explicitly, and one that was always blank is not', () => {
    const baseline = seedStoreTargets(BRANCHES, { rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: '100000.0000' },
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: '9.0000' },
    ] });
    const draft = structuredClone(baseline);
    draft[1].sale = '';
    draft[1].diamond = [{ method: 'ratio_of_total_sale', param: '' }];

    const cleared = buildStoreRows(BRANCHES, draft, baseline);
    assert.deepEqual(cleared.rows, [{ branch_id: 1, clear: true }]);
    assert.deepEqual(cleared.fields, [fieldId('st', 1, 'sale')]);
    assert.deepEqual(clearedStoreBranches(BRANCHES, draft, baseline).map((b) => b.id), [1]);

    /* QA2 never had targets, so emptiness is not a removal. */
    assert.deepEqual(clearedStoreBranches(BRANCHES, draft, baseline).map((b) => b.code), ['QA1']);

    /* Still-filled showrooms send their rows and no clear. */
    const kept = buildStoreRows(BRANCHES, baseline, baseline);
    assert.deepEqual(kept.rows.map((row) => row.head_slug), ['sale', 'diamond']);

    /* Called without a baseline (the old two-argument contract) nothing is cleared. */
    assert.deepEqual(buildStoreRows(BRANCHES, draft).rows, []);
});

test('Kitty cut-offs warn with the value that will be saved and only block on text that is not a number', () => {
    assert.equal(kittyCutoffSaveValue(''), 6);
    assert.equal(kittyCutoffSaveValue(0), 6);
    assert.equal(kittyCutoffSaveValue(-2), 1);
    assert.equal(kittyCutoffSaveValue('7.5'), 7);
    assert.equal(kittyCutoffSaveValue('abc'), null);

    assert.deepEqual(reviewKittyCutoffs({ same: '6', overrides: { BDN: '8', YGS: '' } }), { errors: {}, warnings: [] });

    const review = reviewKittyCutoffs({ same: '', overrides: { BDN: '0', YGS: '1.5', ZZZ: '-3' } });
    assert.deepEqual(review.errors, {});
    assert.deepEqual(review.warnings.map((warning) => warning.id),
        ['kitty-same', fieldId('kitty', 'BDN'), fieldId('kitty', 'YGS'), fieldId('kitty', 'ZZZ')]);
    assert.match(review.warnings[0].message, /“Same for all” is blank and will be saved as 6\./);
    assert.match(review.warnings[1].message, /BDN pre-matured instalment no\. is 0 and will be saved as 6\./);
    assert.match(review.warnings[2].message, /YGS pre-matured instalment no\. is 1\.5 and will be saved as 1\./);
    assert.match(review.warnings[3].message, /ZZZ pre-matured instalment no\. is -3 and will be saved as 1\./);

    const blocked = reviewKittyCutoffs({ same: 'abc', overrides: {} });
    assert.deepEqual(blocked.errors, { 'kitty-same': 'Enter a number.' });
    assert.deepEqual(blocked.warnings, []);
});

test('a save reply lists every row that was not stored, and every value stored differently', () => {
    assert.deepEqual(savedRowNotes({}), []);
    assert.deepEqual(savedRowNotes({ skipped: [], adjusted: [] }), []);
    assert.deepEqual(savedRowNotes({
        skipped: [
            { row: 3, branch_id: 7, head_slug: 'diamond', reason: 'out_of_scope' },
            { row: 4, emp_code: 'QA-101', reason: 'missing_emp_code' },
            { list: 'params', row: 2, param_key: 'custom_1', reason: 'blank_label' },
            { row: 9, reason: 'some_new_reason' },
        ],
        adjusted: [
            { field: 'same', sent: null, saved: 6 },
            { row: 2, scheme_name: 'YGS', field: 'prematured_inst_no', sent: '7.5', saved: 7 },
        ],
    }), [
        'Row 3 (showroom 7 · diamond) was not saved — that showroom is outside your access.',
        'Row 4 (emp code QA-101) was not saved — no employee code was given.',
        'Row 2 (params · custom_1) was not saved — the parameter name was blank.',
        'Row 9 was not saved — some new reason.',
        '“Same for all” was saved as 6 (you entered blank).',
        'Row 2 (YGS) was saved as 7 (you entered 7.5).',
    ]);
});

test('a new scoring parameter takes the lowest unused custom key, matching the server numbering', () => {
    assert.equal(nextCustomParamKey({ params: [], manual: {} }), 'custom_1');
    assert.equal(nextCustomParamKey({ params: [{ param_key: 'custom_1' }, { param_key: 'sale_ach' }] }), 'custom_2');
    /* A manual bucket still holds values under its key, so that key is taken. */
    assert.equal(nextCustomParamKey({ params: [{ param_key: 'custom_1' }], manual: { custom_2: { 1: '8' } } }), 'custom_3');
    assert.equal(nextCustomParamKey({ params: [{ param_key: '  ' }, { param_key: null }] }), 'custom_1');
});

test('times are shown in IST and a missing or unparseable instant is never invented', () => {
    const at = '2026-09-16T04:18:00.000Z';               // 09:48 IST
    assert.equal(istDateTime(at), '16 Sep 2026, 09:48 IST');
    assert.equal(istTime(at), '09:48 IST');
    assert.equal(istDateTime(new Date(at)), '16 Sep 2026, 09:48 IST');
    for (const value of [null, undefined, '', 'not a date', Number.NaN]) {
        assert.equal(istDateTime(value), null);
        assert.equal(istTime(value), null);
    }
});

test('a ?month parameter is used only when it is a real month no later than the current one', () => {
    assert.equal(validMonthParam('2026-07', '2026-09'), '2026-07');
    assert.equal(validMonthParam('2026-09', '2026-09'), '2026-09');
    assert.equal(validMonthParam('2026-10', '2026-09'), null);
    assert.equal(validMonthParam('2026-13', '2026-09'), null);
    assert.equal(validMonthParam('2026-07-15', '2026-09'), null);
    assert.equal(validMonthParam(null, '2026-09'), null);
    assert.equal(validMonthParam('', '2026-09'), null);
});
