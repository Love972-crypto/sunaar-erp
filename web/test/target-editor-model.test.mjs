import test from 'node:test';
import assert from 'node:assert/strict';
import {
    activeWeightTotal, blankStoreBranch, buildKittyPayload, buildRsoPayload, buildScoringConfig, buildStaffIncentiveConfig,
    TARGET_REASON_MAX, buildStoreRows, fieldId, isMonthKey, isStaleSave, kittyFieldForServerError, kittyFingerprint, monthSpan, previousMonthKey,
    payoutBreakdownGap, payoutReportCsv, payoutShowroomRows, payoutTargetText,
    reasonRefusal, reviewRsoRows, reviewScoring, reviewStaffIncentive, reviewStoreTargets, rsoDraftKey, rsoFieldForServerError, rsoRowFingerprint,
    scoringFieldForServerError, scoringFingerprint, seedKittyCutoffs, seedRsoRow, seedScoring, seedStaffIncentive, seedStoreTargets,
    staffFieldForServerError, staffFingerprint, storeFieldForServerError, storeFingerprint, validateBackfillRange, validateKittyCutoffs,
    rsoActualsFrom, rsoHeadRupees, rsoTotals, sameMonthLastYear, storeActualsFrom, storeEntryChanged, storeHeadRupees, storeTierRupees,
    storeTotals, tradingState, exactNumberText, slabsByThreshold, payoutTiersInOrder, slabLaddersForSave, payoutTiersForSave,
} from '../src/pages/targets/targetEditorModel.js';
import { reviewRsoIncentive, seedRsoIncentive, specialTagReportCsv, validateRsoIncentive } from '../src/pages/targets/rsoIncentiveModel.js';

/* Server error bodies below are copied from what the W1-08 backend sends
   (backend/test/targetConfigGuards.test.js and the validators in
   backend/src/services/targets.service.js / kittyStorage.service.js): flat
   objects with rows numbered from 1. */

const BRANCHES = [{ id: 1, code: 'QA1', name: 'Synthetic One' }, { id: 2, code: 'QA2', name: 'Synthetic Two' }];
const warningIds = (review) => review.warnings.map((warning) => warning.id);

test('months: previous month, inclusive span and key validation', () => {
    assert.equal(previousMonthKey('2026-01'), '2025-12');
    assert.equal(previousMonthKey('2026-10'), '2026-09');
    assert.equal(monthSpan('2026-06', '2026-08'), 3);
    assert.equal(monthSpan('2025-11', '2026-02'), 4);
    assert.equal(isMonthKey('2026-13'), false);
    assert.equal(isMonthKey('2026-07'), true);
});

test('field ids are collision-free for emp codes and scheme names', () => {
    assert.notEqual(fieldId('rso', 'E:A-1', 'salary'), fieldId('rso', 'E:A_1', 'salary'));
    assert.notEqual(fieldId('rso', 'a-b', 'c'), fieldId('rso', 'a', 'b-c'));
    assert.match(fieldId('kitty', 'YGS 12 → 7'), /^[A-Za-z0-9_-]+$/);
});

test('showroom seed gives every branch complete head arrays and "9.0000" vs 9 is not dirty', () => {
    const store = { rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: '100000.0000' },
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: '9.0000' },
        { branch_id: 9, head_slug: 'kitty', method: 'absolute', param: '5000' },
    ] };
    const state = seedStoreTargets(BRANCHES, store);
    for (const id of ['1', '2', '9']) {
        for (const head of ['diamond', 'antique', 'kitty']) assert.ok(Array.isArray(state[id][head]) && state[id][head].length >= 1, `${id} ${head}`);
    }
    assert.deepEqual(state[2], blankStoreBranch());
    assert.equal(state[1].diamond[0].param, '9');
    const typed = structuredClone(state); typed[1].diamond[0].param = 9; typed[1].sale = '100000.00';
    assert.equal(storeFingerprint(typed), storeFingerprint(state));
    typed[1].diamond[0].param = '9.5';
    assert.notEqual(storeFingerprint(typed), storeFingerprint(state));
});

test('showroom review: -1 and >100% are flagged for review, unparseable values block, blanks are not targets', () => {
    const state = seedStoreTargets(BRANCHES, { rows: [] });
    assert.deepEqual(reviewStoreTargets(BRANCHES, state), { errors: {}, warnings: [] });
    state[1].sale = '-1';
    state[1].diamond[0].param = '120';
    state[2].antique[0].param = '10';
    state[2].kitty[0].param = 'abc';
    const review = reviewStoreTargets(BRANCHES, state);
    assert.deepEqual(Object.keys(review.errors), [fieldId('st', 2, 'kitty', 0)]);
    assert.deepEqual(warningIds(review), [fieldId('st', 1, 'sale'), fieldId('st', 1, 'diamond', 0), fieldId('st', 2, 'sale')]);
    assert.match(review.warnings[0].message, /QA1 sale target is negative \(-1\)/);
    assert.match(review.warnings[1].message, /above 100%/);
    assert.match(review.warnings[2].message, /QA2 sale target is blank, so its % of total sale tiers resolve to ₹0/);
});

test('showroom rows skip blanks, keep field ids aligned and map 1-based server rows to the exact input', () => {
    const state = seedStoreTargets(BRANCHES, { rows: [] });
    state[1].sale = '1000'; state[1].diamond = [{ method: 'ratio_of_total_sale', param: '' }, { method: 'absolute', param: '250' }];
    const { rows, fields } = buildStoreRows(BRANCHES, state);
    assert.deepEqual(rows, [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 1000 },
        { branch_id: 1, head_slug: 'diamond', method: 'absolute', param: 250 },
    ]);
    assert.deepEqual(fields, [fieldId('st', 1, 'sale'), fieldId('st', 1, 'diamond', 1)]);
    assert.equal(storeFieldForServerError({ message: 'Row 2 (showroom 1 · diamond): target value must be a number.', code: 'INVALID_TARGET_INPUT',
        row: 2, branch_id: 1, head_slug: 'diamond', field: 'param' }, fields), fieldId('st', 1, 'diamond', 1));
    assert.equal(storeFieldForServerError({ message: 'Row 1 (showroom 1 · sale): target value is too large.', code: 'INVALID_TARGET_INPUT',
        row: 1, branch_id: 1, head_slug: 'sale', field: 'param' }, fields), fieldId('st', 1, 'sale'));

    /* Several tiers of one head: row 3 is the second diamond tier, not the first. */
    state[1].diamond = [{ method: 'ratio_of_total_sale', param: '9' }, { method: 'ratio_of_total_sale', param: '12.5' }];
    const tiers = buildStoreRows(BRANCHES, state);
    assert.equal(storeFieldForServerError({ row: 3, branch_id: 1, head_slug: 'diamond', field: 'param' }, tiers.fields), fieldId('st', 1, 'diamond', 1));
    assert.equal(storeFieldForServerError({ message: 'Row 1 is not a showroom target row.', code: 'INVALID_TARGET_INPUT', row: 1 }, tiers.fields), fieldId('st', 1, 'sale'));
    assert.equal(storeFieldForServerError({ branch_id: 2, head_slug: 'sale' }, fields), fieldId('st', 2, 'sale'));
    assert.equal(storeFieldForServerError({ row: 0 }, fields), null);
    assert.equal(storeFieldForServerError({ message: 'x' }, fields), null);
});

