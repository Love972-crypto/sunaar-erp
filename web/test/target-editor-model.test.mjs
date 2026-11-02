import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    activeWeightTotal, blankStoreBranch, buildKittyPayload, buildRsoPayload, buildScoringConfig, buildStaffIncentiveConfig,
    TARGET_REASON_MAX, buildStoreRows, fieldId, isMonthKey, isStaleSave, kittyFieldForServerError, kittyFingerprint, monthSpan, previousMonthKey,
    payoutBreakdownGap, payoutReportCsv, payoutShowroomRows, payoutTargetText,
    payoutBillList, payoutBillRule, payoutBillSummary, payoutHeadNotes, payoutPartRs, payoutPlanNote, payoutShareHeads, payoutShareText,
    payoutUndoFinalizeText, reasonRefusal, reviewRsoRows, reviewScoring, reviewStaffIncentive, reviewStoreTargets, rsoDraftKey, rsoFieldForServerError, rsoRowFingerprint,
    scoringFieldForServerError, scoringFingerprint, seedKittyCutoffs, seedRsoRow, seedScoring, seedStaffIncentive, seedStoreTargets,
    staffFieldForServerError, staffFingerprint, storeFieldForServerError, storeFingerprint, validateBackfillRange, validateKittyCutoffs,
    rsoActualsFrom, rsoHeadRupees, rsoTotals, sameMonthLastYear, storeActualsFrom, storeEntryChanged, storeHeadRupees, storeTierRupees,
    storeTotals, tradingState, exactNumberText, slabsByThreshold, payoutTiersInOrder, slabLaddersForSave, payoutTiersForSave,
} from '../src/pages/targets/targetEditorModel.js';
import { reviewRsoIncentive, seedRsoIncentive, specialTagReportCsv, validateRsoIncentive } from '../src/pages/targets/rsoIncentiveModel.js';
import { payoutRs } from '../src/pages/targets/payoutRowFace.js';
import { getApiErrorMessage } from '../src/utils/errorText.js';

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

test('RSO removal version survives the editor without changing target amounts or ordinary save payloads', () => {
    const loaded = seedRsoRow({ emp_code: '101', rso_key: 'E:101', removal_version: 'version-1',
        salary: '20000', heads: { sale: { multiple: '5' } } });
    assert.equal(loaded.removal_version, 'version-1');
    assert.equal(rsoRowFingerprint({ ...loaded, removal_version: 'version-2' }), rsoRowFingerprint(loaded));
    const [payload] = buildRsoPayload([loaded]);
    assert.equal(payload.salary, 20000);
    assert.equal(payload.heads[0].multiple, 5);
    assert.equal(Object.hasOwn(payload, 'removal_version'), false);
    assert.equal(seedRsoRow({ heads: {} }).removal_version, undefined);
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
        gates: [],
    });
    assert.equal('expected_version' in buildStaffIncentiveConfig(draft, { staff_class: 'floor_manager' }), false);
    assert.equal(buildStaffIncentiveConfig(draft, null).staff_class, null);
});

test('staff gates: seed, dirty fingerprint and save preserve all rule choices and an explicitly empty list', () => {
    const loaded = { staff_class: 'floor_manager', config_version: 'gates-v1', slabs: {}, gates: [{
        head_slug: 'kitty', gate_metric: 'collection', gate_category: null,
        threshold_pct: '90.00000000', slabs_down: 2, direction: 'up',
    }] };
    const draft = seedStaffIncentive(loaded);
    const same = structuredClone(draft);
    same.gates[0].threshold_pct = 90;
    same.gates[0].slabs_down = '2.0';
    assert.equal(staffFingerprint(same), staffFingerprint(draft));
    for (const patch of [{ threshold_pct: 100 }, { slabs_down: 1 }, { direction: 'down' },
        { head_slug: 'sale' }, { gate_metric: 'store_total_sale' }, { gate_category: 'pjws' }]) {
        const edited = structuredClone(draft);
        Object.assign(edited.gates[0], patch);
        assert.notEqual(staffFingerprint(edited), staffFingerprint(draft), JSON.stringify(patch));
    }
    assert.deepEqual(buildStaffIncentiveConfig(draft, loaded).gates, [{
        head_slug: 'kitty', gate_metric: 'collection', gate_category: null,
        threshold_pct: '90', slabs_down: '2', direction: 'up',
    }]);
    const empty = { ...draft, gates: [] };
    assert.notEqual(staffFingerprint(empty), staffFingerprint(draft));
    assert.deepEqual(buildStaffIncentiveConfig(empty, loaded).gates, []);
    assert.equal(buildStaffIncentiveConfig(empty, loaded).expected_version, 'gates-v1');
});

