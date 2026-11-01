import test from 'node:test';
import assert from 'node:assert/strict';
import { projectVerifiedKittyRows, KITTY_REPORT_PROJECTION_REVISION as projection } from '../src/utils/kittyReportProjection.js';

const config = { branchId: 1, branchCode: 'TST', month: '2026-10' };
const row = () => ({ branch_id: 1, branch_code: 'TST', rso_source_key: 'E:7',
    attributes: { projection, rso_name_raw: 'Synthetic-007', emp_code: '7', scheme_names: ['BDN:विशेष'] },
    metrics: { new_acc_total: '3', new_value_total: '100.01', pre_acc_total: '1', pre_value_total: '0.02', net_acc_total: '2', net_value_total: '99.99',
        'scheme:BDN:विशेष:new_acc': '3', 'scheme:BDN:विशेष:new_value': '100.01', 'scheme:BDN:विशेष:pre_acc': '1',
        'scheme:BDN:विशेष:pre_value': '0.02', 'scheme:BDN:विशेष:cutoff': '6' } });
const reject = value => assert.throws(() => projectVerifiedKittyRows(value, config), { code: 'KITTY_VERIFIED_PROJECTION_INVALID' });

test('v1 keeps exact cents, unicode/colon scheme names and canonical shared employee identity', () => {
    const result = projectVerifiedKittyRows([row()], config)[0];
    assert.equal(result.new_value_total, '100.01'); assert.equal(result.net_value_total, '99.99');
    assert.equal(result.emp_code, '7'); assert.equal(result.rso_key, 'E:7');
    assert.equal(result.schemes['BDN:विशेष'].pre_value, '0.02');
    assert.deepEqual(projectVerifiedKittyRows([], config), []);
});

test('missing/unknown fields, noncanonical decimals, overflows and inconsistent per-scheme totals are rejected', () => {
    const mutations = [
        r => { delete r.attributes.scheme_names; }, r => { r.attributes.unversioned = 'x'; },
        r => { r.attributes.projection = 'unknown'; }, r => { r.metrics.unknown = '0'; },
        r => { delete r.metrics['scheme:BDN:विशेष:pre_acc']; },
        r => { r.metrics['scheme:BDN:विशेष:new_value'] = 100.01; },
        r => { r.metrics['scheme:BDN:विशेष:new_value'] = '100.010'; },
        r => { r.metrics['scheme:BDN:विशेष:new_value'] = '100.011'; },
        r => { r.metrics['scheme:BDN:विशेष:new_value'] = '10000000000000000'; },
        r => { r.metrics['scheme:BDN:विशेष:new_acc'] = '2147483648'; },
        r => { r.metrics['scheme:BDN:विशेष:new_value'] = '100.02'; },
        r => { r.metrics.net_value_total = '100'; }, r => { r.metrics.new_acc_total = '-0'; },
        r => { r.metrics.new_acc_total = null; }, r => { r.attributes.emp_code = '007'; },
        r => { r.attributes.rso_name_raw = 'NoEmployee'; }, r => { r.rso_source_key = 'E:8'; },
        r => { r.branch_code = 'OTHER'; }, r => { r.attributes.scheme_names.push('BDN:विशेष'); },
    ];
    for (const mutate of mutations) { const value = row(); mutate(value); reject([value]); }
    reject([row(), row()]);
});

test('every configured scheme and effective cutoff is required, and row scheme universes must agree', () => {
    assert.throws(() => projectVerifiedKittyRows([row()], { ...config, cutoffRows: [{ scheme_name: 'MISSING', prematured_inst_no: 6 }] }), { code: 'KITTY_VERIFIED_PROJECTION_INVALID' });
    assert.throws(() => projectVerifiedKittyRows([row()], { ...config, cutoffRows: [{ scheme_name: '*', prematured_inst_no: 8 }] }), { code: 'KITTY_VERIFIED_PROJECTION_INVALID' });
    assert.equal(projectVerifiedKittyRows([row()], { ...config, cutoffRows: [{ scheme_name: '*', prematured_inst_no: 8 }, { scheme_name: 'BDN:विशेष', prematured_inst_no: 6 }] }).length, 1);
    const second = row(); second.attributes.emp_code = '8'; second.attributes.rso_name_raw = 'Synthetic-8'; second.rso_source_key = 'E:8';
    second.attributes.scheme_names = ['OTHER'];
    second.metrics = Object.fromEntries(Object.entries(second.metrics).map(([key, value]) => [key.replace('BDN:विशेष', 'OTHER'), value]));
    reject([row(), second]);
});