test('RSO rows: numeric spelling is not dirty, blank salary saves as 0 with a warning, -1 is flagged', () => {
    const server = { emp_code: 'QA-101', rso_key: 'E:QA-101', rso_name: 'Synthetic RSO', salary: '20000.00', heads: { sale: { multiple: '10.0000' }, collection: { param: '5000' } } };
    const row = seedRsoRow(server);
    assert.equal(rsoDraftKey(row), 'E:QA-101');
    assert.equal(rsoDraftKey({ emp_code: 'QA-7' }), 'emp:QA-7');
    assert.equal(rsoRowFingerprint({ ...row, salary: 20000, sale: '10.0' }), rsoRowFingerprint(row));
    assert.notEqual(rsoRowFingerprint({ ...row, salary: '21000' }), rsoRowFingerprint(row));
    const edited = { ...row, salary: '', diamond: '-1', kitty: 'abc' };
    const review = reviewRsoRows([edited]);
    assert.deepEqual(Object.keys(review.errors), [fieldId('rso', 'E:QA-101', 'kitty')]);
    assert.deepEqual(warningIds(review), [fieldId('rso', 'E:QA-101', 'salary'), fieldId('rso', 'E:QA-101', 'diamond')]);
    assert.match(review.warnings[0].message, /QA-101 \(Synthetic RSO\) salary is blank and will be saved as ₹0, so salary-multiple targets resolve to ₹0/);
    const [payload] = buildRsoPayload([{ ...row, salary: '' }]);
    assert.equal(payload.salary, 0);
    assert.deepEqual(payload.heads, [{ head_slug: 'sale', method: 'salary_multiple', multiple: 10 }, { head_slug: 'collection', method: 'absolute', param: 5000 }]);

    const other = seedRsoRow({ ...server, emp_code: 'QA-102', rso_key: 'E:QA-102' });
    assert.equal(rsoFieldForServerError({ message: 'Row 2 (emp code QA-102): salary must be a number.', code: 'INVALID_TARGET_INPUT',
        row: 2, emp_code: 'QA-102', field: 'salary' }, [row, other]), fieldId('rso', 'E:QA-102', 'salary'));
    assert.equal(rsoFieldForServerError({ row: 1, emp_code: 'QA-101', head_slug: 'kitty', field: 'multiple' }, [row, other]), fieldId('rso', 'E:QA-101', 'kitty'));
    assert.equal(rsoFieldForServerError({ row: 1, emp_code: 'QA-101', head_slug: 'collection', field: 'param' }, [row, other]), fieldId('rso', 'E:QA-101', 'collection'));
    assert.equal(rsoFieldForServerError({ message: 'Row 2 is not an RSO target row.', code: 'INVALID_TARGET_INPUT', row: 2 }, [row, other]), fieldId('rso', 'E:QA-102', 'salary'));
    assert.equal(rsoFieldForServerError({ emp_code: 'nobody' }, [row]), null);
});

test('staff incentive: seed normalises numbers, blank slabs warn that they are not saved, -1 is flagged', () => {
    const config = seedStaffIncentive({ slabs: { sale: [{ threshold_pct: '80.00000000', rate: '500.0000', rate_type: 'flat' }], kitty: [{ threshold_pct: 100, rate: 2, rate_type: 'pct' }] } });
    assert.deepEqual(Object.keys(config.slabs), ['sale', 'diamond', 'antique', 'kitty']);
    const typed = structuredClone(config); typed.slabs.sale[0].threshold_pct = 80; typed.slabs.sale[0].rate = '500';
    assert.equal(staffFingerprint(typed), staffFingerprint(config));
    typed.slabs.sale[0].rate = '-1'; typed.slabs.kitty[0].threshold_pct = ''; typed.slabs.diamond.push({ threshold_pct: 'x', rate: '1', rate_type: 'flat' });
    const review = reviewStaffIncentive(typed);
    assert.deepEqual(Object.keys(review.errors), [fieldId('staff', 'diamond', 0, 'threshold')]);
    assert.deepEqual(warningIds(review), [fieldId('staff', 'sale', 0, 'rate'), fieldId('staff', 'kitty', 0, 'threshold')]);
    assert.match(review.warnings[1].message, /Kitty slab 1 has a blank threshold, so this slab will not be saved/);

    assert.equal(staffFieldForServerError({ message: 'Kitty slab 1: threshold must be a number.', code: 'INVALID_TARGET_INPUT',
        list: 'slabs', head_slug: 'kitty', row: 1, field: 'threshold_pct' }), fieldId('staff', 'kitty', 0, 'threshold'));
    assert.equal(staffFieldForServerError({ list: 'slabs', head_slug: 'sale', row: 2, field: 'rate' }), fieldId('staff', 'sale', 1, 'rate'));
    assert.equal(staffFieldForServerError({ list: 'slabs', head_slug: 'nope', row: 1, field: 'rate' }), null);
    assert.equal(staffFieldForServerError({ list: 'slabs', head_slug: 'sale', row: 0, field: 'rate' }), null);
});

test('staff incentive save carries the loaded staff class, config_version and every head list', () => {
    const loaded = { staff_class: 'store_manager', source: 'saved', config_version: 'a'.repeat(64),
        slabs: { sale: [{ threshold_pct: '80.00000000', rate: '500.0000', rate_type: 'flat' }], diamond: [], antique: [], kitty: [] } };
    const draft = seedStaffIncentive(loaded);
    draft.slabs.sale[0].rate = '-1';
    /* The bare draft (what the page used to send) has no staff_class: the API answers 422 CONFIG_NOT_LOADED. */
    assert.equal('staff_class' in draft, false);
    assert.deepEqual(buildStaffIncentiveConfig(draft, loaded), {
        staff_class: 'store_manager', expected_version: 'a'.repeat(64),
        slabs: { sale: [{ threshold_pct: '80', rate: '-1', rate_type: 'flat' }], diamond: [], antique: [], kitty: [] },
    });
    assert.equal('expected_version' in buildStaffIncentiveConfig(draft, { staff_class: 'floor_manager' }), false);
    assert.equal(buildStaffIncentiveConfig(draft, null).staff_class, null);
});

