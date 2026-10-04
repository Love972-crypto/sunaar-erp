import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const apiSource = await fs.readFile(new URL('../src/api/vendorOrder.api.js', import.meta.url), 'utf8');
const cartSource = await fs.readFile(new URL('../src/components/vendor/VendorCartDrawer.jsx', import.meta.url), 'utf8');
const drawerSource = await fs.readFile(new URL('../src/components/stock/NormOrderDrawer.jsx', import.meta.url), 'utf8');
const readinessSource = await fs.readFile(new URL('../src/components/vendor/CapacityReadinessNotice.jsx', import.meta.url), 'utf8');
const wisSource = await fs.readFile(new URL('../src/pages/sales/WhatIsSold.jsx', import.meta.url), 'utf8');

const transformed = apiSource.replace(
    "import { api } from './client.js';",
    `export const calls=[]; const api={get:async (url)=>{calls.push({url});return {data:{ok:true}};}};`,
);
const module = await import(`data:text/javascript;base64,${Buffer.from(transformed).toString('base64')}`);

test('orderingReadiness hits /capacity/readiness/mine; capacity review stays on the reviewer path', async () => {
    assert.equal(typeof module.vendorOrderApi.orderingReadiness, 'function');
    await module.vendorOrderApi.orderingReadiness();
    assert.equal(module.calls.at(-1).url, '/vendors/orders/capacity/readiness/mine');
    await module.vendorOrderApi.capacityReadiness();
    assert.equal(module.calls.at(-1).url, '/vendors/orders/capacity/readiness');
});

test('cart and norm drawer load ordering readiness for every ordering role', () => {
    assert.match(cartSource, /vendorOrderApi\.orderingReadiness\(\)/);
    assert.doesNotMatch(cartSource, /vendorOrderApi\.capacityReadiness\(\)/);
    assert.match(cartSource, /describeBlock\(/);
    assert.match(drawerSource, /vendorOrderApi\.orderingReadiness\(\)/);
    assert.doesNotMatch(drawerSource, /vendorOrderApi\.capacityReadiness\(\)/);
    assert.match(drawerSource, /export const describeBlock/);
});

/* U177: the readiness notice and its helpers moved to their own module; the
   drawer keeps describeBlock, and every user imports the module directly. */
test('the readiness notice and its helpers live in CapacityReadinessNotice.jsx', () => {
    for (const name of ['CapacityReadinessNotice', 'readinessForBranch', 'readinessDisablesOrdering', 'capacityReviewPath', 'reviewTabFor']) {
        assert.match(readinessSource, new RegExp(`export const ${name}\\b`), `${name} is exported by the module`);
        assert.doesNotMatch(drawerSource, new RegExp(`export const ${name}\\b`), `${name} is no longer defined in the drawer`);
    }
    /* `from\s*'`: the rebuilt drawer wraps the import so `from` ends a line
       (formatting only; the module and its path are unchanged). */
    const fromModule = /from\s*'(\.\/|\.\.\/vendor\/|\.\.\/\.\.\/components\/vendor\/)CapacityReadinessNotice\.jsx'/;
    for (const [label, source] of [['NormOrderDrawer', drawerSource], ['VendorCartDrawer', cartSource]]) {
        assert.match(source, fromModule, `${label} imports the readiness module`);
    }
    /* Owner decision 4-Oct-2026 (OWNER_DECISIONS batch 25): a What Is Sold order is not
       limited by the norm, so What Is Sold no longer shows the ordering-readiness notice. */
    assert.doesNotMatch(wisSource, fromModule, 'What Is Sold has no readiness gate');
    assert.doesNotMatch(wisSource, /orderingReadiness\(\)/);
    assert.doesNotMatch(wisSource, /from '\.\.\/\.\.\/components\/stock\/NormOrderDrawer\.jsx'/, 'What Is Sold no longer imports the drawer');
    /* PREMISE CHANGE, stated openly (24-Sep-2026): the Cursor rebuild deleted
       components/stock/NormOrderDrawer.css (its rules now live in
       anvatrix/norm-order-bridge.css) and the notice renders the Anvatrix
       Banner, which brings its own styles. The rule is the same: the notice
       stands on its own and never pulls in the drawer. */
    assert.match(readinessSource, /import \{ Banner \} from '\.\.\/\.\.\/anvatrix\/Data\.jsx';/, 'the notice keeps its styles without the drawer');
    assert.doesNotMatch(readinessSource, /(from\s*|import\s*)'[^']*NormOrderDrawer/, 'and imports nothing from the drawer');
});
