import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { validateRecoveryEvidence } from '../scripts/repair-branch-report-gaps.mjs';
import { stitchKittyRows } from '../src/services/kitty.service.js';
import { pool } from '../src/config/db.js';

after(()=>pool.end());
const rows = (rso, value=100, pre=0) => stitchKittyRows([{
    BO_CODE:'TEST',RSO_NAME:rso,'Scheme_NEWACC':1,'Scheme_NEWVALUE':value,'Scheme_PREACC':0,'Scheme_PREVALUE':pre,
}],{default:6,perScheme:{}}).serviceRows;
const evidence = () => ({scope:{cutoff:6,periods:1},kittyMonth:[...rows('First'),...rows('Second')],
    windows:[{kind:'day',serviceRows:rows('First')},{kind:'day',serviceRows:rows('Second')}],
    salesRows:[{CODE:'TEST',INVNO:'synthetic',QTY:1}],salesConfirmation:[{CODE:'TEST',INVNO:'synthetic',QTY:1}]});
test('recovery evidence reconciles independently observed source data',()=>assert.equal(validateRecoveryEvidence(evidence()),true));
test('same grand total with wrong RSO distribution is rejected',()=>{
    const s=evidence();s.windows=[{kind:'day',serviceRows:rows('First',90)},{kind:'day',serviceRows:rows('Second',110)}];
    assert.throws(()=>validateRecoveryEvidence(s),/reconcile by RSO/);
});
test('PRE mismatch and unknown source metrics cannot be hidden by matching NEW values',()=>{
    const s=evidence();s.windows[0].serviceRows=rows('First',100,20);
    assert.throws(()=>validateRecoveryEvidence(s),/reconcile by RSO/);
    const empty=evidence();empty.windows[0].serviceRows[0].raw_row.Scheme_PREVALUE=null;
    assert.throws(()=>validateRecoveryEvidence(empty),/unknown or invalid/);
});
test('changed Sales source and edited stitched metrics block recovery',()=>{
    const s=evidence();s.salesConfirmation[0].QTY=-1;
    assert.throws(()=>validateRecoveryEvidence(s),/identical independent/);
    const changed=evidence();changed.windows[0].serviceRows[0].new_value_total=90;
    assert.throws(()=>validateRecoveryEvidence(changed),/differs from its raw source/);
});
test('missing and whitespace-only source columns never become recovery zeros',()=>{
    const s=evidence();delete s.windows[0].serviceRows[0].raw_row.Scheme_PREVALUE;
    assert.throws(()=>validateRecoveryEvidence(s),/all four metrics/);
    const blank=evidence();blank.windows[0].serviceRows[0].raw_row.Scheme_PREVALUE=' ';
    assert.throws(()=>validateRecoveryEvidence(blank),/unknown or invalid/);
});