test('scoring: blank label blocks, weightage total and blanks warn, manual review covers rendered fields only', () => {
    const data = {
        params: [
            { param_key: 'sale_ach', label: 'Sale achievement', section: 1, measure: 'percent', source: 'auto', source_key: 'sale', target_value: '100.00000000', target_method: 'pct', weightage: '60.00000000', is_active: true },
            { param_key: 'mystery_audit', label: 'Mystery audit', section: 1, measure: 'percent', source: 'manual', source_key: null, target_value: 90, target_method: 'pct', weightage: 40, is_active: true },
        ],
        slabs: [{ up_to_pct: '90.0000', payout_pct: '90.0000' }, { up_to_pct: null, payout_pct: 120 }],
        showroom_off: ['2'], manual: { mystery_audit: { 1: '85.0000', 2: null } },
    };
    const config = seedScoring(data);
    assert.deepEqual(config.showroom_off, [2]);
    assert.deepEqual(config.manual, { mystery_audit: { 1: '85' } });
    assert.equal(activeWeightTotal(config), 100);
    assert.deepEqual(reviewScoring(config, BRANCHES), { errors: {}, warnings: [] });
    const typed = structuredClone(config); typed.params[0].weightage = 60; typed.slabs[1].up_to_pct = null; typed.showroom_off = [2, 2];
    assert.equal(scoringFingerprint(typed), scoringFingerprint(config));
    typed.params[0].label = '  '; typed.params[1].weightage = '30'; typed.slabs[0].payout_pct = ''; typed.manual.mystery_audit[1] = '-5';
    typed.manual.mystery_audit[2] = 'abc';   // QA2 is off → not rendered → not reviewed
    const review = reviewScoring(typed, BRANCHES);
    assert.deepEqual(Object.keys(review.errors), [fieldId('score', 'p', 0, 'label')]);
    assert.deepEqual(warningIds(review), [fieldId('score', 'p', 0, 'weight'), fieldId('score', 'slab', 0, 'payout'), fieldId('score', 'm', 'mystery_audit', 1)]);
    assert.match(review.warnings[0].message, /Active weightages total 90, not 100/);
    assert.notEqual(scoringFingerprint(typed), scoringFingerprint(config));
});

test('scoring server rejections map by list: params, slabs and manual inputs', () => {
    assert.equal(scoringFieldForServerError({ message: 'Manual audit value for showroom 4: value must be a number.', code: 'INVALID_TARGET_INPUT',
        list: 'manual', param_key: 'audit', branch_id: 4, field: 'value' }), fieldId('score', 'm', 'audit', 4));
    assert.equal(scoringFieldForServerError({ list: 'params', row: 2, section: 1, param_key: 'k', field: 'param_key' }), fieldId('score', 'p', 1, 'label'));
    assert.equal(scoringFieldForServerError({ list: 'params', row: 1, section: 1, param_key: 'sale_ach', field: 'weightage' }), fieldId('score', 'p', 0, 'weight'));
    assert.equal(scoringFieldForServerError({ list: 'params', row: 2, section: 1, param_key: 'mystery_audit', field: 'target_value' }), fieldId('score', 'p', 1, 'target'));
    assert.equal(scoringFieldForServerError({ message: 'Payout slab 1: payout % must be a number.', code: 'INVALID_TARGET_INPUT',
        list: 'slabs', row: 1, field: 'payout_pct' }), fieldId('score', 'slab', 0, 'payout'));
    assert.equal(scoringFieldForServerError({ list: 'slabs', row: 2, field: 'up_to_pct' }), fieldId('score', 'slab', 1, 'upto'));
    assert.equal(scoringFieldForServerError({ list: 'showroom_off', row: 1, field: 'branch_id' }), null);
    assert.equal(scoringFieldForServerError({ row: 1 }), null);
});

test('scoring save carries the loaded staff class, config_version and all four required lists', () => {
    const loaded = {
        staff_class: 'rso', config_version: 'b'.repeat(64), source: 'default', branches: BRANCHES,
        params: [{ param_key: 'sale_ach', label: 'Sale achievement', section: 1, source: 'auto', target_value: '100.00000000', weightage: '60', is_active: true }],
        slabs: [{ up_to_pct: null, payout_pct: '120' }], showroom_off: [2], manual: {},
    };
    const draft = seedScoring(loaded);
    assert.equal('staff_class' in draft, false);
    const config = buildScoringConfig(draft, loaded);
    assert.deepEqual(Object.keys(config).sort(), ['expected_version', 'manual', 'params', 'showroom_off', 'slabs', 'staff_class']);
    assert.equal(config.staff_class, 'rso');
    assert.equal(config.expected_version, 'b'.repeat(64));
    assert.deepEqual(config.showroom_off, [2]);
    assert.deepEqual(config.manual, {});
    assert.equal(config.params[0].weightage, '60');
    assert.deepEqual(config.slabs, [{ up_to_pct: '', payout_pct: '120' }]);
});

test('kitty cut-offs: whole numbers of 1 or more; the save sends a perScheme list and the loaded fingerprint', () => {
    const draft = seedKittyCutoffs({ default: '6', perScheme: { BDN: 8 }, schemes: ['BDN', 'YGS'] });
    assert.deepEqual(draft, { same: '6', overrides: { BDN: '8', YGS: '' } });
    assert.equal(kittyFingerprint({ same: 6, overrides: { YGS: '', BDN: '8.0' } }), kittyFingerprint(draft));
    assert.deepEqual(validateKittyCutoffs(draft), {});
    const fingerprint = 'f'.repeat(64);
    assert.deepEqual(buildKittyPayload(draft, fingerprint), { same: 6, perScheme: [{ scheme_name: 'BDN', prematured_inst_no: 8 }], expected_fingerprint: fingerprint });
    assert.equal(Array.isArray(buildKittyPayload(draft, fingerprint).perScheme), true);
    assert.equal(buildKittyPayload(draft).expected_fingerprint, null);
    assert.deepEqual(validateKittyCutoffs({ same: '', overrides: { BDN: '0', YGS: '1.5' } }), {
        'kitty-same': 'Enter a whole number, 1 or more.', [fieldId('kitty', 'BDN')]: 'Enter 1 or more.', [fieldId('kitty', 'YGS')]: 'Enter a whole number.',
    });
    assert.equal(validateKittyCutoffs({ same: '-1', overrides: {} })['kitty-same'], 'Enter 1 or more.');

    const sent = [{ scheme_name: 'YGS 12', prematured_inst_no: 0 }, { scheme_name: ' BDN ', prematured_inst_no: 9 }];
    assert.equal(kittyFieldForServerError({ message: '"Same for all" must be a whole number of 1 or more.', code: 'INVALID_CUTOFF', field: 'same' }, sent), 'kitty-same');
    assert.equal(kittyFieldForServerError({ message: 'YGS 12: pre-matured instalment no. must be a whole number of 1 or more.', code: 'INVALID_CUTOFF',
        row: 1, scheme_name: 'YGS 12', field: 'prematured_inst_no' }, sent), fieldId('kitty', 'YGS 12'));
    assert.equal(kittyFieldForServerError({ message: 'BDN is listed more than once.', code: 'INVALID_CUTOFF', row: 2, scheme_name: 'BDN', field: 'scheme_name' }, sent), fieldId('kitty', ' BDN '));
    assert.equal(kittyFieldForServerError({ message: 'Load the saved cut-offs before saving.', code: 'CUTOFFS_NOT_LOADED' }, sent), null);
});