test('staff gates: invalid choices and incomplete shifts block saving; negative thresholds require review', () => {
    const draft = seedStaffIncentive({ slabs: {}, gates: [{ head_slug: 'kitty', gate_metric: 'store_category_sale',
        gate_category: '', threshold_pct: '', slabs_down: 1.5, direction: 'sideways' }] });
    let review = reviewStaffIncentive(draft);
    assert.deepEqual(Object.keys(review.errors), ['staff-gate-0-direction', 'staff-gate-0-category', 'staff-gate-0-threshold', 'staff-gate-0-slabs']);
    Object.assign(draft.gates[0], { direction: 'up', gate_category: 'pjws', threshold_pct: -5, slabs_down: 2 });
    review = reviewStaffIncentive(draft);
    assert.deepEqual(review.errors, {});
    assert.equal(review.warnings[0].id, 'staff-gate-0-threshold');
    draft.gates[0].slabs_down = 0;
    assert.equal(reviewStaffIncentive(draft).errors['staff-gate-0-slabs'], 'Enter 1 or more.');
    draft.gates[0].head_slug = 'gold-plain'; draft.gates[0].gate_metric = 'unknown';
    assert.ok(reviewStaffIncentive(draft).errors['staff-gate-0-head']);
    assert.ok(reviewStaffIncentive(draft).errors['staff-gate-0-metric']);
    for (const [field, suffix] of Object.entries({ head_slug: 'head', gate_metric: 'metric', gate_category: 'category',
        direction: 'direction', threshold_pct: 'threshold', slabs_down: 'slabs' })) {
        assert.equal(staffFieldForServerError({ list: 'gates', row: 2, field }), `staff-gate-1-${suffix}`);
    }
    assert.equal(staffFieldForServerError({ list: 'gates', row: 0, field: 'threshold_pct' }), null);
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

/* ─── payout: the October-2026 options (owner 9-Oct-2026) ─────────────
   A month can pick the Diamond / Antique slab by SHOWROOM SHARE and can pay
   a flat "Kitty on bill" amount for each qualifying sale bill. The head
   shapes below are the engine's contract (the heads of an RSO payout row);
   the figures are the owner's worked examples. */

/* The page's own head lists, read from its source: the head bars, the
   showroom split and the CSV columns all come from them. */
const payoutPageSource = readFileSync(new URL('../src/pages/targets/RsoIncentivePayout.jsx', import.meta.url), 'utf8');
const pageHeadDefs = (name) => [...new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`).exec(payoutPageSource)[1]
    .matchAll(/\{ key: '([^']+)', label: '([^']+)', tone: '([^']+)' \}/g)].map(([, key, label, tone]) => ({ key, label, tone }));
const RSO_HEADS = pageHeadDefs('HEAD_DEFS_RSO');

const SHARE_HEAD = {
    basis: 'showroom_share', share_pct: 10.4, share_actual: 1040000, share_total: 10000000, actual: 400000,
    slab_no: 3, slab_rate: 0.8, slab_down: 0, gates: [], slab_pay: 3200, tag_bonus_pay: 500, special_sale: 0, special_pay: 0, total: 3700,
};
const OWN_TARGET_HEAD = {
    target: 500000, actual: 400000, achievement_pct: 80, slab_rate: 0.5, slab_down: 0, gates: [],
    slab_pay: 2000, tag_bonus_pay: 0, special_sale: 0, special_pay: 0, total: 2000,
};
/* Owner 9-Oct-2026: a bill's amount is shared equally between the RSOs who
   sold on it. Bill 1024 (Gold Plain, ₹25) was sold by two RSOs, so this RSO's
   part is ₹12.50. `pay` is the RSO's rupees by rate class, `rate` the bill's
   full amount, `rsos` how many RSOs share it (sent only for two or more) and
   `amount` this RSO's own part. */
const BILL_HEAD = {
    bills: 3, min_share_pct: 50,
    counts: { gold_plain: 1, antique: 1, diamond: 1 },
    amounts: { gold_plain: 25, antique: 50, diamond: 100 },
    pay: { gold_plain: 12.5, antique: 50, diamond: 100 },
    total: 162.5,
    list: [
        { invno: '1016', showroom: 'QA1', date: '2026-10-03', bill_value: 100000, kitty_amount: 61000, share_pct: 61, mix: 'gold_plain+diamond+antique', paid_as: 'antique', rate: 50, amount: 50 },
        { invno: '1017', showroom: 'QA1', date: '2026-10-04', bill_value: 80000, kitty_amount: 40000, share_pct: 50, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 },
        { invno: '1024', showroom: 'QA2', date: '2026-10-11', bill_value: 100000, kitty_amount: 50000, share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 },
    ],
};
/* The rule is on, the RSO has no qualifying bill: the head is still sent. */
const NO_BILL_HEAD = { bills: 0, min_share_pct: 50, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
    pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [] };
/* The head as it was built before the split (never released): the whole
   amount went to one RSO, so there was no `pay`, no `rate` and no `rsos`, and
   a bill sold by two people only said `shared`. */
const UNSPLIT_BILL_HEAD = {
    bills: 3, min_share_pct: 50,
    counts: { gold_plain: 1, antique: 1, diamond: 1 },
    amounts: { gold_plain: 25, antique: 50, diamond: 100 },
    total: 175,
    list: [
        { invno: '1016', showroom: 'QA1', date: '2026-10-03', bill_value: 100000, kitty_amount: 61000, share_pct: 61, mix: 'gold_plain+diamond+antique', paid_as: 'antique', amount: 50 },
        { invno: '1017', showroom: 'QA1', date: '2026-10-04', bill_value: 80000, kitty_amount: 40000, share_pct: 50, mix: 'diamond', paid_as: 'diamond', amount: 100 },
        { invno: '1024', showroom: 'QA2', date: '2026-10-11', bill_value: 100000, kitty_amount: 50000, share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', amount: 25, shared: true },
    ],
};
/* Owner 10-Oct-2026: the month's rule says what the Kitty share is measured
   against, the bill's MRP with tax or its final sale price with tax. The
   engine names it on the head, right after min_share_pct, ONLY when it is
   MRP; every head above has no such key and is the released head. The same
   three bills on MRP: their bill_value and share_pct are then on MRP. */
const MRP_BILL_HEAD = {
    bills: 3, min_share_pct: 50, base: 'mrp_with_tax',
    counts: { gold_plain: 1, antique: 1, diamond: 1 },
    amounts: { gold_plain: 25, antique: 50, diamond: 100 },
    pay: { gold_plain: 12.5, antique: 50, diamond: 100 },
    total: 162.5,
    list: BILL_HEAD.list,
};
/* The draw bill the owner sent on 10-Oct-2026, one Gold Plain piece: Draw
   discount ₹70,000, MRPWITHTAX 80,335.85, FINALSALEPRICEWITHTAX 10,336 (the
   report row). The bill number, showroom and day are made up. The engine
   sends the bill's value and the Kitty share of it on the head's base. */
const DRAW_BILL = { invno: '3001', showroom: 'QA1', date: '2026-10-08', kitty_amount: 70000, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 };
const DRAW_BILL_ON_MRP = { ...DRAW_BILL, bill_value: 80335.85, share_pct: 87.13 };
const DRAW_BILL_ON_FINAL_PRICE = { ...DRAW_BILL, bill_value: 10336, share_pct: 677.24 };

test('owner 9-Oct-2026: the RSO payout lists Kitty on bill after Kitty, the staff tabs do not, and the CSV carries its column', () => {
    assert.deepEqual(RSO_HEADS.map((head) => head.key), ['diamond', 'antique', 'kitty', 'kitty_bill', 'collection', 'special_other']);
    assert.equal(RSO_HEADS[3].label, 'Kitty on bill');
    assert.ok(RSO_HEADS.every((head) => /^var\(--[a-z-]+\)$/.test(head.tone)), 'a head bar is toned by a theme token, never a literal colour');
    assert.deepEqual(pageHeadDefs('HEAD_DEFS_STAFF').map((head) => head.key), ['sale', 'diamond', 'antique', 'kitty']);

    const rows = [
        { emp_code: '0012', name: 'Synthetic A', branch_code: 'QA1', branch_id: 1, total: 3862.5, heads: { diamond: SHARE_HEAD, kitty_bill: BILL_HEAD } },
        { emp_code: '77', name: 'Synthetic B', branch_code: 'QA1', branch_id: 1, total: 0, heads: { kitty_bill: NO_BILL_HEAD } },
    ];
    const meta = { report: 'RSO incentive payout', generatedAt: '2026-10-09T04:18:00.000Z', coverage: '2 RSOs' };
    const lines = payoutReportCsv({ rows, headDefs: RSO_HEADS, meta: { ...meta, notes: payoutHeadNotes(rows, RSO_HEADS) } }).csv.split('\n');
    const header = lines.indexOf('Emp Code,Name,Showroom,Diamond (₹),Antique / PJWS (₹),Kitty (₹),Kitty on bill (₹),Collection (₹),Special (other) (₹),Incentive Total (₹)');
    assert.ok(header > 0 && lines[header - 1] === '', 'the head columns follow the page\'s head list, Kitty on bill right after Kitty');
    /* The file's rupee columns are whole rupees, this head like every other:
       ₹162.50 on bills reads 163 and the ₹3,862.50 total 3863. The paise are
       on the page, in the head's own bill list. */
    assert.equal(lines[header + 1], '"=""0012""",Synthetic A,QA1,3700,0,0,163,0,0,3863');
    assert.equal(lines[header + 2], '"=""77""",Synthetic B,QA1,0,0,0,0,0,0,0', 'rule on and no qualifying bill is a real ₹0');

    /* The report block says, in one sentence each, what the two new figures are. */
    assert.deepEqual(payoutShareHeads(rows, RSO_HEADS), ['Diamond']);
    assert.equal(payoutBillRule(rows), BILL_HEAD);
    assert.ok(lines.includes('# Showroom share,"Diamond: the slab is picked by showroom share (the category\'s sale ÷ the total sale of the showroom the RSO sold in), and the slab % is paid on the RSO\'s own sale."'));
    /* Owner 9-Oct-2026: the amount is shared equally between the RSOs on the bill, no longer credited to one of them. */
    assert.ok(lines.includes('# Kitty on bill,"A flat amount for each sale bill on which Kitty (SLS + Draw discount) is 50% or more of the bill value, shared equally between the RSOs who sold on the bill."'));
    assert.equal(lines.some((line) => /sold the most|credited to/.test(line)), false);
    assert.ok(lines.indexOf('# Rows,2') > lines.findIndex((line) => line.startsWith('# Kitty on bill,')), 'the notes sit inside the report block, above the row count');
    /* The page's own download hands these notes to the same report block. */
    /* Owner 22-Oct-2026: the block is built once (reportMeta) for the CSV and the Excel's Report info sheet, and the
       CSV takes it exactly as before. */
    assert.match(payoutPageSource, /const reportMeta = \(rowsAll\) => \{[\s\S]*?notes: \[[\s\S]*?\.\.\.payoutHeadNotes\(rowsAll, headDefs\),[\s\S]*?\]\s*\};\s*\};/);
    assert.match(payoutPageSource, /payoutReportCsv\(\{ rows: rowsAll, headDefs: csvHeadDefs, meta: reportMeta\(rowsAll\) \}\);\s*downloadCsv\(/);

    /* Both heads on showroom share are named together; a rule whose share was not sent is not given a number. */
    const both = [{ heads: { diamond: SHARE_HEAD, antique: { ...SHARE_HEAD, share_pct: 28.5 }, kitty_bill: { bills: 1, total: 25 } } }];
    assert.deepEqual(payoutShareHeads(both, RSO_HEADS), ['Diamond', 'Antique / PJWS']);
    const bothNotes = Object.fromEntries(payoutHeadNotes(both, RSO_HEADS));
    assert.match(bothNotes['Showroom share'], /^Diamond and Antique \/ PJWS: the slab is picked by showroom share /);
    assert.match(bothNotes['Kitty on bill'], /is the set share or more of the bill value,/);

    /* An older month uses neither option: the file gains no note, and the new
       column is ₹0 for everyone, like any head a person has no line for. */
    const older = [{ emp_code: '0012', name: 'Synthetic A', branch_code: 'QA1', branch_id: 1, total: 2000, heads: { diamond: OWN_TARGET_HEAD } }];
    assert.deepEqual(payoutHeadNotes(older, RSO_HEADS), []);
    assert.deepEqual(payoutShareHeads(older, RSO_HEADS), []);
    assert.equal(payoutBillRule(older), null);
    assert.deepEqual(payoutHeadNotes(null, RSO_HEADS), []);
    const olderLines = payoutReportCsv({ rows: older, headDefs: RSO_HEADS, meta: { ...meta, notes: payoutHeadNotes(older, RSO_HEADS) } }).csv.split('\n');
    assert.equal(olderLines.some((line) => /^# (Showroom share|Kitty on bill),/.test(line)), false);
    assert.ok(olderLines.includes('"=""0012""",Synthetic A,QA1,2000,0,0,0,0,0,2000'));
});

test('owner 16-Oct-2026: a month whose negative Kitty cycle carries prints the Kitty head as paid, with no cut column and no new note', () => {
    /* The owner's Table 2: ₹0 + ₹0 + ₹120. The file's Kitty column is the head's total, as for every month;
       it has no cut or negative column, so a carry month cannot print a cut it did not make. */
    const kitty = { target: 120000, actual: 32000, net_value: 4000, achievement_pct: 26.7, pay: 120, negative_cut: 0, total: 120, periods_count: 3, negative_basis: 'carry_next_period', carry_dropped: 0,
        periods: [{ no: 1, total: 0, final_value: -2000 }, { no: 2, total: 0, final_value: -6000 }, { no: 3, total: 120, final_value: 4000 }] };
    const rows = [{ emp_code: '0012', name: 'Synthetic A', branch_code: 'QA1', branch_id: 1, total: 120, heads: { kitty } }];
    const meta = { report: 'RSO incentive payout', generatedAt: '2026-10-16T04:18:00.000Z', coverage: '1 RSO' };
    const lines = payoutReportCsv({ rows, headDefs: RSO_HEADS, meta: { ...meta, notes: payoutHeadNotes(rows, RSO_HEADS) } }).csv.split('\n');
    const header = lines.indexOf('Emp Code,Name,Showroom,Diamond (₹),Antique / PJWS (₹),Kitty (₹),Kitty on bill (₹),Collection (₹),Special (other) (₹),Incentive Total (₹)');
    assert.ok(header > 0, 'the columns are the released columns');
    assert.equal(lines[header + 1], '"=""0012""",Synthetic A,QA1,0,0,120,0,0,0,120');
    assert.deepEqual(payoutHeadNotes(rows, RSO_HEADS), []);
    assert.equal(lines.some((line) => /cut|carr/i.test(line)), false);
    /* Owner 16-Oct-2026, 09:05: the last cycle's negative is cut at the Deduct % (their −9,000 → −₹900). The Kitty
       column is still the head's total, as a Fixed % cut prints it, and the file gains no column or note. */
    const cut = { ...kitty, actual: 24000, net_value: -9000, achievement_pct: 20, pay: 0, negative_cut: 900, total: -900, carry_dropped: -9000,
        periods: [{ no: 1, total: 0, final_value: -2000 }, { no: 2, total: 0, final_value: -6000 }, { no: 3, negative_cut: 900, cut_rate: 10, total: -900, final_value: -9000 }] };
    const cutRows = [...rows, { emp_code: '0013', name: 'Synthetic B', branch_code: 'QA1', branch_id: 1, total: -900, heads: { kitty: cut } }];
    const cutLines = payoutReportCsv({ rows: cutRows, headDefs: RSO_HEADS, meta: { ...meta, notes: payoutHeadNotes(cutRows, RSO_HEADS) } }).csv.split('\n');
    const { negative_basis: _basis, carry_dropped: _dropped, ...fixed } = cut;
    const fixedRows = [...rows, { emp_code: '0013', name: 'Synthetic B', branch_code: 'QA1', branch_id: 1, total: -900, heads: { kitty: fixed } }];
    assert.deepEqual(cutLines, payoutReportCsv({ rows: fixedRows, headDefs: RSO_HEADS, meta: { ...meta, notes: payoutHeadNotes(fixedRows, RSO_HEADS) } }).csv.split('\n'));
    assert.equal(cutLines[cutLines.indexOf(lines[header]) + 2], '"=""0013""",Synthetic B,QA1,0,0,-900,0,0,0,-900');
    assert.deepEqual(payoutHeadNotes(cutRows, RSO_HEADS), []);
});

test('owner 9-Oct-2026: Kitty on bill joins each showroom split and the breakdown still adds up to the grand total', () => {
    const headKeys = RSO_HEADS.map((head) => head.key);
    /* QA-2 is the other RSO on bill 1024 (owner 9-Oct-2026: an equal part
       each): the two ₹12.50 parts are the bill's ₹25 again in the split of
       the showroom both are counted at. */
    const otherHalf = { ...NO_BILL_HEAD, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 12.5, antique: 0, diamond: 0 }, total: 12.5 };
    const rows = [
        payoutRow('QA-1', 1, 'QA1', 3862.5, { diamond: SHARE_HEAD, kitty_bill: BILL_HEAD }),
        payoutRow('QA-2', 1, 'QA1', 12.5, { kitty_bill: otherHalf }),
        payoutRow('QA-3', 2, 'QA2', 0, { kitty_bill: NO_BILL_HEAD }),                                              // rule on, no qualifying bill
        payoutRow('QA-4', null, null, 100, { kitty_bill: { ...NO_BILL_HEAD, bills: 1, total: 100 } }),             // no showroom on the record
        payoutRow('QA-5', 9, 'OLD9', 1250, { kitty: { total: 1200 }, kitty_bill: { ...NO_BILL_HEAD, bills: 2, total: 50 } }), // off the roster
    ];
    const out = payoutShowroomRows(rows, { branches: ROSTER, branchMap: rosterMap, headKeys });

    assert.deepEqual(out.showrooms.map((entry) => [entry.code, entry.total, entry.heads]), [
        ['QA1', 3875, { diamond: 3700, kitty_bill: 175 }],
        ['OLD9', 1250, { kitty: 1200, kitty_bill: 50 }],
        ['QA2', 0, { kitty_bill: 0 }],
        ['QA3', 0, {}],
    ]);
    assert.deepEqual({ total: out.unassigned.total, heads: out.unassigned.heads }, { total: 100, heads: { kitty_bill: 100 } });
    /* Before scoring a row's total is the sum of its heads, so each split adds up to its showroom. */
    for (const entry of [...out.showrooms, out.unassigned]) {
        assert.equal(Object.values(entry.heads).reduce((sum, value) => sum + value, 0), entry.total, entry.code);
    }
    assert.equal(out.showroomTotal, 5125);
    assert.equal(out.unassignedTotal, 100);
    assert.equal(out.total, 5225);
    /* The engine's grand total is the sum of the same rows. */
    const grand = rows.reduce((sum, row) => sum + row.total, 0);
    assert.equal(grand, 5225);
    assert.equal(payoutBreakdownGap(grand, out), 0);
    assert.equal(payoutBreakdownGap(grand + 175, out), 175, 'a grand total that left the new head out of the rows would be reported');

    /* An older month has no such head on any row, so no showroom split gains a line. */
    const older = rows.map(({ heads: { kitty_bill: _dropped, ...heads }, ...row }) => ({ ...row, heads }));
    const olderOut = payoutShowroomRows(older, { branches: ROSTER, branchMap: rosterMap, headKeys });
    assert.equal([...olderOut.showrooms, olderOut.unassigned].some((entry) => 'kitty_bill' in entry.heads), false);
    assert.deepEqual(olderOut.showrooms[0].heads, { diamond: 3700 });
});

test('owner 9-Oct-2026: a showroom-share head reads from the share in full rupees, and a missing figure is a word', () => {
    assert.equal(payoutShareText(SHARE_HEAD, 'Diamond', payoutRs),
        'showroom share 10.4% (Diamond ₹10,40,000 of total sale ₹1,00,00,000) · own sale ₹4,00,000');
    /* One step under a slab: the share is printed as the engine sent it, never rounded up to the slab. */
    assert.equal(payoutShareText({ ...SHARE_HEAD, share_pct: 8.99, share_actual: 899000 }, 'Diamond', payoutRs),
        'showroom share 8.99% (Diamond ₹8,99,000 of total sale ₹1,00,00,000) · own sale ₹4,00,000');
    assert.equal(payoutShareText({ ...SHARE_HEAD, share_pct: 9, share_actual: 900000 }, 'Diamond', payoutRs),
        'showroom share 9% (Diamond ₹9,00,000 of total sale ₹1,00,00,000) · own sale ₹4,00,000');
    /* An RSO who sold in two showrooms: the pooled showrooms are named, the way the gate notes name them. */
    assert.equal(payoutShareText({ ...SHARE_HEAD, share_pct: 12.66, share_actual: 1900000, share_total: 15000000 }, 'Diamond', payoutRs, 'QA1 + QA2'),
        'showroom share (QA1 + QA2) 12.66% (Diamond ₹19,00,000 of total sale ₹1,50,00,000) · own sale ₹4,00,000');
    /* No showroom sale: the share is unknown and has its own wording; the RSO's own sale is still shown. */
    assert.equal(payoutShareText({ ...SHARE_HEAD, share_pct: null, share_actual: 0, share_total: 0 }, 'Antique / PJWS', payoutRs),
        'showroom share not available (no showroom sale) · own sale ₹4,00,000');
    assert.equal(payoutShareText({ ...SHARE_HEAD, share_pct: null }, 'Diamond', payoutRs, 'QA1 + QA2'),
        'showroom share (QA1 + QA2) not available (no showroom sale) · own sale ₹4,00,000');
    /* A real zero is ₹0; a figure that was not sent is never ₹0. */
    assert.equal(payoutShareText({ basis: 'showroom_share', share_pct: 0, share_actual: 0, share_total: 500000, actual: 0 }, 'Diamond', payoutRs),
        'showroom share 0% (Diamond ₹0 of total sale ₹5,00,000) · own sale ₹0');
    const bare = payoutShareText({ basis: 'showroom_share', share_pct: 9 }, 'Diamond', payoutRs);
    assert.equal(bare, 'showroom share 9% (Diamond not reported of total sale not reported) · own sale not reported');
    assert.equal(/₹\s?0(?![\d,.])/.test(bare), false);
    assert.equal(payoutShareText(undefined, 'Diamond', payoutRs), 'showroom share not available (no showroom sale) · own sale not reported');
    /* Only a number is a figure: a blank string or a flag is never read as 0. */
    assert.equal(payoutShareText({ basis: 'showroom_share', share_pct: ' ', actual: false }, 'Diamond', payoutRs),
        'showroom share not available (no showroom sale) · own sale not reported');
});

test('owner 9-Oct-2026: Kitty on bill says what each rate class earned the RSO and lists each bill with the RSO\'s own part', () => {
    /* A class, its bills and its amount are one group held by no-break spaces,
       so a phone line breaks at a " · " and never between "Diamond 3 bills"
       and "₹300". */
    const group = (text) => text.replace(/ /g, '\u00a0');
    /* The owner's example: "Diamond 1 bill ₹100 · Gold Plain 1 bill ₹12.50". */
    assert.equal(payoutBillSummary(BILL_HEAD),
        ['3 bills with Kitty at 50% or more of the bill', group('Diamond 1 bill ₹100'), group('Antique 1 bill ₹50'), group('Gold Plain 1 bill ₹12.50')].join(' · '));
    /* The line and the list say the same rupees as the head's amount. */
    assert.equal(Object.values(BILL_HEAD.pay).reduce((sum, pay) => sum + pay, 0), BILL_HEAD.total);
    assert.equal(BILL_HEAD.list.reduce((sum, bill) => sum + bill.amount, 0), BILL_HEAD.total);
    /* Only a class that earned is named; one bill is "1 bill". */
    assert.equal(payoutBillSummary({ ...NO_BILL_HEAD, bills: 1, counts: { gold_plain: 0, antique: 0, diamond: 1 }, pay: { gold_plain: 0, antique: 0, diamond: 100 }, total: 100 }),
        ['1 bill with Kitty at 50% or more of the bill', group('Diamond 1 bill ₹100')].join(' · '));
    /* Three Gold Plain bills, one of them sold with another RSO (₹25 + ₹25 +
       ₹12.50), and two Diamond bills. The figure is what the RSO earned;
       count × rate (3 × ₹25 = ₹75) would overstate it, so it is never shown. */
    const mixed = payoutBillSummary({ ...NO_BILL_HEAD, bills: 5, min_share_pct: 62.5, counts: { gold_plain: 3, antique: 0, diamond: 2 },
        pay: { gold_plain: 62.5, antique: 0, diamond: 200 }, total: 262.5 });
    assert.equal(mixed, ['5 bills with Kitty at 62.5% or more of the bill', group('Diamond 2 bills ₹200'), group('Gold Plain 3 bills ₹62.50')].join(' · '));
    assert.doesNotMatch(mixed, /×|₹75|₹25/);
    /* ₹25 between three RSOs is ₹8.33 each: the paise are shown, never a whole rupee. */
    assert.equal(payoutBillSummary({ ...NO_BILL_HEAD, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 8.33, antique: 0, diamond: 0 }, total: 8.33 }),
        ['1 bill with Kitty at 50% or more of the bill', group('Gold Plain 1 bill ₹8.33')].join(' · '));
    /* A rate the admin set to ₹0 is a real zero. */
    assert.equal(payoutBillSummary({ ...NO_BILL_HEAD, bills: 1, counts: { gold_plain: 0, antique: 1, diamond: 0 } }),
        ['1 bill with Kitty at 50% or more of the bill', group('Antique 1 bill ₹0')].join(' · '));
    assert.equal(payoutBillSummary(NO_BILL_HEAD), 'no qualifying bill');
    /* Figures the engine did not send are words, never ₹0, and are not worked
       out here from the rate. Only the class and its bills are held together,
       so the words can wrap on a phone. */
    assert.equal(payoutBillSummary({ total: 0 }), 'bills not reported');
    assert.equal(payoutBillSummary(undefined), 'bills not reported');
    assert.equal(payoutBillSummary({ bills: 2, counts: { diamond: 2 }, amounts: { diamond: 100 } }),
        `2 bills with Kitty at the set share or more of the bill · ${group('Diamond 2 bills')} amount not reported`);
    assert.equal(payoutBillSummary({ ...BILL_HEAD, pay: { diamond: 100, antique: null } }),
        ['3 bills with Kitty at 50% or more of the bill', group('Diamond 1 bill ₹100'), `${group('Antique 1 bill')} amount not reported`, `${group('Gold Plain 1 bill')} amount not reported`].join(' · '));

    const { rows, more } = payoutBillList(BILL_HEAD, payoutRs);
    assert.deepEqual(rows.map((row) => [row.id, row.detail, row.amount]), [
        ['Bill 1016 · QA1 · 3 Oct', 'bill ₹1,00,000 · Kitty ₹61,000 (61%) · Gold Plain + Diamond + Antique → Antique', '₹50'],
        ['Bill 1017 · QA1 · 4 Oct', 'bill ₹80,000 · Kitty ₹40,000 (50%) · Diamond → Diamond', '₹100'],
        /* Sold by two RSOs: the bill's full amount and how it is split, and this RSO's own part as the amount. */
        ['Bill 1024 · QA2 · 11 Oct', 'bill ₹1,00,000 · Kitty ₹50,000 (50%) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs', '₹12.50'],
    ]);
    assert.equal(more, 0);
    assert.equal(new Set(rows.map((row) => row.key)).size, rows.length, 'every listed bill has its own key');

    /* The owner's other examples, each as [the last thing the row says, the RSO's part]. */
    const [, diamondBill, goldPlainBill] = BILL_HEAD.list;
    const lastWords = (bill) => {
        const row = payoutBillList({ bills: 1, list: [bill] }, payoutRs).rows[0];
        return [row.detail.split(' · ').at(-1), row.amount];
    };
    assert.deepEqual(lastWords({ ...goldPlainBill, rsos: 3, amount: 8.33 }), ['₹25 split between 3 RSOs', '₹8.33'], 'three RSOs: ₹8.33 each, never ₹8');
    assert.deepEqual(lastWords({ ...goldPlainBill, rsos: 5, amount: 5 }), ['₹25 split between 5 RSOs', '₹5'], 'five RSOs: ₹5 each, and a whole part stays whole');
    assert.deepEqual(lastWords({ ...diamondBill, rsos: 2, amount: 50 }), ['₹100 split between 2 RSOs', '₹50'], 'a Floor Manager and two RSOs: only the RSOs are counted');
    /* One RSO on the bill (a Floor Manager beside them is not counted): the full amount, and no word about a split. */
    assert.deepEqual(lastWords(diamondBill), ['Diamond → Diamond', '₹100']);
    assert.deepEqual(lastWords({ ...diamondBill, rsos: 1 }), ['Diamond → Diamond', '₹100']);
    /* A split whose full amount was not sent says so, and the part is still shown; a part that was not sent is the page's dash. */
    assert.deepEqual(lastWords({ ...goldPlainBill, rate: undefined }), ['rate not reported, split between 2 RSOs', '₹12.50']);
    assert.deepEqual(lastWords({ ...goldPlainBill, amount: null }), ['₹25 split between 2 RSOs', '—']);

    /* A head from before the split (never released): no `pay`, and `shared`
       where `rsos` now is. Nothing breaks and no figure is made up: each class
       says its amount was not reported, and a row shows the amount as it was
       saved and claims no split. */
    assert.equal(payoutBillSummary(UNSPLIT_BILL_HEAD), ['3 bills with Kitty at 50% or more of the bill',
        `${group('Diamond 1 bill')} amount not reported`, `${group('Antique 1 bill')} amount not reported`, `${group('Gold Plain 1 bill')} amount not reported`].join(' · '));
    const unsplit = payoutBillList(UNSPLIT_BILL_HEAD, payoutRs);
    assert.deepEqual(unsplit.rows.map((row) => [row.id, row.detail, row.amount]), [
        ['Bill 1016 · QA1 · 3 Oct', 'bill ₹1,00,000 · Kitty ₹61,000 (61%) · Gold Plain + Diamond + Antique → Antique', '₹50'],
        ['Bill 1017 · QA1 · 4 Oct', 'bill ₹80,000 · Kitty ₹40,000 (50%) · Diamond → Diamond', '₹100'],
        ['Bill 1024 · QA2 · 11 Oct', 'bill ₹1,00,000 · Kitty ₹50,000 (50%) · Gold Plain + Diamond → Gold Plain', '₹25'],
    ]);
    assert.equal(unsplit.more, 0);
    assert.doesNotMatch(`${payoutBillSummary(UNSPLIT_BILL_HEAD)} ${JSON.stringify(unsplit)}`, /split|another RSO|×|NaN|undefined|₹0(?![\d,.])/);

    /* A bill with only other items on it has an empty mix and is paid at the general rate. */
    const others = payoutBillList({ bills: 1, list: [{ invno: '1021', showroom: 'QA1', date: '2026-10-09', bill_value: 10000, kitty_amount: 6000, share_pct: 60, mix: '', paid_as: 'gold_plain', amount: 25 }] }, payoutRs);
    assert.equal(others.rows[0].detail, 'bill ₹10,000 · Kitty ₹6,000 (60%) · other items only → Gold Plain');

    /* More than 100 bills: the first 100 are listed and the rest are counted, never dropped silently. */
    const hundred = Array.from({ length: 100 }, (_, index) => ({ ...BILL_HEAD.list[1], invno: String(2000 + index) }));
    assert.equal(payoutBillList({ ...BILL_HEAD, bills: 112, list: hundred, list_more: 12 }, payoutRs).more, 12);
    assert.equal(payoutBillList({ ...BILL_HEAD, bills: 112, list: hundred }, payoutRs).more, 12, 'a short list is noticed even without list_more');
    assert.equal(payoutBillList({ ...BILL_HEAD, bills: 100, list: hundred, list_more: 0 }, payoutRs).more, 0);

    /* A bill line with figures missing names them; nothing reads ₹0. */
    const thin = payoutBillList({ bills: 1, list: [{ invno: ' ', showroom: null, date: null, mix: 'diamond', paid_as: null }] }, payoutRs).rows[0];
    assert.deepEqual([thin.id, thin.detail, thin.amount], ['Bill number not recorded', 'bill not reported · Kitty not reported · Diamond → not reported', '—']);
    assert.deepEqual(payoutBillList(NO_BILL_HEAD, payoutRs), { rows: [], more: 0 });
    assert.deepEqual(payoutBillList(undefined, payoutRs), { rows: [], more: 0 });
});

test('owner 10-Oct-2026: a Kitty on bill head on MRP says "of the MRP" and names each bill\'s MRP; a head without the key keeps the released words', () => {
    /* The same grouping as on the released line: a class, its bills and its amount are held by no-break spaces. */
    const group = (text) => text.replaceAll(' ', String.fromCharCode(160));
    const classes = [group('Diamond 1 bill ₹100'), group('Antique 1 bill ₹50'), group('Gold Plain 1 bill ₹12.50')];
    const onMrp = (head) => ({ ...head, base: 'mrp_with_tax' });

    /* The summary line: "… or more of the MRP". Everything after it is what the released line says. */
    assert.equal(payoutBillSummary(MRP_BILL_HEAD), ['3 bills with Kitty at 50% or more of the MRP', ...classes].join(' · '));
    assert.equal(payoutBillSummary(BILL_HEAD), ['3 bills with Kitty at 50% or more of the bill', ...classes].join(' · '));
    assert.equal(payoutBillSummary(MRP_BILL_HEAD), payoutBillSummary(BILL_HEAD).replace('or more of the bill', 'or more of the MRP'));
    /* The words that name the base wrap like any other words; only a class group is held together. */
    const [lead, ...held] = payoutBillSummary(MRP_BILL_HEAD).split(' · ');
    assert.equal(lead.includes(String.fromCharCode(160)), false);
    assert.equal(held.some((part) => part.includes(' ')), false);
    /* The released cases again, on MRP: one bill, a share with a decimal, a part with paise, a rate of ₹0. */
    assert.equal(payoutBillSummary(onMrp({ ...NO_BILL_HEAD, bills: 1, counts: { gold_plain: 0, antique: 0, diamond: 1 }, pay: { gold_plain: 0, antique: 0, diamond: 100 }, total: 100 })),
        ['1 bill with Kitty at 50% or more of the MRP', group('Diamond 1 bill ₹100')].join(' · '));
    const mixed = payoutBillSummary(onMrp({ ...NO_BILL_HEAD, bills: 5, min_share_pct: 62.5, counts: { gold_plain: 3, antique: 0, diamond: 2 },
        pay: { gold_plain: 62.5, antique: 0, diamond: 200 }, total: 262.5 }));
    assert.equal(mixed, ['5 bills with Kitty at 62.5% or more of the MRP', group('Diamond 2 bills ₹200'), group('Gold Plain 3 bills ₹62.50')].join(' · '));
    assert.equal(payoutBillSummary(onMrp({ ...NO_BILL_HEAD, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 8.33, antique: 0, diamond: 0 }, total: 8.33 })),
        ['1 bill with Kitty at 50% or more of the MRP', group('Gold Plain 1 bill ₹8.33')].join(' · '));
    assert.equal(payoutBillSummary(onMrp({ ...NO_BILL_HEAD, bills: 1, counts: { gold_plain: 0, antique: 1, diamond: 0 } })),
        ['1 bill with Kitty at 50% or more of the MRP', group('Antique 1 bill ₹0')].join(' · '));
    /* Nothing qualified, or the count was not sent: no share is named, so no base is either. */
    assert.equal(payoutBillSummary(onMrp(NO_BILL_HEAD)), 'no qualifying bill');
    assert.equal(payoutBillSummary({ base: 'mrp_with_tax', total: 0 }), 'bills not reported');
    /* Figures the engine did not send are words on MRP too, never ₹0. */
    assert.equal(payoutBillSummary({ bills: 2, base: 'mrp_with_tax', counts: { diamond: 2 }, amounts: { diamond: 100 } }),
        `2 bills with Kitty at the set share or more of the MRP · ${group('Diamond 2 bills')} amount not reported`);
    assert.equal(payoutBillSummary({ ...MRP_BILL_HEAD, pay: { diamond: 100, antique: null } }),
        ['3 bills with Kitty at 50% or more of the MRP', group('Diamond 1 bill ₹100'), `${group('Antique 1 bill')} amount not reported`, `${group('Gold Plain 1 bill')} amount not reported`].join(' · '));

    /* A bill row names the value its % is of: "MRP ₹…" where the released row says "bill ₹…". */
    const mrp = payoutBillList(MRP_BILL_HEAD, payoutRs);
    assert.deepEqual(mrp.rows.map((row) => [row.id, row.detail, row.amount]), [
        ['Bill 1016 · QA1 · 3 Oct', 'MRP ₹1,00,000 · Kitty ₹61,000 (61%) · Gold Plain + Diamond + Antique → Antique', '₹50'],
        ['Bill 1017 · QA1 · 4 Oct', 'MRP ₹80,000 · Kitty ₹40,000 (50%) · Diamond → Diamond', '₹100'],
        /* Sold by two RSOs: the split is worded as before, and the amount is still this RSO's own part. */
        ['Bill 1024 · QA2 · 11 Oct', 'MRP ₹1,00,000 · Kitty ₹50,000 (50%) · Gold Plain + Diamond → Gold Plain · ₹25 split between 2 RSOs', '₹12.50'],
    ]);
    assert.equal(mrp.more, 0);
    /* That one word is the whole difference: the bill's name, its key, the RSO's part and the count are the released row's. */
    const released = payoutBillList(BILL_HEAD, payoutRs);
    assert.deepEqual(mrp, { rows: released.rows.map((row) => ({ ...row, detail: row.detail.replace(/^bill /, 'MRP ') })), more: released.more });
    assert.equal(released.rows.every((row) => row.detail.startsWith('bill ₹')), true);

    /* The owner's draw bill: ₹70,000 of Draw discount is 87.13% of its MRP, and 677.24% of what was left after the discount.
       Each head shows the figures the engine sent for its base, the share exactly as sent (floored to 2 decimals there). */
    const drawRow = (head, bill) => { const row = payoutBillList({ ...head, bills: 1, list: [bill] }, payoutRs).rows[0]; return [row.id, row.detail, row.amount]; };
    assert.deepEqual(drawRow(MRP_BILL_HEAD, DRAW_BILL_ON_MRP), ['Bill 3001 · QA1 · 8 Oct', 'MRP ₹80,336 · Kitty ₹70,000 (87.13%) · Gold Plain → Gold Plain', '₹25']);
    assert.deepEqual(drawRow(BILL_HEAD, DRAW_BILL_ON_FINAL_PRICE), ['Bill 3001 · QA1 · 8 Oct', 'bill ₹10,336 · Kitty ₹70,000 (677.24%) · Gold Plain → Gold Plain', '₹25']);
    /* The same bill sold by two RSOs: ₹12.50 each. */
    assert.deepEqual(drawRow(MRP_BILL_HEAD, { ...DRAW_BILL_ON_MRP, rsos: 2, amount: 12.5 }),
        ['Bill 3001 · QA1 · 8 Oct', 'MRP ₹80,336 · Kitty ₹70,000 (87.13%) · Gold Plain → Gold Plain · ₹25 split between 2 RSOs', '₹12.50']);
    /* A piece whose whole price went into the discount (final sale price 0) is a bill only on MRP: Diamond, ₹100. */
    assert.deepEqual(drawRow(MRP_BILL_HEAD, { invno: '3005', showroom: 'QA1', date: '2026-10-09', bill_value: 70000, kitty_amount: 70000, share_pct: 100, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 }),
        ['Bill 3005 · QA1 · 9 Oct', 'MRP ₹70,000 · Kitty ₹70,000 (100%) · Diamond → Diamond', '₹100']);
    /* Only other items on the bill, more bills than are listed, and a bill with figures missing: as released, but for the word. */
    assert.equal(drawRow(MRP_BILL_HEAD, { invno: '1021', showroom: 'QA1', date: '2026-10-09', bill_value: 10000, kitty_amount: 6000, share_pct: 60, mix: '', paid_as: 'gold_plain', amount: 25 })[1],
        'MRP ₹10,000 · Kitty ₹6,000 (60%) · other items only → Gold Plain');
    const hundred = Array.from({ length: 100 }, (_, index) => ({ ...BILL_HEAD.list[1], invno: String(2000 + index) }));
    assert.equal(payoutBillList({ ...MRP_BILL_HEAD, bills: 112, list: hundred, list_more: 12 }, payoutRs).more, 12);
    assert.equal(payoutBillList({ ...MRP_BILL_HEAD, bills: 112, list: hundred }, payoutRs).more, 12);
    const thin = payoutBillList({ base: 'mrp_with_tax', bills: 1, list: [{ invno: ' ', showroom: null, date: null, mix: 'diamond', paid_as: null }] }, payoutRs).rows[0];
    assert.deepEqual([thin.id, thin.detail, thin.amount], ['Bill number not recorded', 'MRP not reported · Kitty not reported · Diamond → not reported', '—']);
    assert.doesNotMatch(`${thin.detail} ${thin.amount}`, /₹/, 'a figure that was not sent is a word, never ₹0');
    assert.deepEqual(payoutBillList(onMrp(NO_BILL_HEAD), payoutRs), { rows: [], more: 0 });

    /* The file's note says the same as the page: "… of the bill's MRP with tax, …". Nothing else in the file moves. */
    const meta = { report: 'RSO incentive payout', generatedAt: '2026-10-10T04:18:00.000Z', coverage: '2 RSOs' };
    const fileOf = (first, second) => {
        const rows = [
            { emp_code: '0012', name: 'Synthetic A', branch_code: 'QA1', branch_id: 1, total: 3862.5, heads: { diamond: SHARE_HEAD, kitty_bill: first } },
            { emp_code: '77', name: 'Synthetic B', branch_code: 'QA1', branch_id: 1, total: 0, heads: { kitty_bill: second } },
        ];
        return payoutReportCsv({ rows, headDefs: RSO_HEADS, meta: { ...meta, notes: payoutHeadNotes(rows, RSO_HEADS) } }).csv.split('\n');
    };
    const mrpNote = '# Kitty on bill,"A flat amount for each sale bill on which Kitty (SLS + Draw discount) is 50% or more of the bill\'s MRP with tax, shared equally between the RSOs who sold on the bill."';
    const releasedNote = '# Kitty on bill,"A flat amount for each sale bill on which Kitty (SLS + Draw discount) is 50% or more of the bill value, shared equally between the RSOs who sold on the bill."';
    const mrpFile = fileOf(MRP_BILL_HEAD, onMrp(NO_BILL_HEAD));
    const releasedFile = fileOf(BILL_HEAD, NO_BILL_HEAD);
    assert.equal(mrpFile.filter((line) => line.startsWith('# Kitty on bill,')).join('\n'), mrpNote);
    assert.equal(releasedFile.filter((line) => line.startsWith('# Kitty on bill,')).join('\n'), releasedNote);
    assert.deepEqual(mrpFile.map((line) => (line === mrpNote ? releasedNote : line)), releasedFile, 'the note is the only line of the file that follows the base');
    /* The rule is read from the first row that carries the head; while the rule is on that is every RSO's row, with or without a bill. */
    assert.equal(fileOf(onMrp(NO_BILL_HEAD), MRP_BILL_HEAD).includes(mrpNote), true);
    assert.equal(payoutBillRule([{ heads: {} }, { heads: { kitty_bill: MRP_BILL_HEAD } }]).base, 'mrp_with_tax');
    /* A rule whose share was not sent is not given a number, on MRP either. */
    assert.deepEqual(payoutHeadNotes([{ heads: { kitty_bill: { base: 'mrp_with_tax', bills: 1, total: 25 } } }], RSO_HEADS), [['Kitty on bill',
        'A flat amount for each sale bill on which Kitty (SLS + Draw discount) is the set share or more of the bill\'s MRP with tax, shared equally between the RSOs who sold on the bill.']]);

    /* A head without the key is the released head, and so is a head whose base this page does not know (the engine sends
       the key only for MRP): the released words name no price, so they are never false. Nothing but the exact value reads as MRP. */
    const wordsOf = (head) => [payoutBillSummary(head), payoutBillList(head, payoutRs), payoutHeadNotes([{ heads: { kitty_bill: head } }], RSO_HEADS)];
    const releasedWords = wordsOf(BILL_HEAD);
    assert.doesNotMatch(JSON.stringify(releasedWords), /MRP/);
    assert.doesNotMatch(JSON.stringify(wordsOf(MRP_BILL_HEAD)), /of the bill[ ,"]|bill value|"detail":"bill /);
    for (const base of ['final_price_with_tax', 'MRP_WITH_TAX', ' mrp_with_tax', 'mrp_with_tax ', 'mrp', 'mrp_without_tax', 'toString', '__proto__', '', null, undefined, true, 1, 0, {}, ['mrp_with_tax']]) {
        assert.deepEqual(wordsOf({ ...BILL_HEAD, base }), releasedWords, `base ${JSON.stringify(base)} must read as the released head`);
    }
});

/* Owner 10-Oct-2026, midday: which bill qualifies is redefined. On the new
   method a bill earns its amount when its INVOICE AMOUNT is at least the
   month's "Min bill ÷ SLS" times the SLS amount PAID on it, both read from
   the Payment-Wise Collection data. The engine names the method on the head
   (`method: 'sls_upsell'`, with `min_multiple`) and sends each bill's invoice
   amount (`bill_value`), `sls_amount` and `multiple` (cut to 2 decimals
   there). Such a head has no `min_share_pct` and no `base`, and its bills no
   `kitty_amount` and no `share_pct`. Every Kitty on bill head above has no
   `method`: it is on the old method (Kitty discount as a share of the bill)
   and is the released head. The bills are the owner's own rows (showroom
   CHK, 2-Oct-2026), each one Gold Plain piece (₹25): RSO 177 sold 6851, 6887
   and 6894. */
const upsellBill = (invno, billValue, slsAmount, multiple, rest = {}) => ({ invno, showroom: 'CHK', date: '2026-10-02', bill_value: billValue, sls_amount: slsAmount, multiple,
    mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25, ...rest });
const BILL_6851 = upsellBill('6851', 84930, 40000, 2.12);
const UPSELL_BILL_HEAD = {
    bills: 3, method: 'sls_upsell', min_multiple: 2,
    counts: { gold_plain: 3, antique: 0, diamond: 0 },
    amounts: { gold_plain: 25, antique: 50, diamond: 100 },
    pay: { gold_plain: 75, antique: 0, diamond: 0 },
    total: 75,
    list: [BILL_6851, upsellBill('6887', 299681, 54000, 5.54), upsellBill('6894', 119284, 16000, 7.45)],
};
/* The rule is on and the RSO has no qualifying bill (the owner's RSOs 194 and
   159, whose bills were under 2 times their SLS amount): the head is still
   sent, and still names the method. */
const NO_UPSELL_BILL_HEAD = { bills: 0, method: 'sls_upsell', min_multiple: 2, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
    pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [] };

test('owner 10-Oct-2026, midday: a Kitty on bill head on the new method says "N times the SLS amount" and names each bill\'s invoice amount and SLS amount', () => {
    /* The same grouping as on every Kitty on bill line: a class, its bills and its amount are held by no-break spaces. */
    const group = (text) => text.replaceAll(' ', String.fromCharCode(160));
    const oneBill = (pay = 25) => ({ ...NO_UPSELL_BILL_HEAD, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: pay, antique: 0, diamond: 0 }, total: pay });

    /* The summary line, several bills: RSO 177's three, ₹25 each. */
    assert.equal(payoutBillSummary(UPSELL_BILL_HEAD), ['3 bills at 2 times the SLS amount or more', group('Gold Plain 3 bills ₹75')].join(' · '));
    assert.equal(UPSELL_BILL_HEAD.list.reduce((sum, bill) => sum + bill.amount, 0), UPSELL_BILL_HEAD.total);
    assert.equal(Object.values(UPSELL_BILL_HEAD.pay).reduce((sum, pay) => sum + pay, 0), UPSELL_BILL_HEAD.total);
    /* One bill: the owner's RSOs 164, 175 and 158 have one each. */
    assert.equal(payoutBillSummary(oneBill()), ['1 bill at 2 times the SLS amount or more', group('Gold Plain 1 bill ₹25')].join(' · '));
    /* The classes follow as on every head: what each earned this RSO, never count × rate, highest rate first. Here one
       of the two Gold Plain bills was sold with another RSO (₹25 + ₹12.50). */
    const mixed = payoutBillSummary({ ...UPSELL_BILL_HEAD, bills: 4, counts: { gold_plain: 2, antique: 1, diamond: 1 }, pay: { gold_plain: 37.5, antique: 50, diamond: 100 }, total: 187.5 });
    assert.equal(mixed, ['4 bills at 2 times the SLS amount or more', group('Diamond 1 bill ₹100'), group('Antique 1 bill ₹50'), group('Gold Plain 2 bills ₹37.50')].join(' · '));
    /* The number is the month's saved "Min bill ÷ SLS", printed as the engine sent it. */
    assert.equal(payoutBillSummary({ ...oneBill(), min_multiple: 3 }), ['1 bill at 3 times the SLS amount or more', group('Gold Plain 1 bill ₹25')].join(' · '));
    assert.equal(payoutBillSummary({ ...oneBill(), min_multiple: 2.5 }), ['1 bill at 2.5 times the SLS amount or more', group('Gold Plain 1 bill ₹25')].join(' · '));
    /* A part with paise keeps them: ₹25 between two RSOs, and between three. */
    assert.equal(payoutBillSummary(oneBill(12.5)), ['1 bill at 2 times the SLS amount or more', group('Gold Plain 1 bill ₹12.50')].join(' · '));
    assert.equal(payoutBillSummary(oneBill(8.33)), ['1 bill at 2 times the SLS amount or more', group('Gold Plain 1 bill ₹8.33')].join(' · '));
    /* The words that say what qualified wrap like any other words; only a class group is held together. */
    const [lead, ...held] = mixed.split(' · ');
    assert.equal(lead.includes(String.fromCharCode(160)), false);
    assert.equal(held.some((part) => part.includes(' ')), false);
    /* The rule is on and nothing qualified: a real zero in the words every head uses, with no rule named. */
    assert.equal(payoutBillSummary(NO_UPSELL_BILL_HEAD), 'no qualifying bill');
    assert.equal(payoutBillSummary({ method: 'sls_upsell', min_multiple: 2, total: 0 }), 'bills not reported');
    /* Figures the engine did not send are words, never ₹0 and never a number made up here. */
    assert.equal(payoutBillSummary({ bills: 2, method: 'sls_upsell', counts: { gold_plain: 2 }, amounts: { gold_plain: 25 } }),
        `2 bills at the set multiple of the SLS amount or more · ${group('Gold Plain 2 bills')} amount not reported`);
    assert.equal(payoutBillSummary({ ...UPSELL_BILL_HEAD, min_multiple: ' ', pay: { gold_plain: null } }),
        `3 bills at the set multiple of the SLS amount or more · ${group('Gold Plain 3 bills')} amount not reported`);
    /* Nothing of the old method is said: no Kitty share, no % and no price. */
    assert.doesNotMatch(`${payoutBillSummary(UPSELL_BILL_HEAD)} ${mixed} ${payoutBillSummary(oneBill())}`, /Kitty|share|%|MRP|×|of the bill/);

    /* The bills. Each names its invoice amount, the SLS amount paid on it and how many times the one is of the other. */
    const { rows, more } = payoutBillList(UPSELL_BILL_HEAD, payoutRs);
    assert.deepEqual(rows.map((row) => [row.id, row.detail, row.amount]), [
        /* The owner's row 6851: Invoice_Amt 84,930, SLS 40,000, so 2.12 times; one Gold Plain piece, ₹25. */
        ['Bill 6851 · CHK · 2 Oct', 'bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain', '₹25'],
        ['Bill 6887 · CHK · 2 Oct', 'bill ₹2,99,681 · SLS ₹54,000 (5.54 times) · Gold Plain → Gold Plain', '₹25'],
        ['Bill 6894 · CHK · 2 Oct', 'bill ₹1,19,284 · SLS ₹16,000 (7.45 times) · Gold Plain → Gold Plain', '₹25'],
    ]);
    assert.equal(more, 0);
    assert.equal(new Set(rows.map((row) => row.key)).size, rows.length, 'every listed bill has its own key');
    const rowOf = (bill) => { const row = payoutBillList({ ...UPSELL_BILL_HEAD, bills: 1, list: [bill] }, payoutRs).rows[0]; return [row.detail, row.amount]; };
    /* The owner's three other qualifying rows. */
    assert.deepEqual(rowOf(upsellBill('6877', 385451, 32000, 12.04)), ['bill ₹3,85,451 · SLS ₹32,000 (12.04 times) · Gold Plain → Gold Plain', '₹25']);
    assert.deepEqual(rowOf(upsellBill('6892', 115179, 48000, 2.39)), ['bill ₹1,15,179 · SLS ₹48,000 (2.39 times) · Gold Plain → Gold Plain', '₹25']);
    assert.deepEqual(rowOf(upsellBill('6911', 82489, 40000, 2.06)), ['bill ₹82,489 · SLS ₹40,000 (2.06 times) · Gold Plain → Gold Plain', '₹25']);
    /* Sold by two RSOs: the bill's full amount and the split, worded as on every head, and this RSO's own part as the amount. */
    assert.deepEqual(rowOf({ ...BILL_6851, rsos: 2, amount: 12.5 }),
        ['bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain · ₹25 split between 2 RSOs', '₹12.50']);
    assert.deepEqual(rowOf({ ...BILL_6851, rsos: 3, amount: 8.33 }),
        ['bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain · ₹25 split between 3 RSOs', '₹8.33'], 'three RSOs: ₹8.33 each, never ₹8');
    /* One RSO on the bill (a Floor Manager beside them is not counted): the full ₹25 and no word about a split. */
    assert.deepEqual(rowOf({ ...BILL_6851, rsos: 1 }), ['bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain', '₹25']);
    /* The rate class comes from the bill's sale lines: the owner's table for a mix, and a Diamond-only bill at ₹100. */
    assert.deepEqual(rowOf({ ...BILL_6851, mix: 'gold_plain+diamond' }), ['bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain + Diamond → Gold Plain', '₹25']);
    assert.deepEqual(rowOf({ ...BILL_6851, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 }), ['bill ₹84,930 · SLS ₹40,000 (2.12 times) · Diamond → Diamond', '₹100']);
    assert.deepEqual(rowOf({ ...BILL_6851, mix: 'diamond', paid_as: 'diamond', rate: 100, rsos: 2, amount: 50 }),
        ['bill ₹84,930 · SLS ₹40,000 (2.12 times) · Diamond → Diamond · ₹100 split between 2 RSOs', '₹50']);
    /* A bill with no main category on its sale lines has an empty mix and is paid at the general rate, as on every head. */
    assert.deepEqual(rowOf({ ...BILL_6851, mix: '' }), ['bill ₹84,930 · SLS ₹40,000 (2.12 times) · other items only → Gold Plain', '₹25']);
    /* How many times is printed as the engine sent it (cut to 2 decimals there), never rounded here. Exactly double is
       "2 times"; two payment rows on one invoice, ₹1,00,000 and −₹10,000 with an SLS of ₹40,000, are 2.25 times. */
    assert.equal(rowOf(upsellBill('7001', 100000, 50000, 2))[0], 'bill ₹1,00,000 · SLS ₹50,000 (2 times) · Gold Plain → Gold Plain');
    assert.equal(rowOf(upsellBill('7002', 90000, 40000, 2.25))[0], 'bill ₹90,000 · SLS ₹40,000 (2.25 times) · Gold Plain → Gold Plain');
    assert.equal(rowOf(upsellBill('7003', 84930, 40000, 2.1))[0], 'bill ₹84,930 · SLS ₹40,000 (2.1 times) · Gold Plain → Gold Plain');
    assert.equal(rowOf(upsellBill('7004', 84930, 40000, '2.10'))[0], 'bill ₹84,930 · SLS ₹40,000 (2.10 times) · Gold Plain → Gold Plain');
    /* A month whose "Min bill ÷ SLS" is saved at 1 or under can list a bill at or under its SLS amount (the owner's
       6874, paid in full by SLS, would be one): exactly 1 reads "1 time", never "1 times", and a fraction is printed as sent. */
    assert.equal(rowOf(upsellBill('6874', 54321, 54321, 1))[0], 'bill ₹54,321 · SLS ₹54,321 (1 time) · Gold Plain → Gold Plain');
    assert.equal(rowOf(upsellBill('7005', 20000, 40000, 0.5))[0], 'bill ₹20,000 · SLS ₹40,000 (0.5 times) · Gold Plain → Gold Plain');
    /* A figure that was not sent is a word, and how many times is then left out, never worked out here. */
    assert.equal(rowOf({ ...BILL_6851, multiple: undefined })[0], 'bill ₹84,930 · SLS ₹40,000 · Gold Plain → Gold Plain');
    assert.equal(rowOf({ ...BILL_6851, sls_amount: null })[0], 'bill ₹84,930 · SLS not reported (2.12 times) · Gold Plain → Gold Plain');
    assert.equal(rowOf({ ...BILL_6851, bill_value: '' })[0], 'bill not reported · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain');
    assert.deepEqual(rowOf({ ...BILL_6851, rate: undefined, rsos: 2, amount: null }),
        ['bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain · rate not reported, split between 2 RSOs', '—']);
    const thin = payoutBillList({ method: 'sls_upsell', bills: 1, list: [{ invno: ' ', showroom: null, date: null, mix: 'gold_plain', paid_as: null }] }, payoutRs).rows[0];
    assert.deepEqual([thin.id, thin.detail, thin.amount], ['Bill number not recorded', 'bill not reported · SLS not reported · Gold Plain → not reported', '—']);
    assert.doesNotMatch(`${thin.detail} ${thin.amount}`, /₹/, 'a figure that was not sent is a word, never ₹0');
    /* The old method's figures are not this method's: a row never says Kitty or a %, even if it carried them. */
    assert.equal(rowOf({ ...BILL_6851, kitty_amount: 70000, share_pct: 87.13 })[0], 'bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain');
    assert.doesNotMatch(JSON.stringify(rows), /Kitty|%|MRP/);
    /* More than 100 bills: the first 100 are listed and the rest are counted, as on every head. No bill: no row. */
    const hundred = Array.from({ length: 100 }, (_, index) => ({ ...BILL_6851, invno: String(7100 + index) }));
    assert.equal(payoutBillList({ ...UPSELL_BILL_HEAD, bills: 112, list: hundred, list_more: 12 }, payoutRs).more, 12);
    assert.equal(payoutBillList({ ...UPSELL_BILL_HEAD, bills: 112, list: hundred }, payoutRs).more, 12, 'a short list is noticed even without list_more');
    assert.equal(payoutBillList({ ...UPSELL_BILL_HEAD, bills: 100, list: hundred }, payoutRs).more, 0);
    assert.deepEqual(payoutBillList(NO_UPSELL_BILL_HEAD, payoutRs), { rows: [], more: 0 });

    /* The file's note: one sentence that says what qualifies a bill and names the report both amounts are read from. */
    const meta = { report: 'RSO incentive payout', generatedAt: '2026-10-10T08:30:00.000Z', coverage: '2 RSOs' };
    const fileOf = (first, second) => {
        const fileRows = [
            { emp_code: '0177', name: 'Synthetic A', branch_code: 'QA1', branch_id: 1, total: 3775, heads: { diamond: SHARE_HEAD, kitty_bill: first } },
            { emp_code: '194', name: 'Synthetic B', branch_code: 'QA1', branch_id: 1, total: 0, heads: { kitty_bill: second } },
        ];
        return payoutReportCsv({ rows: fileRows, headDefs: RSO_HEADS, meta: { ...meta, notes: payoutHeadNotes(fileRows, RSO_HEADS) } }).csv.split('\n');
    };
    const noteLines = (lines) => lines.filter((line) => line.startsWith('# Kitty on bill,'));
    const upsellNote = '# Kitty on bill,"A flat amount for each sale bill whose invoice amount is 2 times the SLS amount paid on it or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill."';
    const releasedNote = '# Kitty on bill,"A flat amount for each sale bill on which Kitty (SLS + Draw discount) is 50% or more of the bill value, shared equally between the RSOs who sold on the bill."';
    const upsellFile = fileOf(UPSELL_BILL_HEAD, NO_UPSELL_BILL_HEAD);
    assert.deepEqual(noteLines(upsellFile), [upsellNote]);
    assert.ok(upsellFile.indexOf(upsellNote) < upsellFile.indexOf('# Rows,2'), 'the note sits inside the report block, above the row count');
    /* The rupee columns do not follow the method: ₹75 on bills is 75 whichever method paid it, and the note is the
       only line that differs from the file of a month still on the old method. */
    const header = upsellFile.indexOf('Emp Code,Name,Showroom,Diamond (₹),Antique / PJWS (₹),Kitty (₹),Kitty on bill (₹),Collection (₹),Special (other) (₹),Incentive Total (₹)');
    assert.ok(header > 0, upsellFile.join('\n'));
    assert.equal(upsellFile[header + 1], '"=""0177""",Synthetic A,QA1,3700,0,0,75,0,0,3775');
    assert.equal(upsellFile[header + 2], '"=""194""",Synthetic B,QA1,0,0,0,0,0,0,0', 'rule on and no qualifying bill is a real ₹0');
    const releasedFile = fileOf({ ...BILL_HEAD, total: 75 }, NO_BILL_HEAD);
    assert.deepEqual(noteLines(releasedFile), [releasedNote]);
    assert.deepEqual(upsellFile.map((line) => (line === upsellNote ? releasedNote : line)), releasedFile);
    /* The rule is read from the first row that carries the head; while the rule is on that is every RSO's row, with or without a bill. */
    assert.deepEqual(noteLines(fileOf(NO_UPSELL_BILL_HEAD, UPSELL_BILL_HEAD)), [upsellNote]);
    assert.equal(payoutBillRule([{ heads: {} }, { heads: { kitty_bill: UPSELL_BILL_HEAD } }]), UPSELL_BILL_HEAD);
    /* The month's own number, and a word when it was not sent. */
    const noteOf = (head) => payoutHeadNotes([{ heads: { kitty_bill: head } }], RSO_HEADS);
    assert.deepEqual(noteOf({ ...NO_UPSELL_BILL_HEAD, min_multiple: 3 }), [['Kitty on bill',
        'A flat amount for each sale bill whose invoice amount is 3 times the SLS amount paid on it or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill.']]);
    assert.deepEqual(noteOf({ method: 'sls_upsell', bills: 1, total: 25 }), [['Kitty on bill',
        'A flat amount for each sale bill whose invoice amount is the set multiple of the SLS amount paid on it or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill.']]);
    assert.doesNotMatch(JSON.stringify(noteOf(UPSELL_BILL_HEAD)), /Kitty \(|Draw|%|MRP|bill value/);
});

test('owner 10-Oct-2026, midday: only a head that names the new method reads as it; a head without a method keeps the released words, and a method this page does not know is said to be not reported', () => {
    const group = (text) => text.replaceAll(' ', String.fromCharCode(160));
    const wordsOf = (head) => [payoutBillSummary(head), payoutBillList(head, payoutRs), payoutHeadNotes([{ heads: { kitty_bill: head } }], RSO_HEADS)];
    /* Anything but the exact name: another spelling, another method, a value of another type. */
    const UNKNOWN = ['', 'SLS_UPSELL', ' sls_upsell', 'sls_upsell ', 'sls', 'kitty_share', 'toString', '__proto__', null, true, false, 1, 0, {}, ['sls_upsell']];

    /* The released heads, on either base, have no `method` and read as they did. A head that carries the old method's
       own figure (min_share_pct) still does when its `method` holds something this page does not know. */
    const releasedWords = wordsOf(BILL_HEAD);
    const mrpWords = wordsOf(MRP_BILL_HEAD);
    assert.equal(releasedWords[0], ['3 bills with Kitty at 50% or more of the bill', group('Diamond 1 bill ₹100'), group('Antique 1 bill ₹50'), group('Gold Plain 1 bill ₹12.50')].join(' · '));
    assert.equal(mrpWords[0], ['3 bills with Kitty at 50% or more of the MRP', group('Diamond 1 bill ₹100'), group('Antique 1 bill ₹50'), group('Gold Plain 1 bill ₹12.50')].join(' · '));
    for (const method of [undefined, ...UNKNOWN]) {
        assert.deepEqual(wordsOf({ ...BILL_HEAD, method }), releasedWords, `method ${JSON.stringify(method)} on a head with min_share_pct must read as the released head`);
        assert.deepEqual(wordsOf({ ...MRP_BILL_HEAD, method }), mrpWords, `method ${JSON.stringify(method)} on a head on MRP must read as the released head on MRP`);
        assert.deepEqual(wordsOf({ ...NO_BILL_HEAD, method }), wordsOf(NO_BILL_HEAD));
    }
    assert.doesNotMatch(JSON.stringify([releasedWords, mrpWords]), /SLS amount|SLS ₹|times|Payment-Wise|not reported/);
    /* A head with no `method` at all is a released head whatever else it holds: that is every head paid before the new
       method existed, and a thin one keeps the words the released page gave it. */
    const { method: _named, ...unnamed } = UPSELL_BILL_HEAD;
    assert.equal(payoutBillSummary(unnamed), ['3 bills with Kitty at the set share or more of the bill', group('Gold Plain 3 bills ₹75')].join(' · '));
    assert.equal(payoutBillList(unnamed, payoutRs).rows[0].detail, 'bill ₹84,930 · Kitty not reported · Gold Plain → Gold Plain');
    assert.deepEqual(wordsOf({ ...unnamed, method: undefined }), wordsOf(unnamed));

    /* The new method's name decides, even beside a stray figure of the old method. */
    const upsellWords = wordsOf(UPSELL_BILL_HEAD);
    assert.deepEqual(wordsOf({ ...UPSELL_BILL_HEAD, min_share_pct: 50, base: 'mrp_with_tax' }), upsellWords);
    assert.doesNotMatch(JSON.stringify(upsellWords), /Kitty at|Kitty ₹|Kitty \(|%|MRP|bill value|not reported/);

    /* A `method` this page does not know, on a head with no figure of the old method, is a rule the page cannot word.
       It says so. The bills, what each class earned, each bill's value, its rate class and the split are still the
       engine's figures and are shown; no sentence about Kitty, a share or the SLS amount is made up. */
    for (const method of UNKNOWN) {
        const head = { ...UPSELL_BILL_HEAD, method };
        const label = `method ${JSON.stringify(method)}`;
        assert.equal(payoutBillSummary(head), ['3 bills, rule not reported', group('Gold Plain 3 bills ₹75')].join(' · '), label);
        assert.deepEqual(payoutBillList(head, payoutRs).rows.map((row) => [row.id, row.detail, row.amount]), [
            ['Bill 6851 · CHK · 2 Oct', 'bill ₹84,930 · rule figures not reported · Gold Plain → Gold Plain', '₹25'],
            ['Bill 6887 · CHK · 2 Oct', 'bill ₹2,99,681 · rule figures not reported · Gold Plain → Gold Plain', '₹25'],
            ['Bill 6894 · CHK · 2 Oct', 'bill ₹1,19,284 · rule figures not reported · Gold Plain → Gold Plain', '₹25'],
        ], label);
        assert.deepEqual(payoutHeadNotes([{ heads: { kitty_bill: head } }], RSO_HEADS), [['Kitty on bill', 'A flat amount for each qualifying sale bill (rule not reported).']], label);
        assert.doesNotMatch(JSON.stringify(wordsOf(head)), /Kitty at|Kitty ₹|Kitty not|Kitty \(|SLS|times|%|MRP|Payment-Wise|₹0(?![\d,.])|NaN|undefined/, label);
        /* A min_share_pct that is not a number is no figure: the head is still not worded as the old method. */
        for (const share of [null, '', ' ', 'abc', false, Number.NaN]) {
            assert.equal(payoutBillSummary({ ...head, min_share_pct: share }), ['3 bills, rule not reported', group('Gold Plain 3 bills ₹75')].join(' · '), `${label}, min_share_pct ${JSON.stringify(share)}`);
        }
        /* Nothing qualified, or the count was not sent: the words every head uses. */
        assert.equal(payoutBillSummary({ ...NO_UPSELL_BILL_HEAD, method }), 'no qualifying bill', label);
        assert.equal(payoutBillSummary({ method, total: 0 }), 'bills not reported', label);
    }
    /* A split is still said, and a bill whose value was not sent says so: never ₹0. */
    const unknownRow = (bill) => payoutBillList({ ...UPSELL_BILL_HEAD, method: 'next_rule', bills: 1, list: [bill] }, payoutRs).rows[0];
    assert.deepEqual([unknownRow({ ...BILL_6851, rsos: 2, amount: 12.5 }).detail, unknownRow({ ...BILL_6851, rsos: 2, amount: 12.5 }).amount],
        ['bill ₹84,930 · rule figures not reported · Gold Plain → Gold Plain · ₹25 split between 2 RSOs', '₹12.50']);
    assert.equal(unknownRow({ invno: '7', mix: 'diamond', paid_as: 'diamond' }).detail, 'bill not reported · rule figures not reported · Diamond → Diamond');
});

/* Owner 10-Oct-2026, afternoon: the rule in the owner's own formula,
   "(Invoice_Amt − SLS) ÷ Invoice_Amt ≥ 50%". A bill's upsell % is (invoice
   amount − SLS paid) ÷ invoice amount, and it earns its amount at the month's
   "Min upsell %" or more. The engine names the same method on the head and
   sends the month's number as `min_upsell_pct` (the owner's value: 50), and
   on each bill `upsell_pct` (cut to 2 decimals there, never rounded) where a
   bill had `multiple`. Such a head has no `min_multiple`, and its bills no
   `multiple`. A month saved by the midday release (UPSELL_BILL_HEAD above) is
   not moved by this one: its head keeps `min_multiple`, and its words, until
   a Super admin saves the rule again. The bills are the owner's ten rows
   again (showroom CHK, 2-Oct-2026): at 50% the same six qualify as at 2
   times, and RSO 177 sold 6851, 6887 and 6894. */
const upsellPctBill = (invno, billValue, slsAmount, upsellPct, rest = {}) => ({ invno, showroom: 'CHK', date: '2026-10-02', bill_value: billValue, sls_amount: slsAmount, upsell_pct: upsellPct,
    mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25, ...rest });
const PCT_BILL_6851 = upsellPctBill('6851', 84930, 40000, 52.9);
const UPSELL_PCT_BILL_HEAD = {
    bills: 3, method: 'sls_upsell', min_upsell_pct: 50,
    counts: { gold_plain: 3, antique: 0, diamond: 0 },
    amounts: { gold_plain: 25, antique: 50, diamond: 100 },
    pay: { gold_plain: 75, antique: 0, diamond: 0 },
    total: 75,
    list: [PCT_BILL_6851, upsellPctBill('6887', 299681, 54000, 81.98), upsellPctBill('6894', 119284, 16000, 86.58)],
};
/* The rule is on and the RSO has no qualifying bill (the owner's RSOs 194 and
   159, whose bills were an upsell of 0% and of 0.43%): the head is still
   sent, and still carries the method and the month's number. */
const NO_UPSELL_PCT_BILL_HEAD = { bills: 0, method: 'sls_upsell', min_upsell_pct: 50, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
    pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [] };

test('owner 10-Oct-2026, afternoon: a Kitty on bill head by upsell % says "an upsell of N% or more" and names each bill\'s invoice amount, SLS amount and upsell %', () => {
    /* The same grouping as on every Kitty on bill line: a class, its bills and its amount are held by no-break spaces. */
    const group = (text) => text.replaceAll(' ', String.fromCharCode(160));
    const oneBill = (pay = 25) => ({ ...NO_UPSELL_PCT_BILL_HEAD, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: pay, antique: 0, diamond: 0 }, total: pay });
    const goldPlain = group('Gold Plain 1 bill ₹25');

    /* The owner's ten rows in the owner's formula, as the table shown to the owner has them: the % is cut to 2 decimals
       and never rounded up (91.698 reads 91.69), and 50% or more picks the six bills that 2 times picks. The figures
       this file feeds the page are those rows. */
    const OWNER_ROWS = [['6851', 84930, 40000, 52.9, true], ['6874', 54321, 54321, 0, false], ['6875', 47554, 47554, 0, false], ['6877', 385451, 32000, 91.69, true],
        ['6881', 62254, 62254, 0, false], ['6887', 299681, 54000, 81.98, true], ['6892', 115179, 48000, 58.32, true], ['6894', 119284, 16000, 86.58, true],
        ['6895', 120522, 120000, 0.43, false], ['6911', 82489, 40000, 51.5, true]];
    for (const [invno, invoice, sls, pct, qualifies] of OWNER_ROWS) {
        assert.equal(Math.floor((invoice - sls) * 10000 / invoice) / 100, pct, `bill ${invno}: (Invoice_Amt − SLS) ÷ Invoice_Amt`);
        assert.equal((invoice - sls) * 100 >= invoice * 50, qualifies, `bill ${invno} at 50%`);
        assert.equal(invoice >= sls * 2, qualifies, `bill ${invno}: 50% or more and 2 times or more are one test`);
    }
    const ownerBill = (invno) => { const [, invoice, sls, pct] = OWNER_ROWS.find((row) => row[0] === invno); return upsellPctBill(invno, invoice, sls, pct); };
    assert.deepEqual(UPSELL_PCT_BILL_HEAD.list, ['6851', '6887', '6894'].map(ownerBill));

    /* The summary line, several bills: RSO 177's three, ₹25 each. */
    assert.equal(payoutBillSummary(UPSELL_PCT_BILL_HEAD), ['3 bills with an upsell of 50% or more', group('Gold Plain 3 bills ₹75')].join(' · '));
    assert.equal(UPSELL_PCT_BILL_HEAD.list.reduce((sum, bill) => sum + bill.amount, 0), UPSELL_PCT_BILL_HEAD.total);
    assert.equal(Object.values(UPSELL_PCT_BILL_HEAD.pay).reduce((sum, pay) => sum + pay, 0), UPSELL_PCT_BILL_HEAD.total);
    /* One bill: the owner's RSOs 164, 175 and 158 have one each. */
    assert.equal(payoutBillSummary(oneBill()), ['1 bill with an upsell of 50% or more', goldPlain].join(' · '));
    /* The classes follow as on every head: what each earned this RSO, never count × rate, highest rate first. Here one
       of the two Gold Plain bills was sold with another RSO (₹25 + ₹12.50). */
    const mixed = payoutBillSummary({ ...UPSELL_PCT_BILL_HEAD, bills: 4, counts: { gold_plain: 2, antique: 1, diamond: 1 }, pay: { gold_plain: 37.5, antique: 50, diamond: 100 }, total: 187.5 });
    assert.equal(mixed, ['4 bills with an upsell of 50% or more', group('Diamond 1 bill ₹100'), group('Antique 1 bill ₹50'), group('Gold Plain 2 bills ₹37.50')].join(' · '));
    /* The number is the month's saved "Min upsell %", printed as the engine sent it: never rounded and never
       reformatted. A month saved at 49.995 must not read as 50. */
    for (const [sent, printed] of [[60, '60%'], [33.33, '33.33%'], [49.995, '49.995%'], [0.5, '0.5%'], ['50', '50%'], ['50.00', '50.00%']]) {
        assert.equal(payoutBillSummary({ ...oneBill(), min_upsell_pct: sent }), [`1 bill with an upsell of ${printed} or more`, goldPlain].join(' · '), `min_upsell_pct ${JSON.stringify(sent)}`);
    }
    /* A part with paise keeps them: ₹25 between two RSOs, and between three. */
    assert.equal(payoutBillSummary(oneBill(12.5)), ['1 bill with an upsell of 50% or more', group('Gold Plain 1 bill ₹12.50')].join(' · '));
    assert.equal(payoutBillSummary(oneBill(8.33)), ['1 bill with an upsell of 50% or more', group('Gold Plain 1 bill ₹8.33')].join(' · '));
    /* The words that say what qualified wrap like any other words; only a class group is held together. */
    const [lead, ...held] = mixed.split(' · ');
    assert.equal(lead.includes(String.fromCharCode(160)), false);
    assert.equal(held.some((part) => part.includes(' ')), false);
    /* The rule is on and nothing qualified: a real zero in the words every head uses, with no rule named. */
    assert.equal(payoutBillSummary(NO_UPSELL_PCT_BILL_HEAD), 'no qualifying bill');
    assert.equal(payoutBillSummary({ method: 'sls_upsell', min_upsell_pct: 50, total: 0 }), 'bills not reported');
    /* A head by upsell % whose number was not sent (the key is there, what it holds is no number): a word, never a
       number made up here. 50 is only what the form is pre-filled with; what paid is the month's own number. */
    for (const missing of [null, '', ' ', 'abc', false, true, Number.NaN, {}, []]) {
        assert.equal(payoutBillSummary({ ...UPSELL_PCT_BILL_HEAD, min_upsell_pct: missing }), ['3 bills with an upsell of the set upsell % or more', group('Gold Plain 3 bills ₹75')].join(' · '),
            `min_upsell_pct ${JSON.stringify(missing)}`);
    }
    assert.equal(payoutBillSummary({ bills: 2, method: 'sls_upsell', min_upsell_pct: null, counts: { gold_plain: 2 }, amounts: { gold_plain: 25 } }),
        `2 bills with an upsell of the set upsell % or more · ${group('Gold Plain 2 bills')} amount not reported`);
    /* Nothing of the other forms is said: no number of times, no Kitty share and no price. */
    assert.doesNotMatch(`${payoutBillSummary(UPSELL_PCT_BILL_HEAD)} ${mixed} ${payoutBillSummary(oneBill())}`, /times|multiple|SLS|Kitty|share|MRP|×|of the bill/);

    /* The bills. Each names its invoice amount, the SLS amount paid on it and its upsell %. */
    const { rows, more } = payoutBillList(UPSELL_PCT_BILL_HEAD, payoutRs);
    assert.deepEqual(rows.map((row) => [row.id, row.detail, row.amount]), [
        /* The owner's row 6851: Invoice_Amt 84,930, SLS 40,000, an upsell of 44,930, so 52.9%; one Gold Plain piece, ₹25. */
        ['Bill 6851 · CHK · 2 Oct', 'bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain', '₹25'],
        ['Bill 6887 · CHK · 2 Oct', 'bill ₹2,99,681 · SLS ₹54,000 (upsell 81.98%) · Gold Plain → Gold Plain', '₹25'],
        ['Bill 6894 · CHK · 2 Oct', 'bill ₹1,19,284 · SLS ₹16,000 (upsell 86.58%) · Gold Plain → Gold Plain', '₹25'],
    ]);
    assert.equal(more, 0);
    assert.equal(new Set(rows.map((row) => row.key)).size, rows.length, 'every listed bill has its own key');
    const rowOf = (bill) => { const row = payoutBillList({ ...UPSELL_PCT_BILL_HEAD, bills: 1, list: [bill] }, payoutRs).rows[0]; return [row.detail, row.amount]; };
    /* The owner's three other qualifying rows. */
    assert.deepEqual(rowOf(ownerBill('6877')), ['bill ₹3,85,451 · SLS ₹32,000 (upsell 91.69%) · Gold Plain → Gold Plain', '₹25']);
    assert.deepEqual(rowOf(ownerBill('6892')), ['bill ₹1,15,179 · SLS ₹48,000 (upsell 58.32%) · Gold Plain → Gold Plain', '₹25']);
    assert.deepEqual(rowOf(ownerBill('6911')), ['bill ₹82,489 · SLS ₹40,000 (upsell 51.5%) · Gold Plain → Gold Plain', '₹25']);
    /* Sold by two RSOs: the bill's full amount and the split, worded as on every head, and this RSO's own part as the amount. */
    assert.deepEqual(rowOf({ ...PCT_BILL_6851, rsos: 2, amount: 12.5 }),
        ['bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain · ₹25 split between 2 RSOs', '₹12.50']);
    assert.deepEqual(rowOf({ ...PCT_BILL_6851, rsos: 3, amount: 8.33 }),
        ['bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain · ₹25 split between 3 RSOs', '₹8.33'], 'three RSOs: ₹8.33 each, never ₹8');
    /* One RSO on the bill (a Floor Manager beside them is not counted): the full ₹25 and no word about a split. */
    assert.deepEqual(rowOf({ ...PCT_BILL_6851, rsos: 1 }), ['bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain', '₹25']);
    /* The rate class comes from the bill's sale lines: the owner's table for a mix, and a Diamond-only bill at ₹100. */
    assert.deepEqual(rowOf({ ...PCT_BILL_6851, mix: 'gold_plain+diamond' }), ['bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain + Diamond → Gold Plain', '₹25']);
    assert.deepEqual(rowOf({ ...PCT_BILL_6851, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 }), ['bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Diamond → Diamond', '₹100']);
    assert.deepEqual(rowOf({ ...PCT_BILL_6851, mix: 'diamond', paid_as: 'diamond', rate: 100, rsos: 2, amount: 50 }),
        ['bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Diamond → Diamond · ₹100 split between 2 RSOs', '₹50']);
    /* A bill with no main category on its sale lines has an empty mix and is paid at the general rate, as on every head. */
    assert.deepEqual(rowOf({ ...PCT_BILL_6851, mix: '' }), ['bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · other items only → Gold Plain', '₹25']);
    /* The % is printed as the engine sent it (cut to 2 decimals there), never rounded and never reformatted here.
       Exactly half is "50%"; two payment rows on one invoice, ₹1,00,000 and −₹10,000 with an SLS of ₹40,000, are
       55.55%; ₹1,50,000 on an SLS of ₹1,00,000 is 33.33% (a month saved at 33.33). */
    assert.equal(rowOf(upsellPctBill('7001', 100000, 50000, 50))[0], 'bill ₹1,00,000 · SLS ₹50,000 (upsell 50%) · Gold Plain → Gold Plain');
    assert.equal(rowOf(upsellPctBill('7002', 90000, 40000, 55.55))[0], 'bill ₹90,000 · SLS ₹40,000 (upsell 55.55%) · Gold Plain → Gold Plain');
    assert.equal(rowOf(upsellPctBill('7003', 150000, 100000, 33.33))[0], 'bill ₹1,50,000 · SLS ₹1,00,000 (upsell 33.33%) · Gold Plain → Gold Plain');
    assert.equal(rowOf(upsellPctBill('7004', 84930, 40000, '52.90'))[0], 'bill ₹84,930 · SLS ₹40,000 (upsell 52.90%) · Gold Plain → Gold Plain');
    /* A month whose "Min upsell %" is saved under 50 can list a bill under it. One paisa short of half (₹99,999.99 on
       an SLS of ₹50,000) is 49.99%: this page's rupees are whole and read ₹1,00,000, so the % is what tells that bill
       from one at exactly half, and it never reads as 50. The owner's 6895 is 0.43%. */
    assert.equal(rowOf(upsellPctBill('7005', 99999.99, 50000, 49.99))[0], 'bill ₹1,00,000 · SLS ₹50,000 (upsell 49.99%) · Gold Plain → Gold Plain');
    assert.equal(rowOf(ownerBill('6895'))[0], 'bill ₹1,20,522 · SLS ₹1,20,000 (upsell 0.43%) · Gold Plain → Gold Plain');
    /* A % that was not sent is left out with its parenthesis, never worked out here from the two amounts. */
    for (const missing of [undefined, null, '', ' ', 'abc', false, Number.NaN]) {
        assert.equal(rowOf({ ...PCT_BILL_6851, upsell_pct: missing })[0], 'bill ₹84,930 · SLS ₹40,000 · Gold Plain → Gold Plain', `upsell_pct ${JSON.stringify(missing)}`);
    }
    assert.deepEqual(rowOf({ ...PCT_BILL_6851, upsell_pct: undefined, rsos: 2, amount: 12.5 }),
        ['bill ₹84,930 · SLS ₹40,000 · Gold Plain → Gold Plain · ₹25 split between 2 RSOs', '₹12.50']);
    /* An amount that was not sent is a word beside its name. */
    assert.equal(rowOf({ ...PCT_BILL_6851, sls_amount: null })[0], 'bill ₹84,930 · SLS not reported (upsell 52.9%) · Gold Plain → Gold Plain');
    assert.equal(rowOf({ ...PCT_BILL_6851, bill_value: '' })[0], 'bill not reported · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain');
    assert.deepEqual(rowOf({ ...PCT_BILL_6851, rate: undefined, rsos: 2, amount: null }),
        ['bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain · rate not reported, split between 2 RSOs', '—']);
    const thin = payoutBillList({ method: 'sls_upsell', min_upsell_pct: 50, bills: 1, list: [{ invno: ' ', showroom: null, date: null, mix: 'gold_plain', paid_as: null }] }, payoutRs).rows[0];
    assert.deepEqual([thin.id, thin.detail, thin.amount], ['Bill number not recorded', 'bill not reported · SLS not reported · Gold Plain → not reported', '—']);
    assert.doesNotMatch(`${thin.detail} ${thin.amount}`, /₹/, 'a figure that was not sent is a word, never ₹0');
    /* The bills of a head whose own number was not sent are still its bills, in its words. */
    assert.equal(payoutBillList({ ...UPSELL_PCT_BILL_HEAD, min_upsell_pct: null }, payoutRs).rows[0].detail, 'bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain');
    /* The other forms' figures are not this form's: a row never says a number of times, Kitty or a share, even if it
       carried them, and a number of times never stands in for a % that was not sent. */
    assert.equal(rowOf({ ...PCT_BILL_6851, multiple: 2.12, kitty_amount: 70000, share_pct: 87.13 })[0], 'bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain');
    assert.equal(rowOf({ ...PCT_BILL_6851, upsell_pct: undefined, multiple: 2.12, share_pct: 87.13 })[0], 'bill ₹84,930 · SLS ₹40,000 · Gold Plain → Gold Plain');
    assert.doesNotMatch(JSON.stringify(rows), /times|Kitty|MRP/);
    /* More than 100 bills: the first 100 are listed and the rest are counted, as on every head. No bill: no row. */
    const hundred = Array.from({ length: 100 }, (_, index) => ({ ...PCT_BILL_6851, invno: String(7100 + index) }));
    assert.equal(payoutBillList({ ...UPSELL_PCT_BILL_HEAD, bills: 112, list: hundred, list_more: 12 }, payoutRs).more, 12);
    assert.equal(payoutBillList({ ...UPSELL_PCT_BILL_HEAD, bills: 112, list: hundred }, payoutRs).more, 12, 'a short list is noticed even without list_more');
    assert.equal(payoutBillList({ ...UPSELL_PCT_BILL_HEAD, bills: 100, list: hundred }, payoutRs).more, 0);
    assert.deepEqual(payoutBillList(NO_UPSELL_PCT_BILL_HEAD, payoutRs), { rows: [], more: 0 });

    /* Owner: "chk me bhi bill number 6085 hoga to dlk me bhi". A bill is one showroom + bill number, so 6085 of CHK and
       6085 of DLK are two bills, each judged on its own amounts. An RSO who sold on both (the figures are made up) has
       two rows: each is named by its number AND its showroom, and the two keys differ by the showroom alone. */
    const twins = payoutBillList({ ...UPSELL_PCT_BILL_HEAD, bills: 2, counts: { gold_plain: 2, antique: 0, diamond: 0 }, pay: { gold_plain: 50, antique: 0, diamond: 0 }, total: 50,
        list: [upsellPctBill('6085', 100000, 40000, 60), upsellPctBill('6085', 90000, 40000, 55.55, { showroom: 'DLK' })] }, payoutRs);
    assert.deepEqual(twins.rows.map((row) => [row.id, row.detail, row.amount]), [
        ['Bill 6085 · CHK · 2 Oct', 'bill ₹1,00,000 · SLS ₹40,000 (upsell 60%) · Gold Plain → Gold Plain', '₹25'],
        ['Bill 6085 · DLK · 2 Oct', 'bill ₹90,000 · SLS ₹40,000 (upsell 55.55%) · Gold Plain → Gold Plain', '₹25'],
    ]);
    assert.deepEqual(twins.rows.map((row) => row.key.replace(/^\d+:/, '')), ['CHK:6085', 'DLK:6085'], 'a row key carries the showroom and the bill number');
    assert.equal(twins.more, 0);

    /* The file's note: one sentence that gives the owner's formula in words, the month's number and the report both
       amounts are read from. */
    const meta = { report: 'RSO incentive payout', generatedAt: '2026-10-10T11:00:00.000Z', coverage: '2 RSOs' };
    const fileOf = (first, second) => {
        const fileRows = [
            { emp_code: '0177', name: 'Synthetic A', branch_code: 'QA1', branch_id: 1, total: 3775, heads: { diamond: SHARE_HEAD, kitty_bill: first } },
            { emp_code: '194', name: 'Synthetic B', branch_code: 'QA1', branch_id: 1, total: 0, heads: { kitty_bill: second } },
        ];
        return payoutReportCsv({ rows: fileRows, headDefs: RSO_HEADS, meta: { ...meta, notes: payoutHeadNotes(fileRows, RSO_HEADS) } }).csv.split('\n');
    };
    const noteLines = (lines) => lines.filter((line) => line.startsWith('# Kitty on bill,'));
    const pctNote = '# Kitty on bill,"A flat amount for each sale bill whose upsell, (invoice amount − SLS paid) ÷ invoice amount, is 50% or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill."';
    const timesNote = '# Kitty on bill,"A flat amount for each sale bill whose invoice amount is 2 times the SLS amount paid on it or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill."';
    const releasedNote = '# Kitty on bill,"A flat amount for each sale bill on which Kitty (SLS + Draw discount) is 50% or more of the bill value, shared equally between the RSOs who sold on the bill."';
    const pctFile = fileOf(UPSELL_PCT_BILL_HEAD, NO_UPSELL_PCT_BILL_HEAD);
    assert.deepEqual(noteLines(pctFile), [pctNote]);
    assert.ok(pctFile.indexOf(pctNote) < pctFile.indexOf('# Rows,2'), 'the note sits inside the report block, above the row count');
    /* The formula is written with a minus sign and a division sign, as on Set RSO Incentive, never a hyphen and a slash. */
    assert.ok(pctNote.includes(`(invoice amount ${String.fromCharCode(0x2212)} SLS paid) ${String.fromCharCode(0xf7)} invoice amount`));
    /* The rupee columns do not follow the form the rule is saved in: ₹75 on bills is 75 either way, and the note is the
       only line that differs from the file of a month saved as a number of times, and of a month on the old method. */
    const header = pctFile.indexOf('Emp Code,Name,Showroom,Diamond (₹),Antique / PJWS (₹),Kitty (₹),Kitty on bill (₹),Collection (₹),Special (other) (₹),Incentive Total (₹)');
    assert.ok(header > 0, pctFile.join('\n'));
    assert.equal(pctFile[header + 1], '"=""0177""",Synthetic A,QA1,3700,0,0,75,0,0,3775');
    assert.equal(pctFile[header + 2], '"=""194""",Synthetic B,QA1,0,0,0,0,0,0,0', 'rule on and no qualifying bill is a real ₹0');
    const timesFile = fileOf(UPSELL_BILL_HEAD, NO_UPSELL_BILL_HEAD);
    assert.deepEqual(noteLines(timesFile), [timesNote]);
    assert.deepEqual(pctFile.map((line) => (line === pctNote ? timesNote : line)), timesFile);
    const releasedFile = fileOf({ ...BILL_HEAD, total: 75 }, NO_BILL_HEAD);
    assert.deepEqual(noteLines(releasedFile), [releasedNote]);
    assert.deepEqual(pctFile.map((line) => (line === pctNote ? releasedNote : line)), releasedFile);
    /* The rule is read from the first row that carries the head; while the rule is on that is every RSO's row, with or without a bill. */
    assert.deepEqual(noteLines(fileOf(NO_UPSELL_PCT_BILL_HEAD, UPSELL_PCT_BILL_HEAD)), [pctNote]);
    assert.equal(payoutBillRule([{ heads: {} }, { heads: { kitty_bill: UPSELL_PCT_BILL_HEAD } }]), UPSELL_PCT_BILL_HEAD);
    /* The month's own number as sent, and a word when it was not sent. */
    const noteOf = (head) => payoutHeadNotes([{ heads: { kitty_bill: head } }], RSO_HEADS);
    const noteAt = (pct) => [['Kitty on bill', `A flat amount for each sale bill whose upsell, (invoice amount − SLS paid) ÷ invoice amount, is ${pct} or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill.`]];
    assert.deepEqual(noteOf(UPSELL_PCT_BILL_HEAD), noteAt('50%'));
    assert.deepEqual(noteOf({ ...NO_UPSELL_PCT_BILL_HEAD, min_upsell_pct: 60 }), noteAt('60%'));
    assert.deepEqual(noteOf({ ...NO_UPSELL_PCT_BILL_HEAD, min_upsell_pct: 33.33 }), noteAt('33.33%'));
    assert.deepEqual(noteOf({ method: 'sls_upsell', min_upsell_pct: null, bills: 1, total: 25 }), noteAt('the set upsell %'));
    assert.deepEqual(noteOf({ ...UPSELL_PCT_BILL_HEAD, min_upsell_pct: ' ' }), noteAt('the set upsell %'));
    assert.doesNotMatch(JSON.stringify(noteOf(UPSELL_PCT_BILL_HEAD)), /times|multiple|Kitty \(|Draw|MRP|bill value/);
});

test('owner 10-Oct-2026, afternoon: only a head on the upsell method that carries min_upsell_pct reads by upsell %; a head saved as a number of times and every head without a method keep the released words', () => {
    const group = (text) => text.replaceAll(' ', String.fromCharCode(160));
    const wordsOf = (head) => [payoutBillSummary(head), payoutBillList(head, payoutRs), payoutHeadNotes([{ heads: { kitty_bill: head } }], RSO_HEADS)];
    const threeBills = group('Gold Plain 3 bills ₹75');

    /* A month saved by the midday release: `min_multiple` on the head, `multiple` on its bills, and no `min_upsell_pct`.
       It reads to the letter as that release reads it, and says nothing of an upsell %. */
    const timesWords = wordsOf(UPSELL_BILL_HEAD);
    assert.equal(timesWords[0], ['3 bills at 2 times the SLS amount or more', threeBills].join(' · '));
    assert.deepEqual(timesWords[1].rows.map((row) => row.detail), [
        'bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain',
        'bill ₹2,99,681 · SLS ₹54,000 (5.54 times) · Gold Plain → Gold Plain',
        'bill ₹1,19,284 · SLS ₹16,000 (7.45 times) · Gold Plain → Gold Plain',
    ]);
    assert.deepEqual(timesWords[2], [['Kitty on bill',
        'A flat amount for each sale bill whose invoice amount is 2 times the SLS amount paid on it or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill.']]);
    assert.doesNotMatch(JSON.stringify(timesWords), /upsell|%/);
    /* It still does when its bills carry a % as well, and when the key is there but holds undefined: that is "not sent". */
    assert.deepEqual(wordsOf({ ...UPSELL_BILL_HEAD, list: UPSELL_BILL_HEAD.list.map((bill) => ({ ...bill, upsell_pct: 52.9 })) }), timesWords);
    assert.deepEqual(wordsOf({ ...UPSELL_BILL_HEAD, min_upsell_pct: undefined }), timesWords);
    assert.deepEqual(wordsOf({ ...NO_UPSELL_BILL_HEAD, min_upsell_pct: undefined }), wordsOf(NO_UPSELL_BILL_HEAD));
    /* A head on the method that carries neither number is that release's head too, and its missing number is that
       release's word: the page does not guess that the month is by %. */
    assert.equal(payoutBillSummary({ bills: 3, method: 'sls_upsell', counts: UPSELL_BILL_HEAD.counts, pay: UPSELL_BILL_HEAD.pay }), ['3 bills at the set multiple of the SLS amount or more', threeBills].join(' · '));
    assert.deepEqual(payoutHeadNotes([{ heads: { kitty_bill: { method: 'sls_upsell', bills: 1, total: 25 } } }], RSO_HEADS), [['Kitty on bill',
        'A flat amount for each sale bill whose invoice amount is the set multiple of the SLS amount paid on it or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill.']]);

    /* By upsell %. 2 times and 50% pay the same bills, yet the two are never worded as each other. */
    const pctWords = wordsOf(UPSELL_PCT_BILL_HEAD);
    assert.equal(pctWords[0], ['3 bills with an upsell of 50% or more', threeBills].join(' · '));
    assert.notDeepEqual(pctWords, timesWords);
    assert.doesNotMatch(JSON.stringify(pctWords), /times|multiple|Kitty at|Kitty ₹|Kitty \(|MRP|bill value|not reported/);
    /* The key decides, as it does for the engine: a head that carries min_upsell_pct reads by % beside a min_multiple
       too, beside stray figures of the old method, and with bills that carry a number of times as well. */
    assert.deepEqual(wordsOf({ ...UPSELL_PCT_BILL_HEAD, min_multiple: 2 }), pctWords);
    assert.deepEqual(wordsOf({ ...UPSELL_PCT_BILL_HEAD, min_multiple: 3, min_share_pct: 50, base: 'mrp_with_tax' }), pctWords);
    assert.deepEqual(wordsOf({ ...UPSELL_PCT_BILL_HEAD, list: UPSELL_PCT_BILL_HEAD.list.map((bill) => ({ ...bill, multiple: 2.12 })) }), pctWords);
    /* Its number not sent, beside a min_multiple: the word for the %, never "2 times" and never 50. */
    const noNumber = wordsOf({ ...UPSELL_PCT_BILL_HEAD, min_upsell_pct: null, min_multiple: 2 });
    assert.equal(noNumber[0], ['3 bills with an upsell of the set upsell % or more', threeBills].join(' · '));
    assert.match(noNumber[2][0][1], / is the set upsell % or more \(Payment-Wise Collection\), /);
    assert.doesNotMatch(JSON.stringify(noNumber), /times|multiple|50%/);

    /* A head with no `method` is a released head on the old method whatever else it holds, min_upsell_pct included. */
    const { method: _named, ...unnamed } = UPSELL_PCT_BILL_HEAD;
    assert.equal(payoutBillSummary(unnamed), ['3 bills with Kitty at the set share or more of the bill', threeBills].join(' · '));
    assert.equal(payoutBillList(unnamed, payoutRs).rows[0].detail, 'bill ₹84,930 · Kitty not reported · Gold Plain → Gold Plain');
    assert.deepEqual(wordsOf({ ...unnamed, method: undefined }), wordsOf(unnamed));
    assert.deepEqual(wordsOf({ ...BILL_HEAD, min_upsell_pct: 50 }), wordsOf(BILL_HEAD));
    assert.deepEqual(wordsOf({ ...MRP_BILL_HEAD, min_upsell_pct: 50 }), wordsOf(MRP_BILL_HEAD));
    assert.doesNotMatch(JSON.stringify([wordsOf({ ...BILL_HEAD, min_upsell_pct: 50 }), wordsOf({ ...MRP_BILL_HEAD, min_upsell_pct: 50 })]), /upsell|SLS amount|SLS ₹|times/);

    /* A `method` this page does not know is not made the upsell method by min_upsell_pct. It reads as it did: the rule
       is said to be not reported, or, on a head that carries the old method's own figure, the old method's words. */
    for (const method of ['', 'SLS_UPSELL', ' sls_upsell', 'sls_upsell ', 'upsell_pct', 'sls_upsell_pct', 'toString', '__proto__', null, true, false, 1, 0, {}, ['sls_upsell']]) {
        const head = { ...UPSELL_PCT_BILL_HEAD, method };
        const label = `method ${JSON.stringify(method)}`;
        assert.equal(payoutBillSummary(head), ['3 bills, rule not reported', threeBills].join(' · '), label);
        assert.deepEqual(payoutBillList(head, payoutRs).rows.map((row) => row.detail), [
            'bill ₹84,930 · rule figures not reported · Gold Plain → Gold Plain',
            'bill ₹2,99,681 · rule figures not reported · Gold Plain → Gold Plain',
            'bill ₹1,19,284 · rule figures not reported · Gold Plain → Gold Plain',
        ], label);
        assert.deepEqual(payoutHeadNotes([{ heads: { kitty_bill: head } }], RSO_HEADS), [['Kitty on bill', 'A flat amount for each qualifying sale bill (rule not reported).']], label);
        assert.doesNotMatch(JSON.stringify(wordsOf(head)), /upsell|SLS|times|%|Kitty at|Kitty ₹|Kitty not|MRP|Payment-Wise|₹0(?![\d,.])|NaN|undefined/, label);
        assert.deepEqual(wordsOf({ ...BILL_HEAD, method, min_upsell_pct: 50 }), wordsOf(BILL_HEAD), `${label} on a head with min_share_pct`);
    }
});

test('owner 9-Oct-2026: an RSO\'s part of a bill keeps its paise, and a whole amount stays whole', () => {
    const parts = [[12.5, '₹12.50'], [8.33, '₹8.33'], [24.99, '₹24.99'], [162.5, '₹162.50'], [1237.5, '₹1,237.50'], ['12.50', '₹12.50'],
        [5, '₹5'], [25, '₹25'], [50, '₹50'], [100, '₹100'], [100000, '₹1,00,000'], ['25.00', '₹25'], [0, '₹0']];
    for (const [value, text] of parts) assert.equal(payoutPartRs(value), text, String(value));
    /* The page's own rupee format has no paise, which is why a part is not printed with it. */
    assert.doesNotMatch(`${payoutRs(12.5)} ${payoutRs(8.33)}`, /\./);
    /* A figure that was not sent is the page's dash, or the word asked for: never ₹0. */
    for (const missing of [undefined, null, '', ' ', 'abc', false, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(payoutPartRs(missing), '—', String(missing));
    assert.equal(payoutPartRs(undefined, 'rate not reported,'), 'rate not reported,');
});

test('owner 9-Oct-2026: every head bar is toned by a token that every theme defines, one tone to a head', () => {
    const heads = [...RSO_HEADS, ...pageHeadDefs('HEAD_DEFS_STAFF')];
    /* The colour blocks of the tokens file: the :root fallback and the three themes that sit on .ax-root. */
    const tokens = readFileSync(new URL('../src/anvatrix/design/tokens.css', import.meta.url), 'utf8');
    const themes = [':root', '.ax-root, .ax-root[data-theme="light"]', '.ax-root[data-theme="dark"]', '.ax-root[data-theme="ai"]'].map((selector) => {
        const start = tokens.indexOf(`${selector} {`);
        assert.ok(start >= 0, `tokens.css has no "${selector}" block`);
        return { selector, body: tokens.slice(start, tokens.indexOf('}', start)) };
    });
    const toneOf = new Map();
    for (const head of heads) {
        const token = /^var\((--[a-z-]+)\)$/.exec(head.tone)?.[1];
        assert.ok(token, `${head.key}: a head bar is toned by a theme token, never a literal colour`);
        /* The names used until 9-Oct-2026 were set nowhere, so every bar was drawn with no fill. */
        for (const theme of themes) assert.match(theme.body, new RegExp(`\\s${token}:\\s*#[0-9a-f]{6,8};`), `${token} (${head.label}) is not set in "${theme.selector}"`);
        /* A head on both lists keeps its tone. */
        if (toneOf.has(head.key)) assert.equal(head.tone, toneOf.get(head.key), `${head.key} has two tones`);
        toneOf.set(head.key, head.tone);
    }
    assert.deepEqual([...toneOf.keys()].sort(), ['antique', 'collection', 'diamond', 'kitty', 'kitty_bill', 'sale', 'special_other']);
    assert.equal(new Set(toneOf.values()).size, toneOf.size, `two heads share a tone: ${JSON.stringify([...toneOf])}`);
    assert.doesNotMatch(payoutPageSource, /var\(--color-/);
});

test('owner 9-Oct-2026: a month whose plan is not saved says so above the RSO payout list, and a refused Finalize shows the server\'s words', () => {
    assert.equal(payoutPlanNote('last_month'),
        'This month\'s incentive plan is not saved yet. It is worked out on last month\'s plan until it is saved on Set RSO Incentive.');
    assert.equal(payoutPlanNote('default'),
        'This month\'s incentive plan is not saved yet. It is worked out on the built-in template until it is saved on Set RSO Incentive.');
    /* A saved month carries no plan_source, and nothing is claimed for a value this page does not know. */
    for (const other of [undefined, null, '', 'saved', 'template', 'toString', 0, true, {}]) assert.equal(payoutPlanNote(other), null, String(other));

    /* The notice is drawn on the RSO tab only (the staff classes have no such plan), from the payload's plan_source,
       with the page's other month-level notices: after the Finalize error and above the class tabs and the list. */
    const drawn = '{isRso && !loading && !error && <PlanNotSavedNote planSource={data?.plan_source} />}';
    const finalizeError = '{finalizeFailure && <p className="tgx-feedback" role="alert">{finalizeFailure}</p>}';
    const at = (text) => payoutPageSource.indexOf(text);
    assert.ok(at(finalizeError) > 0 && at(drawn) > at(finalizeError), 'the notice is not with the month-level notices');
    assert.ok(at(drawn) < at('<div className="tva-tabs" role="tablist"') && at(drawn) < at('id="tgx-payout-list"'), 'the notice is not above the list');
    assert.equal(payoutPageSource.split('<PlanNotSavedNote ').length - 1, 1, 'one notice');
    /* The download of such a month carries the same sentence in its report block. */
    assert.match(payoutPageSource, /const planNote = isRso \? payoutPlanNote\(data\?\.plan_source\) : null;/);
    assert.match(payoutPageSource, /\.\.\.\(planNote \? \[\['Incentive plan', planNote\]\] : \[\]\),/);

    /* Finalize is refused for such a month (409 INCENTIVE_PLAN_NOT_SAVED). The page shows the server's own sentence,
       unchanged, where every Finalize error is shown. */
    for (const message of [
        'Save this month\'s plan on Set RSO Incentive before finalizing. It is still worked out on last month\'s plan.',
        'Save this month\'s plan on Set RSO Incentive before finalizing. It is still worked out on the built-in template.',
    ]) {
        const refusal = { response: { status: 409, data: { message, code: 'INCENTIVE_PLAN_NOT_SAVED' } } };
        assert.equal(getApiErrorMessage(refusal, 'Could not finalize RSO incentive.'), message);
    }
    assert.ok(payoutPageSource.includes('catch (e) {setFinalizeFailure(getApiErrorMessage(e, `Could not finalize ${label} incentive.`));}'), 'a failed Finalize no longer shows the server\'s message');
});

test('owner 16-Oct-2026: the Undo finalize dialog names the class, the month and the snapshot that goes, and where it can still be read', () => {
    const rupees = (n) => (n == null ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`);
    /* The owner's case: October's Showroom Manager payout, finalized by mistake. */
    assert.deepEqual(payoutUndoFinalizeText({ classLabel: 'Showroom Manager', unit: 'manager', monthLabel: 'Oct 2026', count: 12, total: 184500, isRso: false }, rupees), {
        title: 'Undo finalize — Showroom Manager incentive, Oct 2026?',
        message: 'The saved Showroom Manager snapshot for Oct 2026 (12 managers, ₹1,84,500) is removed. '
            + 'Everyone sees the live figures again until it is finalized again. '
            + 'The removed snapshot stays in the Change history on Set Staff Incentive.',
    });
    /* One person reads in the singular; the RSO payout is edited, and its history read, on Set RSO Incentive. */
    assert.equal(payoutUndoFinalizeText({ classLabel: 'RSO', unit: 'RSO', monthLabel: 'Oct 2026', count: 1, total: 120, isRso: true }, rupees).message,
        'The saved RSO snapshot for Oct 2026 (1 RSO, ₹120) is removed. Everyone sees the live figures again until it is finalized again. '
        + 'The removed snapshot stays in the Change history on Set RSO Incentive.');
    assert.equal(payoutUndoFinalizeText({ classLabel: 'Floor Manager', unit: 'floor mgr', monthLabel: 'Sep 2026', count: 0, total: 0, isRso: false }, rupees).message,
        'The saved Floor Manager snapshot for Sep 2026 (0 floor mgrs, ₹0) is removed. Everyone sees the live figures again until it is finalized again. '
        + 'The removed snapshot stays in the Change history on Set Staff Incentive.');
    /* A total the page does not have is printed as the page prints it, never as ₹0. */
    assert.match(payoutUndoFinalizeText({ classLabel: 'Other Staff', unit: 'staff', monthLabel: 'Oct 2026', count: 3, total: null, isRso: false }, rupees).message, /\(3 staffs, —\)/);

    /* The page: a Super admin alone, on a finalized snapshot (not "View live"), beside View live; the reason dialog the
       target unlock uses (required, 3-500 characters, refused reasons kept on its field), never a native confirm. */
    assert.match(payoutPageSource, /const isSuperAdmin = user\?\.role === 'super_admin';/);
    assert.match(payoutPageSource, /\{isSuperAdmin && data\?\.finalized && !live && <Button label="Undo finalize" variant="ghost" size="sm"/);
    assert.ok(payoutPageSource.indexOf('label="Undo finalize"') > payoutPageSource.indexOf("live ? 'View saved' : 'View live'"), 'Undo finalize is not beside View live');
    assert.match(payoutPageSource, /await targetsApi\.unfinalizeIncentive\(month, tab, reason\);/);
    assert.match(payoutPageSource, /<ConfirmWithReasonDialog\s+open=\{confirmUndo\}/);
    assert.match(payoutPageSource, /confirmLabel="Undo finalize"/);
    assert.match(payoutPageSource, /maxLength=\{TARGET_REASON_MAX\}/);
    assert.match(payoutPageSource, /const refused = reasonRefusal\(e\);/);
    assert.equal(TARGET_REASON_MAX, 500);
    assert.doesNotMatch(payoutPageSource, /window\.(confirm|alert|prompt)\(/);
    /* The snapshot note says what the button does, to a Super admin only, on both kinds of tab. */
    assert.equal(payoutPageSource.split('{isSuperAdmin && UNDO_HINT}').length - 1, 2);
    assert.match(payoutPageSource, /const UNDO_HINT = ' “Undo finalize” removes this snapshot, so the month is worked out live again for everyone until it is finalized again\.';/);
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
