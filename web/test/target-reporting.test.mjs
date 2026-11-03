import test from 'node:test';
import assert from 'node:assert/strict';
import {
    baseTarget, describeTargetCoverage, headAchievement, isTargetConfigured, moneyShare, paiseToDecimal,
    ratioPercent, remainingTargetDays, shortfallRunRate, sumMoney, summarizeTargetHead, targetCoverage, toPaise,
} from '../src/utils/targetReporting.js';

const row = (id, actual, target, diamond = null) => ({ branch_id: id, heads: { sale: { actual, target }, diamond: { actual: diamond, target: target == null ? null : target / 10, is_ratio: true } } });
const store = (id, heads) => ({ branch_id: id, branch_code: `QA${id}`, heads });

test('target attainment includes the same known, targeted branches on both sides', () => {
    const rows = [row(1, 100, 200), row(2, 900, null), row(3, null, 1000), row(4, 0, 100)];
    const result = summarizeTargetHead(rows, null, 'sale');
    assert.equal(result.actual, 1000);
    assert.equal(result.targetActual, 100);
    assert.equal(result.target, 300);
    assert.equal(result.achievement, 33.3);
    assert.equal(result.targetedShowrooms, 2);
    assert.deepEqual(result.coverage, { targeted: 3, included: 2, excluded: 1 });
});
test('month growth uses common known branch identities and retains real zero', () => {
    const previous = [row(1, 100, 200), row(3, 500, 1000)];
    const current = [row(1, 0, 200), row(2, 900, null), row(3, null, 1000)];
    const result = summarizeTargetHead(current, previous, 'sale');
    assert.equal(result.momPct, -100);
    assert.equal(result.comparedShowrooms, 1);
    assert.equal(summarizeTargetHead(current, [row(9, 2, 3)], 'sale').momPct, null);
    assert.equal(summarizeTargetHead(current, [row(1, 0, 3)], 'sale').momPct, null);
});
test('mix denominator excludes branches whose category is unknown; missing sets stay null', () => {
    const result = summarizeTargetHead([row(1, 100, 200, 20), row(2, 900, 1000, null)], [], 'diamond');
    assert.equal(result.mix, 20);
    assert.equal(result.targetedShowrooms, 1);
    assert.equal(summarizeTargetHead([row(1, null, 100)], [], 'sale').actual, null);
    assert.equal(summarizeTargetHead([row(1, 0, 0)], [], 'sale').achievement, null);
    assert.equal(summarizeTargetHead([], [], 'sale').target, null);
});

test('stores 50/100 and 300/300 give 87.5% (sum over sum), not the 75% average of percentages', () => {
    const result = summarizeTargetHead([row(1, 50, 100), row(2, 300, 300)], null, 'sale');
    assert.equal(result.achievement, 87.5);
    assert.notEqual(result.achievement, 75);
    assert.equal(result.targetActual, 350);
    assert.equal(result.target, 400);
    assert.deepEqual(result.coverage, { targeted: 2, included: 2, excluded: 0 });
});

test('overall achievement uses each head base tier, never the active tier', () => {
    /* Tiers 100/150 with actual 120: the active (first unmet) tier is 150. */
    const tiered = { actual: 120, target: 150, achievement_pct: 80, active_tier: 2,
        tiers: [{ tier: 2, target: 150 }, { tier: 1, target: 100 }] };
    assert.equal(baseTarget(tiered), 100);
    assert.equal(headAchievement(tiered), 120);
    const result = summarizeTargetHead([store(1, { sale: tiered })], null, 'sale');
    assert.equal(result.target, 100);
    assert.equal(result.achievement, 120);
    assert.equal(result.targetBasis, 'base_tier');
    /* A server base_target wins over the tier list, including an explicit null. */
    assert.equal(baseTarget({ ...tiered, base_target: 90 }), 90);
    assert.equal(baseTarget({ ...tiered, base_target: null }), null);
    /* 50/100 plus 300 against tiers 300/450 still gives 87.5%. */
    const mixed = [store(1, { sale: { actual: 50, target: 100 } }),
        store(2, { sale: { actual: 300, target: 450, tiers: [{ tier: 1, target: 300 }, { tier: 2, target: 450 }] } })];
    assert.equal(summarizeTargetHead(mixed, null, 'sale').achievement, 87.5);
});

test('multi-head summaries keep sale, diamond ratio, antique absolute and Kitty independent', () => {
    const stores = [
        store(1, {
            sale: { actual: 50, target: 100 },
            diamond: { actual: 8, target: 10, is_ratio: true, method: 'ratio_of_total_sale', param: 20,
                tiers: [{ tier: 1, target: 10, is_ratio: true, param: 20 }] },
            antique: { actual: 5, target: 20 },
            kitty: { actual: 30, target: 40 },
        }),
        store(2, {
            sale: { actual: 300, target: 300 },
            diamond: { actual: 90, target: 0 },
            antique: { actual: null, target: 60 },
            kitty: { actual: 10, target: null, state: 'not-set', tiers: [] },
        }),
    ];
    const sale = summarizeTargetHead(stores, null, 'sale');
    const diamond = summarizeTargetHead(stores, null, 'diamond');
    const antique = summarizeTargetHead(stores, null, 'antique');
    const kitty = summarizeTargetHead(stores, null, 'kitty');
    assert.equal(sale.achievement, 87.5);
    assert.equal(diamond.isRatio, true);
    assert.equal(diamond.actual, 98);
    assert.equal(diamond.achievement, 80, 'a zero target is excluded from the denominator');
    assert.deepEqual(diamond.coverage, { targeted: 1, included: 1, excluded: 0 });
    assert.equal(diamond.mix, 28);
    assert.equal(antique.actual, 5);
    assert.equal(antique.achievement, 25);
    assert.deepEqual(antique.coverage, { targeted: 2, included: 1, excluded: 1 });
    assert.equal(describeTargetCoverage(antique.coverage), '1 of 2 targeted showrooms · 1 without actual records');
    assert.equal(kitty.actual, 40);
    assert.equal(kitty.achievement, 75);
    assert.equal(kitty.coverage.targeted, 1);
    assert.equal(isTargetConfigured(stores[1].heads.kitty), false);
    assert.equal(isTargetConfigured(stores[1].heads.diamond), true);
    assert.equal(isTargetConfigured(null), false);
});