test('only a 409 is a stale save; 400, 422 and network failures are not', () => {
    assert.equal(isStaleSave({ response: { status: 409, data: { code: 'CONFIG_CHANGED', latest: {} } } }), true);
    assert.equal(isStaleSave({ response: { status: 409, data: { code: 'CUTOFFS_CHANGED', latest: {} } } }), true);
    assert.equal(isStaleSave({ response: { status: 422, data: { code: 'CONFIG_NOT_LOADED' } } }), false);
    assert.equal(isStaleSave({ response: { status: 400, data: { code: 'INVALID_TARGET_INPUT' } } }), false);
    assert.equal(isStaleSave(new Error('Network Error')), false);
});

test('kitty backfill range: from ≤ to, no future months, at most 24 months', () => {
    const current = '2026-09';
    assert.deepEqual(validateBackfillRange({ from: '2026-06', to: '2026-08', current }), {});
    assert.deepEqual(validateBackfillRange({ from: '2026-08', to: '2026-06', current }), { 'kitty-bf-to': 'To must be the same as or after From.' });
    assert.deepEqual(validateBackfillRange({ from: '', to: '2026-10', current }), { 'kitty-bf-from': 'Pick a From month.', 'kitty-bf-to': 'To cannot be a future month.' });
    assert.deepEqual(validateBackfillRange({ from: '2024-01', to: '2026-01', current }), { 'kitty-bf-to': 'Pick a range of 24 months or fewer.' });
    assert.deepEqual(validateBackfillRange({ from: '2024-02', to: '2026-01', current }), {});
});

test('W9-01 reasons: only a 422 REASON_* refusal is shown on the reason field; any other failure is left to the page alert', () => {
    assert.equal(TARGET_REASON_MAX, 500);
    assert.equal(reasonRefusal({ response: { status: 422, data: { code: 'REASON_REQUIRED', message: 'Give a reason to unlock this month (at least 3 characters).' } } }),
        'Give a reason to unlock this month (at least 3 characters).');
    assert.equal(reasonRefusal({ response: { status: 422, data: { code: 'REASON_TOO_LONG', message: 'Keep the reason within 500 characters.' } } }), 'Keep the reason within 500 characters.');
    assert.equal(reasonRefusal({ response: { status: 422, data: { code: 'REASON_INVALID' } } }), 'Give a reason of 3 to 500 characters.');
    assert.equal(reasonRefusal({ response: { status: 422, data: { code: 'CONFIG_NOT_LOADED', message: 'Load the saved configuration before saving.' } } }), '');
    assert.equal(reasonRefusal({ response: { status: 409, data: { code: 'ENTITY_AUDIT_NOT_CONFIGURED', message: 'x' } } }), '');
    assert.equal(reasonRefusal({ response: { status: 500, data: {} } }), '');
    assert.equal(reasonRefusal(new Error('Network Error')), '');
    assert.equal(reasonRefusal(undefined), '');
});

/* ─── W10-04: owner decision OQ-16 (14-Sep-2026), one test per decided rule ──
   The owner chose WARN-ONLY: blank target, incentive and salary inputs keep
   today's ₹0 math and are never stored as null or "not set"; a showroom tier
   above 100%, scoring weightages that do not total 100 and negative values
   save as typed after one review; the payout breakdown lists every showroom
   (even at ₹0) plus an Unassigned row, so it adds up to the grand total. */

test('OQ-16: a blank RSO salary is sent as ₹0 (never null) and the review names it', () => {
    const row = seedRsoRow({ emp_code: 'QA-201', rso_key: 'E:QA-201', rso_name: 'Synthetic RSO', salary: '', heads: { kitty: { multiple: '4' } } });
    const [payload] = buildRsoPayload([row]);
    assert.equal(payload.salary, 0);
    assert.notEqual(payload.salary, null);
    const review = reviewRsoRows([row]);
    assert.deepEqual(review.errors, {});
    assert.deepEqual(warningIds(review), [fieldId('rso', 'E:QA-201', 'salary')]);
    assert.match(review.warnings[0].message, /QA-201 \(Synthetic RSO\) salary is blank and will be saved as ₹0, so salary-multiple targets resolve to ₹0\./);
});

test('OQ-16: a target this save blanks is named, sent as a clear and counts as ₹0; one that was already blank is neither', () => {
    const baseline = seedRsoRow({ emp_code: 'QA-101', rso_key: 'E:QA-101', rso_name: 'Synthetic RSO', salary: '20000.00',
        heads: { sale: { multiple: '10.0000' }, diamond: { multiple: '3.0000' }, collection: { param: '5000' } } });
    const edited = { ...baseline, salary: '21000', diamond: '', collection: '' };
    const key = rsoDraftKey(baseline);

    /* Without the loaded copy nothing is known about what was cleared (the old one-argument contract). */
    assert.deepEqual(reviewRsoRows([edited]), { errors: {}, warnings: [] });

    for (const baselines of [{ [key]: baseline }, new Map([[key, baseline]])]) {
        const review = reviewRsoRows([edited], baselines);
        assert.deepEqual(review.errors, {});
        assert.deepEqual(warningIds(review), [fieldId('rso', key, 'diamond'), fieldId('rso', key, 'collection')]);
        assert.match(review.warnings[0].message, /QA-101 \(Synthetic RSO\) Diamond multiple was 3 and is now blank, so saving removes the Diamond target and it counts as ₹0\./);
        assert.match(review.warnings[1].message, /Collection target was 5000 and is now blank, so saving removes the Collection target and it counts as ₹0\./);
        /* The API leaves a head it is not sent as saved, so each target the
           review names is sent as an explicit clear, which deletes it. */
        assert.deepEqual(buildRsoPayload([edited], baselines)[0].heads, [
            { head_slug: 'sale', method: 'salary_multiple', multiple: 10 },
            { head_slug: 'diamond', clear: true },
            { head_slug: 'collection', clear: true },
        ]);
    }
    /* Antique and Kitty were blank when loaded: this save does not change them, so they are neither listed nor sent. */
    assert.equal(reviewRsoRows([{ ...baseline, salary: '21000' }], { [key]: baseline }).warnings.length, 0);
    assert.deepEqual(buildRsoPayload([{ ...baseline, salary: '21000' }], { [key]: baseline })[0].heads, [
        { head_slug: 'sale', method: 'salary_multiple', multiple: 10 },
        { head_slug: 'diamond', method: 'salary_multiple', multiple: 3 },
        { head_slug: 'collection', method: 'absolute', param: 5000 },
    ]);
    /* Without the loaded copy (an unseeded caller) a blank head is simply not sent and nothing is cleared. */
    assert.deepEqual(buildRsoPayload([edited])[0].heads, [{ head_slug: 'sale', method: 'salary_multiple', multiple: 10 }]);
    /* The review and the payload agree field for field: every clear sent is a warning shown. */
    const cleared = buildRsoPayload([edited], { [key]: baseline })[0].heads.filter((head) => head.clear).map((head) => fieldId('rso', key, head.head_slug));
    assert.deepEqual(warningIds(reviewRsoRows([edited], { [key]: baseline })), cleared);
});

