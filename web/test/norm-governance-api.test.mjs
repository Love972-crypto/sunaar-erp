/* U178 (W9-04 follow-ups 5, 6 and 7): norm governance calls live in
   api/org.js, the MFG save takes an explicit reason, and the approval button
   follows its own permission, which mirrors allowNormApprove on the server.
   The API client is replaced by a recorder, as in stock-export-api.test.mjs;
   no request leaves the process. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { ROLES, canApproveNormIncreases, canEditNormStructure } from '../src/utils/permissions.js';

const read = (path) => fs.readFile(new URL(path, import.meta.url), 'utf8');

const source = await read('../src/api/org.js');
const clientImport = "import { api } from './client.js';";
assert.ok(source.includes(clientImport));
const stub = `export const calls=[]; const record=(method)=>async (url,body,options)=>{calls.push({method,url,body,options});return {data:{ok:method}};};
const api={get:async (url,options)=>{calls.push({method:'get',url,options});return {data:{ok:'get'}};},post:record('post'),put:record('put'),delete:async (url,options)=>{calls.push({method:'delete',url,options});return {data:{ok:'delete'}};}};`;
const module = await import(`data:text/javascript;base64,${Buffer.from(source.replace(clientImport, stub)).toString('base64')}`);
const { orgApi, calls } = module;
const last = () => { const call = calls.at(-1); return { ...call, request: new URL(call.url, 'http://fixture') }; };

test('the proposal queue sends category, status and page, and drops blank values', async () => {
    const data = await orgApi.normsProposals({ main_category: 'gold-plain', status: 'pending', page: 2 });
    let { method, request } = last();
    assert.equal(method, 'get');
    assert.equal(request.pathname, '/org/norms/proposals');
    assert.deepEqual(Object.fromEntries(request.searchParams), { main_category: 'gold-plain', status: 'pending', page: '2' });
    assert.deepEqual(data, { ok: 'get' }, 'returns r.data');

    await orgApi.normsProposals({ main_category: 'diamond', status: '', page: undefined });
    ({ request } = last());
    assert.deepEqual(Object.fromEntries(request.searchParams), { main_category: 'diamond' });
});

test('approve and reject post the reason to the encoded proposal id', async () => {
    for (const [method, action] of [['normsApproveProposal', 'approve'], ['normsRejectProposal', 'reject']]) {
        const data = await orgApi[method]('41', 'Stock turn supports it');
        let call = last();
        assert.equal(call.method, 'post');
        assert.equal(call.url, `/org/norms/proposals/41/${action}`);
        assert.deepEqual(call.body, { reason: 'Stock turn supports it' });
        assert.deepEqual(data, { ok: 'post' });

        await orgApi[method]('7/../x', 'Reason');
        call = last();
        assert.equal(call.url, `/org/norms/proposals/7%2F..%2Fx/${action}`, 'the id cannot change the path');
    }
});

test('the slab layout save puts the whole body to the encoded product path', async () => {
    const body = { slabs: [{ id: 3, min_weight: '0', max_weight: '5' }], reason: 'Re-slab', remap: { expected_fingerprint: 'f1', acknowledge_baseline_loss: false } };
    const data = await orgApi.normsSaveSlabLayout(12, body);
    let call = last();
    assert.equal(call.method, 'put');
    assert.equal(call.url, '/org/norms/products/12/slab-layout');
    assert.equal(call.body, body, 'the body is sent unchanged');
    assert.deepEqual(data, { ok: 'put' });

    await orgApi.normsSaveSlabLayout('12?x=1', body);
    call = last();
    assert.equal(call.url, '/org/norms/products/12%3Fx%3D1/slab-layout');
});

test('the MFG save sends exactly the reason it is given; no scoped reason is left behind', async () => {
    assert.equal('withNormChangeReason' in module, false, 'the scoped-reason helper is gone');
    assert.doesNotMatch(source, /scopedNormChangeReason/);

    const items = [{ mfg_type_id: 20, slab_id: 7, branch_id: 4, norm_pcs: 5, expected_revision: null }];
    await orgApi.mfgSaveValues(items, 'Festival stock');
    let call = last();
    assert.equal(call.method, 'put');
    assert.equal(call.url, '/org/norms/mfg-values');
    assert.deepEqual(call.body, { values: items, reason: 'Festival stock' });

    await orgApi.mfgSaveValues(items);
    call = last();
    assert.equal(call.body.reason, undefined, 'without a reason nothing is filled in; the server refuses the change');
});

test('the MFG editor and the page pass the drawer reason straight through', async () => {
    const hook = await read('../src/pages/stock/useNormMfgEditor.js');
    assert.match(hook, /const save = async \(reason\) =>/);
    assert.match(hook, /orgApi\.mfgSaveValues\(items, reason\)/);

    const page = await read('../src/pages/stock/StockNorms.jsx');
    assert.doesNotMatch(page, /withNormChangeReason/);
    assert.doesNotMatch(page, /normGovernanceApi/);
    assert.doesNotMatch(page, /from '\.\.\/\.\.\/api\/client\.js'/, 'the page calls orgApi, not the raw client');
    assert.match(page, /const onSaveMfg = async \(reason\) => \{\s*const result = await mfgEditor\.save\(reason\);/);
    assert.match(page, /if \(reasonDraft\.kind === 'mfg'\) \{[\s\S]*?await onSaveMfg\(reason\);\s*return;/);
    assert.match(page, /orgApi\.normsProposals\(/);
    assert.match(page, /orgApi\.normsApproveProposal\(proposal\.id, reason\)/);
    assert.match(page, /orgApi\.normsRejectProposal\(proposal\.id, reason\)/);
    assert.match(page, /orgApi\.normsSaveSlabLayout\(activeId, body\)/);
    assert.match(page, /const canApproveIncreases = canApproveNormIncreases\(user\);/);
});

test('canApproveNormIncreases admits exactly the roles of allowNormApprove', async () => {
    const routes = await read('../../backend/src/routes/org.routes.js');
    const match = routes.match(/const allowNormApprove\s*=\s*requireRole\(([^)]*)\)/);
    assert.ok(match, 'allowNormApprove is declared with requireRole');
    const serverRoles = [...match[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort();
    assert.deepEqual(serverRoles, ['admin', 'inventory', 'super_admin']);

    for (const role of Object.values(ROLES)) {
        assert.equal(canApproveNormIncreases({ role }), serverRoles.includes(role), `role ${role}`);
    }
    assert.equal(canApproveNormIncreases(null), false);
    assert.equal(canApproveNormIncreases(undefined), false);
    assert.equal(canApproveNormIncreases({}), false);
    /* A branch manager proposes; only head office approves. */
    assert.equal(canApproveNormIncreases({ role: 'branch_manager' }), false);
});

test('structure editing keeps its own rule, mirroring allowNormStructureEdit', async () => {
    const routes = await read('../../backend/src/routes/org.routes.js');
    const match = routes.match(/const allowNormStructureEdit\s*=\s*requireRole\(([^)]*)\)/);
    assert.ok(match, 'allowNormStructureEdit is declared with requireRole');
    const serverRoles = [...match[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]);
    for (const role of Object.values(ROLES)) {
        assert.equal(canEditNormStructure({ role }), serverRoles.includes(role), `role ${role}`);
    }
});
