import test from 'node:test';
import assert from 'node:assert/strict';
import { incentiveGateShift, legacyStaffGates, staffGateKey, staffHeadPayout } from '../src/services/incentiveGates.js';
import { runStaffEngine } from '../src/services/incentiveWhatIf.js';

const rule = (head_slug, gate_metric, threshold_pct, direction = 'down', slabs_down = 1, gate_category = null) =>
    ({ head_slug, gate_metric, threshold_pct, direction, slabs_down, gate_category });
const ladder = [0, 50, 100, 150].map((threshold_pct, i) => ({ threshold_pct, rate: (i + 1) * 100, rate_type: 'flat' }));
const ctx = { P: { scoredTotal: (base, pct) => base * pct / 100 }, scorePct: null };
const input = (gates) => ({
    ladders: { sale: ladder, diamond: ladder, antique: ladder, kitty: ladder }, gates,
    sale: 50, diamond: 25, antique: 25, saleTarget: 100, diamondTarget: 50, antiqueTarget: 50,
    kittyVal: 50, kittyNetVal: 40, kittyTarget: 100, collectionVal: 50, collectionTarget: 100,
});

test('legacy staff defaults are independent editable rules for Diamond and Antique only', () => {
    const defaults = legacyStaffGates();
    assert.deepEqual(defaults, [rule('diamond', 'store_total_sale', 80), rule('antique', 'store_total_sale', 80)]);
    defaults[0].threshold_pct = 5;
    assert.equal(legacyStaffGates()[0].threshold_pct, 80);
});

test('staff category metrics resolve canonical names and infer only supported heads', () => {
    assert.equal(staffGateKey(rule('kitty', 'store_category_sale', 80, 'down', 1, 'diamond-jewellery')), 'diamond');
    assert.equal(staffGateKey(rule('sale', 'store_category_sale', 80, 'down', 1, 'pjws')), 'antique');
    assert.equal(staffGateKey(rule('sale', 'store_category_sale', 80)), 'sale');
    assert.equal(staffGateKey(rule('kitty', 'store_category_sale', 80)), null);
    assert.equal(staffGateKey(rule('kitty', 'store_category_sale', 80, 'down', 1, '__proto__')), null);
});

test('down is strict below, up includes equality and each direction takes its strongest rule', () => {
    const rules = [rule('sale', 'store_total_sale', 80, 'down', 2), rule('sale', 'kitty_vs_store_kitty', 80, 'down', 3),
        rule('sale', 'collection', 50, 'up', 2)];
    const shift = incentiveGateShift(rules, (g) => g.gate_metric === 'collection' ? 50 : 79.99999999);
    assert.deepEqual([shift.down, shift.up, shift.fired.length], [3, 2, 3]);
    assert.equal(incentiveGateShift(rules.slice(0, 1), () => 80).down, 0);
    assert.deepEqual(incentiveGateShift(rules, () => null), { down: 0, up: 0, fired: [] });
});

test('staff shifts combine before clamping and cannot manufacture a first earned slab', () => {
    const rules = [rule('sale', 'store_total_sale', 80, 'down', 3), rule('sale', 'collection', 50, 'up', 2)];
    const paid = staffHeadPayout(ladder, 100, 999, rules, (g) => g.gate_metric === 'collection' ? 50 : 40);
    assert.deepEqual([paid.idx, paid.effIdx, paid.down, paid.up, paid.pay], [2, 1, 1, 0, 200]);
    const floor = staffHeadPayout(ladder, 0, 999, rules.slice(0, 1), () => 40);
    assert.deepEqual([floor.effIdx, floor.down, floor.pay], [0, 0, 100]);
    const unearned = staffHeadPayout(ladder.slice(1), 20, 999, [rule('sale', 'collection', 0, 'up', 99)], () => 100);
    assert.deepEqual([unearned.idx, unearned.pay, unearned.up], [-1, 0, 0]);
});

test('saved empty gates remove the legacy demotion from the actual and hypothetical staff engine', () => {
    const empty = runStaffEngine(input([]), null, ctx);
    const legacy = input(undefined);
    const old = runStaffEngine(legacy, null, ctx);
    assert.equal(empty.heads.diamond.total, 200);
    assert.equal(old.heads.diamond.total, 100);
});

test('a staff condition changes the shared Sale or Kitty achievement and every affected head', () => {
    const plan = input([rule('sale', 'store_total_sale', 100, 'up'), rule('kitty', 'store_total_sale', 100, 'up')]);
    const current = runStaffEngine(plan, null, ctx);
    const reached = runStaffEngine(plan, { gate: { key: 'sale', value: 100 } }, ctx);
    assert.equal(current.heads.sale.total, 200);
    assert.deepEqual([reached.heads.sale.total, reached.heads.kitty.total], [400, 300]);
    assert.deepEqual([reached.heads.sale.value, reached.heads.kitty.value], [50, 40], 'condition scenarios keep today\'s payout bases');
});

test('unknown staff gate measures remain inactive in all-met projections', () => {
    const plan = { ...input([rule('kitty', 'collection', 80)]), gateMeasures: { collection: null } };
    const current = runStaffEngine(plan, null, ctx);
    const projected = runStaffEngine(plan, { allMet: true }, ctx);
    assert.equal(current.heads.kitty.total, 200);
    assert.equal(projected.heads.kitty.total, 200);
    assert.equal(projected.measures.collection, null);
});

test('a category gate changes its target achievement without pretending its sales mix or value changed', () => {
    const plan = input([rule('kitty', 'store_category_sale', 80, 'down', 1, 'pjws')]);
    const now = runStaffEngine(plan, null, ctx);
    const projected = runStaffEngine(plan, { gate: { key: 'antique', value: 80 } }, ctx);
    assert.equal(now.heads.kitty.total, 100);
    assert.equal(projected.heads.kitty.total, 200);
    assert.equal(projected.heads.antique.total, now.heads.antique.total);
    assert.equal(projected.heads.antique.value, 25);
});