test('OQ-16: a showroom Sale or Kitty target blanked while other targets stay is named as counting as ₹0', () => {
    const store = { rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: '500000.0000' },
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: '9.0000' },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: '5000.0000' },
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: '300000' },
        { branch_id: 2, head_slug: 'kitty', method: 'absolute', param: '2500' },
    ] };
    const baseline = seedStoreTargets(BRANCHES, store);

    /* Sale only: QA1 keeps Diamond and Kitty. */
    const saleOnly = structuredClone(baseline);
    saleOnly[1].sale = '';
    const saleReview = reviewStoreTargets(BRANCHES, saleOnly, baseline);
    assert.deepEqual(saleReview.errors, {});
    assert.deepEqual(warningIds(saleReview), [fieldId('st', 1, 'sale')]);
    assert.equal(saleReview.warnings[0].message,
        'QA1 sale target was ₹5,00,000 and is now blank, so saving removes it and the sale target counts as ₹0; its % of total sale tiers resolve to ₹0.');
    /* The save full-replaces QA1 with only what is sent, so no sale row is what deletes it. */
    assert.deepEqual(buildStoreRows(BRANCHES, saleOnly, baseline).rows.filter((row) => row.branch_id === 1), [
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: 9 },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 5000 },
    ]);

    /* Kitty only: QA2 keeps its sale target and has no % tiers. */
    const kittyOnly = structuredClone(baseline);
    kittyOnly[2].kitty[0].param = '';
    const kittyReview = reviewStoreTargets(BRANCHES, kittyOnly, baseline);
    assert.deepEqual(warningIds(kittyReview), [fieldId('st', 2, 'kitty', 0)]);
    assert.equal(kittyReview.warnings[0].message, 'QA2 Kitty target was ₹2,500 and is now blank, so saving removes it and the Kitty target counts as ₹0.');
    assert.deepEqual(buildStoreRows(BRANCHES, kittyOnly, baseline).rows.filter((row) => row.branch_id === 2), [
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 300000 },
    ]);

    /* Every tier of a head removed with the Remove button is the same removal; the warning lands on the sale input. */
    const removed = structuredClone(baseline);
    removed[1].diamond = [];
    assert.deepEqual(reviewStoreTargets(BRANCHES, removed, baseline).warnings.map((warning) => [warning.id, warning.message]), [
        [fieldId('st', 1, 'sale'), 'QA1 Diamond target was 9% of total sale and is now blank, so saving removes it and the Diamond target counts as ₹0.'],
    ]);

    /* One tier blanked beside another tier of the same head: only that tier goes. */
    const tiered = structuredClone(baseline);
    tiered[1].diamond = [{ method: 'ratio_of_total_sale', param: '9' }, { method: 'ratio_of_total_sale', param: '12.5' }];
    const tieredBaseline = structuredClone(tiered);
    tiered[1].diamond[0].param = '';
    assert.deepEqual(reviewStoreTargets(BRANCHES, tiered, tieredBaseline).warnings.map((warning) => [warning.id, warning.message]), [
        [fieldId('st', 1, 'diamond', 0), 'QA1 Diamond tier 1 was 9% of total sale and is now blank, so saving removes that tier.'],
    ]);

    /* A value that was never saved, or an unchanged draft, names nothing; without the seeded copy nothing is known. */
    assert.deepEqual(reviewStoreTargets(BRANCHES, baseline, baseline), { errors: {}, warnings: [] });
    assert.deepEqual(reviewStoreTargets(BRANCHES, kittyOnly), { errors: {}, warnings: [] });

    /* A showroom with nothing left is one removal, named by the page (clearedStoreBranches), not once per head here. */
    const emptied = structuredClone(baseline);
    emptied[2] = blankStoreBranch();
    assert.deepEqual(reviewStoreTargets(BRANCHES, emptied, baseline), { errors: {}, warnings: [] });
    assert.deepEqual(buildStoreRows(BRANCHES, emptied, baseline).rows.filter((row) => row.branch_id === 2), [{ branch_id: 2, clear: true }]);
});

test('OQ-16: a showroom tier above 100% and a negative target are warnings, and save exactly as typed', () => {
    const state = seedStoreTargets(BRANCHES, { rows: [] });
    state[1].sale = '-5';
    state[1].diamond = [{ method: 'ratio_of_total_sale', param: '150' }];
    const review = reviewStoreTargets(BRANCHES, state);
    assert.deepEqual(review.errors, {});
    assert.deepEqual(warningIds(review), [fieldId('st', 1, 'sale'), fieldId('st', 1, 'diamond', 0)]);
    assert.match(review.warnings[1].message, /QA1 Diamond tier 1 is 150% of total sale, above 100%\./);
    assert.deepEqual(buildStoreRows(BRANCHES, state).rows, [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: -5 },
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: 150 },
    ]);
});

test('OQ-16: scoring weightages that do not total 100 warn and never block; the save keeps them', () => {
    const config = seedScoring({ params: [
        { param_key: 'sale_ach', label: 'Sale achievement', section: 1, source: 'auto', target_value: 100, weightage: 70, is_active: true },
        { param_key: 'audit', label: 'Audit', section: 1, source: 'auto', target_value: 90, weightage: 45, is_active: true },
    ], slabs: [{ up_to_pct: null, payout_pct: 100 }], showroom_off: [], manual: {} });
    const review = reviewScoring(config, BRANCHES);
    assert.deepEqual(review.errors, {});
    assert.deepEqual(review.warnings.map((warning) => warning.message), ['Active weightages total 115, not 100.']);
    assert.deepEqual(buildScoringConfig(config, { staff_class: 'rso' }).params.map((param) => param.weightage), ['70', '45']);
});