test("['0.10','0.20'] sums to 0.30 exactly and percentages divide the same paise", () => {
    assert.equal(sumMoney(['0.10', '0.20']), '0.30');
    assert.notEqual(0.1 + 0.2, 0.3, 'float addition would drift');
    const result = summarizeTargetHead([store(1, { sale: { actual: '0.10', target: '0.50' } }), store(2, { sale: { actual: '0.20', target: '0.50' } })], null, 'sale');
    assert.equal(result.actual, 0.3);
    assert.equal(result.actualExact, '0.30');
    assert.equal(result.targetExact, '1.00');
    assert.equal(result.achievement, 30);
    assert.equal(sumMoney([null, undefined, '']), null, 'no known amount stays unknown');
    assert.equal(sumMoney(['1.00', null], { strict: true }), null);
    assert.equal(sumMoney(['12345678.91', ...Array(10000).fill('0.10')]), '12346678.91');
});

test('paise parsing is exact, rounds half away from zero and rejects non-numbers', () => {
    assert.equal(toPaise('12.345'), BigInt(1235));
    assert.equal(toPaise('-0.005'), BigInt(-1));
    assert.equal(toPaise(1.005), BigInt(101));
    assert.equal(toPaise('1e3'), BigInt(100000));
    assert.equal(toPaise(' 7 '), BigInt(700));
    for (const unknown of [null, undefined, '', 'abc', '.', '-', NaN, Infinity, true, {}]) assert.equal(toPaise(unknown), null);
    assert.equal(paiseToDecimal(BigInt(-1205)), '-12.05');
    assert.equal(ratioPercent(BigInt(1), BigInt(3)), 33.3);
    assert.equal(ratioPercent(BigInt(2), BigInt(3)), 66.7);
    assert.equal(ratioPercent(BigInt(-1), BigInt(8)), -12.5);
    assert.equal(ratioPercent(BigInt(5), BigInt(0)), null);
    assert.equal(moneyShare('50', '500'), 10);
    assert.equal(moneyShare(0, 500), 0);
    assert.equal(moneyShare(null, 500), null);
});

test('targetCoverage counts only positive targets and names the excluded showrooms', () => {
    const stores = [row(1, 100, 200), row(2, null, 300), row(3, 50, 150), row(4, 10, null), row(5, 10, 0)];
    const coverage = targetCoverage(stores, 'sale');
    assert.deepEqual(coverage, { targeted: 3, included: 2, excluded: 1 });
    assert.equal(describeTargetCoverage(coverage), '2 of 3 targeted showrooms · 1 without actual records');
    assert.equal(describeTargetCoverage(targetCoverage([row(1, 5, 10)], 'sale')), '1 of 1 targeted showroom');
    assert.equal(describeTargetCoverage(targetCoverage([], 'sale')), 'No showroom has a positive target');
});

test('shortfall and run-rate: 1000 target, 400 actual, 10 days → 600 and 60/day', () => {
    assert.deepEqual(shortfallRunRate(1000, 400, 10), {
        shortfall: 600, shortfallExact: '600.00', runRate: 60, runRateExact: '60.00', remainingDays: 10, met: false,
    });
    assert.equal(shortfallRunRate(null, 400, 10), null, 'missing target');
    assert.equal(shortfallRunRate(0, 400, 10), null, 'zero target');
    assert.equal(shortfallRunRate(1000, null, 10), null, 'unknown actual');
    const met = shortfallRunRate('1000.00', '1200', 5);
    assert.equal(met.shortfall, 0);
    assert.equal(met.runRate, 0);
    assert.equal(met.met, true);
    assert.equal(shortfallRunRate(1000, 400, 0).runRate, null, 'no remaining days');
    assert.equal(shortfallRunRate(100, 0, 3).runRateExact, '33.33');
});

test('remaining target days count today in the running month only', () => {
    assert.equal(remainingTargetDays('2026-09', '2026-09-14'), 17);
    assert.equal(remainingTargetDays('2026-09', '2026-09-30'), 1);
    assert.equal(remainingTargetDays('2026-08', '2026-09-14'), 0);
    assert.equal(remainingTargetDays('2028-02', '2026-09-14'), 29);
    assert.equal(remainingTargetDays('2026-02', '2025-09-14'), 28);
    assert.equal(remainingTargetDays('2026-13', '2026-09-14'), null);
    assert.equal(remainingTargetDays('bad', '2026-09-14'), null);
});

test('saleScopeNote explains the Nov 2026 showroom sale rule', async () => {
    const { saleScopeNote } = await import('../src/utils/targetReporting.js');
    assert.equal(saleScopeNote(null), null);
    assert.equal(saleScopeNote({ applied: false, heads: 'all_lines' }), null);
    assert.match(saleScopeNote({ applied: true, includedOthers: [] }), /only; Others are not counted\.$/);
    assert.match(saleScopeNote({ applied: true, includedOthers: ['SILVER'] }), /plus one Others category \(SILVER\)/);
    assert.match(saleScopeNote({ applied: true, includedOthers: ['COIN', 'SILVER'] }, { applied: false }), /2 Others categories \(COIN, SILVER\)\. Last month counted every sale line/);
});