test('OQ-16: negative RSO incentive values are reviewed, never blocked; blank rows and a negative cut % still block', () => {
    const config = seedRsoIncentive({
        settings: { kitty_negative_deduct_pct: 10, kitty_periods_count: 1 },
        slabs: { kitty: [{ threshold_pct: 0, rate: 2, rate_type: 'pct' }], diamond: [{ threshold_pct: -5, rate: -1, rate_type: 'pct' }] },
        tagBonuses: [{ head_slug: 'diamond', main_category: '', tag_threshold: -100, bonus_pct: -0.5, min_tier: 1 }],
        gates: [{ head_slug: 'kitty', gate_metric: 'collection', threshold_pct: -10, slabs_down: 1, direction: 'down' }],
        specialTags: [{ tag_id: '00012', main_category: 'pjws', rate: -2, rate_type: 'pct' }],
    });
    assert.deepEqual(validateRsoIncentive(config), {}, 'a negative value never becomes a blocking error');
    const review = reviewRsoIncentive(config);
    assert.deepEqual(review.errors, {});
    assert.deepEqual(warningIds(review), ['inc-slab-diamond-0-threshold', 'inc-slab-diamond-0-rate', 'inc-bonus-0-threshold',
        'inc-bonus-0-rate', 'inc-gate-0-threshold', 'inc-special-0-rate']);
    assert.equal(review.warnings[1].message, 'Diamond slab 1 rate is negative (-1).');
    assert.equal(review.warnings[3].message, 'Bonus 1 bonus % is negative (-0.5).');
    assert.equal(review.warnings[5].message, 'Special tag 1 (00012) rate is negative (-2).');

    /* A positive configuration has nothing to review. */
    const clean = structuredClone(config);
    clean.slabs.diamond = [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }];
    clean.tagBonuses = []; clean.gates = []; clean.specialTags[0].rate = 2;
    assert.deepEqual(reviewRsoIncentive(clean), { errors: {}, warnings: [] });

    /* Unchanged: a blank slab would be skipped by the API, so it blocks; the negative-cut % keeps its minimum of 0. */
    config.slabs.kitty[0].rate = '';
    config.settings.kitty_negative_deduct_pct = -1;
    const blocked = reviewRsoIncentive(config);
    assert.deepEqual(Object.keys(blocked.errors), ['inc-negative-cut', 'inc-slab-kitty-0-rate']);
    assert.equal(warningIds(blocked).includes('inc-slab-kitty-0-rate'), false);
    assert.equal(warningIds(blocked).includes('inc-negative-cut'), false);
});

/* ─── payout breakdown: every showroom + Unassigned (OQ-16) ─────────── */

const payoutRow = (code, branchId, branchCode, total, heads = { diamond: { total } }) => ({
    rso_key: `E:${code}`, emp_code: code, name: `Synthetic ${code}`, branch_id: branchId, branch_code: branchCode, total, heads,
});
const ROSTER = [{ id: 1, code: 'QA1', name: 'Synthetic One' }, { id: 2, code: 'QA2', name: 'Synthetic Two' }, { id: 3, code: 'QA3', name: 'Synthetic Three' }];
const rosterMap = Object.fromEntries(ROSTER.map((branch) => [branch.id, branch.code]));

test('OQ-16: the payout breakdown lists every showroom even at ₹0, plus Unassigned, and adds up to the grand total', () => {
    const rows = [
        payoutRow('QA-1', 1, 'QA1', 5000),
        payoutRow('QA-2', 1, 'QA1', 0, {}),                          // ₹0 earner in a paid showroom
        payoutRow('QA-3', 2, 'QA2', 0, {}),                          // a whole showroom at ₹0
        payoutRow('QA-4', null, null, 1200),                         // no showroom on the record
        payoutRow('QA-5', 9, 'OLD9', -250, { kitty: { total: -250 } }), // closed showroom, below zero after a kitty cut
        payoutRow('QA-6', 0, null, 300),                             // branch id 0 is not a showroom
        payoutRow('QA-7', 2, 'QA2', null),                           // no figure: counted, never added as ₹0
    ];
    const out = payoutShowroomRows(rows, { branches: ROSTER, branchMap: rosterMap, headKeys: ['diamond', 'kitty'] });

    assert.deepEqual(out.showrooms.map((entry) => [entry.code, entry.total, entry.rsos, entry.paid, entry.missing, entry.onRoster]), [
        ['QA1', 5000, 2, 1, 0, true],
        ['QA2', 0, 2, 0, 1, true],
        ['QA3', 0, 0, 0, 0, true],        // on the roster, nobody on this payout
        ['OLD9', -250, 1, 0, 0, false],   // on the payout, not on the active roster
    ]);
    assert.deepEqual(out.showrooms[0].heads, { diamond: 5000 });
    assert.deepEqual(out.showrooms[3].heads, { kitty: -250 });
    assert.deepEqual(
        { code: out.unassigned.code, total: out.unassigned.total, rsos: out.unassigned.rsos, paid: out.unassigned.paid, heads: out.unassigned.heads },
        { code: 'Unassigned', total: 1500, rsos: 2, paid: 2, heads: { diamond: 1500 } },
    );
    assert.equal(out.missing, 1);
    assert.equal(out.showroomTotal, 4750);
    assert.equal(out.unassignedTotal, 1500);
    assert.equal(out.total, 6250);
    assert.equal(out.rowsTotal, 6250);

    /* The engine's grand total is the sum of the same rows, so nothing is left to explain. */
    assert.equal(payoutBreakdownGap(6250, out), 0);
    assert.equal(payoutBreakdownGap(7000, out), 750, 'a grand total the rows do not add up to is reported, not hidden');
    assert.equal(payoutBreakdownGap(null, out), null);

    /* No Unassigned row when every row has a showroom. */
    assert.equal(payoutShowroomRows([payoutRow('QA-1', 1, 'QA1', 10)], { branches: ROSTER }).unassigned, null);
});

test('OQ-16: the payout breakdown still sums to the grand total as rows are added, to the paisa', () => {
    const totals = [1234.56, 0.1, 0.2, 999.99, -45.5, 0, 17.01, 250000.33, 0.07];
    const branchOf = [1, 2, null, 1, 3, 2, null, 4, 1];
    const rows = [];
    totals.forEach((total, index) => {
        rows.push(payoutRow(`QA-${index}`, branchOf[index], null, total));
        /* The engine's grandTotal: r2 of the summed row totals. */
        const grand = Math.round(rows.reduce((sum, row) => sum + row.total, 0) * 100) / 100;
        const out = payoutShowroomRows(rows, { branches: ROSTER, branchMap: rosterMap, headKeys: ['diamond'] });
        assert.equal(out.total, grand, `after ${rows.length} rows`);
        assert.equal(Math.round((out.showroomTotal + out.unassignedTotal) * 100) / 100, grand);
        assert.equal(payoutBreakdownGap(grand, out), 0);
        assert.equal(out.showrooms.length, 3 + (rows.some((row) => row.branch_id === 4) ? 1 : 0), 'every roster showroom stays listed');
    });
});

test('without the showroom roster, only showrooms on the payout are listed and none is called off the roster', () => {
    const rows = [payoutRow('QA-1', 1, 'QA1', 5000), payoutRow('QA-5', 9, 'OLD9', -250), payoutRow('QA-4', null, null, 1200)];
    const out = payoutShowroomRows(rows, { branches: ROSTER, rosterKnown: false });
    assert.deepEqual(out.showrooms.map((entry) => [entry.code, entry.onRoster]), [['QA1', null], ['OLD9', null]]);
    assert.equal(out.total, 5950);
    assert.deepEqual(payoutShowroomRows(null).showrooms, []);
    assert.equal(payoutShowroomRows(undefined, {}).total, 0);
});

test('a payout head says "counted as 0 (blank)" for a blank target and "not set" for a missing one', () => {
    const rupees = (value) => `₹${value}`;
    assert.equal(payoutTargetText({ target: null }, rupees), 'not set');
    assert.equal(payoutTargetText({ target: 'abc' }, rupees), 'not set');
    assert.equal(payoutTargetText(undefined, rupees), 'not set');
    assert.equal(payoutTargetText({ target: 250000 }, rupees), '₹250000');
    assert.equal(payoutTargetText({ target: 0 }, rupees), '₹0');
    assert.equal(payoutTargetText({ target: 0, target_blank: true }, rupees), '₹0 · counted as 0 (blank)');
});

test('the payout CSV opens with its report block, keeps codes as text and labels rows with no showroom', () => {
    const rows = [
        { emp_code: '0012', name: 'Synthetic A', branch_code: 'QA1', branch_id: 1, total: 1500.4, heads: { diamond: { total: 1000 } } },
        { emp_code: '77', name: '=cmd', branch_code: null, branch_id: null, total: 0, heads: {} },
    ];
    const { csv, hasScoring } = payoutReportCsv({
        rows,
        headDefs: [{ key: 'diamond', label: 'Diamond' }, { key: 'kitty', label: 'Kitty' }],
        meta: { report: 'RSO incentive payout', scope: 'All showrooms', filters: [['Month', 'Sep 2026'], ['View', 'Live estimate']],
            generatedAt: '2026-09-16T04:18:00.000Z', asOf: 'Computed 16 Sep 2026, 09:48 IST', coverage: '2 RSOs' },
    });
    assert.equal(hasScoring, false);
    const lines = csv.split('\n');
    assert.equal(lines[0], '# Report,RSO incentive payout');
    assert.ok(lines.includes('# Filter: Month,Sep 2026'));
    assert.ok(lines.includes('# Generated at,2026-09-16 09:48:00 IST'));
    assert.ok(lines.includes('# As of,"Computed 16 Sep 2026, 09:48 IST"'));
    assert.ok(lines.includes('# Rows,2'));
    const header = lines.indexOf('Emp Code,Name,Showroom,Diamond (₹),Kitty (₹),Incentive Total (₹)');
    assert.ok(header > 0 && lines[header - 1] === '', 'a blank line separates the report block from the table');
    assert.equal(lines[header + 1], '"=""0012""",Synthetic A,QA1,1000,0,1500');
    assert.equal(lines[header + 2], '"=""77""",\'=cmd,Unassigned,0,0,0');

    const scored = payoutReportCsv({ rows: [{ ...rows[0], base_incentive: 2000, scoring: { total_score_pct: 75, payout_pct: 75,
        params: [{ param_key: 'sale_ach', label: 'Sale achievement', score: 45, ach_pct: 90 }] } }], headDefs: [], meta: { report: 'x' } });
    assert.equal(scored.hasScoring, true);
    assert.ok(scored.csv.split('\n').includes('Emp Code,Name,Showroom,Base Incentive (₹),Incentive Total (₹),Score %,Payout %,Sale achievement Score,Sale achievement Ach %'));
});

test('the special-tag download carries a report block and keeps tag IDs as text above the four import columns', () => {
    const csv = specialTagReportCsv([
        { main_category: 'pjws', tag_id: '00099', rate: '7.0', rate_type: 'pct' },
        { main_category: '', tag_id: 'ABC-1', rate: 5000, rate_type: 'flat' },
    ], { report: 'Special tag incentives', filters: [['Month', 'Sep 2026']], generatedAt: '2026-09-16T04:18:00.000Z' });
    const lines = csv.split('\n');
    assert.equal(lines[0], '# Report,Special tag incentives');
    assert.ok(lines.includes('# Rows,2'));
    const header = lines.indexOf('Main Category,Tag ID,Rate,Type');
    assert.ok(header > 0 && lines[header - 1] === '');
    assert.deepEqual(lines.slice(header + 1), ['pjws,"=""00099""",7,%', ',ABC-1,5000,₹']);
});

/* ── Set Targets card redesign (24-Sep-2026): display-only helpers ── */

test('card totals sum only the figures shown; none set is null (Target not set), never ₹0', () => {
    const state = seedStoreTargets(BRANCHES, { rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: '100000.0000' },
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: '9.0000' },
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: '12.0000' },
        { branch_id: 2, head_slug: 'diamond', method: 'ratio_of_total_sale', param: '10.0000' },
        { branch_id: 2, head_slug: 'kitty', method: 'absolute', param: '0.0000' },
    ] });
    const totals = storeTotals(BRANCHES, state);
    assert.deepEqual(totals.sale, { sum: 100000, count: 1, of: 2 });
    /* Tier 1 is the headline; QA2's % tier has no sale target to resolve against. */
    assert.deepEqual(totals.diamond, { sum: 9000, count: 1, of: 2 });
    assert.deepEqual(totals.antique, { sum: null, count: 0, of: 2 }, 'no antique target anywhere is missing, not ₹0');
    assert.deepEqual(totals.kitty, { sum: 0, count: 1, of: 2 }, 'a real ₹0 target stays 0');
    assert.equal(storeHeadRupees(state[2], 'diamond'), null);
    assert.equal(storeTierRupees(state[1], { method: 'ratio_of_total_sale', param: '12.5' }), 12500);
    assert.equal(storeTierRupees(state[1], { method: 'absolute', param: '' }), null);
});

test('a card is marked edited only when its own showroom changed', () => {
    const baseline = seedStoreTargets(BRANCHES, { rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: '9.0000' }] });
    const draft = { ...baseline, 2: { ...baseline[2], sale: '5' } };
    assert.equal(storeEntryChanged(draft, baseline, 1), false, '"9.0000" and 9 are the same value');
    assert.equal(storeEntryChanged(draft, baseline, 2), true);
});

test('RSO card figures: salary × multiple, Collection as ₹, totals over the rows on screen', () => {
    const rows = [
        seedRsoRow({ emp_code: '1', rso_key: 'E:1', salary: '20000.00', heads: { sale: { multiple: '10.0000' }, collection: { param: '5000' } } }),
        seedRsoRow({ emp_code: '2', rso_key: 'E:2', salary: '', heads: { sale: { multiple: '8' } } }),
    ];
    assert.equal(rsoHeadRupees(rows[0], 'sale'), 200000);
    assert.equal(rsoHeadRupees(rows[1], 'sale'), null, 'no salary: the ₹ target is unknown, not ₹0');
    const totals = rsoTotals(rows);
    assert.deepEqual(totals.salary, { sum: 20000, count: 1, of: 2 });
    assert.deepEqual(totals.sale, { sum: 200000, count: 1, of: 2 });
    assert.deepEqual(totals.collection, { sum: 5000, count: 1, of: 2 });
    assert.deepEqual(totals.kitty, { sum: null, count: 0, of: 2 });
});

test('reference actuals come from the dashboard reply and a missing actual stays null', () => {
    const dashboard = {
        stores: [
            { branch_id: 1, coverage_state: 'data_present', active_since: '2019-04-01', heads: { sale: { actual: 5000 }, diamond: { actual: null }, kitty: { actual: 0 } } },
            { branch_id: 2, coverage_state: 'not_open', active_since: '2026-08-15', heads: { sale: { actual: null } } },
        ],
        rsos: [{ rso_key: 'E:1', heads: { sale: { actual: 700 } } }],
    };
    const stores = storeActualsFrom(dashboard);
    assert.deepEqual(stores.get(1), { sale: 5000, diamond: null, antique: null, kitty: 0, state: 'data_present', activeSince: '2019-04-01' });
    assert.equal(stores.get(2).state, 'not_open');
    assert.deepEqual(rsoActualsFrom(dashboard).get('E:1'), { sale: 700, diamond: null, antique: null, kitty: null, collection: null });
    assert.equal(storeActualsFrom(null).size, 0);
    assert.equal(sameMonthLastYear('2026-09'), '2025-09');
    /* N18 opened 15-Aug-2026: trading in August and after, not in July. */
    assert.equal(tradingState('2026-08-15', '2026-08'), 'trading');
    assert.equal(tradingState('2026-08-15', '2026-07'), 'not_open');
    assert.equal(tradingState(null, '2026-09'), 'registered');
    assert.equal(tradingState(undefined, '2026-09'), 'unknown');
});

test('read mode shows a saved rate exactly: no rounding, only trailing zeros trimmed, never 0 for a non-zero rate', () => {
    /* Owner screenshot, 24-Sep-2026: 0.015 read as 0.01%, 0.0001 as 0%. */
    const saved = { '0.015': '0.015', '0.025': '0.025', '0.0001': '0.0001', '0.0005': '0.0005', '12.5': '12.5', '28.5': '28.5',
        '12.50000000': '12.5', '0.00010000': '0.0001', 140000000: '14,00,00,000', '2000.5': '2,000.5', 0: '0', '-1': '−1', 1e-7: '0.0000001' };
    for (const [input, expected] of Object.entries(saved)) assert.equal(exactNumberText(input), expected, `${input}`);
    assert.equal(exactNumberText(0.0005), '0.0005');
    assert.equal(exactNumberText(''), null, 'blank is missing, not 0');
    assert.equal(exactNumberText('abc'), null);
});

test('read-mode slabs follow the payout engine: ascending threshold (highest met pays), blanks last, entry index kept', () => {
    const slabs = [{ threshold_pct: '27' }, { threshold_pct: '28.5' }, { threshold_pct: '33' }, { threshold_pct: '0' }, { threshold_pct: '' }];
    assert.deepEqual(slabsByThreshold(slabs).map(({ row, index }) => [row.threshold_pct, index]), [['0', 3], ['27', 0], ['28.5', 1], ['33', 2], ['', 4]]);
    /* Scoring payout tiers: ascending "up to %", the blank top band (∞) last. */
    assert.deepEqual(payoutTiersInOrder([{ up_to_pct: null }, { up_to_pct: 90 }, { up_to_pct: '124.99' }]).map(({ index }) => index), [1, 2, 0]);
});

test('owner decision 24-Sep-2026: on save every ladder is put in threshold order, ties in entry order, blanks last', () => {
    const slabs = {
        sale: [{ threshold_pct: '80', rate: '2000' }, { threshold_pct: '0', rate: '1000' }, { threshold_pct: '125', rate: '6000' }, { threshold_pct: '100', rate: '4000' }],
        diamond: [{ threshold_pct: 10, rate: 'a' }, { threshold_pct: '', rate: 1 }, { threshold_pct: 10, rate: 'b' }, { threshold_pct: 5, rate: 'c' }],
        kitty: [],
    };
    const sorted = slabLaddersForSave(slabs);
    assert.deepEqual(sorted.sale.map((row) => row.threshold_pct), ['0', '80', '100', '125']);
    assert.deepEqual(sorted.diamond.map((row) => row.rate), ['c', 'a', 'b', 1], 'equal thresholds keep their entry order; a blank threshold goes last');
    assert.deepEqual(sorted.kitty, []);
    assert.deepEqual(slabs.sale.map((row) => row.threshold_pct), ['80', '0', '125', '100'], 'the draft passed in is not mutated');
    /* The payload then numbers the rungs as the screen does. */
    const config = buildStaffIncentiveConfig({ slabs: { ...sorted, antique: [] } }, { staff_class: 'store_manager', config_version: 'v1' });
    assert.deepEqual(config.slabs.sale.map((row) => row.rate), ['1000', '2000', '4000', '6000']);
    assert.deepEqual(payoutTiersForSave([{ up_to_pct: null, payout_pct: 120 }, { up_to_pct: 124.99 }, { up_to_pct: '90' }]).map((row) => row.up_to_pct), ['90', 124.99, null]);
});
