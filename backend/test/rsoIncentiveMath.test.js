/* GAP-03 — the rupees actually paid: worked examples for the incentive and
   manager-payout maths.

   Before this file, computeIncentive (slab pick, direction-aware gates, the
   K>=2 Kitty period engine and its negative-window claw-back) and
   computeStaffPayout (the "store sale below 80% loses a slab" demotion) had no
   test that asserted a single figure: the only coverage ran with every actual
   at 0, so no slab, gate, split or claw-back was ever executed. A wrong slab, a
   penalty that quietly stopped applying, a wrong period split or a wrong
   claw-back would pay the wrong amount and look completely normal on screen.

   Nothing in the payroll service is refactored for this file. The pure period
   splitter is reached the way targetDashboardIntegrity.test.js reaches its
   private helpers: the source is re-read, its relative imports are rewritten to
   absolute URLs (so the same local pool is used) and it is re-imported from a
   data: URL with one appended export line.

   The PostgreSQL half runs only against a newly created empty loopback
   database named by RSO_INCENTIVE_MATH_TEST_URL (DB_* must point at the same
   database). The splitter half needs no database and always runs; so do the
   pure helpers of 1c and the scripted-pool engine tests of 2a (owner
   9-Oct-2026: slab by showroom share, Kitty on bill and its equal split
   between the RSOs of a bill, a month whose own plan is not saved), those
   of 1d and 2b (owner 10-Oct-2026: "Bill value from", the bill's MRP with
   tax or its final sale price with tax), those of 9a and 9b (owner
   10-Oct-2026 midday: Kitty on bill by upsell, the bill's invoice amount
   against the SLS amount paid on it), those of 10a and 10b (owner
   10-Oct-2026 afternoon: the same rule as an upsell %, and a bill as one
   showroom code + bill number), and those of 1e and 2c (owner 16-Oct-2026:
   a negative Kitty cycle carries to the next cycle, "Carry to next cycle,
   cut on last", and since 09:05 the last cycle's negative is cut at the
   Deduct %). */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { getIncentive, getScoring, saveStore, saveRso, saveIncentive, saveScoring, saveStaffIncentive, unfinalizeIncentive as undoFinalize } from '../src/controllers/targets.controller.js';
import {
    clearScoreOverride, computeIncentive, computeStaffPayout, copyScheme, finalizeIncentive, getRsoGrid, getScoreOverrides, getScoringConfig,
    importRsoTemplate, loadIncentivePayout, saveScoreOverride, finalizeStaffPayout, loadStaffPayout, setLock,
} from '../src/services/targets.service.js';
import { computePeriodWindows } from '../src/services/kitty.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

/* The private pure splitter, from the real source in memory. */
const serviceUrl = new URL('../src/services/targets.service.js', import.meta.url);
const require = createRequire(serviceUrl);
const source = (await fs.readFile(serviceUrl, 'utf8')).replace(/^(import[^\n]+from )'([^']+)'/gm,
    (_, prefix, specifier) => `${prefix}'${specifier.startsWith('.') ? new URL(specifier, serviceUrl).href : pathToFileURL(require.resolve(specifier)).href}'`);
const service = await import(`data:text/javascript;base64,${Buffer.from(`${source}\nexport { kittyPeriodWindows, pooledShowrooms, showroomMean, scoredTotal, showroomShare, kittyBillClass, kittyBillShares, kittyBillHead, slabBasisOf, validateRsoIncentivePayload, kittyCarryWindows };`).toString('base64')}`);
const { kittyPeriodWindows, pooledShowrooms, showroomMean, scoredTotal, showroomShare, kittyBillClass, kittyBillShares, kittyBillHead, slabBasisOf, validateRsoIncentivePayload, kittyCarryWindows } = service;

/* ═════════════════ 1. The Kitty period splitter, both copies ═════════════════
   targets.service.js and kitty.service.js each hold one, and their own comments
   say the two MUST stay identical: the incentive engine divides the month with
   its copy while the sync pipeline fills kitty.period_performance with the
   other. A day that drifts between them silently moves Kitty value from one
   window to another, which moves the slab, which moves the payout. */

const SPLIT_MATRIX = [
    ['2026-07', 3], ['2026-07', 1], ['2026-07', 0], ['2026-07', null], ['2026-07', 2], ['2026-07', 31], ['2026-07', 40],
    ['2026-02', 3], ['2026-02', 28], ['2026-02', 40], ['2024-02', 3],
    ['2026-04', 3], ['2026-04', 7], ['2026-09', 4], ['2026-12', 5],
];
const daysIn = (yyyyMM) => { const [y, m] = yyyyMM.split('-').map(Number); return new Date(y, m, 0).getDate(); };

test('the July K=3 split is exactly 1-10, 11-20, 21-31, with the remainder on the LAST window', () => {
    assert.deepEqual(kittyPeriodWindows('2026-07-01', 3), [
        { no: 1, from: 1,  to: 10, days: 10, start: '2026-07-01', end: '2026-07-10' },
        { no: 2, from: 11, to: 20, days: 10, start: '2026-07-11', end: '2026-07-20' },
        { no: 3, from: 21, to: 31, days: 11, start: '2026-07-21', end: '2026-07-31' },
    ]);
});

test('K = 0, null and K greater than the month length are clamped, never left to divide by zero', () => {
    const whole = [{ no: 1, from: 1, to: 31, days: 31, start: '2026-07-01', end: '2026-07-31' }];
    for (const k of [0, null, undefined, 1, -4, 0.7, 'x']) assert.deepEqual(kittyPeriodWindows('2026-07-01', k), whole, `K=${String(k)} is one whole-month window`);
    const february = kittyPeriodWindows('2026-02-01', 40);
    assert.equal(february.length, 28, 'K is clamped to the number of days');
    assert.deepEqual(february.map((w) => w.days), Array(28).fill(1));
    assert.equal(february.at(-1).end, '2026-02-28');
});

test('every split is contiguous, covers the whole month once, and BOTH copies of the splitter agree', () => {
    for (const [yyyyMM, k] of SPLIT_MATRIX) {
        const windows = kittyPeriodWindows(`${yyyyMM}-01`, k);
        const total = daysIn(yyyyMM);
        assert.equal(windows[0].from, 1, `${yyyyMM} K=${k} starts on day 1`);
        assert.equal(windows.at(-1).to, total, `${yyyyMM} K=${k} ends on the last day`);
        assert.equal(windows.reduce((sum, w) => sum + w.days, 0), total, `${yyyyMM} K=${k} covers every day exactly once`);
        for (let i = 1; i < windows.length; i += 1) {
            assert.equal(windows[i].from, windows[i - 1].to + 1, `${yyyyMM} K=${k} window ${i + 1} follows window ${i}`);
            assert.ok(windows[i].days >= windows[i - 1].days, `${yyyyMM} K=${k}: the remainder day lands on the LAST windows, never an earlier one`);
        }
        assert.deepEqual(windows, computePeriodWindows(yyyyMM, k),
            `${yyyyMM} K=${k}: targets.service.js and kitty.service.js must split the month identically`);
    }
});

/* ═════ 1b. Owner 1-Oct-2026: an RSO who moved showroom, a negative incentive ═════
   An RSO's own sales, Kitty and collection already add up on the emp code. An
   RSO who SOLD in two or more showrooms in the month is also measured on all of
   them for the showroom-level checks (store gates, the scorecard's store target
   and manual scores). And the scorecard's payout % never scales a negative
   incentive: "jo actual value hai negative me wo hi aaye". */

test('one showroom reads exactly as before; two showrooms are pooled, and a showroom with no target is left out of both sides', () => {
    const sale = { 1: 90000, 2: 50000, 3: 7000 };
    const target = { 1: 100000, 2: 100000, 3: 0 };
    const pooled = (ids) => pooledShowrooms(ids, (id) => sale[id], (id) => target[id]);
    assert.deepEqual(pooled([1]), { actual: 90000, target: 100000 });
    assert.deepEqual(pooled([3]), { actual: 7000, target: 0 }, 'one showroom with no target reads its sale against 0, as before');
    assert.deepEqual(pooled([1, 2]), { actual: 140000, target: 200000 });
    assert.deepEqual(pooled([1, 2, 3]), { actual: 140000, target: 200000 }, 'a showroom with no target does not inflate the pooled sale');
    assert.deepEqual(pooled([]), { actual: 0, target: 0 });
    assert.deepEqual(pooledShowrooms([1], () => undefined, () => undefined), { actual: 0, target: 0 });
});

test('a manual score (Mystery Audit) is averaged over the showrooms that have one; with none entered it reads 0, as before', () => {
    const typed = { 1: 70, 2: 61, 3: null };
    const mean = (ids) => showroomMean(ids, (id) => typed[id]);
    assert.equal(mean([1]), 70);
    assert.equal(mean([1, 2]), 65.5);
    assert.equal(mean([1, 3]), 70, 'a showroom with nothing entered is skipped, not counted as 0');
    assert.equal(mean([3]), 0);
    assert.equal(mean([4]), 0);
});

test('the payout % scales a positive incentive only: a negative one is recovered in full', () => {
    assert.equal(scoredTotal(1000, 90), 900);
    assert.equal(scoredTotal(1000, 110), 1100);
    assert.equal(scoredTotal(0, 90), 0);
    assert.equal(scoredTotal(-46.6, 90), -46.6, 'September 2026, emp code 5: -46.6 stays -46.6, not -41.94');
    assert.equal(scoredTotal(-500, 110), -500, 'a payout above 100% must not deepen a claw-back either');
    assert.equal(scoredTotal(-1915.523, 90), -1915.52);
});

/* ═════ 1c. Owner 9-Oct-2026: slab by showroom share, and Kitty on bill ═════
   Two per-month choices, both saved data. "Slab picked by: showroom share"
   picks a Diamond / Antique slab by the showroom's category sale ÷ its total
   sale; the slab % is still paid on the RSO's own category sale. "Kitty on
   bill" pays ONE flat amount per sale bill whose Kitty (SLS + Draw discount)
   is a set share of the bill value, at the rate of the bill's item mix. That
   amount is shared equally between the RSOs who sold on the bill (the
   owner's second answer that day: "jitne RSO unme aadha aadha bat jaye");
   a seller who is not an RSO of the month, a Floor Manager for one, is not
   counted ("Sirf RSO me"). A month that chose neither is worked out exactly
   as before. The figures below are the owner's October values and worked
   examples. */
const OCT_DIAMOND_LADDER = [[0, 0.25], [9, 0.40], [10, 0.80], [11, 1.00], [12, 1.25]];
const OCT_BILL_RULE = Object.freeze({
    enabled: true, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: Object.freeze({
        gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique',
        'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond', 'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique',
    }),
    others_as: 'ignore',
});
const itemsOf = (list) => ({ gold_plain: list.includes('gold_plain'), diamond: list.includes('diamond'), antique: list.includes('antique'), others: list.includes('others') });

test('the showroom share is category sale ÷ total sale: exact at a threshold, cut (never rounded) for the screen, pooled for an RSO who moved, unknown with no sale, never negative', () => {
    const of = (category, total) => showroomShare([1], () => category, () => total);
    /* The worked examples: 10,40,000 of 1,00,00,000 is 10.40; 8,99,000 is 8.99
       and not 9; 9,00,000 is exactly 9. */
    assert.deepEqual(of(1040000, 10000000), { share: 10.4, share_pct: 10.4, actual: 1040000, total: 10000000 });
    assert.deepEqual(of(899000, 10000000), { share: 8.99, share_pct: 8.99, actual: 899000, total: 10000000 });
    assert.deepEqual(of(900000, 10000000), { share: 9, share_pct: 9, actual: 900000, total: 10000000 });
    /* A share that is exactly a threshold must reach it. As plain floating
       point, (28,50,000 ÷ 1,00,00,000) × 100 is 28.499999999999996, which
       would pay the Antique slab below 28.5. */
    assert.ok((2850000 / 10000000) * 100 < 28.5, 'the plain float formula falls short of the threshold');
    assert.equal(of(2850000, 10000000).share, 28.5);
    assert.equal(of(570000.57, 2000002).share, 28.5, 'with paise amounts too');
    /* A paisa under a threshold is never shown as having reached it. */
    assert.equal(of(899999.99, 10000000).share_pct, 8.99);
    assert.ok(of(899999.99, 10000000).share < 9);

    /* An RSO who sold in two showrooms: 19,00,000 of 1,50,00,000 = 12.66. A
       showroom that sold nothing (or less than nothing) is left out of both
       sides. */
    const total = { 1: 10000000, 2: 5000000, 3: 0, 4: -100 }, diamond = { 1: 1000000, 2: 900000, 3: 5000, 4: -100 };
    const pooled = (ids) => showroomShare(ids, (id) => diamond[id], (id) => total[id]);
    assert.deepEqual([pooled([1, 2]).share_pct, pooled([1, 2]).actual, pooled([1, 2]).total], [12.66, 1900000, 15000000]);
    assert.ok(pooled([1, 2]).share > 12.66 && pooled([1, 2]).share < 12.67, 'the slab is picked on the uncut share');
    assert.equal(pooled([1, 2, 3, 4]).share, pooled([1, 2]).share);
    /* No showroom sale at all: the share is unknown, not 0%. */
    assert.deepEqual(pooled([3]), { share: null, share_pct: null, actual: 5000, total: 0 });
    assert.deepEqual(pooled([4]), { share: null, share_pct: null, actual: -100, total: 0 });
    assert.deepEqual(pooled([]), { share: null, share_pct: null, actual: 0, total: 0 });
    assert.deepEqual(showroomShare([1], () => undefined, () => undefined), { share: null, share_pct: null, actual: 0, total: 0 });
    /* More returned than sold in the category: the share is 0, the figure is kept. */
    assert.deepEqual(of(-5000, 100000), { share: 0, share_pct: 0, actual: -5000, total: 100000 });
});

test('a bill is paid at the rate its item mix maps to; Others items count only when the rule says so, and a bill of Others alone gets the Gold Plain rate', () => {
    const paid = (list, rule = OCT_BILL_RULE) => kittyBillClass(itemsOf(list), rule);
    assert.deepEqual(paid(['gold_plain', 'diamond', 'antique']), { mix: 'gold_plain+diamond+antique', paid_as: 'antique' });   // bill 1016
    assert.deepEqual(paid(['diamond']), { mix: 'diamond', paid_as: 'diamond' });                                               // 1017
    assert.deepEqual(paid(['gold_plain', 'diamond']), { mix: 'gold_plain+diamond', paid_as: 'gold_plain' });                   // 1018, 1024
    assert.deepEqual(paid(['antique', 'diamond']), { mix: 'diamond+antique', paid_as: 'diamond' });                            // 1019
    assert.deepEqual(paid(['gold_plain', 'antique']), { mix: 'gold_plain+antique', paid_as: 'antique' });                      // 1020
    assert.deepEqual(paid(['gold_plain']), { mix: 'gold_plain', paid_as: 'gold_plain' });
    assert.deepEqual(paid(['antique']), { mix: 'antique', paid_as: 'antique' });
    assert.deepEqual(paid(['others']), { mix: '', paid_as: 'gold_plain' });                                                    // 1021
    assert.deepEqual(paid(['diamond', 'others']), { mix: 'diamond', paid_as: 'diamond' });                                     // 1022: Others not counted
    const othersCounted = { ...OCT_BILL_RULE, others_as: 'gold_plain' };
    assert.deepEqual(paid(['diamond', 'others'], othersCounted), { mix: 'gold_plain+diamond', paid_as: 'gold_plain' });        // 1022 with the other setting
    assert.deepEqual(paid(['others'], othersCounted), { mix: 'gold_plain', paid_as: 'gold_plain' });
    /* The table is the month's own data: another month may map a mix elsewhere. */
    assert.equal(paid(['gold_plain', 'diamond'], { ...OCT_BILL_RULE, mix: { ...OCT_BILL_RULE.mix, 'gold_plain+diamond': 'diamond' } }).paid_as, 'diamond');
});

test('a bill\'s one amount is shared between the RSOs who sold on it and nobody else: a seller who is not on the month\'s RSO roster is not counted, and a bill with no RSO on it pays nobody', () => {
    const roster = new Set(['E:301', 'E:302', 'E:303', 'E:304', 'E:305']);
    const bill = (invno, sellers) => ({ invno, sellers });
    const shares = kittyBillShares([
        bill('A', ['E:301', 'E:302']),                                 // two RSOs: half each
        bill('B', ['E:301', 'E:302', 'E:303', 'E:304', 'E:305']),      // five RSOs: a fifth each
        bill('C', ['E:301', 'E:302', 'E:900']),                        // a Floor Manager and two RSOs: half each, the Floor Manager not counted
        bill('D', ['E:303', 'E:900']),                                 // a Floor Manager and one RSO: all of it to the RSO
        bill('E', ['E:900', 'E:901']),                                 // nobody who is an RSO of the month: nobody is paid
        bill('F', []),
    ], roster);
    const of = (key) => (shares.get(key) || []).map((part) => [part.invno, part.rsos]);
    assert.deepEqual(of('E:301'), [['A', 2], ['B', 5], ['C', 2]]);
    assert.deepEqual(of('E:302'), [['A', 2], ['B', 5], ['C', 2]]);
    assert.deepEqual(of('E:303'), [['B', 5], ['D', 1]]);
    assert.deepEqual(of('E:304'), [['B', 5]]);
    assert.deepEqual([...shares.keys()].sort(), ['E:301', 'E:302', 'E:303', 'E:304', 'E:305'], 'a seller who is not on the roster has no part in any bill');
    /* The parts of a bill carry the bill itself, so the head can list it. */
    assert.deepEqual(shares.get('E:303')[1], { invno: 'D', sellers: ['E:303', 'E:900'], rsos: 1 });
    /* Why the roster must be the month's whole roster: on one showroom's
       slice of it (301 without 302), bill A would read as 301's alone. */
    assert.deepEqual(kittyBillShares([bill('A', ['E:301', 'E:302'])], new Set(['E:301'])).get('E:301').map((part) => part.rsos), [1]);
    assert.equal(kittyBillShares([bill('A', ['E:301', 'E:302'])], new Set()).size, 0);
});

test('the Kitty on bill head gives an RSO their part of each bill - the bill\'s one amount ÷ the RSOs who share it - counts the bills by rate, adds the parts unrounded and rounds once, lists the bills by date then bill number, and caps the list at 100 without capping the pay', () => {
    const bill = (invno, date, list, extra = {}) => ({ invno, branch_id: 1, code: 'CHK', date, bill_value: 100000, kitty_amount: 61000, share_pct: 61,
        present: itemsOf(list), sellers: ['E:301'], rsos: 1, ...extra });
    /* The payout contract's own example: three bills, one of them sold with another RSO. */
    const head = kittyBillHead([
        bill('1017', '2026-10-03', ['diamond'], { bill_value: 80000, kitty_amount: 40000, share_pct: 50 }),
        bill('1016', '2026-10-03', ['gold_plain', 'diamond', 'antique']),
        bill('1024', '2026-10-02', ['gold_plain', 'diamond'], { kitty_amount: 50000, share_pct: 50, sellers: ['E:301', 'E:302'], rsos: 2 }),
    ], OCT_BILL_RULE);
    assert.deepEqual(head, {
        bills: 3, min_share_pct: 50,
        counts: { gold_plain: 1, antique: 1, diamond: 1 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
        pay: { gold_plain: 12.5, antique: 50, diamond: 100 }, total: 162.5,
        list: [
            { invno: '1024', showroom: 'CHK', date: '2026-10-02', bill_value: 100000, kitty_amount: 50000, share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 },
            { invno: '1016', showroom: 'CHK', date: '2026-10-03', bill_value: 100000, kitty_amount: 61000, share_pct: 61, mix: 'gold_plain+diamond+antique', paid_as: 'antique', rate: 50, amount: 50 },
            { invno: '1017', showroom: 'CHK', date: '2026-10-03', bill_value: 80000, kitty_amount: 40000, share_pct: 50, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 },
        ],
    });
    assert.equal(head.list.some((row) => 'shared' in row), false, 'the key "shared" is gone: rsos says between how many');
    /* No qualifying bill is a head that says so, carrying the month's rates. */
    assert.deepEqual(kittyBillHead([], OCT_BILL_RULE), { bills: 0, min_share_pct: 50, counts: { gold_plain: 0, antique: 0, diamond: 0 },
        amounts: { gold_plain: 25, antique: 50, diamond: 100 }, pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [] });
    /* Five RSOs on a Gold Plain bill: 25 ÷ 5 = 5 each. Two on a Diamond bill: 50 each. */
    const split = kittyBillHead([bill('40', '2026-10-04', ['gold_plain'], { rsos: 5 }), bill('41', '2026-10-04', ['diamond'], { rsos: 2 })], OCT_BILL_RULE);
    assert.deepEqual(split.list.map((row) => [row.rate, row.rsos, row.amount]), [[25, 5, 5], [100, 2, 50]]);
    assert.deepEqual([split.counts, split.pay, split.total], [{ gold_plain: 1, antique: 0, diamond: 1 }, { gold_plain: 5, antique: 0, diamond: 50 }, 55]);
    /* Three RSOs on a 25 bill: 8.33 each, so that bill pays 24.99 in all
       (builder decision B8 of batch 27). The parts are added unrounded and rounded once: one
       RSO with three such bills gets 25.00, not 24.99. */
    const third = (invno) => bill(invno, '2026-10-04', ['gold_plain'], { rsos: 3 });
    const one = kittyBillHead([third('31')], OCT_BILL_RULE);
    assert.deepEqual([one.list[0].rate, one.list[0].rsos, one.list[0].amount, one.pay, one.total], [25, 3, 8.33, { gold_plain: 8.33, antique: 0, diamond: 0 }, 8.33]);
    const three = kittyBillHead([third('31'), third('32'), third('33')], OCT_BILL_RULE);
    assert.deepEqual([three.list.map((row) => row.amount), three.counts.gold_plain, three.pay.gold_plain, three.total], [[8.33, 8.33, 8.33], 3, 25, 25]);
    /* 103 bills: all 103 are counted and paid, 100 are listed. */
    const many = kittyBillHead(Array.from({ length: 103 }, (_, index) => bill(String(2000 + index), '2026-10-05', ['diamond'])), OCT_BILL_RULE);
    assert.deepEqual([many.bills, many.counts.diamond, many.pay.diamond, many.total, many.list.length, many.list_more], [103, 103, 10300, 10300, 100, 3]);
    assert.equal(many.list.at(-1).invno, '2099');
    /* Bill 99 comes before bill 100 on the same day. The caller says which showroom code is shown. */
    const ordered = kittyBillHead([bill('100', '2026-10-05', ['diamond']), bill('99', '2026-10-05', ['diamond'])], OCT_BILL_RULE, () => 'N18');
    assert.deepEqual(ordered.list.map((row) => [row.invno, row.showroom]), [['99', 'N18'], ['100', 'N18']]);
    assert.equal('list_more' in ordered, false);
});

test('the two new parts of a save are optional: not sent comes back undefined, null clears the bill rule, and what is stored is the complete normalised rule', () => {
    const base = { settings: {}, slabs: {}, tagBonuses: [], gates: [], specialTags: [] };
    const absent = validateRsoIncentivePayload(base);
    assert.equal(absent.slabBasis, undefined, 'not sent is not the same as own_target');
    assert.equal(absent.kittyBill, undefined, 'not sent is not the same as cleared');
    assert.equal(validateRsoIncentivePayload({ ...base, kittyBill: null }).kittyBill, null);
    /* As a page sends it: numbers as typed text, plus keys the server does not know. */
    const sent = validateRsoIncentivePayload({ ...base, slabBasis: { diamond: 'showroom_share' },
        kittyBill: { ...OCT_BILL_RULE, enabled: 'true', min_share_pct: ' 50 ', amount_diamond: '100', mix: { ...OCT_BILL_RULE.mix, 'diamond+others': 'diamond' }, note: 'x' } });
    assert.deepEqual(sent.slabBasis, { diamond: 'showroom_share' }, 'a head that was not named stays undefined, for the save to decide');
    assert.deepEqual(sent.kittyBill, { ...OCT_BILL_RULE, mix: { ...OCT_BILL_RULE.mix }, enabled: false, base: 'final_price_with_tax' }, 'on only when literally true; unknown keys are dropped');
    assert.deepEqual(Object.keys(sent.kittyBill), ['enabled', 'min_share_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as', 'base']);
    assert.deepEqual(validateRsoIncentivePayload({ ...base, kittyBill: sent.kittyBill }).kittyBill, sent.kittyBill, 'a stored rule passes the same check unchanged');

    /* A head's basis is read from its tier-1 row; Kitty and Collection have none. */
    assert.deepEqual(slabBasisOf([]), { diamond: 'own_target', antique: 'own_target' });
    assert.deepEqual(slabBasisOf([
        { head_slug: 'diamond', tier: 2, basis: 'own_target' }, { head_slug: 'diamond', tier: 1, basis: 'showroom_share' },
        { head_slug: 'antique', tier: 1 }, { head_slug: 'kitty', tier: 1, basis: 'showroom_share' },
    ]), { diamond: 'showroom_share', antique: 'own_target' });
});

/* ═════ 1d. Owner 10-Oct-2026: what the bill value is ("Bill value from") ═════
   "muje aap option dedo UI me he Finalsales pricewithtxa se krna h ya
   MRPWITHTAX se". The month's Kitty on bill rule gains one key, `base`: its
   share is measured against the bill's final sale price with tax
   (final_price_with_tax) or its MRP with tax (mrp_with_tax). The final sale
   price is what is left after the discount: on it the owner's draw bill (MRP
   80,335.85, final sale price 10,336, Draw discount 70,000) reads 677%; on
   MRP it reads 87%. A rule saved before that day has no base and stays on the
   final sale price, the way it has always been paid. */
const ON_FINAL = Object.freeze({ ...OCT_BILL_RULE, base: 'final_price_with_tax' });
const ON_MRP = Object.freeze({ ...OCT_BILL_RULE, base: 'mrp_with_tax' });
const BILL_RULE_KEYS = ['enabled', 'min_share_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as', 'base'];

test('a bill rule sent without "Bill value from" is on the final sale price and is stored saying so; one that names it keeps what it names, a value that is neither of the two is refused, and the save is told whether the payload named one', () => {
    const lists = { settings: {}, slabs: {}, tagBonuses: [], gates: [], specialTags: [] };
    const read = (kittyBill) => validateRsoIncentivePayload({ ...lists, kittyBill });
    /* As every page sent the rule before 10-Oct-2026. */
    for (const old of [read({ ...OCT_BILL_RULE }), read({ ...OCT_BILL_RULE, base: undefined })]) {
        assert.deepEqual(old.kittyBill, { ...OCT_BILL_RULE, mix: { ...OCT_BILL_RULE.mix }, base: 'final_price_with_tax' });
        assert.deepEqual(Object.keys(old.kittyBill), BILL_RULE_KEYS, 'what is stored is complete: it says which');
        assert.equal(old.kittyBillBaseSent, false, 'and the save knows that nobody chose it');
    }
    for (const rule of [ON_FINAL, ON_MRP]) {
        const sent = read({ ...rule, note: 'x' });
        assert.deepEqual(sent.kittyBill, { ...rule, mix: { ...rule.mix } });
        assert.deepEqual(Object.keys(sent.kittyBill), BILL_RULE_KEYS);
        assert.equal(sent.kittyBillBaseSent, true);
        assert.deepEqual(read(sent.kittyBill).kittyBill, sent.kittyBill, 'a stored rule passes the same check unchanged');
    }
    /* Switched off, the rule keeps its base like its amounts. */
    assert.equal(read({ ...ON_MRP, enabled: false }).kittyBill.base, 'mrp_with_tax');
    /* No rule, or the rule not sent at all: no base was sent either. */
    assert.equal(read(null).kittyBillBaseSent, false);
    assert.equal(validateRsoIncentivePayload(lists).kittyBillBaseSent, false);
    /* A base that is sent is never guessed at: not a near miss, not a blank. */
    for (const value of ['mrp', 'MRP_WITH_TAX', ' mrp_with_tax', 'final_price', '', null, false, 0, ['mrp_with_tax']]) {
        assert.throws(() => read({ ...OCT_BILL_RULE, base: value }), (error) => {
            assert.deepEqual([error.status, error.code, error.details, error.message], [400, 'INVALID_TARGET_INPUT', { list: 'kittyBill', field: 'base' },
                'Kitty on bill: Bill value from must be final_price_with_tax or mrp_with_tax.'], JSON.stringify(value));
            return true;
        });
    }
});

test('the Kitty on bill head names its base only in a month whose rule is on MRP, right after the minimum share; on the final sale price, named or not, it is the head as released, key for key', () => {
    const bill = (invno, list, extra = {}) => ({ invno, branch_id: 1, code: 'CHK', date: '2026-10-03', bill_value: 80335.85, kitty_amount: 70000, share_pct: 87.13,
        present: itemsOf(list), sellers: ['E:301'], rsos: 1, ...extra });
    const bills = [bill('74704', ['gold_plain']), bill('74705', ['diamond'], { sellers: ['E:301', 'E:302'], rsos: 2 })];
    const RELEASED_KEYS = ['bills', 'min_share_pct', 'counts', 'amounts', 'pay', 'total', 'list'];
    /* A rule saved before 10-Oct-2026 has no base: this is the head 9-Oct-2026 released. */
    const released = kittyBillHead(bills, OCT_BILL_RULE);
    assert.deepEqual(released, {
        bills: 2, min_share_pct: 50,
        counts: { gold_plain: 1, antique: 0, diamond: 1 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
        pay: { gold_plain: 25, antique: 0, diamond: 50 }, total: 75,
        list: [
            { invno: '74704', showroom: 'CHK', date: '2026-10-03', bill_value: 80335.85, kitty_amount: 70000, share_pct: 87.13, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 },
            { invno: '74705', showroom: 'CHK', date: '2026-10-03', bill_value: 80335.85, kitty_amount: 70000, share_pct: 87.13, mix: 'diamond', paid_as: 'diamond', rate: 100, rsos: 2, amount: 50 },
        ],
    });
    assert.deepEqual(Object.keys(released), RELEASED_KEYS);
    /* Naming the final sale price changes nothing: no new key. */
    const named = kittyBillHead(bills, ON_FINAL);
    assert.deepEqual(named, released);
    assert.deepEqual(Object.keys(named), RELEASED_KEYS);
    /* On MRP the head says so, right after min_share_pct, and that is the whole difference. */
    const onMrp = kittyBillHead(bills, ON_MRP);
    assert.deepEqual(Object.keys(onMrp), ['bills', 'min_share_pct', 'base', 'counts', 'amounts', 'pay', 'total', 'list']);
    assert.equal(onMrp.base, 'mrp_with_tax');
    const { base: _base, ...rest } = onMrp;
    assert.deepEqual(rest, released);
    assert.deepEqual(onMrp.list.map((row) => Object.keys(row)), released.list.map((row) => Object.keys(row)), 'a bill row keeps exactly its keys');
    /* An RSO with no bill carries it too, and so does a head whose list is cut at 100. */
    assert.deepEqual(kittyBillHead([], ON_MRP), { bills: 0, min_share_pct: 50, base: 'mrp_with_tax', counts: { gold_plain: 0, antique: 0, diamond: 0 },
        amounts: { gold_plain: 25, antique: 50, diamond: 100 }, pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [] });
    const many = Array.from({ length: 101 }, (_, index) => bill(String(3000 + index), ['diamond']));
    assert.deepEqual(Object.keys(kittyBillHead(many, ON_MRP)), ['bills', 'min_share_pct', 'base', 'counts', 'amounts', 'pay', 'total', 'list', 'list_more']);
    assert.deepEqual(Object.keys(kittyBillHead(many, OCT_BILL_RULE)), [...RELEASED_KEYS, 'list_more']);
});

/* ═════ 1e. Owner 16-Oct-2026: a negative Kitty cycle carries to the next cycle ═════
   The owner's image, two tables, "only RSO". Salary 20,000, Kitty target
   1,20,000 in 3 cycles of 40,000. Table 1 is today: a month on 'fixed_pct'
   cuts a negative cycle its "Deduct % of negative" (10%), -200 and -400
   against a third cycle paid 300, so the month is -300. Table 2 is the third
   "Negative cut basis", "Carry to next cycle, cut on last"
   ('carry_next_period'): a negative cycle before the last pays 0, is cut
   nothing, and its Final Value is carried into the next cycle as "Old Cycle
   Premature", so the third cycle is paid on 10,000 - 6,000 = 4,000 at 3% =
   120. The owner's answer of the same day: the slab is picked by "New Value
   ÷ Target", exactly as today (25% and 30% here, not the image's Final ÷
   Target). The LAST cycle has no next cycle to carry into (owner
   16-Oct-2026, 09:05, replacing the morning's "Mahine ke saath khatam",
   dropped with no cut: "last wale me to cut krna he hame", "% cut hona
   chaiye"): a negative Final Value there pays 0 and is cut the month's
   "Deduct % of negative" as the settings hold it, the negative it carried
   in included. The owner's worked example: -2,000 and -4,000 carried into a
   cycle of its own -3,000 is a Final Value of -9,000, cut 10% = -900 ("Final
   Value par: -₹900"), not its own -300 and not nothing. It is still never
   carried into next month. And a cycle that has not started is not computed
   (owner 16-Oct-2026, 09:45: "jab tak cyce start na ho tab tak prematur value
   us cycle me mt dikana na he uski clauclation . esa na ho ki cyclce 11-20 me
   -1000 h wo cycle me 21 se 31 me bhi dikha di"): until its start day (IST)
   nothing is carried into it and nothing is cut; from that day it is. The
   walk is called without a date here unless a test says otherwise, which is
   a month whose every cycle has started. kittyCarryWindows is the walk; the
   engine hands it the windows, their targets, the month's gate shift, the
   Deduct % and today's IST date (2c runs it through the engine). */

const CARRY_LADDER = [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }, { threshold_pct: 100, rate: 5, rate_type: 'pct' }];   // 25% and 30% are on 3%
const OCT_THIRDS = kittyPeriodWindows('2026-10-01', 3);
/** The October windows with a 40,000 target each and [New Value, NET] per window. */
const carryWindows = (data, target = 40000) => OCT_THIRDS.map((w, i) => ({ no: w.no, from: w.start, to: w.end, days: w.days, target, gross: data[i][0], net: data[i][1] }));
/* New Value and NET (New Value - Current Cycle PreMature) of the owner's three cycles. */
const OWNER_CYCLES = [[10000, -2000], [12000, -4000], [10000, 10000]];
const carryRow = (no, over) => ({ no, from: OCT_THIRDS[no - 1].start, to: OCT_THIRDS[no - 1].end, days: OCT_THIRDS[no - 1].days, target: 40000, negative_cut: 0, ...over });
/* The owner's "Deduct % of negative" of the image, 10%, as the engine hands it over. */
const DEDUCT_10 = Object.freeze({ cutPct: 10 });
/* The owner's worked example of 09:05: the image's first two cycles, then a third of New Value 2,000 and PreMature 5,000. */
const OWNER_LAST_NEGATIVE = [[10000, -2000], [12000, -4000], [2000, -3000]];

test('carry: the owner\'s Table 2 - carried in 0, -2,000 and -6,000, Final Value -2,000, -6,000 and 4,000, paid 0, 0 and 120 at the 3% slab its New Value ÷ Target picks; with a Deduct % of 10 nothing is cut (the last cycle is positive) and nothing dropped', () => {
    const walk = kittyCarryWindows(carryWindows(OWNER_CYCLES), CARRY_LADDER, DEDUCT_10);
    assert.deepEqual(walk.periods, [
        carryRow(1, { actual: 10000, net_value: -2000, achievement_pct: 25, slab_rate: null, pay: 0, carry_in: 0, premature: 12000, final_value: -2000, total: 0 }),
        carryRow(2, { actual: 12000, net_value: -4000, achievement_pct: 30, slab_rate: null, pay: 0, carry_in: -2000, premature: 16000, final_value: -6000, total: 0 }),
        carryRow(3, { actual: 10000, net_value: 10000, achievement_pct: 25, slab_rate: 3, pay: 120, carry_in: -6000, premature: 0, final_value: 4000, total: 120 }),
    ]);
    /* The sums the head is built from: Σ New Value, Σ window NET (what the month table must reconcile to), Σ pay, the last cycle's cut. */
    assert.deepEqual([walk.gross, walk.net, walk.pay, walk.cut, walk.dropped], [32000, 4000, 120, 0, 0]);
    /* The carry starts at 0 on every call: a second RSO, or the same one again, never inherits the first one's. */
    assert.deepEqual(kittyCarryWindows(carryWindows(OWNER_CYCLES), CARRY_LADDER, DEDUCT_10), walk);
    assert.equal(kittyCarryWindows(carryWindows([[0, -9000], [0, 0], [0, 0]]), CARRY_LADDER, DEDUCT_10).dropped, -9000);
    assert.equal(kittyCarryWindows(carryWindows(OWNER_CYCLES), CARRY_LADDER, DEDUCT_10).periods[0].carry_in, 0);
    /* The Deduct % moves nothing here: no cycle before the last is ever cut. */
    assert.deepEqual(kittyCarryWindows(carryWindows(OWNER_CYCLES), CARRY_LADDER, { cutPct: 50 }), walk);
});

test('carry: the owner\'s worked example of 09:05 - -2,000 and -4,000 carried into a last cycle of its own -3,000 (New Value 2,000, PreMature 5,000) is a Final Value of -9,000, paid 0 and cut 10% of the whole -9,000, 900 ("Final Value par: -₹900"), not only its own -300; the earlier cycles are cut nothing', () => {
    const walk = kittyCarryWindows(carryWindows(OWNER_LAST_NEGATIVE), CARRY_LADDER, DEDUCT_10);
    assert.deepEqual(walk.periods, [
        carryRow(1, { actual: 10000, net_value: -2000, achievement_pct: 25, slab_rate: null, pay: 0, carry_in: 0, premature: 12000, final_value: -2000, total: 0 }),
        carryRow(2, { actual: 12000, net_value: -4000, achievement_pct: 30, slab_rate: null, pay: 0, carry_in: -2000, premature: 16000, final_value: -6000, total: 0 }),
        carryRow(3, { actual: 2000, net_value: -3000, achievement_pct: 5, slab_rate: null, pay: 0, negative_cut: 900, cut_rate: 10, carry_in: -6000, premature: 5000, final_value: -9000, total: -900 }),
    ]);
    /* Nothing paid, 900 cut: the head is pay - cut = -900. The -9,000 it was taken on still never reaches next month. */
    assert.deepEqual([walk.gross, walk.net, walk.pay, walk.cut, walk.dropped], [24000, -9000, 0, 900, -9000]);
    /* Only the last cycle has cut_rate: the cycles before it carried, they were not cut at 0%. */
    assert.deepEqual(walk.periods.map((p) => 'cut_rate' in p), [false, false, true]);
    /* "yaha jitna likha ho utna samje": the rate is whatever the field holds, as a %, a fraction included. */
    const at12 = kittyCarryWindows(carryWindows(OWNER_LAST_NEGATIVE), CARRY_LADDER, { cutPct: 12.5 });
    assert.deepEqual([at12.periods[2].negative_cut, at12.periods[2].cut_rate, at12.periods[2].total, at12.cut], [1125, 12.5, -1125, 1125]);
    /* A lone -9,000 in the first cycle carried through two empty ones is the same -9,000 at the end, cut the same 900. */
    const lone = kittyCarryWindows(carryWindows([[0, -9000], [0, 0], [0, 0]]), CARRY_LADDER, DEDUCT_10);
    assert.deepEqual(lone.periods.map((p) => [p.carry_in, p.final_value, p.negative_cut, p.total]), [[0, -9000, 0, 0], [-9000, -9000, 0, 0], [-9000, -9000, 900, -900]]);
    assert.deepEqual([lone.pay, lone.cut, lone.dropped], [0, 900, -9000]);
});

test('carry: only the LAST cycle is cut, whatever K is - two cycles of -1,000 are cut 100 on the second only, four are cut 400 on the fourth only (Final Value -4,000), and a negative cycle before the last is never cut', () => {
    for (const [k, nets, lastFinal, lastCut] of [[2, [-1000, -1000], -2000, 200], [4, [-1000, -1000, -1000, -1000], -4000, 400], [2, [-1000, 500], -500, 50]]) {
        const windows = kittyPeriodWindows('2026-10-01', k).map((w, i) => ({ no: w.no, from: w.start, to: w.end, days: w.days, target: 40000, gross: 0, net: nets[i] }));
        const walk = kittyCarryWindows(windows, CARRY_LADDER, DEDUCT_10);
        assert.deepEqual(walk.periods.map((p) => p.negative_cut), [...Array(k - 1).fill(0), lastCut], `K = ${k}`);
        assert.deepEqual([walk.periods[k - 1].final_value, walk.periods[k - 1].total, walk.cut, walk.dropped], [lastFinal, -lastCut, lastCut, lastFinal], `K = ${k}`);
    }
});

test('carry: a Deduct % of 0 cuts nothing - the last cycle\'s negative Final Value pays 0, is cut 0 at a cut_rate of 0, and is still what the month leaves behind; a Deduct % left out is 0', () => {
    for (const option of [{ cutPct: 0 }, { cutPct: '0.00000000' }, {}, { cutPct: null }, { cutPct: undefined }]) {
        const walk = kittyCarryWindows(carryWindows(OWNER_LAST_NEGATIVE), CARRY_LADDER, option);
        assert.deepEqual(walk.periods[2], carryRow(3, { actual: 2000, net_value: -3000, achievement_pct: 5, slab_rate: null, pay: 0, negative_cut: 0, cut_rate: 0, carry_in: -6000, premature: 5000, final_value: -9000, total: 0 }), JSON.stringify(option));
        assert.ok(Object.is(walk.periods[2].total, 0) && Object.is(walk.periods[2].negative_cut, 0), `${JSON.stringify(option)}: 0, never -0`);
        assert.deepEqual([walk.pay, walk.cut, walk.dropped], [0, 0, -9000], JSON.stringify(option));
    }
    /* The settings hold NUMERIC as text: '10.00000000' is 10. */
    assert.equal(kittyCarryWindows(carryWindows(OWNER_LAST_NEGATIVE), CARRY_LADDER, { cutPct: '10.00000000' }).cut, 900);
});

test('carry: the slab is New Value ÷ Target even when the Final Value is small - 40,000 of 40,000 is 100% and the 5% slab, paid on the 10,000 left after the 30,000 carried in', () => {
    const walk = kittyCarryWindows(carryWindows([[0, -30000], [40000, 40000], [0, 0]]), CARRY_LADDER);
    assert.deepEqual(walk.periods.map((p) => [p.achievement_pct, p.carry_in, p.final_value, p.slab_rate, p.pay]), [
        [0, 0, -30000, null, 0],
        [100, -30000, 10000, 5, 500],      // on Final ÷ Target (25%) it would be 3% = 300
        [0, 0, 0, 3, 0],                   // nothing carried in; a Final Value of 0 pays 0
    ]);
    assert.deepEqual([walk.pay, walk.dropped], [500, 0]);
});

test('carry: positive, negative, then positive but short - the first cycle is paid 300, the second carried, the third still negative after the carry pays 0 and, being the last, is cut 10% of its -2,000 Final Value, 200: the month is 300 - 200 = 100', () => {
    const walk = kittyCarryWindows(carryWindows([[10000, 10000], [5000, -5000], [3000, 3000]]), CARRY_LADDER, DEDUCT_10);
    assert.deepEqual(walk.periods.map((p) => [p.carry_in, p.final_value, p.slab_rate, p.pay, p.negative_cut, p.cut_rate ?? null, p.total]), [
        [0, 10000, 3, 300, 0, null, 300],
        [0, -5000, null, 0, 0, null, 0],
        [-5000, -2000, null, 0, 200, 10, -200],
    ]);
    assert.deepEqual([walk.pay, walk.cut, walk.pay - walk.cut, walk.dropped], [300, 200, 100, -2000], 'paid 300, cut 200, and the -2,000 is not carried into next month');
    /* The cut is the last cycle's, never capped by what the month paid: with nothing paid before it the month is -200. */
    const unpaid = kittyCarryWindows(carryWindows([[0, 0], [5000, -5000], [3000, 3000]]), CARRY_LADDER, DEDUCT_10);
    assert.deepEqual([unpaid.pay, unpaid.cut, unpaid.periods[2].total], [0, 200, -200]);
});

test('carry: a Final Value of exactly 0 pays 0 and carries nothing - the next cycle starts from 0; a last cycle of exactly 0 is cut nothing', () => {
    const walk = kittyCarryWindows(carryWindows([[0, -2000], [2000, 2000], [1000, 1000]]), CARRY_LADDER, DEDUCT_10);
    assert.deepEqual(walk.periods.map((p) => [p.carry_in, p.final_value, p.slab_rate, p.pay]), [
        [0, -2000, null, 0],
        [-2000, 0, 3, 0],
        [0, 1000, 3, 30],
    ]);
    assert.deepEqual([walk.pay, walk.cut, walk.dropped], [30, 0, 0]);
    const lastZero = kittyCarryWindows(carryWindows([[0, 0], [0, -2000], [2000, 2000]]), CARRY_LADDER, DEDUCT_10);
    assert.deepEqual([lastZero.periods[2].final_value, lastZero.periods[2].slab_rate, lastZero.periods[2].negative_cut, 'cut_rate' in lastZero.periods[2], lastZero.cut, lastZero.dropped], [0, 3, 0, false, 0, 0]);
});

/* Real NETs are paise. The carry is never rounded on the way (a chain rounded
   to the rupee would carry -1,000 and -1,200 and pay 114.00 below), and
   negative or not is read on the paise a window shows, never on the float sum. */
test('carry: the chain runs on paise - -1,000.40 then -200.35 are carried in as -1,000.40 and -1,200.75, and the third cycle is paid 3% of 5,000 - 1,200.75 = 3,799.25, 113.98', () => {
    const walk = kittyCarryWindows(carryWindows([[2000, -1000.40], [800, -200.35], [5000, 5000]]), CARRY_LADDER);
    assert.deepEqual(walk.periods.map((p) => [p.carry_in, p.premature, p.final_value, p.slab_rate, p.pay, p.total]), [
        [0, 3000.4, -1000.4, null, 0, 0],
        [-1000.4, 1000.35, -1200.75, null, 0, 0],
        [-1200.75, 0, 3799.25, 3, 113.98, 113.98],
    ]);
    assert.deepEqual([Math.round(walk.pay * 100) / 100, walk.dropped], [113.98, 0]);
    /* The same two cycles with an empty last one: the -1,200.75 left is cut in paise, 10% = 120.075 → 120.08, and the cycle's
       total is exactly -120.08, the head's cut. */
    const cut = kittyCarryWindows(carryWindows([[2000, -1000.40], [800, -200.35], [0, 0]]), CARRY_LADDER, DEDUCT_10);
    assert.deepEqual([cut.periods[2].carry_in, cut.periods[2].final_value, cut.periods[2].negative_cut, cut.periods[2].total, cut.cut, cut.pay], [-1200.75, -1200.75, 120.08, -120.08, 120.08, 0]);
});

test('carry: a Final Value that is 0 to the paisa is a 0 - -100.10, -750.45 and +850.55 sum to about -1e-13 as floats, and that cycle is paid at its 3% slab (0), carries nothing, drops nothing and, though it is the last, is cut nothing, exactly like the exact 0 of -1,000.10, -200.20 and +1,200.30', () => {
    for (const [nets, carriedIn] of [[[-100.10, -750.45, 850.55], -850.55], [[-1000.10, -200.20, 1200.30], -1200.3]]) {
        const walk = kittyCarryWindows(carryWindows(nets.map((net) => [Math.max(0, net), net])), CARRY_LADDER, DEDUCT_10);
        const third = walk.periods[2];
        assert.deepEqual([third.carry_in, third.final_value, third.slab_rate, third.pay, third.negative_cut, third.total], [carriedIn, 0, 3, 0, 0, 0], `${nets}`);
        assert.ok(Object.is(third.final_value, 0), `${nets}: the Final Value reads 0, never -0`);
        assert.equal('cut_rate' in third, false, `${nets}: a ₹0 last cycle is not a cut one`);
        assert.deepEqual([walk.pay, walk.cut, walk.dropped], [0, 0, 0], `${nets}: nothing paid, nothing cut, nothing left to drop`);
    }
});

test('carry: the month\'s gate shift moves every PAID cycle as today - one slab down takes 100% from 5% to 3%, one up takes 25% to 5% and never past the top rung; a negative cycle has no slab to move', () => {
    const data = [[40000, 40000], [0, -1000], [40000, 3000]];
    const rates = (shift) => kittyCarryWindows(carryWindows(data), CARRY_LADDER, shift).periods.map((p) => [p.slab_rate, p.pay]);
    assert.deepEqual(rates(), [[5, 2000], [null, 0], [5, 100]]);
    assert.deepEqual(rates({ down: 1 }), [[3, 1200], [null, 0], [3, 60]], 'the third cycle is paid on 3,000 - 1,000 = 2,000 at the demoted 3%');
    assert.deepEqual(rates({ down: 3 }), [[3, 1200], [null, 0], [3, 60]], 'never below the floor rung');
    assert.deepEqual(rates({ up: 2 }), [[5, 2000], [null, 0], [5, 100]], 'never past the top rung');
    assert.deepEqual(kittyCarryWindows(carryWindows(OWNER_CYCLES), CARRY_LADDER, { up: 1 }).periods.map((p) => [p.slab_rate, p.pay]), [[null, 0], [null, 0], [5, 200]]);
    /* A gate moves the slab of a PAID cycle, never the last cycle's cut: that is the Deduct %, whatever the shift. */
    const short = [[10000, 10000], [5000, -5000], [3000, 3000]];
    const shifted = (shift) => kittyCarryWindows(carryWindows(short), CARRY_LADDER, { ...DEDUCT_10, ...shift });
    assert.deepEqual(shifted({}).periods.map((p) => [p.slab_rate, p.pay, p.negative_cut]), [[3, 300, 0], [null, 0, 0], [null, 0, 200]]);
    assert.deepEqual(shifted({ up: 1 }).periods.map((p) => [p.slab_rate, p.pay, p.negative_cut]), [[5, 500, 0], [null, 0, 0], [null, 0, 200]]);
    assert.deepEqual(shifted({ down: 1 }).periods.map((p) => [p.slab_rate, p.pay, p.negative_cut]), [[3, 300, 0], [null, 0, 0], [null, 0, 200]]);
    assert.deepEqual([shifted({ up: 1 }).periods[2].cut_rate, shifted({ up: 1 }).pay - shifted({ up: 1 }).cut], [10, 300]);
});

test('carry: the slab pick is the K >= 2 one - below the lowest threshold the lowest rung still applies, a negative rate pays 0, a window with no target is 0%, and no ladder pays nothing', () => {
    const ladder = [{ threshold_pct: 10, rate: 1 }, { threshold_pct: 50, rate: 2 }];
    assert.deepEqual(kittyCarryWindows(carryWindows([[1000, 1000], [0, 0], [0, 0]]), ladder).periods[0].slab_rate, 1, '2.5% is under 10%, and the K >= 2 branch pays its lowest rung');
    assert.deepEqual(kittyCarryWindows(carryWindows([[1000, 1000], [0, 0], [0, 0]]), [{ threshold_pct: 0, rate: -2 }]).periods[0], carryRow(1,
        { actual: 1000, net_value: 1000, achievement_pct: 2.5, slab_rate: 0, pay: 0, carry_in: 0, premature: 0, final_value: 1000, total: 0 }));
    assert.deepEqual(kittyCarryWindows(carryWindows([[1000, 1000], [0, 0], [0, 0]], 0), ladder).periods[0].achievement_pct, 0);
    assert.deepEqual(kittyCarryWindows(carryWindows([[1000, 1000], [0, -500], [600, 600]]), []).periods.map((p) => [p.slab_rate, p.pay, p.final_value]), [[0, 0, 1000], [null, 0, -500], [0, 0, 100]]);
});

/* The owner's own words of 09:45: cycle 11-20 is -1,000, and October 2026 is
   on its 16th. A cycle that has not started reads its data (New Value, NET,
   PreMature) and nothing worked out from it. */
const OWNER_ELEVEN_TWENTY = [[0, 0], [0, -1000], [0, 0]];
const notStartedRow = (no, over = {}) => carryRow(no, { actual: 0, net_value: 0, achievement_pct: 0, slab_rate: null, pay: 0,
    not_started: true, carry_in: 0, premature: 0, final_value: null, total: 0, ...over });

test('carry: a cycle that has not started is not computed (owner 16-Oct-2026, 09:45) - on 16 October the owner\'s 11-20 of -1,000 reads its Final Value -1,000, and 21-31 has nothing carried in, no Final Value, no cut and no pay; nothing is dropped yet; on the 21st the carry and the last cycle\'s cut, 100, apply at once', () => {
    const at = (today) => kittyCarryWindows(carryWindows(OWNER_ELEVEN_TWENTY), CARRY_LADDER, { ...DEDUCT_10, today });
    const on16 = at('2026-10-16');
    assert.deepEqual(on16.periods, [
        carryRow(1, { actual: 0, net_value: 0, achievement_pct: 0, slab_rate: 3, pay: 0, carry_in: 0, premature: 0, final_value: 0, total: 0 }),
        carryRow(2, { actual: 0, net_value: -1000, achievement_pct: 0, slab_rate: null, pay: 0, carry_in: 0, premature: 1000, final_value: -1000, total: 0 }),
        notStartedRow(3),
    ]);
    /* Σ NET still holds the -1,000 (the month table has it too); nothing is paid, cut or left behind while 21-31 waits. */
    assert.deepEqual([on16.gross, on16.net, on16.pay, on16.cut, on16.dropped], [0, -1000, 0, 0, 0]);
    assert.ok(Object.is(on16.dropped, 0));
    /* The 20th is still before it. */
    assert.deepEqual(at('2026-10-20'), on16);
    /* Its start day starts it, before it has any business: Old Cycle Premature -1,000, Final Value -1,000, cut 10% = 100. */
    const on21 = at('2026-10-21');
    assert.deepEqual(on21.periods[2], carryRow(3, { actual: 0, net_value: 0, achievement_pct: 0, slab_rate: null, pay: 0, negative_cut: 100, cut_rate: 10,
        carry_in: -1000, premature: 0, final_value: -1000, total: -100 }));
    assert.deepEqual(on21.periods.slice(0, 2), on16.periods.slice(0, 2), 'the cycles that had started read the same');
    assert.deepEqual([on21.pay, on21.cut, on21.dropped], [0, 100, -1000]);
    assert.deepEqual(on21, kittyCarryWindows(carryWindows(OWNER_ELEVEN_TWENTY), CARRY_LADDER, DEDUCT_10), 'from its start day the month reads as it will when it ends');
});

test('carry: on 16 October the owner\'s -9,000 example is not cut - 11-20 carries -6,000 and reads it, 21-31 shows its own figures but nothing worked out from them, whatever the gate or the Deduct %; Table 2\'s 120 is not paid before the 21st either; from the 21st both read exactly as after the month', () => {
    const walk = kittyCarryWindows(carryWindows(OWNER_LAST_NEGATIVE), CARRY_LADDER, { ...DEDUCT_10, today: '2026-10-16' });
    assert.deepEqual(walk.periods, [
        carryRow(1, { actual: 10000, net_value: -2000, achievement_pct: 25, slab_rate: null, pay: 0, carry_in: 0, premature: 12000, final_value: -2000, total: 0 }),
        carryRow(2, { actual: 12000, net_value: -4000, achievement_pct: 30, slab_rate: null, pay: 0, carry_in: -2000, premature: 16000, final_value: -6000, total: 0 }),
        notStartedRow(3, { actual: 2000, net_value: -3000, achievement_pct: 5, premature: 5000 }),
    ]);
    assert.deepEqual([walk.gross, walk.net, walk.pay, walk.cut, walk.dropped], [24000, -9000, 0, 0, 0]);
    assert.equal('cut_rate' in walk.periods[2], false, 'a cycle that has not started is not a cut one');
    for (const option of [{ up: 1, cutPct: 50 }, { down: 2, cutPct: 12.5 }, { cutPct: 0 }]) {
        assert.deepEqual(kittyCarryWindows(carryWindows(OWNER_LAST_NEGATIVE), CARRY_LADDER, { ...option, today: '2026-10-16' }).periods[2], walk.periods[2], JSON.stringify(option));
    }
    const table2 = kittyCarryWindows(carryWindows(OWNER_CYCLES), CARRY_LADDER, { ...DEDUCT_10, today: '2026-10-16' });
    assert.deepEqual(table2.periods[2], notStartedRow(3, { actual: 10000, net_value: 10000, achievement_pct: 25 }));
    assert.deepEqual([table2.pay, table2.cut, table2.dropped], [0, 0, 0]);
    for (const data of [OWNER_LAST_NEGATIVE, OWNER_CYCLES]) {
        assert.deepEqual(kittyCarryWindows(carryWindows(data), CARRY_LADDER, { ...DEDUCT_10, today: '2026-10-21' }), kittyCarryWindows(carryWindows(data), CARRY_LADDER, DEDUCT_10));
    }
    assert.deepEqual([kittyCarryWindows(carryWindows(OWNER_LAST_NEGATIVE), CARRY_LADDER, { ...DEDUCT_10, today: '2026-10-21' }).cut,
        kittyCarryWindows(carryWindows(OWNER_CYCLES), CARRY_LADDER, { ...DEDUCT_10, today: '2026-10-21' }).pay], [900, 120]);
});

test('carry: every cycle from the first that has not started is not started - on 1 October only 1-10 has, on the 11th 1-10 and 11-20; the day before the month none has and nothing is paid, cut or carried; a past month, or no date, is the month with every cycle started', () => {
    const data = [[10000, 10000], [5000, -5000], [3000, 3000]];
    const at = (today) => kittyCarryWindows(carryWindows(data), CARRY_LADDER, { ...DEDUCT_10, today });
    const all = kittyCarryWindows(carryWindows(data), CARRY_LADDER, DEDUCT_10);
    assert.deepEqual(at('2026-10-01').periods.map((p) => [p.not_started === true, p.slab_rate, p.pay, p.final_value]), [[false, 3, 300, 10000], [true, null, 0, null], [true, null, 0, null]]);
    assert.deepEqual([at('2026-10-01').pay, at('2026-10-01').cut, at('2026-10-01').dropped], [300, 0, 0]);
    assert.deepEqual(at('2026-10-11').periods.map((p) => [p.not_started === true, p.carry_in, p.final_value]), [[false, 0, 10000], [false, 0, -5000], [true, 0, null]]);
    assert.deepEqual([at('2026-10-11').pay, at('2026-10-11').cut, at('2026-10-11').dropped], [300, 0, 0]);
    const before = at('2026-09-30');
    assert.deepEqual(before.periods.map((p) => [p.not_started, p.slab_rate, p.pay, p.negative_cut, p.carry_in, p.final_value, p.total]), Array(3).fill([true, null, 0, 0, 0, null, 0]));
    assert.deepEqual([before.gross, before.net, before.pay, before.cut, before.dropped], [18000, 8000, 0, 0, 0], 'the figures are the data\'s; nothing is worked out from them');
    /* The last cycle's start day, the month's last day, any later day and no date at all are one and the same month; so is
       a date the caller did not give as 'YYYY-MM-DD'. Only a cycle that has not started has the not_started key. */
    for (const today of ['2026-10-21', '2026-10-31', '2026-11-01', '2027-04-15', null, undefined, '', '16-10-2026', 20261016]) assert.deepEqual(at(today), all, String(today));
    assert.deepEqual(all.periods.map((p) => 'not_started' in p), [false, false, false]);
    assert.deepEqual([all.pay, all.cut, all.dropped], [300, 200, -2000]);
});

/* ═══════════════════ 2. The payout maths, on real rows ═══════════════════ */

const disposable = await requireDisposableUrl('RSO_INCENTIVE_MATH_TEST_URL',
    /^sunaar_rso_incentive_math_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const admin = { role: 'admin', id: 1, sub: 1, account_type: 'admin', full_name: 'Synthetic admin', email: 'admin@example.invalid' };
/* Owner 9-Oct-2026: only a Super admin may set or change the "Kitty on bill"
   rule, so the saves that do are made as this one. Everything else stays on
   the admin above. */
const superAdmin = { role: 'super_admin', id: 2, sub: 2, account_type: 'admin', full_name: 'Synthetic super admin', email: 'owner@example.invalid' };

const response = () => {
    const state = { status: 200, body: null };
    const res = { status(n) { state.status = n; return res; }, json(body) { state.body = body; return body; } };
    return { state, res };
};
const call = async (controller, req = {}) => {
    const { state, res } = response();
    await controller({ user: admin, query: {}, body: {}, ...req }, res);
    return state;
};
const ok = async (controller, req) => {
    const state = await call(controller, req);
    assert.equal(state.status, 200, JSON.stringify(state.body));
    return state.body;
};

/* Schemas this fixture does not create answer with no rows; sales, kitty,
   collections and targets are real and must reach the database. */
const ABSENT_SCHEMA = /\b(payments|crm|customer_reference|google_reviews|analytics|inventory|orders|training|vendors|integrations)\./;
const withEngines = async (fn) => {
    const query = pool.query;
    const emptied = [];
    pool.query = async function engineQuery(sql, ...rest) {
        try { return await query.call(pool, sql, ...rest); } catch (error) {
            if (!['42P01', '3F000', '42883'].includes(error?.code)) throw error;
            emptied.push(String(sql?.text ?? sql));
            return { rows: [], rowCount: 0 };
        }
    };
    try { return await fn(); } finally {
        pool.query = query;
        assert.deepEqual(emptied.filter((sql) => !ABSENT_SCHEMA.test(sql)), [], 'only queries over absent schemas were answered empty');
    }
};

const sale = (branch, date, rsoname, category, amount, tag = 'T-1') => pool.query(
    `INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, _branch_id, rsoname, _main_category, cat, nw, dmdwt, totaldiscount, taxamount)
     VALUES ($1,'FIXTURE',$2,$3,1,$4,$5,$6,$7,'Fixture',0,0,0,0)`,
    [date, `INV-${date}-${branch}-${category}`, tag, amount, branch, rsoname, category]);

const kittyMonth = (month, rso, branch, gross, net) => pool.query(
    `INSERT INTO kitty.monthly_performance (period_month, store_code, code, rso_name_raw, rso_name, emp_code, rso_key, _branch_id, new_value_total, net_value_total)
     VALUES ($1::date,$2,$2,$3,$3,$4,$5,$6,$7,$8)`,
    [`${month}-01`, `S${branch}`, `SYNTH-${rso}`, String(rso), `E:${rso}`, branch, gross, net]);

const kittyPeriod = (month, no, start, end, rso, branch, gross, net) => pool.query(
    `INSERT INTO kitty.period_performance (period_month, period_no, period_start, period_end, store_code, code, rso_name_raw, rso_name, emp_code, rso_key, _branch_id, new_value_total, net_value_total)
     VALUES ($1::date,$2,$3::date,$4::date,$5,$5,$6,$6,$7,$8,$9,$10,$11)`,
    [`${month}-01`, no, start, end, `S${branch}`, `SYNTH-${rso}`, String(rso), `E:${rso}`, branch, gross, net]);

const SETTINGS = { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 0, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' };
const incentive = (month, { settings = {}, slabs = {}, gates = [] }) => ok(saveIncentive, { body: { month, config: {
    settings: { ...SETTINGS, ...settings }, slabs, gates, tagBonuses: [], specialTags: [],
} } });

/* A scorecard that READS fine, scores nothing and therefore pays 100%, so every
   figure below is the incentive maths alone and not a scoring multiplier. Each
   month needs its own rows, or scoringConfigFor falls back to the owner's
   default scorecard and quietly applies a 90% payout slab. */
const neutralScoring = async (month) => {
    const { rows } = await pool.query('SELECT id FROM targets.schemes WHERE period_month=$1::date', [`${month}-01`]);
    for (const staffClass of ['rso', 'store_manager']) {
        await pool.query(`INSERT INTO targets.score_cards
            (scheme_id, staff_class, param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active, sort_order)
            VALUES ($1,$2,'reference','Reference',2,'count','manual',NULL,0,'flat',0,FALSE,1)
            ON CONFLICT DO NOTHING`, [rows[0].id, staffClass]);
    }
};

/** Every head's own total must add up to the row's pre-scoring incentive. */
const headsReconcile = (row, label) => {
    const sum = Object.values(row.heads).reduce((a, h) => a + Number(h.total || 0), 0);
    assert.ok(Math.abs(sum - Number(row.base_incentive)) < 0.005, `${label}: heads ${sum} reconcile to the row total ${row.base_incentive}`);
};

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, disposable.database);
    const schema = await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
    await pool.query('CREATE SCHEMA IF NOT EXISTS core; CREATE SCHEMA IF NOT EXISTS hr;');
    for (const name of ['core.branches', 'hr.employees', 'hr.staff']) {
        const statement = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name.replace('.', '\\.')} \\([\\s\\S]*?\\n\\);`));
        assert.ok(statement, `Current ${name} definition is required`);
        await pool.query(statement[0]);
    }
    await pool.query(`ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS active_since date;
        CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed`);
    for (const file of ['targets-schema.sql', 'kitty-schema.sql', 'collections-schema.sql', 'sales-schema.sql'])
        await pool.query(await fs.readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
    await pool.query('CREATE SCHEMA IF NOT EXISTS audit');
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));
    /* The month-partitioned sources have no partition of their own here. */
    await pool.query('CREATE TABLE IF NOT EXISTS sales.transactions_fixture PARTITION OF sales.transactions DEFAULT');
    await pool.query('CREATE TABLE IF NOT EXISTS kitty.monthly_performance_fixture PARTITION OF kitty.monthly_performance DEFAULT');
    await pool.query('CREATE TABLE IF NOT EXISTS collections.daily_performance_fixture PARTITION OF collections.daily_performance DEFAULT');
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,active_since) VALUES
        (1,'A','Showroom one',TRUE,'2000-01-01'),(2,'B','Showroom two',TRUE,'2000-01-01')`);
    await pool.query(`INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id) VALUES
        ('901','Synthetic manager one','sm901@example.invalid','x','manager',1),
        ('902','Synthetic manager two','sm902@example.invalid','x','manager',2)`);
    await getScoringConfig({ month: '2001-07', staffClass: 'rso', user: admin });   // creates the scoring tables on demand
});

after(async () => {
    if (!disposable.enabled) return;
    await pool.end();
    await disposable.close();
});

/* ═════ 2a. The rules of 1c through computeIncentive, on a scripted pool ═════
   No database, so these always run: every statement the engine sends is
   answered from a fixture, and the slab pick, the gates, the tag bonus and
   the head shapes are executed on a machine without PostgreSQL too. The
   engine used is the copy loaded at the top of this file, its own module
   instance, so nothing it memoises reaches the PostgreSQL tests below; those
   prove the SQL. The scorecard read is made to fail: every head and the
   pre-scoring base_incentive are then as computed, and there is no scored
   total to assert on. Every fixture shares one branch list, because the
   engine keeps its branch map for a minute.
   The fixture's month is scheme 1 and always has a settings row (`settings`
   overrides its columns). `previous`, when a fixture has one, is last
   month's plan (scheme 2): a month with no list row of its own is worked out
   on it. `roles` are the roles on record by emp code (none: everybody with a
   saved salary row is an RSO). `today`, when a fixture has one, is the IST
   date the engine is run on (owner 16-Oct-2026: a Kitty cycle on carry that
   has not started is not computed); without one the engine reads the clock.
   They are declared here, after the await above, on purpose: a test declared
   before it starts while the database is still being checked, and these swap
   pool.query for a moment, which would answer that check from a fixture. */
const SCRIPTED_BRANCHES = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id, code: `S${id}`, name: `Showroom ${id}` }));
const monthBefore = (month) => { const [y, m] = month.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
const scriptedEngine = async (fixture, fn = () => service.computeIncentive({ month: fixture.month, user: { role: 'admin' }, ...(fixture.today ? { today: fixture.today } : {}) })) => {
    const query = pool.query, connect = pool.connect, warn = console.warn;
    const statements = [];
    const answer = (list = []) => {
        if (list instanceof Error) throw list;
        return { rows: list.map((row) => ({ ...row })), rowCount: list.length };
    };
    const planOf = (schemeId) => (schemeId === 2 ? fixture.previous : fixture);
    pool.query = async (sql, params = []) => {
        const text = String(sql?.text ?? sql);
        statements.push(text);
        if (/FROM targets\.schemes WHERE period_month/.test(text)) {
            if (String(params[0]).startsWith(fixture.month)) return answer([{ id: 1, status: 'draft' }]);
            return answer(fixture.previous && String(params[0]).startsWith(monthBefore(fixture.month)) ? [{ id: 2, status: 'draft' }] : []);
        }
        if (/SELECT[\s\S]*FROM\s+targets\.score_cards/.test(text)) throw Object.assign(new Error('the scorecard is not part of this fixture'), { code: '57P01' });
        if (/FROM targets\.incentive_slabs WHERE scheme_id=\$1 AND staff_class='rso'/.test(text)) return answer(planOf(params[0]).slabs);
        if (/FROM targets\.incentive_tag_bonuses/.test(text)) return answer(planOf(params[0]).tagBonuses);
        if (/FROM targets\.incentive_gates/.test(text)) return answer(planOf(params[0]).gates);
        if (/FROM targets\.incentive_settings WHERE scheme_id/.test(text)) return answer([{ ...SETTINGS, ...planOf(params[0]).settings, kitty_bill: planOf(params[0]).kittyBill ?? null }]);
        if (/FROM targets\.rso_salary/.test(text)) return answer(fixture.salaries);
        if (/FROM targets\.rso_targets/.test(text)) return answer(fixture.rsoTargets);
        if (/SELECT emp_code, role, is_active/.test(text)) return answer(fixture.roles);
        if (/SELECT id, code, name FROM core\.branches/.test(text)) return answer(SCRIPTED_BRANCHES);
        if (/FROM core\.v_active_branches[\s\S]*id\s*=\s*ANY/i.test(text)) return answer(fixture.kittyRoster);
        if (/FROM targets\.store_targets st/.test(text)) return answer(fixture.storeTargets);
        if (/FROM sales\.transactions st/.test(text)) return answer(fixture.storeSale);
        if (/WITH base AS/.test(text)) return answer(fixture.split);
        if (/DISTINCT ON \(q\.emp\)/.test(text)) return answer(fixture.primary);
        if (/OVER \(PARTITION BY q\.emp\)/.test(text)) return answer(fixture.spread);
        if (/slsdisc/.test(text)) return answer(fixture.bills);
        /* Kitty (2c): the month table's NET and New Value, the stored windows and each RSO's window figures. */
        if (/AS has_kitty_periods/.test(text)) return answer([{ has_kitty_periods: true }]);
        if (/SUM\(net_value_total\)[\s\S]*FROM kitty\.monthly_performance WHERE period_month = \$1 AND rso_key IS NOT NULL GROUP BY rso_key/.test(text)) return answer(fixture.kittyNet);
        if (/SUM\(new_value_total\)[\s\S]*FROM kitty\.monthly_performance\s+WHERE period_month = \$1\s+GROUP BY rso_key, _branch_id/.test(text)) return answer(fixture.kittyGross);
        if (/FROM kitty\.period_performance WHERE period_month = \$1 AND period_no > 0 GROUP BY period_no/.test(text)) return answer(fixture.kittyWindows);
        if (/FROM kitty\.period_performance\s+WHERE period_month = \$1 AND period_no > 0 AND rso_key IS NOT NULL/.test(text)) return answer(fixture.kittyPeriods);
        return answer();
    };
    pool.connect = async () => ({ query: (...args) => pool.query(...args), release() {} });
    console.warn = () => {};
    try {
        const payout = await fn();
        return { payout, statements, by: new Map(payout.rows.map((row) => [row.rso_key, row])) };
    } finally { pool.query = query; pool.connect = connect; console.warn = warn; }
};
const salaryRow = (code, branch) => ({ rso_key: `E:${code}`, rso_name: `Synthetic RSO ${code}`, emp_code: String(code), salary: '100000.00', branch_id: branch });

/* Spec 3.1. Seven RSOs, each with an own Diamond sale of 4,00,000 of which
   1,00,000 is on tags up to 70000. 201-205 sell in showrooms 1-5 (the five
   rows of the table), 206 sold in showrooms 6 and 7, and showroom 8 (207) has
   no sale on record at all. */
const SHARE_SHOWROOM = { 201: 1, 202: 2, 203: 3, 204: 4, 205: 5, 206: 6, 207: 8 };   // 206's first showroom; they also sold in 7
const shareFixture = (basis, rsoTargets = []) => ({
    month: '2026-10',
    slabs: OCT_DIAMOND_LADDER.map(([threshold, rate], index) => ({ head_slug: 'diamond', tier: index + 1,
        threshold_pct: threshold.toFixed(8), rate: rate.toFixed(8), rate_type: 'pct', basis })),
    tagBonuses: [{ head_slug: 'diamond', main_category: null, tag_threshold: '70000.00', bonus_pct: '0.50000000', min_tier: 1 }],
    gates: [{ head_slug: 'diamond', gate_metric: 'store_total_sale', gate_category: null, threshold_pct: '80.00000000', slabs_down: 1, direction: 'down' }],
    salaries: Object.entries(SHARE_SHOWROOM).map(([code, branch]) => salaryRow(code, branch)),
    rsoTargets,
    storeSale: [
        { branch_id: 1, sale: 10000000, diamond: 1040000, antique: 0 }, { branch_id: 2, sale: 10000000, diamond: 1040000, antique: 0 },
        { branch_id: 3, sale: 10000000, diamond: 899000, antique: 0 }, { branch_id: 4, sale: 10000000, diamond: 900000, antique: 0 },
        { branch_id: 5, sale: 10000000, diamond: 899000, antique: 0 }, { branch_id: 6, sale: 10000000, diamond: 1000000, antique: 0 },
        { branch_id: 7, sale: 5000000, diamond: 900000, antique: 0 },
    ],
    /* Sale targets: 1,20,00,000 (83.3%, no gate) or 1,30,00,000 (76.9%, one slab down). */
    storeTargets: [[1, 12000000], [2, 13000000], [3, 12000000], [4, 12000000], [5, 13000000], [6, 10000000], [7, 5000000]]
        .map(([branch, target]) => ({ branch_id: branch, head_slug: 'sale', resolved_value: target.toFixed(2) })),
    split: Object.keys(SHARE_SHOWROOM).map((code) => ({ rso_key: `E:${code}`, main_category: 'diamond-jewellery',
        total_sale: 400000, special_sale: 0, special_pct_pay: 0, special_flat_pay: 0, sub_tag: 100000 })),
    primary: Object.entries(SHARE_SHOWROOM).map(([code, branch]) => ({ rso_key: `E:${code}`, branch_id: branch, code: `S${branch}` })),
    spread: [{ rso_key: 'E:206', branch_id: 6, code: 'S6', first_day: '2026-10-02', last_day: '2026-10-10' },
        { rso_key: 'E:206', branch_id: 7, code: 'S7', first_day: '2026-10-12', last_day: '2026-10-28' }],
});
const GATED = { slab_down: 1, gates: ['store_total_sale < 80%'] };

test('ENGINE: on "showroom share" a Diamond slab is picked by the showroom\'s share and paid on the RSO\'s own sale - every row of the worked example, an RSO who moved, and a showroom with no sale', async () => {
    const { payout, by, statements } = await scriptedEngine(shareFixture('showroom_share'));
    /* Row 1 of the table, key for key what the payout contract promises. */
    const head = (over = {}) => ({ basis: 'showroom_share', share_pct: 10.4, share_actual: 1040000, share_total: 10000000, actual: 400000,
        slab_no: 3, slab_rate: 0.8, slab_down: 0, gates: [], slab_pay: 3200, tag_bonus_pay: 500, special_sale: 0, special_pay: 0, total: 3700, ...over });
    /* 10.40% is the 0.80% slab: 4,00,000 x 0.80% = 3,200, plus 0.50% of 1,00,000 = 500. */
    assert.deepEqual(by.get('E:201').heads.diamond, head());
    /* The same showroom figures against a 1,30,00,000 target (76.9%): one slab down, 0.40% = 1,600. */
    assert.deepEqual(by.get('E:202').heads.diamond, head({ ...GATED, slab_no: 2, slab_rate: 0.4, slab_pay: 1600, total: 2100 }));
    /* 8.99% is still the first slab, 0.25% = 1,000; 9.00% is the second, 0.40% = 1,600. */
    assert.deepEqual(by.get('E:203').heads.diamond, head({ share_pct: 8.99, share_actual: 899000, slab_no: 1, slab_rate: 0.25, slab_pay: 1000, total: 1500 }));
    assert.deepEqual(by.get('E:204').heads.diamond, head({ share_pct: 9, share_actual: 900000, slab_no: 2, slab_rate: 0.4, slab_pay: 1600, total: 2100 }));
    /* Already on the lowest slab: the gate is recorded and the slab stays the lowest. */
    assert.deepEqual(by.get('E:205').heads.diamond, head({ ...GATED, share_pct: 8.99, share_actual: 899000, slab_no: 1, slab_rate: 0.25, slab_pay: 1000, total: 1500 }));
    /* Sold in two showrooms: 19,00,000 of 1,50,00,000 = 12.66%, the 1.25% slab = 5,000. */
    assert.deepEqual(by.get('E:206').heads.diamond, head({ share_pct: 12.66, share_actual: 1900000, share_total: 15000000, slab_no: 5, slab_rate: 1.25, slab_pay: 5000, total: 5500 }));
    assert.deepEqual(by.get('E:206').showrooms.map((row) => row.code), ['S6', 'S7']);
    /* No showroom sale on record: the share is unknown and the slab is picked with 0. */
    assert.deepEqual(by.get('E:207').heads.diamond, head({ share_pct: null, share_actual: 0, share_total: 0, slab_no: 1, slab_rate: 0.25, slab_pay: 1000, total: 1500 }));

    assert.deepEqual([...by.values()].map((row) => row.base_incentive).sort((a, b) => a - b), [1500, 1500, 1500, 2100, 2100, 3700, 5500]);
    assert.equal(payout.base_grand_total, 17900);
    assert.deepEqual(Object.keys(by.get('E:201').heads), ['diamond'], 'no other head appears');
    assert.equal(statements.some((sql) => /slsdisc/.test(sql)), false, 'the share needs no query of its own');
});

test('ENGINE: the same month and ladder on the old basis is read on the RSO\'s own target, with exactly the old head and no query or head added', async () => {
    const ownTargets = [201, 202].map((code) => ({ rso_key: `E:${code}`, head_slug: 'diamond', method: 'absolute', multiple: null, param: '400000.0000', resolved_value: '400000.00' }));
    await scriptedEngine(shareFixture('own_target', ownTargets));   // the first run in a process also creates tables and fills the engine's caches
    const share = await scriptedEngine(shareFixture('showroom_share', ownTargets));
    const own = await scriptedEngine(shareFixture('own_target', ownTargets));
    /* Own sale 4,00,000 of an own target of 4,00,000 = 100%: the top slab,
       1.25% = 5,000 (one slab down, 1.00% = 4,000, where the showroom missed
       80%). The head is the one every earlier month has: no basis, no share. */
    const head = (over = {}) => ({ target: 400000, actual: 400000, achievement_pct: 100, slab_rate: 1.25, slab_down: 0, gates: [],
        slab_pay: 5000, tag_bonus_pay: 500, special_sale: 0, special_pay: 0, total: 5500, ...over });
    assert.deepEqual(own.by.get('E:201').heads.diamond, head());
    assert.deepEqual(own.by.get('E:202').heads.diamond, head({ ...GATED, slab_rate: 1, slab_pay: 4000, total: 4500 }));
    /* No own target saved: counted as 0, as before, so the first slab. */
    assert.deepEqual(own.by.get('E:203').heads.diamond, head({ target: 0, target_blank: true, achievement_pct: 0, slab_rate: 0.25, slab_pay: 1000, total: 1500 }));
    assert.deepEqual(Object.keys(own.by.get('E:201').heads), ['diamond']);
    /* On showroom share the own target plays no part: 201 is paid as in the test above. */
    assert.equal(share.by.get('E:201').heads.diamond.total, 3700);
    assert.equal('target' in share.by.get('E:201').heads.diamond, false);
    /* Both bases send the same statements, and none reads the bill discounts.
       (Reads the engine caches for a while are left out: whether one of them
       is sent depends on the clock, not on the basis.) */
    const sent = (run) => run.statements.filter((sql) => !/FROM hr\.employees|FROM core\.branches|FROM targets\.heads|to_regclass/.test(sql)).sort();
    assert.deepEqual(sent(own), sent(share));
    assert.ok(sent(own).length >= 15, 'the engine really ran its reads');
    assert.equal(own.statements.some((sql) => /slsdisc/.test(sql)), false);
});

test('ENGINE: each head has its own basis - Antique exactly on the 28.5% threshold reaches that slab while Diamond stays on the RSO\'s own target', async () => {
    const OCT_ANTIQUE_LADDER = [[0, 0.10], [27, 0.20], [28.5, 0.35], [30, 0.50], [33, 0.60]];
    const ladder = (head, rows, basis) => rows.map(([threshold, rate], index) => ({ head_slug: head, tier: index + 1,
        threshold_pct: threshold.toFixed(8), rate: rate.toFixed(8), rate_type: 'pct', basis }));
    const { by } = await scriptedEngine({
        month: '2026-10',
        slabs: [...ladder('antique', OCT_ANTIQUE_LADDER, 'showroom_share'), ...ladder('diamond', OCT_DIAMOND_LADDER, 'own_target')],
        salaries: [salaryRow(211, 1)],
        rsoTargets: [{ rso_key: 'E:211', head_slug: 'diamond', method: 'absolute', multiple: null, param: '400000.0000', resolved_value: '400000.00' }],
        /* 28,50,000 of 1,00,00,000 is exactly 28.5% Antique; as a plain float it is 28.499999999999996. */
        storeSale: [{ branch_id: 1, sale: 10000000, diamond: 1040000, antique: 2850000 }],
        split: [{ rso_key: 'E:211', main_category: 'pjws', total_sale: 200000, special_sale: 0, special_pct_pay: 0, special_flat_pay: 0, sub_tag: 0 },
            { rso_key: 'E:211', main_category: 'diamond-jewellery', total_sale: 400000, special_sale: 0, special_pct_pay: 0, special_flat_pay: 0, sub_tag: 0 }],
        primary: [{ rso_key: 'E:211', branch_id: 1, code: 'S1' }],
    });
    /* The 28.5 slab, 0.35% of the RSO's own Antique sale of 2,00,000 = 700. */
    assert.deepEqual(by.get('E:211').heads.antique, { basis: 'showroom_share', share_pct: 28.5, share_actual: 2850000, share_total: 10000000, actual: 200000,
        slab_no: 3, slab_rate: 0.35, slab_down: 0, gates: [], slab_pay: 700, tag_bonus_pay: 0, special_sale: 0, special_pay: 0, total: 700 });
    /* Diamond is on the old basis: 100% of its own target, the top slab, and the old head. */
    assert.deepEqual(by.get('E:211').heads.diamond, { target: 400000, actual: 400000, achievement_pct: 100, slab_rate: 1.25, slab_down: 0, gates: [],
        slab_pay: 5000, tag_bonus_pay: 0, special_sale: 0, special_pay: 0, total: 5000 });
    assert.equal(by.get('E:211').base_incentive, 5700);
});

test('ENGINE: on "showroom share" an RSO with no showroom on record has no share - sale lines that carry no branch are nobody\'s showroom', async () => {
    /* 221 was imported by emp code with no showroom and sold nothing in a
       registered one; 222 sold only under a code that is not a registered
       showroom. The month also has 50,00,000 of sale lines with no branch, of
       which 7,00,000 Diamond: 14%, the top slab if that pool were read as
       their showroom. It is not a showroom, so the share is unknown and the
       slab is picked with 0: 0.25% of the own 4,00,000 = 1,000, plus the tag
       bonus of 500. */
    const base = shareFixture('showroom_share');
    const own = (code) => ({ rso_key: `E:${code}`, main_category: 'diamond-jewellery', total_sale: 400000, special_sale: 0, special_pct_pay: 0, special_flat_pay: 0, sub_tag: 100000 });
    const { by } = await scriptedEngine({ ...base,
        salaries: [...base.salaries, salaryRow(221, null), salaryRow(222, null)],
        storeSale: [...base.storeSale, { branch_id: null, sale: 5000000, diamond: 700000, antique: 0 }],
        split: [...base.split, own(221), own(222)],
        primary: [...base.primary, { rso_key: 'E:222', branch_id: null, code: 'UNREG' }],
    });
    const unknown = { basis: 'showroom_share', share_pct: null, share_actual: 0, share_total: 0, actual: 400000,
        slab_no: 1, slab_rate: 0.25, slab_down: 0, gates: [], slab_pay: 1000, tag_bonus_pay: 500, special_sale: 0, special_pay: 0, total: 1500 };
    assert.deepEqual(by.get('E:221').heads.diamond, unknown);
    assert.deepEqual(by.get('E:222').heads.diamond, unknown);
    /* An RSO of a registered showroom is read exactly as before. */
    assert.deepEqual([by.get('E:201').heads.diamond.share_pct, by.get('E:201').heads.diamond.total], [10.4, 3700]);
    assert.deepEqual([by.get('E:206').heads.diamond.share_pct, by.get('E:206').heads.diamond.total], [12.66, 5500]);
});

/* Spec 3.2 and 7, as the bill query answers it: each bill that qualified,
   once, with the items on it and the emp codes who sold on it. 1015, 1023 and
   1025 did not qualify and are not rows. 1024 was sold by two RSOs of the
   month, and 9001 by an emp code that is not an RSO of the month. */
const billRow = (invno, value, kitty, items, extra = {}) => ({ branch_id: 1, code: 'POS-1', invno, bill_date: '2026-10-03',
    bill_value: value, kitty_amount: kitty, share_pct: Math.floor((Math.round(kitty * 100) * 10000) / Math.round(value * 100)) / 100,   // the query cuts it on NUMERIC
    has_gold_plain: items.includes('gold_plain'), has_diamond: items.includes('diamond'), has_antique: items.includes('antique'), has_others: items.includes('others'),
    sellers: ['E:301'], ...extra });
const billFixture = (kittyBill, bills = [
    billRow('1016', 100000, 61000, ['gold_plain', 'diamond', 'antique'], { bill_date: '2026-10-05' }),
    billRow('1017', 80000, 40000, ['diamond']),
    billRow('1018', 100000, 50000, ['gold_plain', 'diamond']),
    billRow('1019', 100000, 55000, ['diamond', 'antique']),
    billRow('1020', 60000, 30000, ['gold_plain', 'antique']),
    billRow('1021', 10000, 6000, ['others']),
    billRow('1022', 55000, 30000, ['diamond', 'others']),
    billRow('1024', 100000, 50000, ['gold_plain', 'diamond'], { sellers: ['E:301', 'E:302'] }),
    billRow('1026', 24691.34, 12345.67, ['gold_plain'], { branch_id: null, code: 'N18' }),
    billRow('9001', 50000, 40000, ['diamond'], { sellers: ['E:999'] }),
]) => ({
    month: '2026-10', kittyBill, bills,
    /* A ladder of its own: the month's plan is saved, so it is not worked out on last month's or on the template. */
    slabs: [{ head_slug: 'collection', tier: 1, threshold_pct: '90.00000000', rate: '1000.00000000', rate_type: 'flat', basis: 'own_target' }],
    salaries: [salaryRow(301, 1), salaryRow(302, 1), salaryRow(303, 1)],
});
const BILL_AMOUNTS = { gold_plain: 25, antique: 50, diamond: 100 };
/* The head of an RSO with no part in any bill, under the October rule. */
const NO_BILL = { bills: 0, min_share_pct: 50, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: BILL_AMOUNTS,
    pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [] };
const salaryReads = (run) => run.statements.filter((sql) => /FROM targets\.rso_salary/.test(sql)).length;

test('ENGINE: with the month\'s rule on, every RSO carries a Kitty on bill head: one amount per bill at the rate of its mix, shared equally between the RSOs who sold on it, added to the base incentive', async () => {
    const run = await scriptedEngine(billFixture(OCT_BILL_RULE));
    const { payout, by, statements } = run;
    const x = by.get('E:301').heads.kitty_bill;
    /* Gold Plain 3 x 25 and half of bill 1024's 25 = 87.50; Antique 2 x 50; Diamond 3 x 100: 487.50. */
    assert.deepEqual({ ...x, list: null }, { bills: 9, min_share_pct: 50, counts: { gold_plain: 4, antique: 2, diamond: 3 },
        amounts: BILL_AMOUNTS, pay: { gold_plain: 87.5, antique: 100, diamond: 300 }, total: 487.5, list: null });
    assert.deepEqual(x.list.map((row) => [row.invno, row.mix, row.paid_as, row.rate, row.amount]), [
        ['1017', 'diamond', 'diamond', 100, 100],
        ['1018', 'gold_plain+diamond', 'gold_plain', 25, 25],
        ['1019', 'diamond+antique', 'diamond', 100, 100],
        ['1020', 'gold_plain+antique', 'antique', 50, 50],
        ['1021', '', 'gold_plain', 25, 25],
        ['1022', 'diamond', 'diamond', 100, 100],
        ['1024', 'gold_plain+diamond', 'gold_plain', 25, 12.5],
        ['1026', 'gold_plain', 'gold_plain', 25, 25],
        ['1016', 'gold_plain+diamond+antique', 'antique', 50, 50],      // 5-Oct: listed by date, then bill number
    ]);
    /* The contract's own example row. */
    assert.deepEqual(x.list.at(-1), { invno: '1016', showroom: 'S1', date: '2026-10-05', bill_value: 100000, kitty_amount: 61000,
        share_pct: 61, mix: 'gold_plain+diamond+antique', paid_as: 'antique', rate: 50, amount: 50 });
    /* 1024 was sold by 301 and 302: its 25 is shared, 12.50 each, and the row says between how many. */
    const shared = { invno: '1024', showroom: 'S1', date: '2026-10-03', bill_value: 100000, kitty_amount: 50000,
        share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 };
    assert.deepEqual(x.list.find((row) => row.invno === '1024'), shared);
    assert.equal(x.list.filter((row) => 'rsos' in row).length, 1, 'only a bill that is shared says between how many');
    assert.equal(x.list.some((row) => 'shared' in row), false, 'the key "shared" no longer exists');
    /* The showroom is the branch's own code; a line with no branch shows the code it carries. */
    assert.deepEqual(x.list.find((row) => row.invno === '1026'), { invno: '1026', showroom: 'N18', date: '2026-10-03', bill_value: 24691.34, kitty_amount: 12345.67,
        share_pct: 50, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 });
    /* 302 has the other half of 1024, and nothing else. */
    assert.deepEqual(by.get('E:302').heads.kitty_bill, { ...NO_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 },
        pay: { gold_plain: 12.5, antique: 0, diamond: 0 }, total: 12.5, list: [shared] });
    /* An RSO with no part in any bill still carries the head, at 0. */
    assert.deepEqual(by.get('E:303').heads.kitty_bill, NO_BILL);
    /* Bill 9001 was sold by an emp code that is not an RSO of the month: nobody is paid for it. */
    assert.equal([...by.values()].some((row) => row.heads.kitty_bill.list.some((bill) => bill.invno === '9001')), false);
    assert.deepEqual([by.get('E:301').base_incentive, by.get('E:302').base_incentive, by.get('E:303').base_incentive, payout.base_grand_total], [487.5, 12.5, 0, 500],
        'a head like any other: it is in the base incentive that the scorecard then scales');
    assert.deepEqual(Object.keys(by.get('E:301').heads), ['kitty_bill']);
    assert.equal('plan_source' in payout, false, 'the month has a plan of its own');
    assert.equal(statements.filter((sql) => /slsdisc/.test(sql)).length, 1, 'one pass over the sale lines');
    assert.equal(salaryReads(run), 1, 'an admin\'s own list of RSOs is the whole roster: it is not read a second time');

    /* Others items counted as Gold Plain: bill 1022 becomes Gold Plain + Diamond, 25 instead of 100. */
    const counted = (await scriptedEngine(billFixture({ ...OCT_BILL_RULE, others_as: 'gold_plain' }))).by.get('E:301').heads.kitty_bill;
    assert.deepEqual([counted.counts, counted.pay, counted.total], [{ gold_plain: 5, antique: 2, diamond: 2 }, { gold_plain: 112.5, antique: 100, diamond: 200 }, 412.5]);
    assert.deepEqual(counted.list.filter((row) => ['1021', '1022'].includes(row.invno)).map((row) => [row.mix, row.paid_as]),
        [['gold_plain', 'gold_plain'], ['gold_plain+diamond', 'gold_plain']]);
});

/* Spec 7, the owner's own examples. 301 to 305 are RSOs of the month. 900 is
   a Floor Manager who still has a saved RSO salary row for it (paid by role:
   the payout names them under not_rso), and 901 sold with no payout row at
   all. Neither is an RSO of the month, so neither is counted in a split. */
test('ENGINE: a bill\'s amount is split between the RSOs on it - two get half each, five a fifth each, three 8.33 each; a Floor Manager on the bill is not counted, one RSO beside a Floor Manager gets it all, and a bill with no RSO pays nobody', async () => {
    const { payout, by } = await scriptedEngine({
        ...billFixture(OCT_BILL_RULE, [
            billRow('2001', 50000, 30000, ['gold_plain'], { sellers: ['E:301', 'E:302'] }),                              // 25 between two RSOs
            billRow('2002', 50000, 30000, ['gold_plain'], { sellers: ['E:301', 'E:302', 'E:303', 'E:304', 'E:305'] }),    // 25 between five
            billRow('2003', 90000, 60000, ['diamond'], { sellers: ['E:301', 'E:302', 'E:900'] }),                         // 100: a Floor Manager and two RSOs
            billRow('2004', 90000, 60000, ['diamond'], { sellers: ['E:303', 'E:900'] }),                                  // 100: a Floor Manager and one RSO
            billRow('2005', 90000, 60000, ['diamond'], { sellers: ['E:900', 'E:901'] }),                                  // 100: nobody who is an RSO of the month
            billRow('2006', 50000, 30000, ['gold_plain'], { sellers: ['E:303', 'E:304', 'E:305'] }),                      // 25 between three
        ]),
        salaries: [301, 302, 303, 304, 305, 900].map((code) => salaryRow(code, 1)),
        roles: [{ emp_code: '900', role: 'floor_manager', is_active: true, staff_record: false }],
    });
    assert.deepEqual([...by.keys()].sort(), ['E:301', 'E:302', 'E:303', 'E:304', 'E:305']);
    assert.deepEqual(payout.not_rso.map((row) => [row.rso_key, row.role]), [['E:900', 'floor_manager']], 'the Floor Manager is paid by their role, not here');
    const part = (key) => by.get(key).heads.kitty_bill;
    const parts = (key) => part(key).list.map((row) => [row.invno, row.rate, row.rsos, row.amount]);
    /* 301 and 302: half of 25, a fifth of 25, and half of the Diamond 100 (the Floor Manager is not counted) = 67.50 each. */
    for (const key of ['E:301', 'E:302']) {
        assert.deepEqual(parts(key), [['2001', 25, 2, 12.5], ['2002', 25, 5, 5], ['2003', 100, 2, 50]], key);
        assert.deepEqual({ ...part(key), list: null }, { ...NO_BILL, bills: 3, counts: { gold_plain: 2, antique: 0, diamond: 1 },
            pay: { gold_plain: 17.5, antique: 0, diamond: 50 }, total: 67.5, list: null }, key);
    }
    /* 303: a fifth of 25, the whole Diamond 100 (the only RSO on that bill, so the row carries no rsos), a third of 25 = 113.33. */
    assert.deepEqual(parts('E:303'), [['2002', 25, 5, 5], ['2004', 100, undefined, 100], ['2006', 25, 3, 8.33]]);
    assert.equal('rsos' in part('E:303').list[1], false);
    assert.deepEqual([part('E:303').counts, part('E:303').pay, part('E:303').total], [{ gold_plain: 2, antique: 0, diamond: 1 }, { gold_plain: 13.33, antique: 0, diamond: 100 }, 113.33]);
    /* 304 and 305: a fifth of 25 and a third of 25 = 13.33 each. */
    for (const key of ['E:304', 'E:305']) {
        assert.deepEqual(parts(key), [['2002', 25, 5, 5], ['2006', 25, 3, 8.33]], key);
        assert.deepEqual([part(key).pay, part(key).total], [{ gold_plain: 13.33, antique: 0, diamond: 0 }, 13.33], key);
    }
    /* What each bill paid in all: its whole amount, 24.99 of the 25 split three ways (builder decision B8 of batch 27), and nothing for the bill with no RSO. */
    const paid = {};
    for (const row of by.values()) for (const bill of row.heads.kitty_bill.list) paid[bill.invno] = Math.round(((paid[bill.invno] || 0) + bill.amount) * 100) / 100;
    assert.deepEqual(paid, { 2001: 25, 2002: 25, 2003: 100, 2004: 100, 2006: 24.99 });
    assert.equal(payout.base_grand_total, 274.99);
});

test('ENGINE: what an RSO is paid for a shared bill does not depend on who is looking - a showroom manager and the RSO see the split the admin sees, worked out on the month\'s whole roster; without a rule not one statement more is read', async () => {
    /* 301 is an RSO of showroom 1 and 302 of showroom 2. They sold bill 2101 together; 302 also sold 2102 alone. */
    const fixture = (rule) => ({
        ...billFixture(rule, [billRow('2101', 50000, 30000, ['gold_plain'], { sellers: ['E:301', 'E:302'] }),
            billRow('2102', 90000, 60000, ['diamond'], { sellers: ['E:302'], branch_id: 2, code: 'POS-2' })]),
        salaries: [salaryRow(301, 1), salaryRow(302, 2)],
    });
    const as = (user, rule = OCT_BILL_RULE) => scriptedEngine(fixture(rule), () => service.computeIncentive({ month: '2026-10', user }));
    const figures = (run, key) => [run.by.get(key).heads, run.by.get(key).base_incentive];
    const admin = await as({ role: 'admin' });
    const half = { invno: '2101', showroom: 'S1', date: '2026-10-03', bill_value: 50000, kitty_amount: 30000, share_pct: 60, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 };
    assert.deepEqual(figures(admin, 'E:301'), [{ kitty_bill: { ...NO_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 },
        pay: { gold_plain: 12.5, antique: 0, diamond: 0 }, total: 12.5, list: [half] } }, 12.5]);
    assert.deepEqual([admin.by.get('E:302').heads.kitty_bill.pay, admin.by.get('E:302').base_incentive], [{ gold_plain: 12.5, antique: 0, diamond: 100 }, 112.5]);

    /* The manager of showroom 1 sees 301 only, and for 301 exactly what the admin sees: 12.50 of a 25 shared between 2.
       On the manager's own list of RSOs, which holds showroom 1 alone, the bill would read as 301's alone and show 25. */
    const manager = await as({ role: 'branch_manager', branch_ids: [1] });
    assert.deepEqual([...manager.by.keys()], ['E:301']);
    assert.deepEqual(figures(manager, 'E:301'), figures(admin, 'E:301'));
    assert.equal(manager.payout.base_grand_total, 12.5);
    const other = await as({ role: 'manager', branch_ids: [2] });
    assert.deepEqual([...other.by.keys()], ['E:302']);
    assert.deepEqual(figures(other, 'E:302'), figures(admin, 'E:302'));
    /* An RSO's own login: their own row, the same figures. */
    const rso = await as({ role: 'user', emp_code: '301', branch_ids: [1] });
    assert.deepEqual([...rso.by.keys()], ['E:301']);
    assert.deepEqual(figures(rso, 'E:301'), figures(admin, 'E:301'));

    /* The whole roster is read a second time only for a viewer whose own list is one showroom's, and only when the rule is on. */
    assert.deepEqual([salaryReads(admin), salaryReads(manager), salaryReads(other), salaryReads(rso)], [1, 2, 2, 1]);
    const off = await as({ role: 'branch_manager', branch_ids: [1] }, null);
    assert.equal(salaryReads(off), 1, 'no rule: nothing more is read');
    assert.deepEqual(Object.keys(off.by.get('E:301').heads), []);
});

test('ENGINE: a month with no rule, or with its rule switched off, reads no sale lines and has no Kitty on bill head; a read that fails, or a saved rule a save would refuse, stops the payout', async () => {
    for (const [label, rule] of [['never set', null], ['saved but off', { ...OCT_BILL_RULE, enabled: false }]]) {
        const run = await scriptedEngine(billFixture(rule));
        const { by, statements } = run;
        assert.deepEqual(Object.keys(by.get('E:301').heads), [], `${label}: no head`);
        assert.equal(by.get('E:301').base_incentive, 0, `${label}: nothing paid`);
        assert.equal(statements.some((sql) => /slsdisc/.test(sql)), false, `${label}: no query`);
        assert.equal(salaryReads(run), 1, `${label}: the roster is read once, as before`);
    }
    /* OWNER_DECISIONS batch 19: a failed read is never a ₹0. */
    const refused = (error) => {
        assert.equal(error.status, 409);
        assert.equal(error.code, 'INCENTIVE_UNAVAILABLE');
        assert.deepEqual(error.details.failed_sources.map((source) => [source.source, source.label]), [['kitty_bills', 'Kitty on bill (sale lines)']]);
        assert.match(error.message, /Could not read: Kitty on bill \(sale lines\)\./);
        return true;
    };
    await assert.rejects(scriptedEngine(billFixture(OCT_BILL_RULE, Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' }))), refused);
    await assert.rejects(scriptedEngine(billFixture(OCT_BILL_RULE, Object.assign(new Error('relation "sales.transactions" does not exist'), { code: '42P01' }))), refused,
        'sale lines are not an optional source');
    /* A stored rule that could not have come through a save is not paid on a guess. */
    await assert.rejects(scriptedEngine(billFixture({ ...OCT_BILL_RULE, min_share_pct: 0 })), refused);
    /* A bill read without the list of who sold on it is a read gone wrong, never a bill that pays nobody. */
    await assert.rejects(scriptedEngine(billFixture(OCT_BILL_RULE, [billRow('1017', 80000, 40000, ['diamond'], { sellers: null })])), refused);
});

/* Owner 9-Oct-2026 ("Dono kar do"): a month's plan is SAVED only when it has a
   list row of its own. With nothing but the settings row the RSO targets Excel
   import writes (it carries the Kitty periods count), the month used to read
   as saved and ran on the template ladders with no gates, no tag bonus and no
   bill rule. Now it is worked out on last month's plan until its own is
   saved, and the result says which plan it is on. */
test('ENGINE: a month whose own plan was never saved - only the settings row the RSO targets import writes - is worked out on last month\'s plan, keeps its own Kitty periods count and says so; a saved month says nothing and never looks at last month', async () => {
    const ladder = (head, rows, basis) => rows.map(([threshold, rate], index) => ({ head_slug: head, tier: index + 1,
        threshold_pct: threshold.toFixed(8), rate: rate.toFixed(8), rate_type: 'pct', basis }));
    /* September's saved plan: the October Diamond ladder on showroom share with its tag bonus and gate, a Kitty ladder, the bill rule on, Kitty by the month. */
    const september = {
        slabs: [...ladder('diamond', OCT_DIAMOND_LADDER, 'showroom_share'), ...ladder('kitty', [[0, 3], [100, 5]], 'own_target')],
        tagBonuses: [{ head_slug: 'diamond', main_category: null, tag_threshold: '70000.00', bonus_pct: '0.50000000', min_tier: 1 }],
        gates: [{ head_slug: 'diamond', gate_metric: 'store_total_sale', gate_category: null, threshold_pct: '80.00000000', slabs_down: 1, direction: 'down' }],
        settings: { kitty_periods_count: 1 },
        kittyBill: OCT_BILL_RULE,
    };
    /* October: RSO 201 of showroom 1, whose Diamond share is 10.40% and which met 83.3% of its sale target. Own Diamond
       sale 4,00,000, of which 1,00,000 on tags up to 70000, and one qualifying Diamond bill. `own` is what October itself has stored. */
    const october = (own) => ({
        month: '2026-10', ...own,
        salaries: [salaryRow(201, 1)],
        storeSale: [{ branch_id: 1, sale: 10000000, diamond: 1040000, antique: 0 }],
        storeTargets: [{ branch_id: 1, head_slug: 'sale', resolved_value: '12000000.00' }],
        split: [{ rso_key: 'E:201', main_category: 'diamond-jewellery', total_sale: 400000, special_sale: 0, special_pct_pay: 0, special_flat_pay: 0, sub_tag: 100000 }],
        primary: [{ rso_key: 'E:201', branch_id: 1, code: 'S1' }],
        bills: [billRow('3101', 80000, 40000, ['diamond'], { sellers: ['E:201'] })],
    });
    const periodReads = (run) => run.statements.filter((sql) => /FROM kitty\.period_performance/.test(sql)).length;
    const planReads = (run) => run.statements.filter((sql) => /FROM targets\.incentive_slabs WHERE scheme_id=\$1 AND staff_class='rso'/.test(sql)).length;
    /* What the Incentive page is sent for October by who opens it (loadIncentivePayout is what its request runs): the
       manager of the RSO's showroom, and the RSO's own login. The page puts its "plan is not saved yet" note above the
       list for them too, so the key must not depend on who is looking. */
    const pageFor = (fixture, user) => scriptedEngine(fixture, () => service.loadIncentivePayout({ month: '2026-10', user }));
    const VIEWERS = [{ role: 'branch_manager', branch_ids: [1] }, { role: 'user', emp_code: '201' }];

    /* Only the settings row, as the import leaves it: Kitty in 3 periods was typed in the Excel. */
    const unsaved = await scriptedEngine({ ...october({ settings: { kitty_periods_count: 3 } }), previous: september });
    assert.equal(unsaved.payout.plan_source, 'last_month');
    const row = unsaved.by.get('E:201');
    /* September's ladder and its basis: 10.40% is the 0.80% slab, 3,200, plus September's tag bonus, 500.
       (On the template it would be read on the RSO's own target: 0.25% and no bonus, 1,000.) */
    assert.deepEqual([row.heads.diamond.basis, row.heads.diamond.slab_rate, row.heads.diamond.tag_bonus_pay, row.heads.diamond.total], ['showroom_share', 0.8, 500, 3700]);
    /* September's bill rule: one Diamond bill, 100. */
    assert.deepEqual([row.heads.kitty_bill.bills, row.heads.kitty_bill.total], [1, 100]);
    /* October's OWN periods count, 3, not September's 1: the period windows are read, which the
       Kitty sync fills on that same count. None is stored in this fixture, and the head says so. */
    assert.equal(periodReads(unsaved), 2);
    assert.equal(row.heads.kitty.periods_stale, true);
    assert.equal(row.base_incentive, 3800);
    assert.equal(planReads(unsaved), 2, 'October\'s lists, then September\'s');
    /* The showroom's manager and the RSO are told the same, and see the RSO's figures exactly as the admin does. */
    for (const user of VIEWERS) {
        const seen = await pageFor({ ...october({ settings: { kitty_periods_count: 3 } }), previous: september }, user);
        assert.deepEqual([seen.payout.plan_source, [...seen.by.keys()]], ['last_month', ['E:201']], user.role);
        assert.deepEqual([seen.by.get('E:201').heads, seen.by.get('E:201').base_incentive], [row.heads, 3800], user.role);
    }
    /* The other way round: Kitty by the month in October's row, 3 periods in September's plan. October's count wins again. */
    const monthly = await scriptedEngine({ ...october({ settings: { kitty_periods_count: 1 } }), previous: { ...september, settings: { kitty_periods_count: 3 } } });
    assert.deepEqual([monthly.payout.plan_source, periodReads(monthly), 'periods_stale' in monthly.by.get('E:201').heads.kitty], ['last_month', 0, false]);
    assert.equal(monthly.by.get('E:201').base_incentive, 3800);

    /* Once October's own plan is saved the result carries no such key, and September is not read at all. */
    const saved = await scriptedEngine({ ...october({ slabs: ladder('diamond', OCT_DIAMOND_LADDER, 'own_target') }), previous: september });
    assert.equal('plan_source' in saved.payout, false);
    assert.deepEqual(Object.keys(saved.by.get('E:201').heads), ['diamond'], 'its own plan: no Kitty ladder and no bill rule');
    assert.equal('basis' in saved.by.get('E:201').heads.diamond, false);
    assert.equal(planReads(saved), 1);

    /* No plan last month either (none at all, or only a settings row there too): the built-in template, and the result says that. */
    for (const previous of [undefined, { settings: { kitty_periods_count: 4 }, kittyBill: OCT_BILL_RULE }]) {
        const template = await scriptedEngine({ ...october({ settings: { kitty_periods_count: 2 } }), previous });
        assert.equal(template.payout.plan_source, 'default');
        const heads = template.by.get('E:201').heads;
        /* The template's Diamond ladder is read on the RSO's own target. None is saved, so 0% and its first slab:
           0.25% of 4,00,000 = 1,000. Its tag bonus starts from slab 2, so none here. */
        assert.deepEqual([heads.diamond.target, heads.diamond.slab_rate, heads.diamond.slab_pay, heads.diamond.tag_bonus_pay, 'basis' in heads.diamond], [0, 0.25, 1000, 0, false]);
        assert.equal('kitty_bill' in heads, false, 'the template has no bill rule');
        assert.equal(periodReads(template), 2, 'October\'s own count, 2');
        assert.equal(template.by.get('E:201').base_incentive, 1000);
        /* On the template too, the manager and the RSO are told which plan it is, on the same figures. */
        for (const user of VIEWERS) {
            const seen = await pageFor({ ...october({ settings: { kitty_periods_count: 2 } }), previous }, user);
            assert.deepEqual([seen.payout.plan_source, seen.by.get('E:201').heads, seen.by.get('E:201').base_incentive], ['default', heads, 1000], user.role);
        }
    }
});

/* ═════ 2b. Owner 10-Oct-2026: "Bill value from" (see 1d) through computeIncentive, on the scripted pool ═════
   The bill reader's statement is the one thing that differs between the two
   bases, and in it only what ONE sale line counts for. On the final sale
   price it must be the statement 9-Oct-2026 released, to the character:
   every month saved before the option existed is read with it, and a release
   must not move a saved month. The scripted pool answers the same bills
   whatever the statement, so these tests are about what is SENT and what the
   head says; section 8 runs both statements on real rows. */
const FINAL_LINE_VALUE = 'CASE WHEN qty < 0 THEN -ABS(COALESCE(finalsalepricewithtax, 0)) ELSE COALESCE(finalsalepricewithtax, 0) END';
const MRP_LINE_VALUE = '(CASE WHEN qty < 0 OR COALESCE(finalsalepricewithtax, 0) < 0 OR (COALESCE(finalsalepricewithtax, 0) = 0 AND COALESCE(mrpwithtax, 0) < 0) THEN -1 ELSE 1 END) * GREATEST(ABS(COALESCE(mrpwithtax, 0)), ABS(COALESCE(finalsalepricewithtax, 0)))';
/* SHA-256 of the bill reader's statement exactly as the 9-Oct-2026 release
   (commit 86e945a) sends it, line ends as LF. It was taken from that commit's
   file, not from the working copy. A deliberate change of the reader has to
   take it again. */
const RELEASED_BILL_STATEMENT = '2eed7e0c1b812ce21201b1aaafa4c1943662610a4c535d0d846bc07074897b1b';
const statementDigest = (sql) => createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
/** A payout with the base taken off every Kitty on bill head: what is left must be the released result. */
const withoutBillBase = (payout) => ({ ...payout, rows: payout.rows.map((row) => {
    const { base: _base, ...head } = row.heads.kitty_bill;
    return { ...row, heads: { ...row.heads, kitty_bill: head } };
}) });
/** scriptedEngine, also collecting each read of the sale lines for the bills
 *  (its statement and its parameters) into `reads`, which a caller passes in
 *  when the payout is expected to be refused. */
const scriptedBillRun = async (fixture, reads = []) => {
    const run = await scriptedEngine(fixture, async () => {
        const scripted = pool.query;
        pool.query = (sql, params = []) => {
            const text = String(sql?.text ?? sql);
            if (/slsdisc/.test(text)) reads.push({ sql: text, params });
            return scripted(sql, params);
        };
        try { return await service.computeIncentive({ month: fixture.month, user: { role: 'admin' } }); } finally { pool.query = scripted; }
    });
    return { ...run, reads };
};
const BILL_HEAD_KEYS = ['bills', 'min_share_pct', 'counts', 'amounts', 'pay', 'total', 'list'];
const BILL_HEAD_KEYS_ON_MRP = ['bills', 'min_share_pct', 'base', 'counts', 'amounts', 'pay', 'total', 'list'];

test('ENGINE: "Bill value from" - on the final sale price, named or not, the bill reader sends the released statement and every head is the released head; on MRP only what a sale line counts for differs in the statement, and every RSO\'s head says so', async () => {
    const noKey = await scriptedBillRun(billFixture(OCT_BILL_RULE));
    const onFinal = await scriptedBillRun(billFixture(ON_FINAL));
    const onMrp = await scriptedBillRun(billFixture(ON_MRP));
    for (const run of [noKey, onFinal, onMrp]) assert.equal(run.reads.length, 1, 'one pass over the sale lines');
    const [released, named, mrp] = [noKey, onFinal, onMrp].map((run) => run.reads[0]);

    /* A rule saved before 10-Oct-2026 and a rule that names the final sale price: one statement, the released one. */
    assert.equal(named.sql, released.sql);
    assert.equal(statementDigest(released.sql), RELEASED_BILL_STATEMENT, 'the statement the 9-Oct-2026 release sends, to the character');
    assert.equal(/mrpwithtax/i.test(released.sql), false, 'it never reads the MRP');
    assert.equal(released.sql.split(FINAL_LINE_VALUE).length, 2, 'what a line counts for stands in it once');
    assert.ok(released.sql.includes(`${FINAL_LINE_VALUE} AS amt,`));
    /* On MRP: that statement with the one expression replaced by the guarded one (the greater of the MRP and the
       final sale price, a return always negative), and nothing else. */
    assert.equal(mrp.sql, released.sql.replace(FINAL_LINE_VALUE, MRP_LINE_VALUE));
    assert.ok(mrp.sql.includes(`${MRP_LINE_VALUE} AS amt,`));
    assert.notEqual(mrp.sql, released.sql);
    /* Nothing the rule holds is placed into the statement. Its minimum share travels as a parameter beside the
       month and the three category slugs; its base only picks one of the two fixed texts above. */
    for (const read of [released, named, mrp]) {
        assert.deepEqual(read.params, ['2026-10-01', 'gold-plain', 'diamond-jewellery', 'pjws', 50]);
        assert.equal(/final_price_with_tax|mrp_with_tax/.test(read.sql), false);
    }

    /* The result. Naming the final sale price moves nothing at all, and no head gains a key. */
    assert.deepEqual(onFinal.payout, noKey.payout);
    for (const row of noKey.payout.rows) assert.deepEqual(Object.keys(row.heads.kitty_bill), BILL_HEAD_KEYS, row.rso_key);
    /* On MRP the fixture answers the same bills, so every figure is the same: the base on the head is the whole difference. */
    assert.deepEqual(withoutBillBase(onMrp.payout), noKey.payout);
    assert.deepEqual(onMrp.payout.rows.map((row) => row.rso_key).sort(), ['E:301', 'E:302', 'E:303']);
    for (const row of onMrp.payout.rows) {
        assert.deepEqual(Object.keys(row.heads.kitty_bill), BILL_HEAD_KEYS_ON_MRP, `${row.rso_key}: right after the minimum share`);
        assert.equal(row.heads.kitty_bill.base, 'mrp_with_tax', row.rso_key);
    }
    /* An RSO with no part in any bill says it too: "no qualifying bill" is then a statement about MRP. */
    assert.deepEqual(onMrp.by.get('E:303').heads.kitty_bill, { ...NO_BILL, base: 'mrp_with_tax' });
    assert.deepEqual([onMrp.by.get('E:301').base_incentive, onMrp.by.get('E:302').base_incentive, onMrp.by.get('E:303').base_incentive, onMrp.payout.base_grand_total], [487.5, 12.5, 0, 500]);
});

test('ENGINE: a stored "Bill value from" that a save would refuse stops the payout before any sale line is read; a rule that is off reads nothing whatever its base; a read that fails on MRP is refused like any other', async () => {
    const refused = (error) => {
        assert.deepEqual([error.status, error.code], [409, 'INCENTIVE_UNAVAILABLE']);
        assert.deepEqual(error.details.failed_sources.map((source) => [source.source, source.label]), [['kitty_bills', 'Kitty on bill (sale lines)']]);
        return true;
    };
    /* Never paid on a guess, neither as MRP nor as the final sale price, and never placed into a statement. */
    for (const base of ['mrp', 'MRP_WITH_TAX', 'final', '', null, 0, ['mrp_with_tax'], 'mrpwithtax', 'mrp_with_tax; DROP TABLE sales.transactions']) {
        const reads = [];
        await assert.rejects(scriptedBillRun(billFixture({ ...OCT_BILL_RULE, base }), reads), refused, JSON.stringify(base));
        assert.deepEqual(reads, [], `${JSON.stringify(base)}: no statement was sent`);
    }
    /* Switched off: no head and no read, on either base. */
    for (const rule of [{ ...ON_MRP, enabled: false }, { ...ON_FINAL, enabled: false }]) {
        const off = await scriptedBillRun(billFixture(rule));
        assert.deepEqual([off.reads, Object.keys(off.by.get('E:301').heads), off.by.get('E:301').base_incentive, salaryReads(off)], [[], [], 0, 1], rule.base);
    }
    /* OWNER_DECISIONS batch 19 holds for the MRP statement too: a failed read is never a ₹0. */
    await assert.rejects(scriptedBillRun(billFixture(ON_MRP, Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' }))), refused);
    await assert.rejects(scriptedBillRun(billFixture(ON_MRP, Object.assign(new Error('column "mrpwithtax" does not exist'), { code: '42703' }))), refused);
});

test('ENGINE: a month whose own plan is not saved is worked out on last month\'s rule, its base included - on MRP it sends the MRP statement and its head says so; on a rule from before the option it sends the released statement and has the released head', async () => {
    const lastMonth = (kittyBill) => ({ kittyBill, settings: { kitty_periods_count: 1 },
        slabs: [{ head_slug: 'collection', tier: 1, threshold_pct: '90.00000000', rate: '1000.00000000', rate_type: 'flat', basis: 'own_target' }] });
    /* October holds only the settings row the RSO targets import writes. Its one bill is the owner's draw bill as the
       MRP statement reads it: 80,335.85 with 70,000 of Draw discount, 87.13%. */
    const october = (previous) => ({ month: '2026-10', settings: { kitty_periods_count: 1 }, previous,
        salaries: [salaryRow(301, 1)], bills: [billRow('74704', 80335.85, 70000, ['gold_plain'])] });

    const inherited = await scriptedBillRun(october(lastMonth(ON_MRP)));
    assert.equal(inherited.payout.plan_source, 'last_month');
    assert.deepEqual(inherited.reads.map((read) => read.sql.includes(`${MRP_LINE_VALUE} AS amt,`)), [true]);
    const head = inherited.by.get('E:301').heads.kitty_bill;
    assert.deepEqual(head, { bills: 1, min_share_pct: 50, base: 'mrp_with_tax', counts: { gold_plain: 1, antique: 0, diamond: 0 }, amounts: BILL_AMOUNTS,
        pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
        list: [{ invno: '74704', showroom: 'S1', date: '2026-10-03', bill_value: 80335.85, kitty_amount: 70000, share_pct: 87.13, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 }] });
    assert.deepEqual(Object.keys(head), BILL_HEAD_KEYS_ON_MRP);

    /* Last month's rule was saved before the option existed: the month is read as it always was. */
    const before = await scriptedBillRun(october(lastMonth(OCT_BILL_RULE)));
    assert.equal(before.payout.plan_source, 'last_month');
    assert.deepEqual(before.reads.map((read) => statementDigest(read.sql)), [RELEASED_BILL_STATEMENT]);
    assert.deepEqual(Object.keys(before.by.get('E:301').heads.kitty_bill), BILL_HEAD_KEYS);
    assert.deepEqual(withoutBillBase(inherited.payout), before.payout);
});

/* ═════ 2c. Owner 16-Oct-2026 (see 1e): "Carry to next cycle, cut on last" through computeIncentive, on the scripted pool ═════
   One October in three cycles with a Kitty target of 1,20,000 for everyone
   and the 3% / 5% ladder of 1e, read on each of the three bases with a
   "Deduct % of negative" of 10 (the settings' NUMERIC text). 401 has the
   owner's three cycles; 402 a 30,000 negative under a full 100% cycle; 403
   positive, negative, then positive but short; 404 the shape of 1e's gate
   test in showroom 2, which made 70% of its sale target, so the month's gate
   takes every Kitty window of theirs one slab down; 405 nothing but a -9,000;
   406 the owner's worked example of 09:05 (-2,000 and -4,000 carried into a
   last cycle of its own -3,000). A month on 'fixed_pct' or
   'prev_period_slab' must give exactly the head it gave before this day, so
   those are asserted key for key. The month is read as on 1 November 2026
   unless a test says otherwise: every cycle has started, whatever the clock
   says (owner 16-Oct-2026, 09:45: a cycle that has not started is not
   computed; that test names its own days). */
const KITTY_RSOS = Object.freeze({
    401: [1, OWNER_CYCLES],
    402: [1, [[0, -30000], [40000, 40000], [0, 0]]],
    403: [1, [[10000, 10000], [5000, -5000], [3000, 3000]]],
    404: [2, [[40000, 40000], [0, -1000], [40000, 3000]]],
    405: [1, [[0, -9000], [0, 0], [0, 0]]],
    406: [1, OWNER_LAST_NEGATIVE],
});
/** The month on `basis` with K = `periods`; `stale` leaves the windows unstored, so the engine reads the month table instead;
 *  `deduct` is the month's "Deduct % of negative" as the settings row holds it; `today` the IST date the engine is run on. */
const kittyFixture = (basis, { periods = 3, stale = false, rsos = KITTY_RSOS, deduct = '10.00000000', today = '2026-11-01' } = {}) => ({
    month: '2026-10',
    today,
    slabs: CARRY_LADDER.map((slab, index) => ({ head_slug: 'kitty', tier: index + 1, threshold_pct: slab.threshold_pct.toFixed(8), rate: slab.rate.toFixed(8), rate_type: 'pct', basis: 'own_target' })),
    gates: [{ head_slug: 'kitty', gate_metric: 'store_total_sale', gate_category: null, threshold_pct: '80.00000000', slabs_down: 1, direction: 'down' }],
    settings: { kitty_periods_count: periods, kitty_negative_basis: basis, kitty_negative_deduct_pct: deduct },
    salaries: Object.entries(rsos).map(([code, [branch]]) => salaryRow(code, branch)),
    rsoTargets: Object.keys(rsos).map((code) => ({ rso_key: `E:${code}`, head_slug: 'kitty', method: 'absolute', multiple: null, param: '120000.0000', resolved_value: '120000.00' })),
    storeSale: [{ branch_id: 1, sale: 10000000, diamond: 0, antique: 0 }, { branch_id: 2, sale: 7000000, diamond: 0, antique: 0 }],
    storeTargets: [1, 2].map((branch) => ({ branch_id: branch, head_slug: 'sale', resolved_value: '10000000.00' })),
    kittyWindows: stale ? [] : OCT_THIRDS.map((w) => ({ period_no: w.no, s: w.start, e: w.end, n: Object.keys(rsos).length })),
    kittyPeriods: Object.entries(rsos).flatMap(([code, [, data]]) => data.map(([gross, net], i) => ({ rso_key: `E:${code}`, period_no: i + 1, gross, net }))),
    kittyNet: Object.entries(rsos).map(([code, [, data]]) => ({ rso_key: `E:${code}`, v: data.reduce((sum, d) => sum + d[1], 0) })),
    kittyGross: Object.entries(rsos).map(([code, [branch, data]]) => ({ rso_key: `E:${code}`, _branch_id: branch, v: data.reduce((sum, d) => sum + d[0], 0) })),
});
const KITTY_GATED = { slab_down: 1, gates: ['store_total_sale < 80%'] };
/** An achievement % as the engine rounds it, to one decimal. */
const round1Pct = (a, t) => Math.round((a / t) * 100 * 10) / 10;
/** A Kitty window as every month before 16-Oct-2026 has it. */
const oldWindow = (no, [gross, net], rate, pay, cut, extra = {}) => ({ no, from: OCT_THIRDS[no - 1].start, to: OCT_THIRDS[no - 1].end, days: OCT_THIRDS[no - 1].days,
    target: 40000, actual: gross, net_value: net, achievement_pct: round1Pct(gross, 40000), slab_rate: rate, pay, negative_cut: cut, ...extra, total: pay - cut });
const OLD_KITTY_KEYS = ['target', 'actual', 'net_value', 'achievement_pct', 'slab_down', 'gates', 'pay', 'negative_cut', 'total', 'periods_count', 'periods'];
const OLD_WINDOW_KEYS = ['no', 'from', 'to', 'days', 'target', 'actual', 'net_value', 'achievement_pct', 'slab_rate', 'pay', 'negative_cut', 'total'];

test('ENGINE: "Carry to next cycle, cut on last" - the owner\'s Table 2 is paid 120, a carried 30,000 under a 100% cycle 500 at 5%, positive-negative-short 300 - 200 cut on the last cycle\'s -2,000 = 100, the gated showroom 1,260, a lone -9,000 cut 900, the owner\'s -9,000 example cut 900; only a negative LAST cycle is cut, and the head says which basis', async () => {
    const { by } = await scriptedEngine(kittyFixture('carry_next_period'));
    const head = (over) => ({ target: 120000, slab_down: 0, gates: [], negative_cut: 0, negative_basis: 'carry_next_period', carry_dropped: 0, periods_count: 3, ...over });
    assert.deepEqual(by.get('E:401').heads.kitty, head({ actual: 32000, net_value: 4000, achievement_pct: 26.7, pay: 120, total: 120, periods: [
        carryRow(1, { actual: 10000, net_value: -2000, achievement_pct: 25, slab_rate: null, pay: 0, carry_in: 0, premature: 12000, final_value: -2000, total: 0 }),
        carryRow(2, { actual: 12000, net_value: -4000, achievement_pct: 30, slab_rate: null, pay: 0, carry_in: -2000, premature: 16000, final_value: -6000, total: 0 }),
        carryRow(3, { actual: 10000, net_value: 10000, achievement_pct: 25, slab_rate: 3, pay: 120, carry_in: -6000, premature: 0, final_value: 4000, total: 120 }),
    ] }));
    /* The owner's worked example, key for key: the last cycle's Final Value -9,000 is cut the month's 10%, the head is 0 - 900. */
    assert.deepEqual(by.get('E:406').heads.kitty, head({ actual: 24000, net_value: -9000, achievement_pct: 20, pay: 0, negative_cut: 900, total: -900, carry_dropped: -9000, periods: [
        carryRow(1, { actual: 10000, net_value: -2000, achievement_pct: 25, slab_rate: null, pay: 0, carry_in: 0, premature: 12000, final_value: -2000, total: 0 }),
        carryRow(2, { actual: 12000, net_value: -4000, achievement_pct: 30, slab_rate: null, pay: 0, carry_in: -2000, premature: 16000, final_value: -6000, total: 0 }),
        carryRow(3, { actual: 2000, net_value: -3000, achievement_pct: 5, slab_rate: null, pay: 0, negative_cut: 900, cut_rate: 10, carry_in: -6000, premature: 5000, final_value: -9000, total: -900 }),
    ] }));
    const summary = (code) => {
        const k = by.get(`E:${code}`).heads.kitty;
        return [k.periods.map((p) => [p.carry_in, p.final_value, p.slab_rate, p.pay, p.negative_cut]), k.pay, k.negative_cut, k.total, k.carry_dropped, k.slab_down];
    };
    assert.deepEqual(summary(402), [[[0, -30000, null, 0, 0], [-30000, 10000, 5, 500, 0], [0, 0, 3, 0, 0]], 500, 0, 500, 0, 0]);
    assert.deepEqual(summary(403), [[[0, 10000, 3, 300, 0], [0, -5000, null, 0, 0], [-5000, -2000, null, 0, 200]], 300, 200, 100, -2000, 0]);
    assert.deepEqual(summary(404), [[[0, 40000, 3, 1200, 0], [0, -1000, null, 0, 0], [-1000, 2000, 3, 60, 0]], 1260, 0, 1260, 0, 1]);
    assert.deepEqual(by.get('E:404').heads.kitty.gates, KITTY_GATED.gates);
    assert.deepEqual(summary(405), [[[0, -9000, null, 0, 0], [-9000, -9000, null, 0, 0], [-9000, -9000, null, 0, 900]], 0, 900, -900, -9000, 0]);
    /* The head is the row's whole base incentive here, and the window NETs add up to the month table's, so no reconcile note.
       A negative head is the row's negative base, uncapped, exactly as a fixed_pct month's -300. */
    assert.deepEqual([401, 402, 403, 404, 405, 406].map((code) => by.get(`E:${code}`).base_incentive), [120, 500, 100, 1260, -900, -900]);
    for (const code of [401, 402, 403, 404, 405, 406]) assert.equal('reconcile' in by.get(`E:${code}`).heads.kitty, false, `${code}: Σ window NET is the month NET`);
    /* Only a negative last cycle carries cut_rate, and the head's cut is that cycle's. */
    for (const code of [401, 402, 403, 404, 405, 406]) {
        const k = by.get(`E:${code}`).heads.kitty;
        assert.deepEqual(k.periods.map((p) => 'cut_rate' in p), [false, false, k.periods[2].final_value < 0], `${code}`);
        assert.equal(k.negative_cut, k.periods[2].negative_cut, `${code}: the head's cut is the last cycle's`);
        assert.equal(k.total, Math.round((k.pay - k.negative_cut) * 100) / 100, `${code}: pay - cut`);
    }
});

test('ENGINE: on "Carry to next cycle, cut on last" the cut is the month\'s "Deduct % of negative" as the settings hold it - 0 cuts nothing (403 is paid 300, 405 and 406 nothing, the -9,000 still not carried into next month), 12.5 cuts 250 and 1,125; the cycles before the last and the paid cycles never move', async () => {
    const at = async (deduct) => (await scriptedEngine(kittyFixture('carry_next_period', { deduct }))).by;
    const ten = await at('10.00000000');
    const zero = await at('0.00000000');
    const frac = await at('12.50000000');
    const heads = (by) => [403, 405, 406].map((code) => { const k = by.get(`E:${code}`).heads.kitty; return [k.pay, k.negative_cut, k.total, k.carry_dropped, k.periods[2].cut_rate]; });
    assert.deepEqual(heads(zero), [[300, 0, 300, -2000, 0], [0, 0, 0, -9000, 0], [0, 0, 0, -9000, 0]]);
    assert.deepEqual(heads(frac), [[300, 250, 50, -2000, 12.5], [0, 1125, -1125, -9000, 12.5], [0, 1125, -1125, -9000, 12.5]]);
    for (const by of [zero, frac]) {
        for (const code of [401, 402, 404]) assert.deepEqual(by.get(`E:${code}`).heads.kitty, ten.get(`E:${code}`).heads.kitty, `${code}: a positive last cycle is paid the same at any Deduct %`);
        for (const code of [403, 405, 406]) assert.deepEqual(by.get(`E:${code}`).heads.kitty.periods.slice(0, 2), ten.get(`E:${code}`).heads.kitty.periods.slice(0, 2), `${code}: the cycles before the last are untouched`);
    }
});

test('ENGINE: on "Carry to next cycle, cut on last" a cycle that has not started by today (IST) is not computed (owner 16-Oct-2026, 09:45: "jab tak cyce start na ho") - on 16 October 21-31 has nothing carried in and nothing cut though 11-20 is negative, the head is 1-10 and 11-20 only and leaves nothing dropped; on the 21st the carry and the cut apply at once and the month reads as after it ends; before the 1st nothing is worked out', async () => {
    const rsos = { ...KITTY_RSOS, 407: [1, OWNER_ELEVEN_TWENTY] };
    const on = async (today) => (await scriptedEngine(kittyFixture('carry_next_period', { rsos, today }))).by;
    const head = (over) => ({ target: 120000, slab_down: 0, gates: [], negative_cut: 0, negative_basis: 'carry_next_period', carry_dropped: 0, periods_count: 3, ...over });
    const on16 = await on('2026-10-16');
    /* The owner's own example: 11-20 is -1,000 and reads it; 21-31 waits for the 21st. */
    assert.deepEqual(on16.get('E:407').heads.kitty, head({ actual: 0, net_value: -1000, achievement_pct: 0, pay: 0, total: 0, periods: [
        carryRow(1, { actual: 0, net_value: 0, achievement_pct: 0, slab_rate: 3, pay: 0, carry_in: 0, premature: 0, final_value: 0, total: 0 }),
        carryRow(2, { actual: 0, net_value: -1000, achievement_pct: 0, slab_rate: null, pay: 0, carry_in: 0, premature: 1000, final_value: -1000, total: 0 }),
        notStartedRow(3),
    ] }));
    /* The owner's -9,000 example: not cut before its last cycle starts; the head is 0, not -900. */
    assert.deepEqual(on16.get('E:406').heads.kitty, head({ actual: 24000, net_value: -9000, achievement_pct: 20, pay: 0, total: 0, periods: [
        carryRow(1, { actual: 10000, net_value: -2000, achievement_pct: 25, slab_rate: null, pay: 0, carry_in: 0, premature: 12000, final_value: -2000, total: 0 }),
        carryRow(2, { actual: 12000, net_value: -4000, achievement_pct: 30, slab_rate: null, pay: 0, carry_in: -2000, premature: 16000, final_value: -6000, total: 0 }),
        notStartedRow(3, { actual: 2000, net_value: -3000, achievement_pct: 5, premature: 5000 }),
    ] }));
    const summary = (by, code) => {
        const k = by.get(`E:${code}`).heads.kitty;
        return [k.periods.map((p) => [p.not_started === true, p.carry_in, p.final_value, p.pay, p.negative_cut]), k.pay, k.negative_cut, k.total, k.carry_dropped];
    };
    assert.deepEqual(summary(on16, 401), [[[false, 0, -2000, 0, 0], [false, -2000, -6000, 0, 0], [true, 0, null, 0, 0]], 0, 0, 0, 0], 'Table 2\'s 120 is not paid before the 21st');
    assert.deepEqual(summary(on16, 402), [[[false, 0, -30000, 0, 0], [false, -30000, 10000, 500, 0], [true, 0, null, 0, 0]], 500, 0, 500, 0]);
    assert.deepEqual(summary(on16, 403), [[[false, 0, 10000, 300, 0], [false, 0, -5000, 0, 0], [true, 0, null, 0, 0]], 300, 0, 300, 0], 'not yet cut 200');
    assert.deepEqual(summary(on16, 404), [[[false, 0, 40000, 1200, 0], [false, 0, -1000, 0, 0], [true, 0, null, 0, 0]], 1200, 0, 1200, 0]);
    assert.deepEqual(summary(on16, 405), [[[false, 0, -9000, 0, 0], [false, -9000, -9000, 0, 0], [true, 0, null, 0, 0]], 0, 0, 0, 0], 'not yet cut 900');
    assert.deepEqual([401, 402, 403, 404, 405, 406, 407].map((code) => on16.get(`E:${code}`).base_incentive), [0, 500, 300, 1200, 0, 0, 0]);
    for (const code of Object.keys(rsos)) {
        const k = on16.get(`E:${code}`).heads.kitty;
        assert.equal('reconcile' in k, false, `${code}: Σ window NET, a cycle not started included, is still the month NET`);
        assert.equal('cut_rate' in k.periods[2], false, `${code}: no cut on a cycle that has not started`);
    }
    /* The 20th is the same; the 21st, the last day, and any day after the month are the month as it ends. */
    const on20 = await on('2026-10-20');
    const after = await on('2026-11-01');
    for (const code of Object.keys(rsos)) assert.deepEqual(on20.get(`E:${code}`), on16.get(`E:${code}`), `${code} on the 20th`);
    for (const today of ['2026-10-21', '2026-10-31', '2027-01-15']) {
        const by = await on(today);
        for (const code of Object.keys(rsos)) assert.deepEqual(by.get(`E:${code}`), after.get(`E:${code}`), `${code} on ${today}`);
    }
    /* On its start day, before it has any business, 407's last cycle carries the -1,000 in and is cut 10% = 100. */
    assert.deepEqual(after.get('E:407').heads.kitty.periods[2], carryRow(3, { actual: 0, net_value: 0, achievement_pct: 0, slab_rate: null, pay: 0, negative_cut: 100, cut_rate: 10,
        carry_in: -1000, premature: 0, final_value: -1000, total: -100 }));
    assert.deepEqual([403, 405, 406, 407].map((code) => after.get(`E:${code}`).base_incentive), [100, -900, -900, -100]);
    /* The day before the month: no cycle has started, every head is 0 and nothing is dropped. */
    const ahead = await on('2026-09-30');
    for (const code of Object.keys(rsos)) {
        const k = ahead.get(`E:${code}`).heads.kitty;
        assert.deepEqual([k.periods.map((p) => p.not_started), k.pay, k.negative_cut, k.total, k.carry_dropped], [[true, true, true], 0, 0, 0, 0], code);
    }
});

test('ENGINE: changing today preserves the fixed and previous-slab payouts with stored figures, and the single-period monthly payout', async () => {
    for (const [basis, option] of [['fixed_pct', {}], ['prev_period_slab', {}], ['carry_next_period', { periods: 1, rsos: { 401: [1, [[32000, 4000]]], 402: [1, [[10000, -2000]]] } }]]) {
        const rows = async (today) => (await scriptedEngine(kittyFixture(basis, { ...option, today }))).payout.rows;
        const after = await rows('2026-11-01');
        for (const today of ['2026-09-30', '2026-10-16', '2026-10-21']) assert.deepEqual(await rows(today), after, `${basis} ${JSON.stringify(option)} on ${today}`);
        for (const row of after) assert.equal(JSON.stringify(row.heads.kitty).includes('not_started'), false, `${basis}: ${row.rso_key}`);
    }
});

test('ENGINE: with no date passed, the carry reads today in IST - at 23:59:59 IST on 20 October 2026 (18:29:59 UTC) 21-31 has not started; at midnight IST on the 21st, still the 20th in UTC, it has', async (t) => {
    const rsos = { 406: [1, OWNER_LAST_NEGATIVE], 407: [1, OWNER_ELEVEN_TWENTY] };
    const { today: _pinned, ...clockFixture } = kittyFixture('carry_next_period', { rsos });
    const pinned = async (today) => (await scriptedEngine(kittyFixture('carry_next_period', { rsos, today }))).payout.rows;
    const byClock = async (iso) => {
        t.mock.timers.enable({ apis: ['Date'], now: Date.parse(iso) });
        try { return (await scriptedEngine(clockFixture)).payout.rows; } finally { t.mock.timers.reset(); }
    };
    const on20 = await pinned('2026-10-20'), on21 = await pinned('2026-10-21');
    assert.notDeepEqual(on20, on21, 'the two days differ');
    assert.deepEqual(await byClock('2026-10-20T18:29:59.999Z'), on20);
    assert.deepEqual(await byClock('2026-10-20T18:30:00.000Z'), on21);
});

test('ENGINE: the same month on "fixed_pct" and on "prev_period_slab" is paid exactly as before - the owner\'s Table 1 is -300 (300 paid, 600 cut), key for key the head every earlier month has, and the carry reads nothing more', async () => {
    const fixedRun = await scriptedEngine(kittyFixture('fixed_pct'));
    const fixed = fixedRun.by;
    const cut = (rate) => ({ cut_rate: rate });
    assert.deepEqual(fixed.get('E:401').heads.kitty, { target: 120000, actual: 32000, net_value: 4000, achievement_pct: 26.7, slab_down: 0, gates: [],
        pay: 300, negative_cut: 600, total: -300, periods_count: 3, periods: [
            oldWindow(1, OWNER_CYCLES[0], null, 0, 200, cut(10)),
            oldWindow(2, OWNER_CYCLES[1], null, 0, 400, cut(10)),
            oldWindow(3, OWNER_CYCLES[2], 3, 300, 0),
        ] });
    assert.deepEqual([401, 402, 403, 404, 405].map((code) => fixed.get(`E:${code}`).heads.kitty.total), [-300, -1000, -110, 1190, -900]);
    const prev = (await scriptedEngine(kittyFixture('prev_period_slab'))).by;
    /* Nothing paid before 401's negative cycles, so the fixed 10% is the fallback and the month is -300 again. 403 and 404 are
       cut at the 3% their first cycle was paid: 5,000 x 3% = 150 and 1,000 x 3% = 30, naming cycle 1. */
    assert.deepEqual(prev.get('E:401').heads.kitty, fixed.get('E:401').heads.kitty);
    assert.deepEqual([401, 402, 403, 404, 405].map((code) => prev.get(`E:${code}`).heads.kitty.total), [-300, -1000, 240, 1260, -900]);
    assert.deepEqual(prev.get('E:403').heads.kitty.periods[1], oldWindow(2, [5000, -5000], null, 0, 150, { cut_rate: 3, cut_from_period: 1 }));
    for (const [label, run] of [['fixed_pct', fixed], ['prev_period_slab', prev]]) {
        for (const code of [401, 402, 403, 404, 405]) {
            const k = run.get(`E:${code}`).heads.kitty;
            assert.deepEqual(Object.keys(k).filter((key) => !['slab_up'].includes(key)), OLD_KITTY_KEYS, `${label} ${code}: the head as released`);
            for (const p of k.periods) assert.deepEqual(Object.keys(p).filter((key) => !['cut_rate', 'cut_from_period'].includes(key)), OLD_WINDOW_KEYS, `${label} ${code}: window ${p.no} as released`);
        }
    }
    /* What is read does not depend on the basis: the carry is worked out on the figures every basis reads. */
    const carryRun = await scriptedEngine(kittyFixture('carry_next_period'));
    const again = await scriptedEngine(kittyFixture('fixed_pct'));
    assert.deepEqual([...carryRun.statements].sort(), [...again.statements].sort());
    assert.equal(carryRun.statements.filter((sql) => /FROM kitty\.period_performance/.test(sql)).length, 2);
});

test('ENGINE: with K = 1, or K = 3 whose windows are not stored yet, a month on "Carry to next cycle, cut on last" is one cycle and that cycle is the last - a negative month is cut at the Deduct % exactly as fixed_pct cuts it, a positive one is paid exactly as before, and the head says which basis', async () => {
    const monthly = { 401: [1, [[32000, 4000]]], 402: [1, [[10000, -2000]]] };
    const carry = (await scriptedEngine(kittyFixture('carry_next_period', { periods: 1, rsos: monthly }))).by;
    const fixed = (await scriptedEngine(kittyFixture('fixed_pct', { periods: 1, rsos: monthly }))).by;
    const head = (over) => ({ target: 120000, slab_down: 0, gates: [], ...over });
    assert.deepEqual(fixed.get('E:401').heads.kitty, head({ actual: 32000, net_value: 4000, achievement_pct: 26.7, pay: 120, negative_cut: 0, total: 120 }));
    assert.deepEqual(carry.get('E:401').heads.kitty, { ...fixed.get('E:401').heads.kitty, negative_basis: 'carry_next_period' }, 'a positive month is paid as before');
    assert.deepEqual(fixed.get('E:402').heads.kitty, head({ actual: 10000, net_value: -2000, achievement_pct: 8.3, pay: 0, negative_cut: 200, total: -200 }));
    assert.deepEqual(carry.get('E:402').heads.kitty, head({ actual: 10000, net_value: -2000, achievement_pct: 8.3, pay: 0, negative_cut: 200, total: -200, negative_basis: 'carry_next_period' }));
    assert.deepEqual(carry.get('E:402').heads.kitty, { ...fixed.get('E:402').heads.kitty, negative_basis: 'carry_next_period' }, 'cut as fixed_pct cuts it');
    assert.deepEqual([carry.get('E:402').base_incentive, fixed.get('E:402').base_incentive], [-200, -200]);
    /* A Deduct % of 0 cuts nothing, as on fixed_pct. */
    const carryZero = (await scriptedEngine(kittyFixture('carry_next_period', { periods: 1, rsos: monthly, deduct: '0.00000000' }))).by;
    assert.deepEqual(carryZero.get('E:402').heads.kitty, head({ actual: 10000, net_value: -2000, achievement_pct: 8.3, pay: 0, negative_cut: 0, total: 0, negative_basis: 'carry_next_period' }));

    /* K = 3 with no window stored: the monthly fallback, flagged, on the month table's figures. 405's -9,000 is cut 900, and so
       is 406's month NET of -9,000; every RSO's head is fixed_pct's own with the basis named. */
    const stale = (await scriptedEngine(kittyFixture('carry_next_period', { stale: true }))).by;
    const staleFixed = (await scriptedEngine(kittyFixture('fixed_pct', { stale: true }))).by;
    assert.deepEqual(stale.get('E:405').heads.kitty, head({ actual: 0, net_value: -9000, achievement_pct: 0, pay: 0, negative_cut: 900, total: -900, negative_basis: 'carry_next_period', periods_stale: true }));
    assert.deepEqual(staleFixed.get('E:405').heads.kitty, head({ actual: 0, net_value: -9000, achievement_pct: 0, pay: 0, negative_cut: 900, total: -900, periods_stale: true }));
    for (const code of Object.keys(KITTY_RSOS)) assert.deepEqual(stale.get(`E:${code}`).heads.kitty, { ...staleFixed.get(`E:${code}`).heads.kitty, negative_basis: 'carry_next_period' }, code);
    assert.deepEqual([stale.get('E:404').heads.kitty.slab_down, stale.get('E:404').heads.kitty.total], [1, 1260], '42,000 x the gated 3%');
    assert.deepEqual([403, 405, 406].map((code) => stale.get(`E:${code}`).base_incentive), [240, -900, -900], '403\'s month NET is +8,000 at 3%');
});

const novemberWindows = [
    ['2026-11-01', '2026-11-10'], ['2026-11-11', '2026-11-20'], ['2026-11-21', '2026-11-30'],
];
const novemberKitty = (basis, today, stored) => {
    const values = [[10000, 10000], [0, -5000], [0, 0]];
    const fixture = kittyFixture(basis, { today, rsos: { 401: [1, values] } });
    return { ...fixture, month: '2026-11',
        kittyWindows: novemberWindows.slice(0, stored).map(([s, e], i) => ({ period_no: i + 1, s, e, n: 1, branch_ids: [1] })),
        kittyPeriods: fixture.kittyPeriods.slice(0, stored) };
};

for (const [basis, secondTotal, lastTotal] of [['fixed_pct', -500, 0], ['prev_period_slab', -150, 0], ['carry_next_period', 0, -500]]) {
    test(`ENGINE: ${basis} keeps confirmed Kitty cycles visible when P2 or P3 opens, then calculates the reported amount`, async () => {
        const read = async (today, stored) => (await scriptedEngine(novemberKitty(basis, today, stored))).by.get('E:401').heads.kitty;
        const firstDay = await read('2026-11-01', 0);
        assert.equal(firstDay.periods_pending, true);
        assert.equal(firstDay.total, null, 'the first observation has not arrived');
        assert.deepEqual(firstDay.periods.map(p => [p.from, p.to]), novemberWindows);
        assert.deepEqual(firstDay.periods.map(p => p.not_started === true), [false, true, true]);
        for (const [beforeDate, startDate, stored] of [['2026-11-10', '2026-11-11', 1], ['2026-11-20', '2026-11-21', 2]]) {
            const before = await read(beforeDate, stored);
            const pending = await read(startDate, stored);
            const observed = await read(startDate, stored + 1);
            assert.equal(before.periods[stored].not_started, true);
            assert.equal(pending.periods_pending, true);
            assert.deepEqual(pending.periods.map(p => [p.from, p.to]), novemberWindows);
            assert.deepEqual(pending.periods.slice(0, stored), before.periods.slice(0, stored), 'earlier cycles keep their figures');
            assert.equal(pending.total, stored === 1 ? 300 : 300 + secondTotal);
            const missing = pending.periods[stored];
            assert.equal(missing.sync_pending, true);
            assert.notEqual(missing.not_started, true);
            for (const field of ['actual', 'net_value', 'pay', 'negative_cut', 'total'])
                assert.equal(missing[field], null, `pending P${stored + 1} ${field}`);
            if (basis === 'carry_next_period') assert.equal(missing.final_value, null);
            assert.ok(pending.periods.slice(stored + 1).every(p => p.not_started === true));
            assert.notEqual(observed.periods_pending, true);
            assert.deepEqual(observed.periods.slice(0, stored), before.periods.slice(0, stored));
            assert.notEqual(observed.periods[stored].sync_pending, true);
            assert.equal(observed.periods[stored].total, stored === 1 ? secondTotal : lastTotal);
            assert.equal(observed.total, 300 + secondTotal + (stored === 2 ? lastTotal : 0));
            if (stored === 2) {
                assert.equal(observed.periods[2].net_value, 0, 'a reported zero is known');
                if (basis === 'carry_next_period') assert.equal(observed.periods[2].carry_in, -5000);
            }
        }
    });
}

test('ENGINE: P3 observed at one showroom does not complete another showroom\'s P3', async () => {
    const fixture = novemberKitty('fixed_pct', '2026-11-21', 3);
    const peers = kittyFixture('fixed_pct', { rsos: { 402: [2, [[10000, 10000], [0, -5000]]], 403: [1, [[10000, 10000], [0, -5000]]] } });
    for (const field of ['salaries', 'rsoTargets', 'kittyPeriods', 'kittyNet', 'kittyGross']) fixture[field].push(...peers[field]);
    for (const window of fixture.kittyWindows.slice(0, 2)) Object.assign(window, { branch_ids: [1, 2], n: 3 });
    const { by } = await scriptedEngine(fixture);
    const p3 = (code) => by.get(`E:${code}`).heads.kitty.periods[2];
    assert.equal(p3(401).net_value, 0, 'observed zero at showroom 1');
    assert.equal(p3(402).sync_pending, true);
    assert.equal(p3(402).total, null);
    assert.deepEqual([p3(403).sync_pending === true, p3(403).net_value], [false, 0], 'no RSO activity in a covered showroom');
});

test('ENGINE: a transfer requires coverage for the showrooms worked in each cycle', async () => {
    const fixture = novemberKitty('fixed_pct', '2026-11-24', 3);
    fixture.kittyPeriods[2].gross = fixture.kittyPeriods[2].net = 2000;
    fixture.kittyRoster = [1, 2].map(id => ({ id, active_since: '2020-01-01' }));
    fixture.spread = [
        { rso_key: 'E:401', branch_id: 1, code: 'S1', first_day: '2026-11-01', last_day: '2026-11-22' },
        { rso_key: 'E:401', branch_id: 2, code: 'S2', first_day: '2026-11-23', last_day: '2026-11-24' },
    ];
    const read = async () => (await scriptedEngine(fixture)).by.get('E:401').heads.kitty;
    const waiting = await read();
    assert.deepEqual(waiting.periods.map(p => p.total), [300, -500, null]);
    assert.equal(waiting.periods[2].sync_pending, true, 'one credited row cannot cover a second working showroom');
    Object.assign(fixture.kittyWindows[2], { n: 2, branch_ids: [1, 2] });
    const reported = await read();
    assert.deepEqual(reported.periods.map(p => p.total), [300, -500, 60]);
    assert.notEqual(reported.periods_pending, true);
});

test('ENGINE: a showroom opening in P3 has no payable or pending figures for its pre-opening periods', async () => {
    const fixture = novemberKitty('carry_next_period', '2026-11-21', 3);
    fixture.kittyRoster = [{ id: 1, active_since: '2026-11-21' }];
    fixture.kittyWindows = fixture.kittyWindows.slice(2);
    fixture.kittyPeriods = fixture.kittyPeriods.slice(2);
    fixture.kittyPeriods[0].gross = fixture.kittyPeriods[0].net = 10000;
    const head = (await scriptedEngine(fixture)).by.get('E:401').heads.kitty;
    assert.deepEqual(head.periods.map(p => p.not_trading === true), [true, true, false]);
    assert.deepEqual(head.periods.map(p => p.total), [null, null, 300]);
    assert.notEqual(head.periods_pending, true);
    assert.equal(head.total, 300);
});

test('ENGINE: a missing older cycle can block a later carry or negative previous-slab cut once the month ends', async () => {
    for (const [basis, waitsForPrior] of [['fixed_pct', false], ['prev_period_slab', true], ['carry_next_period', true]]) {
        const fixture = novemberKitty(basis, '2026-12-01', 3);
        fixture.kittyWindows.splice(1, 1);
        fixture.kittyPeriods.splice(1, 1);
        fixture.kittyPeriods[1].net = -5000;
        const head = (await scriptedEngine(fixture)).by.get('E:401').heads.kitty;
        assert.equal(head.periods[0].total, 300);
        assert.equal(head.periods[1].sync_pending, true);
        assert.equal(head.periods[2].sync_pending === true, waitsForPrior, basis);
        assert.equal(head.periods[2].total, waitsForPrior ? null : -500, basis);
    }
});

test('ENGINE: finalization refuses a pending Kitty cycle or mismatched stored bounds', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-21T04:30:00Z') });
    const pending = novemberKitty('carry_next_period', '2026-11-21', 2);
    const mismatch = novemberKitty('carry_next_period', '2026-11-21', 3);
    mismatch.kittyWindows[1].s = '2026-11-12';
    for (const fixture of [pending, mismatch]) {
        await assert.rejects(scriptedEngine(fixture, () => service.finalizeIncentive({ month: fixture.month, user: admin })),
            { status: 409, code: 'KITTY_PERIODS_INCOMPLETE' });
    }
});

test('PG: P2 and P3 stay visible from their first day through the first stored zero and subsequent activity', { skip }, async () => {
    const month = '2009-11', code = 618;
    await ok(saveRso, { body: { month, rows: [{ emp_code: String(code), rso_name: 'Kitty rollover', branch_id: 1,
        salary: 20000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 120000 }] }] } });
    await incentive(month, { settings: { kitty_periods_count: 3, kitty_negative_basis: 'carry_next_period', kitty_negative_deduct_pct: 10 },
        slabs: { kitty: CARRY_LADDER } });
    await neutralScoring(month);
    await kittyMonth(month, code, 1, 30000, 20000); // different monthly basis exposes an unintended fallback
    const write = (no, from, to, gross, net) => kittyPeriod(month, no, `${month}-${from}`, `${month}-${to}`, code, 1, gross, net);
    const read = async day => {
        const result = await withEngines(() => computeIncentive({ month, user: admin, today: `${month}-${day}`, whatIf: false }));
        return result.rows.find(row => row.rso_key === `E:${code}`).heads.kitty;
    };

    await write(1, '01', '10', 10000, 10000);
    assert.equal((await read('10')).periods[1].not_started, true);
    const openingP2 = await read('11');
    assert.deepEqual(openingP2.periods.map(p => [p.total, p.sync_pending === true]), [[300, false], [null, true], [0, false]]);
    assert.equal(openingP2.total, 300);
    await write(2, '11', '20', 0, -5000);
    const confirmedP2 = await read('20');
    assert.deepEqual(confirmedP2.periods.map(p => p.final_value), [10000, -5000, null]);
    assert.equal(confirmedP2.periods[2].not_started, true);

    const openingP3 = await read('21');
    assert.deepEqual(openingP3.periods.slice(0, 2), confirmedP2.periods.slice(0, 2));
    assert.equal(openingP3.periods[2].sync_pending, true);
    assert.equal(openingP3.periods[2].total, null);
    assert.equal(openingP3.total, 300);
    await write(3, '21', '30', 0, null);
    const unknownNet = await read('21');
    assert.deepEqual([unknownNet.periods[2].sync_pending, unknownNet.periods[2].negative_cut, unknownNet.total], [true, null, 300]);
    const refresh = (gross, net) => pool.query(`UPDATE kitty.period_performance SET new_value_total=$3, net_value_total=$4
        WHERE period_month=$1::date AND period_no=3 AND rso_key=$2`, [`${month}-01`, `E:${code}`, gross, net]);
    await refresh(null, 0);
    assert.equal((await read('21')).periods[2].sync_pending, true, 'a missing gross cannot pick a slab');
    await refresh(0, 0);
    const zero = await read('21');
    assert.deepEqual([zero.periods[2].net_value, zero.periods[2].carry_in, zero.periods[2].negative_cut, zero.total], [0, -5000, 500, -200]);
    await refresh(10000, 10000);
    const updated = await read('21');
    assert.deepEqual([updated.periods[2].final_value, updated.periods[2].pay, updated.total], [5000, 150, 450]);
    await kittyPeriod(month, 3, `${month}-21`, `${month}-30`, code, 2, 1000, null);
    const partial = await read('21');
    assert.equal(partial.periods[2].sync_pending, true, 'one known shop amount cannot hide another unknown in SUM');
    assert.equal(partial.total, 300);
});

test('PG: the highest slab met is paid, below the lowest threshold pays nothing, a down-gate drops exactly one slab and a gate whose metric has no target does not apply', { skip }, async () => {
    const month = '2001-07';
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 1000000 }] } });
    await ok(saveRso, { body: { month, rows: [{ emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 10000, heads: [
        { head_slug: 'diamond', method: 'salary_multiple', multiple: 10 },
        { head_slug: 'antique', method: 'salary_multiple', multiple: 10 },
    ] }] } });
    await incentive(month, {
        slabs: {
            diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 50, rate: 2, rate_type: 'pct' },
                { threshold_pct: 100, rate: 3, rate_type: 'pct' }, { threshold_pct: 150, rate: 4, rate_type: 'pct' }],
            antique: [{ threshold_pct: 50, rate: 10, rate_type: 'pct' }],
        },
        gates: [
            { head_slug: 'diamond', gate_metric: 'store_total_sale', threshold_pct: 80, slabs_down: 1, direction: 'down' },
            /* No showroom Diamond target is saved, so this one has nothing to
               measure and must NOT penalise anybody. */
            { head_slug: 'diamond', gate_metric: 'store_category_sale', threshold_pct: 80, slabs_down: 2, direction: 'down' },
        ],
    });
    await neutralScoring(month);
    await sale(1, '2001-07-05', 'SYNTH-101', 'diamond-jewellery', 100000);
    await sale(1, '2001-07-06', 'SYNTH-101', 'pjws', 10000);

    const payout = await withEngines(() => computeIncentive({ month, user: admin }));
    const row = payout.rows.find((r) => r.rso_key === 'E:101');
    assert.ok(row, 'the RSO is on the payout');

    /* Diamond: 100,000 of a 100,000 target = 100%, which is the 3% rung; the
       showroom sold 110,000 of a 1,000,000 target (11%), so the below-80% gate
       drops exactly one rung to 2% — not two, because the category gate has no
       target to measure. 100,000 x 2% = 2,000. */
    assert.equal(row.heads.diamond.achievement_pct, 100);
    assert.equal(row.heads.diamond.slab_down, 1);
    assert.equal(row.heads.diamond.slab_rate, 2);
    assert.deepEqual(row.heads.diamond.gates, ['store_total_sale < 80%']);
    assert.equal(row.heads.diamond.slab_pay, 2000);
    assert.equal(row.heads.diamond.total, 2000);
    /* Antique: 10,000 of a 100,000 target = 10%, below the lowest rung (50%),
       so nothing is earned — and no gate note, because no slab was reached. */
    assert.equal(row.heads.antique.achievement_pct, 10);
    assert.equal(row.heads.antique.slab_rate, 0);
    assert.equal(row.heads.antique.slab_down, 0);
    assert.deepEqual(row.heads.antique.gates, []);
    assert.equal(row.heads.antique.total, 0);

    assert.equal(row.base_incentive, 2000);
    assert.equal(row.payout_pct, 100, 'the neutral scorecard pays in full, so these are the incentive figures alone');
    assert.equal(row.total, 2000);
    assert.equal(payout.grandTotal, 2000);
    headsReconcile(row, 'E:101');
});

test('PG: two down-gates take the STRONGEST single penalty rather than adding, never drop below the floor rung, and an up-gate never passes the top rung', { skip }, async () => {
    const month = '2001-08';
    await ok(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 1000000 },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 100000 },
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 10000 },
    ] } });
    await ok(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 10000, heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] },
        { emp_code: '102', rso_name: 'Synthetic RSO B', branch_id: 1, salary: 10000, heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] },
        { emp_code: '103', rso_name: 'Synthetic RSO C', branch_id: 2, salary: 5000,  heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] },
    ] } });
    await incentive(month, {
        slabs: { diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 25, rate: 2, rate_type: 'pct' },
            { threshold_pct: 50, rate: 3, rate_type: 'pct' }, { threshold_pct: 75, rate: 4, rate_type: 'pct' },
            { threshold_pct: 100, rate: 5, rate_type: 'pct' }] },
        gates: [
            { head_slug: 'diamond', gate_metric: 'store_total_sale',     threshold_pct: 80,  slabs_down: 1, direction: 'down' },
            { head_slug: 'diamond', gate_metric: 'kitty_vs_store_kitty', threshold_pct: 80,  slabs_down: 2, direction: 'down' },
            { head_slug: 'diamond', gate_metric: 'store_total_sale',     threshold_pct: 100, slabs_down: 1, direction: 'up'   },
        ],
    });
    await neutralScoring(month);
    await sale(1, '2001-08-05', 'SYNTH-101', 'diamond-jewellery', 100000);
    await sale(1, '2001-08-06', 'SYNTH-102', 'diamond-jewellery', 10000);
    await sale(2, '2001-08-07', 'SYNTH-103', 'diamond-jewellery', 50000);

    const payout = await withEngines(() => computeIncentive({ month, user: admin }));
    const by = new Map(payout.rows.map((r) => [r.rso_key, r]));

    /* Showroom one misses both gates: sale 110,000 of 1,000,000 (11%) and Kitty
       0 of 100,000 (0%). The penalty is the strongest single rule, 2 rungs —
       NOT 1 + 2. Top rung (5%) minus two = 3%: 100,000 x 3% = 3,000. */
    const a = by.get('E:101');
    assert.equal(a.heads.diamond.achievement_pct, 100);
    assert.equal(a.heads.diamond.slab_down, 2);
    assert.equal('slab_up' in a.heads.diamond, false);
    assert.equal(a.heads.diamond.slab_rate, 3);
    assert.equal(a.heads.diamond.total, 3000);
    assert.deepEqual(a.heads.diamond.gates, ['store_total_sale < 80%', 'kitty_vs_store_kitty < 80%']);
    headsReconcile(a, 'E:101');

    /* The same two rungs off a person who was already on the bottom rung must
       floor at the bottom rung, never below it: 10,000 x 1% = 100. */
    const b = by.get('E:102');
    assert.equal(b.heads.diamond.achievement_pct, 10);
    assert.equal(b.heads.diamond.slab_down, 2);
    assert.equal(b.heads.diamond.slab_rate, 1);
    assert.equal(b.heads.diamond.total, 100);

    /* Showroom two beat its sale target, so the up-gate applies to someone
       already on the TOP rung — it must stay there, at 5%: 50,000 x 5% = 2,500. */
    const c = by.get('E:103');
    assert.equal(c.heads.diamond.achievement_pct, 100);
    assert.equal(c.heads.diamond.slab_up, 1);
    assert.equal(c.heads.diamond.slab_down, 0);
    assert.equal(c.heads.diamond.slab_rate, 5);
    assert.equal(c.heads.diamond.total, 2500);
    assert.deepEqual(c.heads.diamond.gates, ['store_total_sale ≥ 100% ↑1']);

    assert.equal(payout.grandTotal, 3000 + 100 + 2500);
});

test('PG: the staff below-80% demotion takes a rung off Diamond and Antique ONLY - never Sale, never Kitty - and does NOT fire when no showroom sale target is saved', { skip }, async () => {
    const month = '2001-09';
    /* Showroom one has a sale target it misses (so the gate fires) and a Kitty
       target it beats; showroom two has neither saved. */
    await ok(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale',  method: 'absolute', param: 100000 },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 50000 },
    ] } });
    await ok(saveStaffIncentive, { query: { staff_class: 'store_manager' }, body: { month, config: {
        staff_class: 'store_manager',
        slabs: {
            sale:    [{ threshold_pct: 0, rate: 1000, rate_type: 'flat' }, { threshold_pct: 80, rate: 2000, rate_type: 'flat' }],
            diamond: [{ threshold_pct: 0, rate: 100, rate_type: 'flat' }, { threshold_pct: 10, rate: 200, rate_type: 'flat' }, { threshold_pct: 20, rate: 300, rate_type: 'flat' }],
            antique: [{ threshold_pct: 0, rate: 50, rate_type: 'flat' }, { threshold_pct: 20, rate: 150, rate_type: 'flat' }, { threshold_pct: 30, rate: 250, rate_type: 'flat' }],
            /* A REAL Kitty ladder, so the Kitty head is actually computed in a
               gated showroom. With an empty ladder headPay returns null and the
               exclusion is never exercised: a refactor that started passing the
               gate to Kitty would silently cut the payout and stay green. */
            kitty:   [{ threshold_pct: 0, rate: 100, rate_type: 'flat' }, { threshold_pct: 20, rate: 300, rate_type: 'flat' }],
        },
    } } });
    await neutralScoring(month);
    for (const branch of [1, 2]) {
        await sale(branch, '2001-09-05', `SYNTH-10${branch}`, 'gold-plain', 25000);
        await sale(branch, '2001-09-06', `SYNTH-10${branch}`, 'diamond-jewellery', 10000);
        await sale(branch, '2001-09-07', `SYNTH-10${branch}`, 'pjws', 15000);
    }
    /* Showroom one only: gross 15,000 of the 50,000 Kitty target = 30%. */
    await kittyMonth(month, 901, 1, 15000, 9000);

    const payout = await withEngines(() => computeStaffPayout({ month, staffClass: 'store_manager', user: admin }));
    const by = new Map(payout.rows.map((r) => [r.emp_code, r]));

    /* Showroom one: 50,000 of a 100,000 sale target = 50%, so the gate fires.
       Diamond is 10,000 of 50,000 = 20% (the 300 rung) and drops one rung to
       200; Antique is 15,000 of 50,000 = 30% (the 250 rung) and drops to 150.
       Sale itself is never gated: 50% is the 1,000 rung. Kitty is not gated
       either: 30% keeps its own 300 rung, not the 100 rung below it.
       1,000+200+150+300 = 1,650. */
    const one = by.get('901');
    assert.equal(one.heads.sale.achievement_pct, 50);
    assert.equal(one.heads.sale.slab_down, 0, 'the Sale head is never demoted by its own gate');
    assert.equal(one.heads.sale.slab_pay, 1000);
    assert.equal(one.heads.diamond.achievement_pct, 20);
    assert.equal(one.heads.diamond.slab_down, 1);
    assert.equal(one.heads.diamond.slab_pay, 200);
    assert.deepEqual(one.heads.diamond.gates, ['store sale < 80%']);
    assert.equal(one.heads.antique.achievement_pct, 30);
    assert.equal(one.heads.antique.slab_down, 1);
    assert.equal(one.heads.antique.slab_pay, 150);
    /* The Kitty head is computed in the SAME gated showroom and is untouched by
       the gate: targets.service.js passes gate=false for Kitty. Demoting it
       would pay 100 instead of 300 and cut this manager by 200 a month. */
    assert.equal(one.heads.kitty.actual, 15000, 'the Kitty rung is picked on GROSS new value');
    assert.equal(one.heads.kitty.net_value, 9000);
    assert.equal(one.heads.kitty.achievement_pct, 30);
    assert.equal(one.heads.kitty.slab_down, 0, 'the store-sale gate never touches the Kitty head');
    assert.deepEqual(one.heads.kitty.gates, []);
    assert.equal(one.heads.kitty.slab_pay, 300);
    assert.equal(one.heads.kitty.total, 300);
    assert.equal(one.total, 1650);
    headsReconcile(one, '901');

    /* Showroom two sold exactly the same, but has NO sale target saved. The
       achievement is unknown, not 0, so the penalty must not fire at all:
       Diamond keeps 300 and Antique keeps 250. The Sale head itself earns
       nothing, because there is no achievement to place on its ladder. */
    const two = by.get('902');
    assert.equal(two.heads.sale.target, 0);
    assert.equal(two.heads.sale.target_blank, true);
    assert.equal(two.heads.sale.slab_pay, 0);
    assert.equal(two.heads.diamond.slab_down, 0, 'no saved sale target means no measurable gate, so no demotion');
    assert.equal(two.heads.diamond.slab_pay, 300);
    assert.deepEqual(two.heads.diamond.gates, []);
    assert.equal(two.heads.antique.slab_down, 0);
    assert.equal(two.heads.antique.slab_pay, 250);
    /* No Kitty target and no Kitty row here: the achievement is unknown, not 0,
       so the head earns nothing rather than dropping onto the lowest rung. */
    assert.equal(two.heads.kitty.target, 0);
    assert.equal(two.heads.kitty.target_blank, true);
    assert.equal(two.heads.kitty.slab_pay, 0);
    assert.equal(two.heads.kitty.slab_down, 0);
    assert.equal(two.total, 550);
    headsReconcile(two, '902');

    assert.equal(payout.grandTotal, 2200);
});

test('PG: Kitty picks its slab on GROSS new value and pays on NET', { skip }, async () => {
    const month = '2001-10';
    await ok(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 10000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 100000 }] },
    ] } });
    await incentive(month, { slabs: { kitty: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 100, rate: 2, rate_type: 'pct' }] } });
    await neutralScoring(month);
    await kittyMonth(month, 101, 1, 100000, 60000);

    const payout = await withEngines(() => computeIncentive({ month, user: admin }));
    const row = payout.rows.find((r) => r.rso_key === 'E:101');
    /* Gross 100,000 of a 100,000 target = 100%, which is the 2% rung. The rung
       is chosen on gross, but the money is paid on net: 60,000 x 2% = 1,200.
       Paying on gross would be 2,000; choosing the rung on net (60%) would be
       600. Both are wrong. */
    assert.equal(row.heads.kitty.actual, 100000);
    assert.equal(row.heads.kitty.net_value, 60000);
    assert.equal(row.heads.kitty.achievement_pct, 100);
    assert.equal(row.heads.kitty.pay, 1200);
    assert.equal(row.heads.kitty.negative_cut, 0);
    assert.equal(row.heads.kitty.total, 1200);
    assert.equal(row.total, 1200);
    headsReconcile(row, 'E:101');
});

test('PG: with K=3 the window targets sum to the month exactly, and a negative window claws back at the previous PAID window rate', { skip }, async () => {
    const month = '2001-12';                         // 31 days -> 1-10, 11-20, 21-31
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 1000000 }] } });
    await ok(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 10000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 10000 }] },
        { emp_code: '102', rso_name: 'Synthetic RSO B', branch_id: 2, salary: 10000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 10000 }] },
        { emp_code: '103', rso_name: 'Synthetic RSO C', branch_id: 2, salary: 10000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 10000 }] },
    ] } });
    await incentive(month, {
        settings: { kitty_periods_count: 3, kitty_negative_basis: 'prev_period_slab', kitty_negative_deduct_pct: 20 },
        slabs: { kitty: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 100, rate: 5, rate_type: 'pct' }] },
        gates: [{ head_slug: 'kitty', gate_metric: 'store_total_sale', threshold_pct: 80, slabs_down: 1, direction: 'down' }],
    });
    await neutralScoring(month);
    const WINDOWS = [[1, '2001-12-01', '2001-12-10'], [2, '2001-12-11', '2001-12-20'], [3, '2001-12-21', '2001-12-31']];
    for (const [rso, branch, data] of [
        [101, 1, [[3333.33, 2000], [0, 0], [0, -1000]]],
        [102, 2, [[3333.33, 2000], [0, 0], [0, -1000]]],
        [103, 2, [[0, -500], [0, 0], [0, 0]]],
    ]) {
        for (const [no, start, end] of WINDOWS) await kittyPeriod(month, no, start, end, rso, branch, data[no - 1][0], data[no - 1][1]);
        await kittyMonth(month, rso, branch, data.reduce((s, d) => s + d[0], 0), data.reduce((s, d) => s + d[1], 0));
    }

    const payout = await withEngines(() => computeIncentive({ month, user: admin }));
    const by = new Map(payout.rows.map((r) => [r.rso_key, r]));

    /* A 10,000 monthly target over three windows: 3,333.33 + 3,333.33 + 3,333.34.
       The paise remainder lands on the LAST window and the three add up to the
       month exactly — a window short by a paisa moves the slab. */
    const a = by.get('E:101');
    assert.equal(a.heads.kitty.periods_count, 3);
    assert.equal('periods_stale' in a.heads.kitty, false, 'the stored windows match the computed split');
    assert.equal('reconcile' in a.heads.kitty, false, 'the window nets add up to the month net');
    assert.deepEqual(a.heads.kitty.periods.map((p) => [p.no, p.from, p.to, p.days, p.target]), [
        [1, '2001-12-01', '2001-12-10', 10, 3333.33],
        [2, '2001-12-11', '2001-12-20', 10, 3333.33],
        [3, '2001-12-21', '2001-12-31', 11, 3333.34],
    ]);
    assert.equal(a.heads.kitty.periods.reduce((s, p) => s + p.target, 0), 10000);

    /* Showroom one misses its sale target, so every window drops one rung.
       Window 1 makes its target (100%) but is paid at the gated 1%, not 5%:
       2,000 x 1% = 20. Window 2 is flat zero, so it is NOT an achieved slab and
       carries nothing forward. Window 3 is -1,000 and is clawed back at window
       1's PAID rate, 1% = 10, not at the configured 20% (which would be 200)
       and not at the ungated 5% (which would be 50). 20 - 10 = 10. */
    assert.equal(a.heads.kitty.slab_down, 1);
    assert.deepEqual(a.heads.kitty.periods.map((p) => [p.slab_rate, p.pay, p.negative_cut]), [[1, 20, 0], [1, 0, 0], [null, 0, 10]]);
    assert.equal(a.heads.kitty.periods[2].cut_rate, 1);
    assert.equal(a.heads.kitty.periods[2].cut_from_period, 1, 'the claw-back names the window whose slab it takes back');
    assert.equal(a.heads.kitty.pay, 20);
    assert.equal(a.heads.kitty.negative_cut, 10);
    assert.equal(a.heads.kitty.total, 10);
    assert.equal(a.total, 10);
    headsReconcile(a, 'E:101');

    /* The same three windows in a showroom with NO sale target: the gate cannot
       be measured, so nothing is demoted. Window 1 pays 2,000 x 5% = 100 and
       window 3 claws back 1,000 x 5% = 50. */
    const b = by.get('E:102');
    assert.equal(b.heads.kitty.slab_down, 0);
    assert.deepEqual(b.heads.kitty.periods.map((p) => [p.slab_rate, p.pay, p.negative_cut]), [[5, 100, 0], [1, 0, 0], [null, 0, 50]]);
    assert.equal(b.heads.kitty.periods[2].cut_rate, 5);
    assert.equal(b.heads.kitty.total, 50);

    /* Nothing was ever paid before the negative window, so the claw-back falls
       back to the admin-set percentage: 500 x 20% = 100, and the month is -100. */
    const c = by.get('E:103');
    assert.deepEqual(c.heads.kitty.periods.map((p) => [p.pay, p.negative_cut]), [[0, 100], [0, 0], [0, 0]]);
    assert.equal(c.heads.kitty.periods[0].cut_rate, 20);
    assert.equal('cut_from_period' in c.heads.kitty.periods[0], false, 'no earlier window paid, so none is named');
    assert.equal(c.heads.kitty.total, -100);
    assert.equal(c.total, -100);

    assert.equal(payout.grandTotal, 10 + 50 - 100);
});

test('PG: a month on "Carry to next cycle, cut on last" is stored, read back and paid as the owner\'s Table 2 - 120, the windows carrying -2,000 and -6,000 - and the owner\'s -9,000 example is cut 10% on its last cycle, -900, both finalized as computed; read as on the 16th of that month the last cycle has not started, nothing is carried into it or cut and both heads are 0, from the 21st it is; the same three cycles in a month on "fixed_pct" are the owner\'s Table 1, -300', { skip }, async () => {
    /* Owner 16-Oct-2026 (1e, 2c): salary 20,000, Kitty target 1,20,000 in three cycles of 40,000. Two 31-day months, so the
       cycles are the image's Day 1-10, 11-20 and 21-31. The basis belongs to the month: 501 (Table 2) and 503 (the
       owner's worked example of 09:05, a negative last cycle) share the carry month, 502 is alone on fixed_pct. */
    const CARRY = '2007-10', FIXED = '2007-12';
    for (const [month, basis, rsos] of [[CARRY, 'carry_next_period', [[501, OWNER_CYCLES], [503, OWNER_LAST_NEGATIVE]]], [FIXED, 'fixed_pct', [[502, OWNER_CYCLES]]]]) {
        await ok(saveRso, { body: { month, rows: rsos.map(([code]) => (
            { emp_code: String(code), rso_name: `Synthetic RSO ${code}`, branch_id: 1, salary: 20000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 120000 }] })) } });
        await incentive(month, { settings: { kitty_periods_count: 3, kitty_negative_basis: basis, kitty_negative_deduct_pct: 10 }, slabs: { kitty: CARRY_LADDER } });
        await neutralScoring(month);
        for (const [code, cycles] of rsos) {
            for (const w of kittyPeriodWindows(`${month}-01`, 3)) await kittyPeriod(month, w.no, w.start, w.end, code, 1, ...cycles[w.no - 1]);
            await kittyMonth(month, code, 1, cycles.reduce((sum, c) => sum + c[0], 0), cycles.reduce((sum, c) => sum + c[1], 0));
        }
    }

    /* Stored and read back as saved, through the three-value CHECK; the Deduct % is kept for a switch back. A value
       the save would never write is refused by the column itself. */
    const config = await ok(getIncentive, { query: { month: CARRY } });
    assert.deepEqual([config.source, config.settings.kitty_negative_basis, Number(config.settings.kitty_negative_deduct_pct)], ['saved', 'carry_next_period', 10]);
    await assert.rejects(pool.query(`UPDATE targets.incentive_settings SET kitty_negative_basis = 'carry_over'
        WHERE scheme_id = (SELECT id FROM targets.schemes WHERE period_month = $1::date)`, [`${CARRY}-01`]), { code: '23514' });

    const carryRows = (await withEngines(() => computeIncentive({ month: CARRY, user: admin }))).rows;
    const carry = carryRows.find((r) => r.rso_key === 'E:501');
    const W = kittyPeriodWindows(`${CARRY}-01`, 3);
    const at = (no, over) => ({ no, from: W[no - 1].start, to: W[no - 1].end, days: W[no - 1].days, target: 40000, negative_cut: 0, ...over });
    assert.deepEqual(carry.heads.kitty, { target: 120000, actual: 32000, net_value: 4000, achievement_pct: 26.7, slab_down: 0, gates: [],
        pay: 120, negative_cut: 0, total: 120, negative_basis: 'carry_next_period', carry_dropped: 0, periods_count: 3, periods: [
            at(1, { actual: 10000, net_value: -2000, achievement_pct: 25, slab_rate: null, pay: 0, carry_in: 0, premature: 12000, final_value: -2000, total: 0 }),
            at(2, { actual: 12000, net_value: -4000, achievement_pct: 30, slab_rate: null, pay: 0, carry_in: -2000, premature: 16000, final_value: -6000, total: 0 }),
            at(3, { actual: 10000, net_value: 10000, achievement_pct: 25, slab_rate: 3, pay: 120, carry_in: -6000, premature: 0, final_value: 4000, total: 120 }),
        ] });
    assert.deepEqual([carry.base_incentive, carry.total], [120, 120], 'the neutral scorecard pays 100%');
    headsReconcile(carry, 'E:501');

    /* The owner's worked example on the stored Deduct % (NUMERIC 10.00000000): -2,000 and -4,000 carried into a last cycle of
       its own -3,000, Final Value -9,000, cut 10% = 900. Nothing was paid, so the head and the row are -900, recovered in full. */
    const last = carryRows.find((r) => r.rso_key === 'E:503');
    assert.deepEqual(last.heads.kitty, { target: 120000, actual: 24000, net_value: -9000, achievement_pct: 20, slab_down: 0, gates: [],
        pay: 0, negative_cut: 900, total: -900, negative_basis: 'carry_next_period', carry_dropped: -9000, periods_count: 3, periods: [
            at(1, { actual: 10000, net_value: -2000, achievement_pct: 25, slab_rate: null, pay: 0, carry_in: 0, premature: 12000, final_value: -2000, total: 0 }),
            at(2, { actual: 12000, net_value: -4000, achievement_pct: 30, slab_rate: null, pay: 0, carry_in: -2000, premature: 16000, final_value: -6000, total: 0 }),
            at(3, { actual: 2000, net_value: -3000, achievement_pct: 5, slab_rate: null, pay: 0, negative_cut: 900, cut_rate: 10, carry_in: -6000, premature: 5000, final_value: -9000, total: -900 }),
        ] });
    assert.deepEqual([last.base_incentive, last.total], [-900, -900], 'a negative incentive is recovered in full, never scaled');
    headsReconcile(last, 'E:503');

    /* Owner 16-Oct-2026, 09:45 ("jab tak cyce start na ho"): read as on 16 October of that month, its last cycle 21-31 has
       not started. Nothing is carried into it or cut, nothing is dropped yet, and both heads are 1-10 and 11-20 only, 0
       here; from the 21st the month reads as it does now that it is over. The same stored rows either way. */
    // Compare the payout itself across dates; running-month what-if advice
    // exists only on the historical as-of dates and is verified separately.
    const asOf = async (today) => (await withEngines(() => computeIncentive({ month: CARRY, user: admin, today, whatIf: false }))).rows;
    const on16 = await asOf('2007-10-16');
    for (const [row, [gross, net]] of [[carry, OWNER_CYCLES[2]], [last, OWNER_LAST_NEGATIVE[2]]]) {
        const early = on16.find((r) => r.rso_key === row.rso_key);
        assert.deepEqual(early.heads.kitty, { ...row.heads.kitty, pay: 0, negative_cut: 0, total: 0, carry_dropped: 0, periods: [
            ...row.heads.kitty.periods.slice(0, 2),
            at(3, { actual: gross, net_value: net, achievement_pct: Math.round((gross / 40000) * 1000) / 10, slab_rate: null, pay: 0,
                not_started: true, carry_in: 0, premature: gross - net, final_value: null, total: 0 }),
        ] }, row.rso_key);
        assert.deepEqual([early.base_incentive, early.total], [0, 0], row.rso_key);
    }
    const on21 = await asOf('2007-10-21');
    for (const row of [carry, last]) assert.deepEqual(on21.find((r) => r.rso_key === row.rso_key), row, `${row.rso_key} from the 21st`);

    /* The month-end snapshot stores the head whole, carry figures and the last cycle's cut and all, and the saved payout shows it as stored. */
    await withEngines(() => finalizeIncentive({ month: CARRY, user: admin, reason: 'Synthetic finalize', sourceRef: 'test' }));
    const snapshot = await loadIncentivePayout({ month: CARRY, user: admin });
    assert.equal(snapshot.finalized, true);
    assert.deepEqual(snapshot.rows.find((r) => r.rso_key === 'E:501').heads.kitty, carry.heads.kitty);
    assert.deepEqual(snapshot.rows.find((r) => r.rso_key === 'E:503').heads.kitty, last.heads.kitty);
    assert.deepEqual([snapshot.rows.find((r) => r.rso_key === 'E:503').base_incentive, snapshot.rows.find((r) => r.rso_key === 'E:503').total], [-900, -900]);

    /* Table 1: -2,000 and -4,000 are cut 10%, 200 and 400, against 10,000 x 3% = 300. A negative incentive is recovered in full. */
    const fixed = (await withEngines(() => computeIncentive({ month: FIXED, user: admin }))).rows.find((r) => r.rso_key === 'E:502');
    assert.deepEqual(fixed.heads.kitty.periods.map((p) => [p.slab_rate, p.pay, p.negative_cut, p.cut_rate ?? null, p.total]), [[null, 0, 200, 10, -200], [null, 0, 400, 10, -400], [3, 300, 0, null, 300]]);
    assert.deepEqual([fixed.heads.kitty.pay, fixed.heads.kitty.negative_cut, fixed.heads.kitty.total, fixed.total], [300, 600, -300, -300]);
    assert.equal(['negative_basis', 'carry_dropped'].some((key) => key in fixed.heads.kitty), false, 'a fixed_pct month has the head as released');
});

/* ═════════ 3. Owner decision 24-Sep-2026: "Sort slabs by threshold on save" ═════════
   A ladder is now STORED in ascending threshold order (equal thresholds keep
   their entry order), so Slab 1, 2, 3 and a tag bonus's "From slab" mean the
   same rung on every screen. The engine already sorted before picking a rung,
   so no payout may move: each case below computes the payout with the rows
   sorted by the new save, then puts the rows back in the order they were
   typed (what the old save stored) and computes it again. */
const tiersOf = async (month, staffClass, head) => (await pool.query(
    `SELECT s.tier, s.threshold_pct::float AS threshold FROM targets.incentive_slabs s JOIN targets.schemes m ON m.id = s.scheme_id
      WHERE m.period_month = $1::date AND s.staff_class = $2 AND s.head_slug = $3 ORDER BY s.tier`,
    [`${month}-01`, staffClass, head])).rows.map((r) => [r.tier, r.threshold]);
/** Re-number one ladder's rows to the typed order, as the old save stored it. */
const storeAsTyped = async (month, staffClass, head, typedThresholds) => {
    const scope = [`${month}-01`, staffClass, head];
    const where = `scheme_id = (SELECT id FROM targets.schemes WHERE period_month = $1::date) AND staff_class = $2 AND head_slug = $3`;
    await pool.query(`UPDATE targets.incentive_slabs SET tier = tier + 100 WHERE ${where}`, scope);
    for (const [index, threshold] of typedThresholds.entries()) {
        await pool.query(`UPDATE targets.incentive_slabs SET tier = $4 WHERE ${where} AND threshold_pct = $5`, [...scope, index + 1, threshold]);
    }
};

test('PG: a shuffled RSO ladder is stored in threshold order and pays exactly what it paid stored as typed, tag bonus "From slab" included', { skip }, async () => {
    const month = '2002-01';
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 }] } });
    await ok(saveRso, { body: { month, rows: [{ emp_code: '111', rso_name: 'Synthetic RSO S', branch_id: 1, salary: 10000, heads: [
        { head_slug: 'diamond', method: 'salary_multiple', multiple: 10 },
    ] }] } });
    const typed = [100, 0, 150, 50];
    const rates = { 0: 1, 50: 2, 100: 3, 150: 4 };
    await ok(saveIncentive, { body: { month, config: {
        settings: SETTINGS, gates: [], specialTags: [],
        slabs: { diamond: typed.map((threshold) => ({ threshold_pct: threshold, rate: rates[threshold], rate_type: 'pct' })) },
        /* From slab 3: the 100% rung only once the ladder is read in threshold order. */
        tagBonuses: [{ head_slug: 'diamond', main_category: null, tag_threshold: 40000, bonus_pct: 1, min_tier: 3 }],
    } } });
    assert.deepEqual(await tiersOf(month, 'rso', 'diamond'), [[1, 0], [2, 50], [3, 100], [4, 150]], 'the save stores the ladder in threshold order');
    await neutralScoring(month);
    await sale(1, '2002-01-05', 'SYNTH-111', 'diamond-jewellery', 100000, '100');

    const sorted = await withEngines(() => computeIncentive({ month, user: admin }));
    await storeAsTyped(month, 'rso', 'diamond', typed);
    assert.deepEqual(await tiersOf(month, 'rso', 'diamond'), [[1, 100], [2, 0], [3, 150], [4, 50]], 'rows put back in the typed order');
    const asTyped = await withEngines(() => computeIncentive({ month, user: admin }));

    const rowOf = (payout) => payout.rows.find((r) => r.rso_key === 'E:111');
    /* 100,000 of a 100,000 target = 100%, the 3% rung (slab 3): 3,000, plus
       the tag bonus from slab 3: 1% of 100,000 = 1,000. */
    assert.equal(rowOf(sorted).heads.diamond.slab_rate, 3);
    assert.equal(rowOf(sorted).heads.diamond.slab_pay, 3000);
    assert.equal(rowOf(sorted).heads.diamond.tag_bonus_pay, 1000);
    assert.deepEqual(rowOf(asTyped).heads, rowOf(sorted).heads, 'every head pays the same either way');
    assert.equal(rowOf(asTyped).total, rowOf(sorted).total);
    assert.equal(asTyped.grandTotal, sorted.grandTotal);
});

test('PG: a shuffled staff ladder is stored in threshold order and pays exactly what it paid stored as typed; scoring tiers are stored top band last', { skip }, async () => {
    const month = '2002-02';
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 }] } });
    const typed = [80, 0, 125, 100];
    const rates = { 0: 1000, 80: 2000, 100: 4000, 125: 6000 };
    await ok(saveStaffIncentive, { query: { staff_class: 'store_manager' }, body: { month, config: {
        staff_class: 'store_manager',
        slabs: { sale: typed.map((threshold) => ({ threshold_pct: threshold, rate: rates[threshold], rate_type: 'flat' })), diamond: [], antique: [], kitty: [] },
    } } });
    assert.deepEqual(await tiersOf(month, 'store_manager', 'sale'), [[1, 0], [2, 80], [3, 100], [4, 125]]);
    await neutralScoring(month);
    await sale(1, '2002-02-05', 'SYNTH-101', 'gold-plain', 110000);

    const sorted = await withEngines(() => computeStaffPayout({ month, staffClass: 'store_manager', user: admin }));
    await storeAsTyped(month, 'store_manager', 'sale', typed);
    const asTyped = await withEngines(() => computeStaffPayout({ month, staffClass: 'store_manager', user: admin }));
    const managerOf = (payout) => payout.rows.find((r) => r.emp_code === '901');
    /* 110,000 of a 100,000 target = 110%: the 100% rung, ₹4,000 flat. */
    assert.equal(managerOf(sorted).heads.sale.slab_pay, 4000);
    assert.deepEqual(managerOf(asTyped).heads, managerOf(sorted).heads);
    assert.equal(managerOf(asTyped).total, managerOf(sorted).total);
    assert.equal(asTyped.grandTotal, sorted.grandTotal);

    /* Scoring payout tiers: ascending "up to %", the blank top band last —
       the order payoutFor already reads them in. */
    const loaded = await ok(getScoring, { query: { month, staff_class: 'rso' } });
    const shuffled = [{ up_to_pct: null, payout_pct: 120 }, { up_to_pct: 90, payout_pct: 90 }, { up_to_pct: 124.99, payout_pct: 110 }, { up_to_pct: 100.99, payout_pct: 100 }];
    await ok(saveScoring, { body: { month, staff_class: 'rso', config: { ...loaded, slabs: shuffled, expected_version: loaded.config_version } } });
    const { rows } = await pool.query(`SELECT s.tier, s.up_to_pct::float AS up_to, s.payout_pct::float AS payout FROM targets.score_payout_slabs s
        JOIN targets.schemes m ON m.id = s.scheme_id WHERE m.period_month = $1::date AND s.staff_class = 'rso' ORDER BY s.tier`, [`${month}-01`]);
    assert.deepEqual(rows.map((r) => [r.tier, r.up_to, r.payout]), [[1, 90, 90], [2, 100.99, 100], [3, 124.99, 110], [4, null, 120]]);
});

/* ═════ 4. Owner 1-Oct-2026 (see 1b): the same two rules on real rows ═════ */

test('PG: an RSO who sold in two showrooms is gated and scored on both pooled, and a negative incentive is not scaled by the payout %', { skip }, async () => {
    const month = '2002-03';
    await ok(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 },
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 100000 },
    ] } });
    await ok(saveRso, { body: { month, rows: [
        { emp_code: '121', rso_name: 'Synthetic RSO M', branch_id: 2, salary: 10000, heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] },
        { emp_code: '123', rso_name: 'Synthetic RSO N', branch_id: 1, salary: 10000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 10000 }] },
    ] } });
    await incentive(month, {
        settings: { kitty_negative_deduct_pct: 10 },
        slabs: {
            diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 50, rate: 2, rate_type: 'pct' }, { threshold_pct: 100, rate: 3, rate_type: 'pct' }],
            kitty: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }],
        },
        gates: [{ head_slug: 'diamond', gate_metric: 'store_total_sale', threshold_pct: 80, slabs_down: 1, direction: 'down' }],
    });
    /* One pooled store parameter and one manual one; the payout ladder pays
       90% up to a score of 100 and 110% above it. */
    const { rows: [scheme] } = await pool.query('SELECT id FROM targets.schemes WHERE period_month=$1::date', [`${month}-01`]);
    await pool.query(`INSERT INTO targets.score_cards
        (scheme_id, staff_class, param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active, sort_order) VALUES
        ($1,'rso','store_target','Store Target',1,'percent','auto','store_sale',100,'pct',50,TRUE,1),
        ($1,'rso','mystery_audit','Mystery Audit',1,'percent','manual',NULL,100,'pct',50,TRUE,2)`, [scheme.id]);
    await pool.query(`INSERT INTO targets.score_payout_slabs (scheme_id, staff_class, tier, up_to_pct, payout_pct)
        VALUES ($1,'rso',1,100,90),($1,'rso',2,NULL,110)`, [scheme.id]);
    await pool.query(`INSERT INTO targets.score_manual (scheme_id, staff_class, param_key, branch_id, value)
        VALUES ($1,'rso','mystery_audit',1,90),($1,'rso','mystery_audit',2,70)`, [scheme.id]);

    /* Showroom one sells 150,000 of its 100,000 target (150%); showroom two
       50,000 of 100,000 (50%). RSO 121 sold in BOTH: 40,000 in one on the 5th,
       then 50,000 in two on the 20th, so two is where they sold most. RSO 123
       sold nothing and has only a negative Kitty month in showroom one. */
    await sale(1, '2002-03-05', 'SYNTH-122', 'gold-plain', 110000);
    await sale(1, '2002-03-05', 'SYNTH-121', 'diamond-jewellery', 40000);
    await sale(2, '2002-03-20', 'SYNTH-121', 'diamond-jewellery', 50000);
    await kittyMonth(month, 123, 1, 0, -5000);

    const payout = await withEngines(() => computeIncentive({ month, user: admin }));
    const by = new Map(payout.rows.map((r) => [r.rso_key, r]));
    const param = (row, key) => row.scoring.params.find((p) => p.param_key === key);

    const moved = by.get('E:121');
    assert.deepEqual(moved.showrooms, [{ code: 'A', from: '2002-03-05', to: '2002-03-05' }, { code: 'B', from: '2002-03-20', to: '2002-03-20' }]);
    /* Diamond adds up on the emp code: 90,000 of a 100,000 target = 90%, the 2%
       rung. The store gate pools both showrooms, 200,000 of 200,000 = 100%, so
       no rung is lost. On showroom two alone (50%) it would have paid 1%. */
    assert.equal(moved.heads.diamond.actual, 90000);
    assert.equal(moved.heads.diamond.slab_down, 0);
    assert.deepEqual(moved.heads.diamond.gates, []);
    assert.equal(moved.heads.diamond.slab_rate, 2);
    assert.equal(moved.heads.diamond.total, 1800);
    /* Scored on both: store 200,000 of 200,000 = 100% (50 points) and Mystery
       Audit the mean of 90 and 70 = 80 (40 points). 90 is the 90% band. */
    assert.equal(param(moved, 'store_target').base, 200000);
    assert.equal(param(moved, 'store_target').actual, 200000);
    assert.deepEqual(param(moved, 'store_target').showrooms, ['A', 'B']);
    assert.equal(param(moved, 'mystery_audit').actual, 80);
    assert.deepEqual(param(moved, 'mystery_audit').showrooms, ['A', 'B']);
    assert.equal(moved.scoring.total_score_pct, 90);
    assert.equal(moved.payout_pct, 90);
    assert.equal(moved.total, 1620);
    assert.equal('payout_rate_applied' in moved.scoring, false, 'a positive incentive is scaled as before');
    headsReconcile(moved, 'E:121');

    /* One showroom: read exactly as before, with no showroom list. Store 150%
       (75 points) + Mystery Audit 90 (45) = 120, the 110% band. The Kitty net
       -5,000 is cut at 10% = -500; scaled it would be -550, but a negative
       incentive is recovered in full. */
    const stayed = by.get('E:123');
    assert.equal('showrooms' in stayed, false);
    assert.equal('showrooms' in param(stayed, 'store_target'), false);
    assert.equal(param(stayed, 'store_target').base, 100000);
    assert.equal(param(stayed, 'mystery_audit').actual, 90);
    assert.equal(stayed.scoring.total_score_pct, 120);
    assert.equal(stayed.payout_pct, 110);
    assert.equal(stayed.base_incentive, -500);
    assert.equal(stayed.total, -500);
    assert.equal(stayed.scoring.payout_rate_applied, false);
    headsReconcile(stayed, 'E:123');

    assert.equal(payout.grandTotal, 1620 - 500);
});

/* ═════ 4b. Owner 1-Oct-2026: manual scoring numbers ═════ */

test('PG: an admin\'s manual number replaces a parameter\'s calculated score - one person\'s beats everyone\'s, and Remove brings the calculated number back', { skip }, async () => {
    const month = '2003-08';
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 }] } });
    await ok(saveRso, { body: { month, rows: ['151', '152'].map((code) => ({ emp_code: code, rso_name: `Synthetic RSO ${code}`, branch_id: 1, salary: 10000,
        heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] })) } });
    await incentive(month, { slabs: { diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }] } });
    /* Two parameters that score nothing by themselves here (no reviews, no
       audit entered), weighted 40 + 60; a score up to 75 pays 50%, above it 100%. */
    const { rows: [scheme] } = await pool.query('SELECT id FROM targets.schemes WHERE period_month=$1::date', [`${month}-01`]);
    await pool.query(`INSERT INTO targets.score_cards
        (scheme_id, staff_class, param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active, sort_order) VALUES
        ($1,'rso','google_review','Google Review',2,'count','auto','google_review',10,'flat',40,TRUE,1),
        ($1,'rso','mystery_audit','Mystery Audit',1,'percent','manual',NULL,100,'pct',60,TRUE,2)`, [scheme.id]);
    await pool.query(`INSERT INTO targets.score_payout_slabs (scheme_id, staff_class, tier, up_to_pct, payout_pct)
        VALUES ($1,'rso',1,75,50),($1,'rso',2,NULL,100)`, [scheme.id]);
    for (const [day, code] of [['05', '151'], ['06', '152']]) await sale(1, `2003-08-${day}`, `SYNTH-${code}`, 'diamond-jewellery', 50000);

    const payoutOf = async () => new Map((await withEngines(() => computeIncentive({ month, user: admin }))).rows.map((r) => [r.rso_key, r]));
    let by = await payoutOf();
    const line = (key, param) => by.get(key).scoring.params.find((p) => p.param_key === param);
    /* Calculated: both parameters 0, so the 50% band: 50,000 x 1% = 500 → 250. */
    assert.deepEqual([by.get('E:151').scoring.total_score_pct, by.get('E:151').total], [0, 250]);

    const set = (paramKey, subject, score) => saveScoreOverride({ month, staffClass: 'rso', paramKey, subject, score, user: admin, sourceRef: 'test' });
    await set('google_review', '*', 40);        // everyone: full Google Review marks
    await set('mystery_audit', '*', 60);        // everyone: full Mystery Audit marks
    await set('google_review', 'E:152', 10);    // one person: their own number beats everyone's
    await assert.rejects(set('google_review', 'E:151', 41), (error) => error.status === 400, 'never above the weightage');
    await assert.rejects(saveScoreOverride({ month, staffClass: 'rso', paramKey: 'google_review', subject: '*', score: 1,
        user: { role: 'branch_manager', branch_ids: [1] } }), (error) => error.status === 403, 'admins only');

    /* 151: 40 + 60 = 100, the 100% band → 500. 152: 10 + 60 = 70, the 50% band → 250. */
    by = await payoutOf();
    assert.deepEqual([line('E:151', 'google_review').score, line('E:151', 'google_review').manual_score, line('E:151', 'google_review').auto_score], [40, true, 0]);
    assert.equal(line('E:151', 'google_review').ach_pct, 100);
    assert.deepEqual([by.get('E:151').scoring.total_score_pct, by.get('E:151').payout_pct, by.get('E:151').total], [100, 100, 500]);
    assert.equal(line('E:152', 'google_review').score, 10);
    assert.deepEqual([by.get('E:152').scoring.total_score_pct, by.get('E:152').payout_pct, by.get('E:152').total], [70, 50, 250]);

    /* The admin's list names who each number is for. */
    const listed = await getScoreOverrides({ month, staffClass: 'rso', user: admin });
    assert.deepEqual(listed.overrides.map((o) => [o.param_key, o.subject, o.score]),
        [['google_review', '*', 40], ['google_review', 'E:152', 10], ['mystery_audit', '*', 60]]);
    assert.equal(listed.overrides.find((o) => o.subject === 'E:152').subject_label, 'Synthetic RSO 152 · 152');

    /* Remove 152's own number: back to everyone's 40 → 100 → 500. */
    await clearScoreOverride({ month, staffClass: 'rso', paramKey: 'google_review', subject: 'E:152', user: admin, sourceRef: 'test' });
    by = await payoutOf();
    assert.deepEqual([line('E:152', 'google_review').score, by.get('E:152').total], [40, 500]);

    /* Each change is on the month's scoring_config history: three numbers set, one removed. */
    const { rows: [events] } = await pool.query(`SELECT COUNT(*)::int AS n FROM audit.entity_change_events
        WHERE entity_type = 'scoring_config' AND entity_id = $1 AND after_state->>'part' = 'manual_score'`, [scheme.id]);
    assert.equal(events.n, 4);
});

/* ═════ 5. Owner 1-Oct-2026: paid by role until the month is finalized ═════ */

test('PG: a role change moves the incentive by itself until the month is finalized - an RSO made Floor Manager leaves the RSO side, target and all; a finalized month never moves', { skip }, async () => {
    const month = '2003-05';
    /* Today 141 is an RSO and 142 has just been made a Floor Manager. */
    await pool.query(`INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id) VALUES
        ('141','Synthetic RSO P','rso141@example.invalid','x','user',1),
        ('142','Synthetic FM Q','fm142@example.invalid','x','floor_manager',1)`);
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 }] } });
    await ok(saveRso, { body: { month, rows: ['141', '142'].map((code) => ({
        emp_code: code, rso_name: `Synthetic ${code}`, branch_id: 1, salary: 10000,
        heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] })) } });
    await incentive(month, { slabs: { diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }] } });
    await neutralScoring(month);
    for (const [day, code] of [['05', '141'], ['06', '142']]) await sale(1, `2003-05-${day}`, `SYNTH-${code}`, 'diamond-jewellery', 50000);

    /* Not finalized: today's roles. 142's saved RSO target is not counted and
       the payout names why. 141: 50,000 of a 100,000 target = 50%, the 1% rung = 500. */
    const live = await withEngines(() => computeIncentive({ month, user: admin }));
    assert.deepEqual(live.rows.map((r) => r.rso_key), ['E:141']);
    assert.deepEqual(live.not_rso.map((r) => [r.rso_key, r.role]), [['E:142', 'floor_manager']]);
    assert.equal(live.grandTotal, 500);
    const fm = await withEngines(() => computeStaffPayout({ month, staffClass: 'floor_manager', user: admin }));
    assert.deepEqual(fm.rows.map((r) => r.emp_code), ['142'], 'the Floor Manager payout picks him up by the role change alone');

    /* Off the RSO list, target and all: Set RSO Targets drops him and Copy
       last month leaves his RSO salary and targets behind. */
    const grid = await getRsoGrid({ month, user: admin, unpaged: true });
    assert.deepEqual(grid.rows.map((r) => r.rso_key), ['E:141']);
    await copyScheme({ fromMonth: month, toMonth: '2003-06', user: admin, reason: 'Synthetic copy', sourceRef: 'test' });
    const { rows: copied } = await pool.query(`SELECT s.rso_key FROM targets.rso_salary s JOIN targets.schemes m ON m.id = s.scheme_id
        WHERE m.period_month = '2003-06-01'::date ORDER BY 1`);
    assert.deepEqual(copied.map((r) => r.rso_key), ['E:141']);

    /* Finalized, then 142 is made an RSO again: the saved May payout does not
       move. Only the live view moves, and a deliberate Re-finalize would. */
    await withEngines(() => finalizeIncentive({ month, user: admin, reason: 'Synthetic finalize', sourceRef: 'test' }));
    await pool.query(`UPDATE hr.employees SET role = 'user' WHERE emp_code = '142'`);
    const saved = await loadIncentivePayout({ month, user: admin });
    assert.equal(saved.finalized, true);
    assert.deepEqual(saved.rows.map((r) => r.rso_key), ['E:141']);
    assert.equal(saved.grandTotal, 500);
    const relive = await withEngines(() => computeIncentive({ month, user: admin }));
    assert.deepEqual(relive.rows.map((r) => r.rso_key).sort(), ['E:141', 'E:142']);
});

/* ═════ 6. Owner 9-Oct-2026 (see 1c, 1d): the same rules on real rows ═════ */

/** Run fn and return what it resolved to with every statement the pool was sent. */
const recording = async (fn) => {
    const query = pool.query, connect = pool.connect;
    const statements = [];
    const record = read => (sql, ...rest) => { statements.push(String(sql?.text ?? sql)); return read(sql, ...rest); };
    pool.query = record(query.bind(pool));
    pool.connect = function recordingConnect(callback) {
        if (callback) return connect.call(pool, callback);
        return connect.call(pool).then(client => ({ query: record(client.query.bind(client)), release: () => client.release() }));
    };
    try { return { result: await fn(), statements }; } finally { pool.query = query; pool.connect = connect; }
};
const slabColumns = async (month) => (await pool.query(
    `SELECT s.head_slug, s.tier, s.basis FROM targets.incentive_slabs s JOIN targets.schemes m ON m.id = s.scheme_id
      WHERE m.period_month = $1::date AND s.staff_class = 'rso' ORDER BY s.head_slug, s.tier`, [`${month}-01`])).rows.map((r) => [r.head_slug, r.tier, r.basis]);
const storedBillRule = async (month) => (await pool.query(
    `SELECT t.kitty_bill FROM targets.incentive_settings t JOIN targets.schemes m ON m.id = t.scheme_id WHERE m.period_month = $1::date`, [`${month}-01`])).rows[0]?.kitty_bill;

test('PG: on "showroom share" the Diamond slab is picked by the showroom\'s diamond share of its total sale and paid on the RSO\'s own sale; the finalized snapshot keeps the head; back on the old basis the same month pays on the own target', { skip }, async () => {
    const month = '2004-01';
    /* Showrooms 11-15 are the five rows of the worked example; an RSO moved from 16 to 17. */
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,active_since) VALUES
        (11,'S11','Share one',TRUE,'2000-01-01'),(12,'S12','Share two',TRUE,'2000-01-01'),(13,'S13','Share three',TRUE,'2000-01-01'),
        (14,'S14','Share four',TRUE,'2000-01-01'),(15,'S15','Share five',TRUE,'2000-01-01'),(16,'S16','Share six',TRUE,'2000-01-01'),
        (17,'S17','Share seven',TRUE,'2000-01-01')`);
    /* Sale targets: 1,20,00,000 (the showroom reaches 83.3%) or 1,30,00,000 (76.9%, under the 80% gate). */
    await ok(saveStore, { body: { month, rows: [[11, 12000000], [12, 13000000], [13, 12000000], [14, 12000000], [15, 13000000], [16, 10000000], [17, 5000000]]
        .map(([branch_id, param]) => ({ branch_id, head_slug: 'sale', method: 'absolute', param })) } });
    /* Only 201 has an own Diamond target. On showroom share it must play no part. */
    await ok(saveRso, { body: { month, rows: [201, 202, 203, 204, 205, 206].map((code) => ({ emp_code: String(code), rso_name: `Synthetic RSO ${code}`,
        branch_id: code - 190, salary: 100000, heads: code === 201 ? [{ head_slug: 'diamond', method: 'absolute', param: 400000 }] : [] })) } });
    const config = (slabBasis) => ({
        settings: SETTINGS, specialTags: [], kittyBill: null, slabBasis,
        slabs: { diamond: OCT_DIAMOND_LADDER.map(([threshold_pct, rate]) => ({ threshold_pct, rate, rate_type: 'pct' })) },
        tagBonuses: [{ head_slug: 'diamond', main_category: null, tag_threshold: 70000, bonus_pct: 0.5, min_tier: 1 }],
        gates: [{ head_slug: 'diamond', gate_metric: 'store_total_sale', threshold_pct: 80, slabs_down: 1, direction: 'down' }],
    });
    const saved = await ok(saveIncentive, { body: { month, config: config({ diamond: 'showroom_share', antique: 'own_target' }) } });
    assert.deepEqual(saved.slabBasis, { diamond: 'showroom_share', antique: 'own_target' });
    assert.deepEqual(await slabColumns(month), [1, 2, 3, 4, 5].map((tier) => ['diamond', tier, 'showroom_share']), 'every row of the head carries the basis');
    await neutralScoring(month);

    /* Each RSO's own Diamond sale is 4,00,000, of which 1,00,000 on a tag up
       to 70000. The rest of each showroom is sold by somebody not on the payout. */
    const showroom = async (branch, rso, total, diamond, own = [[100000, '65000'], [300000, '80000']], day = '05') => {
        for (const [amount, tag] of own) await sale(branch, `${month}-${day}`, `SYNTH-${rso}`, 'diamond-jewellery', amount, tag);
        const ownSale = own.reduce((sum, [amount]) => sum + amount, 0);
        await sale(branch, `${month}-${day}`, 'SYNTH-900', 'diamond-jewellery', diamond - ownSale, 'F-1');
        await sale(branch, `${month}-${day}`, 'SYNTH-900', 'gold-plain', total - diamond, 'F-2');
    };
    await showroom(11, 201, 10000000, 1040000);
    await showroom(12, 202, 10000000, 1040000);
    await showroom(13, 203, 10000000, 899000);
    await showroom(14, 204, 10000000, 900000);
    await showroom(15, 205, 10000000, 899000);
    await showroom(16, 206, 10000000, 1000000, [[100000, '65000'], [100000, '80000']]);
    await showroom(17, 206, 5000000, 900000, [[200000, '90001']], '20');

    const live = await withEngines(() => computeIncentive({ month, user: admin }));
    const by = new Map(live.rows.map((r) => [r.rso_key, r]));
    const head = (over = {}) => ({ basis: 'showroom_share', share_pct: 10.4, share_actual: 1040000, share_total: 10000000, actual: 400000,
        slab_no: 3, slab_rate: 0.8, slab_down: 0, gates: [], slab_pay: 3200, tag_bonus_pay: 500, special_sale: 0, special_pay: 0, total: 3700, ...over });
    /* 10.40% of the showroom's sale is Diamond: the 0.80% slab on the RSO's own 4,00,000 = 3,200, plus 0.50% of 1,00,000 = 500. */
    assert.deepEqual(by.get('E:201').heads.diamond, head(), 'the own Diamond target of 4,00,000 (100%) plays no part');
    assert.deepEqual(by.get('E:202').heads.diamond, head({ ...GATED, slab_no: 2, slab_rate: 0.4, slab_pay: 1600, total: 2100 }));
    assert.deepEqual(by.get('E:203').heads.diamond, head({ share_pct: 8.99, share_actual: 899000, slab_no: 1, slab_rate: 0.25, slab_pay: 1000, total: 1500 }));
    assert.deepEqual(by.get('E:204').heads.diamond, head({ share_pct: 9, share_actual: 900000, slab_no: 2, slab_rate: 0.4, slab_pay: 1600, total: 2100 }));
    assert.deepEqual(by.get('E:205').heads.diamond, head({ ...GATED, share_pct: 8.99, share_actual: 899000, slab_no: 1, slab_rate: 0.25, slab_pay: 1000, total: 1500 }));
    /* Sold in showrooms 16 and 17: 19,00,000 of 1,50,00,000 = 12.66%, the 1.25% slab. */
    assert.deepEqual(by.get('E:206').showrooms.map((s) => s.code), ['S16', 'S17']);
    assert.deepEqual(by.get('E:206').heads.diamond, head({ share_pct: 12.66, share_actual: 1900000, share_total: 15000000, slab_no: 5, slab_rate: 1.25, slab_pay: 5000, total: 5500 }));
    assert.equal(live.grandTotal, 3700 + 2100 + 1500 + 2100 + 1500 + 5500);
    for (const row of live.rows) headsReconcile(row, row.rso_key);

    /* The month-end snapshot stores the head whole, so the saved payout shows the same share. */
    await withEngines(() => finalizeIncentive({ month, user: admin, reason: 'Synthetic finalize', sourceRef: 'test' }));
    const snapshot = await loadIncentivePayout({ month, user: admin });
    assert.equal(snapshot.finalized, true);
    for (const row of snapshot.rows) assert.deepEqual(row.heads, by.get(row.rso_key).heads, `${row.rso_key}: the snapshot keeps the head`);

    /* The same month and ladder back on the old basis: own sale ÷ own target,
       and exactly the head every earlier month has. 201 is at 100% of its
       target, the top slab; 202 has no target saved (counted as 0, as before). */
    await ok(saveIncentive, { body: { month, config: config({ diamond: 'own_target', antique: 'own_target' }) } });
    assert.deepEqual(await slabColumns(month), [1, 2, 3, 4, 5].map((tier) => ['diamond', tier, 'own_target']));
    const old = new Map((await withEngines(() => computeIncentive({ month, user: admin }))).rows.map((r) => [r.rso_key, r]));
    assert.deepEqual(old.get('E:201').heads.diamond, { target: 400000, actual: 400000, achievement_pct: 100, slab_rate: 1.25, slab_down: 0, gates: [],
        slab_pay: 5000, tag_bonus_pay: 500, special_sale: 0, special_pay: 0, total: 5500 });
    assert.deepEqual(old.get('E:202').heads.diamond, { target: 0, target_blank: true, actual: 400000, achievement_pct: 0, slab_rate: 0.25, ...GATED,
        slab_pay: 1000, tag_bonus_pay: 500, special_sale: 0, special_pay: 0, total: 1500 });
});

/** One sale line of a bill: its Kitty discounts, its seller and the return flag. */
const billLine = (month, { invno, category, amount, day = '03', branch = 1, code = 'A', rso = 'SYNTH-301', sls = null, draw = null, qty = 1, tag = `${invno}-${category}` }) => pool.query(
    `INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, slsdisc, drawdisc, _branch_id, rsoname, _main_category, cat, nw, dmdwt, totaldiscount, taxamount)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'Fixture',0,0,0,0)`,
    [`${month}-${day}`, code, invno, tag, qty, amount, sls, draw, branch, rso, category]);

test('PG: Kitty on bill pays one flat amount per sale bill whose SLS + Draw discount is the month\'s share of the bill value or more - every bill of the worked example, exact at the boundary, returns netted, shared equally between the RSOs who sold on the bill and nobody else, scaled by the scorecard', { skip }, async () => {
    const month = '2004-03';
    /* 301 and 302 are RSOs. 303 has a saved RSO salary row too, and is a Floor Manager today: paid by role, not an RSO of the month. */
    await pool.query(`INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id) VALUES
        ('303','Synthetic FM R','fm303@example.invalid','x','floor_manager',1)`);
    await ok(saveRso, { body: { month, rows: [301, 302, 303].map((code) => ({ emp_code: String(code), rso_name: `Synthetic RSO ${code}`, branch_id: 1, salary: 10000, heads: [] })) } });
    const config = (kittyBill) => ({
        settings: SETTINGS, tagBonuses: [], gates: [], specialTags: [], kittyBill,
        slabBasis: { diamond: 'own_target', antique: 'own_target' },
        /* A ladder of its own, so the month does not fall back to the template ladders. */
        slabs: { collection: [{ threshold_pct: 90, rate: 1000, rate_type: 'flat' }] },
    });
    const saved = await ok(saveIncentive, { user: superAdmin, body: { month, config: config(OCT_BILL_RULE) } });
    assert.deepEqual(saved.kittyBill, { ...OCT_BILL_RULE, mix: { ...OCT_BILL_RULE.mix }, base: 'final_price_with_tax' }, 'GET returns the rule as stored');
    assert.deepEqual(await storedBillRule(month), { ...OCT_BILL_RULE, mix: { ...OCT_BILL_RULE.mix }, base: 'final_price_with_tax' });
    assert.deepEqual(Object.keys(saved.settings).sort(), Object.keys(SETTINGS).sort(), 'the rule is not inside the Kitty settings');
    /* The scorecard reads fine, scores nothing and pays 90% to everyone. */
    await neutralScoring(month);
    await pool.query(`INSERT INTO targets.score_payout_slabs (scheme_id, staff_class, tier, up_to_pct, payout_pct)
        SELECT id, 'rso', 1, NULL, 90 FROM targets.schemes WHERE period_month = $1::date`, [`${month}-01`]);

    const line = (invno, category, amount, extra = {}) => billLine(month, { invno, category, amount, ...extra });
    /* 1015: 1,00,000 with 6,000 of Kitty (6%): no. */
    await line('1015', 'gold-plain', 20000); await line('1015', 'diamond-jewellery', 40000, { sls: 1000, draw: 5000 }); await line('1015', 'pjws', 40000);
    /* 1016: 1,00,000 with 61,000: yes; all three categories are paid as Antique. */
    await line('1016', 'gold-plain', 20000, { day: '05' }); await line('1016', 'diamond-jewellery', 40000, { day: '05', sls: 1000 }); await line('1016', 'pjws', 40000, { day: '05', draw: 60000 });
    /* 1017: 80,000 with 40,000, exactly 50%: Diamond. */
    await line('1017', 'diamond-jewellery', 80000, { sls: 40000 });
    /* 1018: Gold Plain + Diamond is paid as Gold Plain. 1019: Diamond + Antique as Diamond. 1020: Gold Plain + Antique as Antique. */
    await line('1018', 'gold-plain', 50000, { sls: 20000 }); await line('1018', 'diamond-jewellery', 50000, { sls: 30000 });
    await line('1019', 'diamond-jewellery', 60000, { draw: 55000 }); await line('1019', 'pjws', 40000);
    await line('1020', 'gold-plain', 30000, { sls: 30000 }); await line('1020', 'pjws', 30000);
    /* 1021: Others items only, the Gold Plain rate. 1022: Diamond with an item that has no main category at all. */
    await line('1021', 'others', 10000, { draw: 6000 });
    await line('1022', 'diamond-jewellery', 50000, { sls: 30000 }); await line('1022', null, 5000);
    /* 1023: the piece is returned in the month, so the bill nets to 0. A
       return line counts negative whichever sign the source gave its value or
       its discount: both spellings must net out. */
    await line('1023', 'diamond-jewellery', 100000, { sls: 60000, tag: 'R-1' });
    await line('1023', 'diamond-jewellery', -100000, { sls: 60000, tag: 'R-1', qty: -1, day: '10' });
    await line('1023B', 'diamond-jewellery', 100000, { sls: 60000, tag: 'R-2' });
    await line('1023B', 'diamond-jewellery', 100000, { sls: -60000, tag: 'R-2', qty: -1, day: '10' });
    /* 1024: two RSOs on one bill. Its one amount, 25, is shared: 12.50 each, however much each of them sold. */
    await line('1024', 'diamond-jewellery', 60000, { sls: 50000 }); await line('1024', 'gold-plain', 40000, { rso: 'SYNTH-302' });
    /* 1025: 49,990 of 1,00,000 is 49.99%: no. A line of the same bill number
       dated in February would lift it to exactly 50% if the month did not bound the bill. */
    await line('1025', 'gold-plain', 100000, { sls: 49990 });
    await billLine('2004-02', { invno: '1025', category: 'gold-plain', amount: 0, sls: 10, day: '28' });
    /* 1026: 12,345.67 of 24,691.34 is exactly 50%. */
    await line('1026', 'gold-plain', 24691.34, { draw: 12345.67 });
    /* The same bill number in another showroom is another bill (merged, 1017 would fall to 45.5%). */
    await line('1017', 'gold-plain', 10000, { branch: 2, code: 'B', rso: 'SYNTH-302', sls: 1000 });
    /* Lines that resolved to no branch are one bill per showroom code, trimmed and upper-cased. */
    await line('3001', 'pjws', 20000, { branch: null, code: ' chk ', rso: 'SYNTH-302', draw: 15000 });
    await line('3001', 'gold-plain', 5000, { branch: null, code: 'CHK', rso: 'SYNTH-302' });
    /* 4001: two RSOs again, half each. No emp code on a bill: nobody is paid. */
    await line('4001', 'gold-plain', 30000, { sls: 40000, tag: 'T-A' }); await line('4001', 'gold-plain', 30000, { rso: 'SYNTH-302', tag: 'T-B' });
    await line('5001', 'diamond-jewellery', 50000, { sls: 40000, rso: 'WALK IN' }); await line('5002', 'diamond-jewellery', 50000, { sls: 40000, rso: null });
    /* Lines with a blank bill number are not a bill: pooled, these two would read
       as one bill of 20,000 with 19,800 of Kitty and pay 301 once more. */
    await line('', 'gold-plain', 10000, { sls: 9900, tag: 'BLANK-1' }); await line('   ', 'gold-plain', 10000, { sls: 9900, tag: 'BLANK-2', day: '06' });
    /* 6001: sold by nobody with an emp code; 302 is on it only for a return.
       A return is not a sale, so 302 did not sell on it and the bill pays nobody. */
    await line('6001', 'diamond-jewellery', 50000, { sls: 40000, rso: 'WALK IN', tag: 'W-1' });
    await line('6001', 'gold-plain', -1000, { rso: 'SYNTH-302', tag: 'W-2', qty: -1, day: '08' });
    /* 6002: 301 sold a Diamond piece on it; 302 sold a Gold Plain piece that came back in the month. A returned
       piece takes its value back out, of the bill and of who sold it: 302's lines add up to 0, so 302 did not
       sell on this bill. It is a Diamond bill, and its 100 is 301's alone. */
    await line('6002', 'diamond-jewellery', 60000, { sls: 50000, tag: 'B-1' });
    await line('6002', 'gold-plain', 40000, { rso: 'SYNTH-302', tag: 'B-2' }); await line('6002', 'gold-plain', -40000, { rso: 'SYNTH-302', tag: 'B-2', qty: -1, day: '09' });
    /* 7001: 301 sold it with emp code 777, who has no payout row this month and so is not
       an RSO of the month: 301 gets the whole 25. 7002: sold by 777 alone, nobody is paid. */
    await line('7001', 'diamond-jewellery', 50000, { sls: 30000 }); await line('7001', 'gold-plain', 10000, { rso: 'SYNTH-777' });
    await line('7002', 'diamond-jewellery', 50000, { sls: 40000, rso: 'SYNTH-777' });
    /* 7003: a Diamond bill sold by the Floor Manager (303) and two RSOs: its 100 is shared
       between the two RSOs only, 50 each ("Sirf RSO me"). */
    await line('7003', 'diamond-jewellery', 40000, { sls: 60000, rso: 'SYNTH-303', tag: 'F-1' });
    await line('7003', 'diamond-jewellery', 30000, { tag: 'F-2' }); await line('7003', 'diamond-jewellery', 30000, { rso: 'SYNTH-302', tag: 'F-3' });

    const { result: payout, statements } = await recording(() => withEngines(() => computeIncentive({ month, user: admin })));
    const by = new Map(payout.rows.map((r) => [r.rso_key, r]));
    assert.deepEqual([...by.keys()].sort(), ['E:301', 'E:302']);
    assert.deepEqual(payout.not_rso.map((r) => [r.rso_key, r.role]), [['E:303', 'floor_manager']]);
    const x = by.get('E:301'), y = by.get('E:302');
    const AMOUNTS = { gold_plain: 25, antique: 50, diamond: 100 };
    /* 301: Gold Plain 4 x 25 and 2 x 12.50 = 125; Antique 2 x 50 = 100; Diamond 4 x 100 and 50 = 450: 675. */
    assert.deepEqual({ ...x.heads.kitty_bill, list: null }, { bills: 13, min_share_pct: 50, counts: { gold_plain: 6, antique: 2, diamond: 5 },
        amounts: AMOUNTS, pay: { gold_plain: 125, antique: 100, diamond: 450 }, total: 675, list: null });
    assert.deepEqual(x.heads.kitty_bill.list, [
        { invno: '1017', showroom: 'A', date: '2004-03-03', bill_value: 80000, kitty_amount: 40000, share_pct: 50, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 },
        { invno: '1018', showroom: 'A', date: '2004-03-03', bill_value: 100000, kitty_amount: 50000, share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, amount: 25 },
        { invno: '1019', showroom: 'A', date: '2004-03-03', bill_value: 100000, kitty_amount: 55000, share_pct: 55, mix: 'diamond+antique', paid_as: 'diamond', rate: 100, amount: 100 },
        { invno: '1020', showroom: 'A', date: '2004-03-03', bill_value: 60000, kitty_amount: 30000, share_pct: 50, mix: 'gold_plain+antique', paid_as: 'antique', rate: 50, amount: 50 },
        { invno: '1021', showroom: 'A', date: '2004-03-03', bill_value: 10000, kitty_amount: 6000, share_pct: 60, mix: '', paid_as: 'gold_plain', rate: 25, amount: 25 },
        { invno: '1022', showroom: 'A', date: '2004-03-03', bill_value: 55000, kitty_amount: 30000, share_pct: 54.54, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 },
        { invno: '1024', showroom: 'A', date: '2004-03-03', bill_value: 100000, kitty_amount: 50000, share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 },
        { invno: '1026', showroom: 'A', date: '2004-03-03', bill_value: 24691.34, kitty_amount: 12345.67, share_pct: 50, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 },
        { invno: '4001', showroom: 'A', date: '2004-03-03', bill_value: 60000, kitty_amount: 40000, share_pct: 66.66, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 },
        { invno: '6002', showroom: 'A', date: '2004-03-03', bill_value: 60000, kitty_amount: 50000, share_pct: 83.33, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 },
        { invno: '7001', showroom: 'A', date: '2004-03-03', bill_value: 60000, kitty_amount: 30000, share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, amount: 25 },
        { invno: '7003', showroom: 'A', date: '2004-03-03', bill_value: 100000, kitty_amount: 60000, share_pct: 60, mix: 'diamond', paid_as: 'diamond', rate: 100, rsos: 2, amount: 50 },
        { invno: '1016', showroom: 'A', date: '2004-03-05', bill_value: 100000, kitty_amount: 61000, share_pct: 61, mix: 'gold_plain+diamond+antique', paid_as: 'antique', rate: 50, amount: 50 },
    ]);
    /* 302: the other half of 1024 and of 4001, the branch-less bill alone, and half of the Floor Manager's
       Diamond bill = 125. Nothing for their own 10% bill, for the return on 6001, for the piece of theirs
       that came back on 6002, or for 777's bill. */
    assert.deepEqual(y.heads.kitty_bill, { bills: 4, min_share_pct: 50, counts: { gold_plain: 2, antique: 1, diamond: 1 },
        amounts: AMOUNTS, pay: { gold_plain: 25, antique: 50, diamond: 50 }, total: 125,
        list: [
            { invno: '1024', showroom: 'A', date: '2004-03-03', bill_value: 100000, kitty_amount: 50000, share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 },
            { invno: '3001', showroom: 'CHK', date: '2004-03-03', bill_value: 25000, kitty_amount: 15000, share_pct: 60, mix: 'gold_plain+antique', paid_as: 'antique', rate: 50, amount: 50 },
            { invno: '4001', showroom: 'A', date: '2004-03-03', bill_value: 60000, kitty_amount: 40000, share_pct: 66.66, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 },
            { invno: '7003', showroom: 'A', date: '2004-03-03', bill_value: 100000, kitty_amount: 60000, share_pct: 60, mix: 'diamond', paid_as: 'diamond', rate: 100, rsos: 2, amount: 50 },
        ] });
    /* A head like any other: in the base incentive, then scaled by the scorecard's 90%. */
    assert.deepEqual([x.base_incentive, x.payout_pct, x.total], [675, 90, 607.5]);
    assert.deepEqual([y.base_incentive, y.payout_pct, y.total], [125, 90, 112.5]);
    assert.equal(payout.grandTotal, 720);
    assert.equal('plan_source' in payout, false, 'the month has its own saved plan');
    headsReconcile(x, 'E:301'); headsReconcile(y, 'E:302');
    assert.equal(statements.filter((sql) => /slsdisc/.test(sql)).length, 1, 'one pass over the sale lines');

    const billHeadOf = async (rule) => {
        await ok(saveIncentive, { user: superAdmin, body: { month, config: config(rule) } });
        const run = await recording(() => withEngines(() => computeIncentive({ month, user: admin })));
        return { head: run.result.rows.find((r) => r.rso_key === 'E:301').heads.kitty_bill, statements: run.statements };
    };
    /* Others items counted as Gold Plain: 1022 becomes Gold Plain + Diamond, 25 instead of 100. */
    const counted = (await billHeadOf({ ...OCT_BILL_RULE, others_as: 'gold_plain' })).head;
    assert.deepEqual([counted.counts, counted.total], [{ gold_plain: 7, antique: 2, diamond: 4 }, 600]);
    assert.deepEqual(counted.list.filter((row) => ['1021', '1022'].includes(row.invno)).map((row) => [row.mix, row.paid_as, row.amount]),
        [['gold_plain', 'gold_plain', 25], ['gold_plain+diamond', 'gold_plain', 25]]);
    /* The share is the month's own number: at 49.99% bill 1025 is exactly on it and is paid. */
    const lowered = (await billHeadOf({ ...OCT_BILL_RULE, min_share_pct: 49.99 })).head;
    assert.deepEqual([lowered.bills, lowered.min_share_pct, lowered.total, lowered.list.some((row) => row.invno === '1025')], [14, 49.99, 700, true]);
    /* So are the amounts, and a shared bill splits the month's amount: Gold Plain 4 x 30 and 2 x 15, Antique 0, Diamond 4 x 100 and 50. */
    const raised = (await billHeadOf({ ...OCT_BILL_RULE, amount_gold_plain: 30, amount_antique: 0 })).head;
    assert.deepEqual([raised.amounts, raised.pay, raised.total], [{ gold_plain: 30, antique: 0, diamond: 100 }, { gold_plain: 150, antique: 0, diamond: 450 }, 600]);
    assert.deepEqual(raised.list.find((row) => row.invno === '1024'), { invno: '1024', showroom: 'A', date: '2004-03-03', bill_value: 100000, kitty_amount: 50000,
        share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 30, rsos: 2, amount: 15 });
    /* Switched off, the rule stays stored and nothing is read or paid. */
    const off = await billHeadOf({ ...OCT_BILL_RULE, enabled: false });
    assert.equal(off.head, undefined);
    assert.equal(off.statements.some((sql) => /slsdisc/.test(sql)), false);
    assert.equal((await storedBillRule(month)).enabled, false);
});

test('PG: a month saved the old way (no "Slab picked by", no bill rule) is stored on own_target with no rule, pays exactly the old head and reads no bill lines', { skip }, async () => {
    const month = '2004-05';
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 1000000 }] } });
    await ok(saveRso, { body: { month, rows: [{ emp_code: '401', rso_name: 'Synthetic RSO O', branch_id: 1, salary: 10000, heads: [
        { head_slug: 'diamond', method: 'salary_multiple', multiple: 10 },
    ] }] } });
    /* The payload every caller sent before 9-Oct-2026. */
    const saved = await incentive(month, {
        slabs: { diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 50, rate: 2, rate_type: 'pct' }, { threshold_pct: 100, rate: 3, rate_type: 'pct' }] },
        gates: [{ head_slug: 'diamond', gate_metric: 'store_total_sale', threshold_pct: 80, slabs_down: 1, direction: 'down' }],
    });
    assert.deepEqual([saved.slabBasis, saved.kittyBill], [{ diamond: 'own_target', antique: 'own_target' }, null]);
    assert.deepEqual(await slabColumns(month), [['diamond', 1, 'own_target'], ['diamond', 2, 'own_target'], ['diamond', 3, 'own_target']]);
    assert.equal(await storedBillRule(month), null);
    await neutralScoring(month);
    /* A bill that would qualify under any rule: it must not matter here. */
    await billLine(month, { invno: '7001', category: 'diamond-jewellery', amount: 100000, sls: 90000, rso: 'SYNTH-401', day: '05' });

    const { result: payout, statements } = await recording(() => withEngines(() => computeIncentive({ month, user: admin })));
    const row = payout.rows.find((r) => r.rso_key === 'E:401');
    /* 1,00,000 of a 1,00,000 target = 100%, the 3% slab; the showroom sold
       1,00,000 of 10,00,000 (10%), so one slab down: 1,00,000 x 2% = 2,000. */
    assert.deepEqual(row.heads, { diamond: { target: 100000, actual: 100000, achievement_pct: 100, slab_rate: 2, slab_down: 1, gates: ['store_total_sale < 80%'],
        slab_pay: 2000, tag_bonus_pay: 0, special_sale: 0, special_pay: 0, total: 2000 } }, 'the head of every earlier month, and no other head');
    assert.equal(row.total, 2000);
    assert.equal(statements.some((sql) => /slsdisc/.test(sql)), false, 'no bill lines are read without a rule');
    assert.equal('plan_source' in payout, false, 'a saved month\'s result carries no new key');
});

/* ═════ 7. Owner 9-Oct-2026, second round: the split on real rows, and a month whose own plan is not saved ═════ */

test('PG: a shared bill pays each RSO the same whoever is looking - a showroom manager sees the half the admin sees for an RSO who sold with an RSO of another showroom, and Finalize saves those halves', { skip }, async () => {
    const month = '2005-02';
    /* 311 is an RSO of showroom A (1) and 312 of showroom B (2). */
    await ok(saveRso, { body: { month, rows: [[311, 1], [312, 2]].map(([code, branch_id]) => ({ emp_code: String(code), rso_name: `Synthetic RSO ${code}`, branch_id, salary: 10000, heads: [] })) } });
    await ok(saveIncentive, { user: superAdmin, body: { month, config: {
        settings: SETTINGS, tagBonuses: [], gates: [], specialTags: [], kittyBill: OCT_BILL_RULE, slabBasis: { diamond: 'own_target', antique: 'own_target' },
        slabs: { collection: [{ threshold_pct: 90, rate: 1000, rate_type: 'flat' }] },
    } } });
    await neutralScoring(month);
    /* One Gold Plain bill in showroom A, 50,000 with 25,000 of Kitty, sold by both of them. */
    await billLine(month, { invno: '8001', category: 'gold-plain', amount: 30000, sls: 25000, rso: 'SYNTH-311', tag: 'M-1' });
    await billLine(month, { invno: '8001', category: 'gold-plain', amount: 20000, rso: 'SYNTH-312', tag: 'M-2' });
    const head = { bills: 1, min_share_pct: 50, counts: { gold_plain: 1, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
        pay: { gold_plain: 12.5, antique: 0, diamond: 0 }, total: 12.5,
        list: [{ invno: '8001', showroom: 'A', date: `${month}-03`, bill_value: 50000, kitty_amount: 25000, share_pct: 50, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 }] };
    const figures = (payout) => payout.rows.map((r) => [r.rso_key, r.heads.kitty_bill, r.total]).sort((a, b) => a[0].localeCompare(b[0]));
    const seenBy = async (user) => { const payout = await withEngines(() => computeIncentive({ month, user })); return [figures(payout), payout.grandTotal]; };
    assert.deepEqual(await seenBy(admin), [[['E:311', head, 12.5], ['E:312', head, 12.5]], 25]);
    /* Each showroom's manager sees their own RSO, with the half the admin sees. The manager's own list of RSOs
       does not hold the other seller, and on it the bill would have read as their RSO's alone: 25. */
    assert.deepEqual(await seenBy({ role: 'branch_manager', branch_ids: [1] }), [[['E:311', head, 12.5]], 12.5]);
    assert.deepEqual(await seenBy({ role: 'manager', branch_ids: [2] }), [[['E:312', head, 12.5]], 12.5]);
    assert.deepEqual(await seenBy({ role: 'user', emp_code: '312', branch_ids: [2] }), [[['E:312', head, 12.5]], 12.5]);

    /* Finalize saves what the admin saw, and the saved month shows every viewer the same halves. */
    const run = await withEngines(() => finalizeIncentive({ month, user: admin, reason: 'Synthetic finalize', sourceRef: 'test' }));
    assert.deepEqual([run.finalized, run.count, run.grandTotal], [true, 2, 25]);
    const savedFor = async (user) => { const payout = await loadIncentivePayout({ month, user }); return [payout.finalized, figures(payout)]; };
    assert.deepEqual(await savedFor(admin), [true, [['E:311', head, 12.5], ['E:312', head, 12.5]]]);
    assert.deepEqual(await savedFor({ role: 'manager', branch_ids: [2] }), [true, [['E:312', head, 12.5]]]);
});

test('PG: a month with only the settings row the RSO targets import writes is worked out on last month\'s plan with its own Kitty periods count, and says so; Finalize is refused, writing nothing, until the month\'s own plan is saved', { skip }, async () => {
    const june = '2005-06', july = '2005-07';
    const NOT_SAVED = 'Save this month\'s plan on Set RSO Incentive before finalizing. It is still worked out on';
    const refusedOn = (plan) => (error) => {
        assert.deepEqual([error.status, error.code, error.message], [409, 'INCENTIVE_PLAN_NOT_SAVED', `${NOT_SAVED} ${plan}.`]);
        return true;
    };
    /* What a month holds of its plan and of its finalized payout; null when the month has no row at all. */
    const state = async (month) => (await pool.query(
        `SELECT (SELECT COUNT(*)::int FROM targets.incentive_slabs s WHERE s.scheme_id = m.id) AS slabs,
                (SELECT COUNT(*)::int FROM targets.incentive_settings t WHERE t.scheme_id = m.id) AS settings,
                (SELECT t.kitty_periods_count FROM targets.incentive_settings t WHERE t.scheme_id = m.id) AS periods,
                (SELECT t.finalized_at IS NOT NULL FROM targets.incentive_settings t WHERE t.scheme_id = m.id) AS finalized,
                (SELECT COUNT(*)::int FROM targets.incentive_payouts p WHERE p.scheme_id = m.id) AS payouts,
                (SELECT COUNT(*)::int FROM audit.entity_change_events e
                  WHERE e.entity_type = 'incentive_config' AND e.entity_id = m.id AND e.action = 'finalize') AS finalizes
           FROM targets.schemes m WHERE m.period_month = $1::date`, [`${month}-01`])).rows[0] ?? null;

    /* June's saved plan: a Diamond ladder, a 12% negative Kitty cut, the bill rule on, Kitty by the month. */
    const rule = { ...OCT_BILL_RULE, mix: { ...OCT_BILL_RULE.mix } };
    const junePlan = { settings: { ...SETTINGS, kitty_negative_deduct_pct: 12 }, tagBonuses: [], gates: [], specialTags: [], kittyBill: rule,
        slabBasis: { diamond: 'own_target', antique: 'own_target' }, slabs: { diamond: [{ threshold_pct: 0, rate: 2, rate_type: 'pct' }] } };
    assert.equal((await ok(saveIncentive, { user: superAdmin, body: { month: june, config: junePlan } })).source, 'saved');

    /* July: the RSO targets Excel is imported with "Kitty Periods" 2 typed in it. The import saves the targets and
       that one setting, so July now has a settings row and no plan of its own. */
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([
        { 'Emp Code': '501', 'RSO Name': 'Synthetic RSO T', 'Branch Code': 'A', Salary: 10000, 'Diamond x': 10, 'Kitty Periods (1=month)': 2 },
    ]), 'RSO Targets');
    const imported = await importRsoTemplate({ month: july, buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), user: admin, sourceRef: 'test' });
    assert.deepEqual([imported.imported, imported.kitty_periods], [1, 2]);
    assert.deepEqual(await state(july), { slabs: 0, settings: 1, periods: 2, finalized: false, payouts: 0, finalizes: 0 });

    /* The plan shown for July is June's, whole, with July's own periods count. (It used to read as saved, on the template ladders.) */
    const shown = await ok(getIncentive, { query: { month: july } });
    assert.deepEqual([shown.source, shown.slabs, shown.kittyBill, shown.settings.kitty_periods_count, Number(shown.settings.kitty_negative_deduct_pct)],
        ['last_month', { diamond: [{ threshold_pct: 0, rate: 2, rate_type: 'pct' }] }, { ...rule, base: 'final_price_with_tax' }, 2, 12]);
    /* The Kitty sync reads July's count with a statement of its own (kitty.service.js, kittyPeriodsCountFor): the same number. */
    const { rows: [sync] } = await pool.query(`SELECT s.kitty_periods_count AS k FROM targets.incentive_settings s
        JOIN targets.schemes sc ON sc.id = s.scheme_id WHERE sc.period_month = $1::date`, [`${july}-01`]);
    assert.equal(sync.k, shown.settings.kitty_periods_count);

    await neutralScoring(july);
    await sale(1, `${july}-05`, 'SYNTH-501', 'diamond-jewellery', 100000);
    await billLine(july, { invno: '9101', category: 'diamond-jewellery', amount: 50000, sls: 30000, rso: 'SYNTH-501', day: '06' });
    const { result: live, statements } = await recording(() => withEngines(() => loadIncentivePayout({ month: july, user: admin, live: true })));
    assert.equal(live.plan_source, 'last_month');
    const row = live.rows.find((r) => r.rso_key === 'E:501');
    /* June's ladder: 2% of the own Diamond sale of 1,50,000 = 3,000 (the template pays 1% at 150% of the target: 1,500),
       and June's bill rule: one Diamond bill, 100. */
    assert.deepEqual([row.heads.diamond.slab_rate, row.heads.diamond.total, row.heads.kitty_bill.total, row.total], [2, 3000, 100, 3100]);
    assert.equal(statements.filter((sql) => /FROM kitty\.period_performance/.test(sql)).length, 2, 'July\'s own periods count, 2: its period windows are read');

    /* Finalize is refused while July's own plan is not saved, and writes nothing: no snapshot row, no stamp, no history entry. */
    await assert.rejects(withEngines(() => finalizeIncentive({ month: july, user: admin, reason: 'Synthetic finalize', sourceRef: 'test' })), refusedOn('last month\'s plan'));
    assert.deepEqual(await state(july), { slabs: 0, settings: 1, periods: 2, finalized: false, payouts: 0, finalizes: 0 });
    /* A month with nothing at all, and nothing the month before, is on the built-in template: refused before
       anything is read for the payout, and not even its month row is created. */
    await assert.rejects(finalizeIncentive({ month: '2005-10', user: admin }), refusedOn('the built-in template'));
    assert.equal(await state('2005-10'), null);
    /* A month finalized earlier on the bare settings row the old Finalize inserted: a Re-finalize is refused too, and the old snapshot stays as it is. */
    await ok(saveRso, { body: { month: '2005-12', rows: [{ emp_code: '601', rso_name: 'Synthetic RSO U', branch_id: 1, salary: 10000, heads: [] }] } });
    await pool.query(`INSERT INTO targets.incentive_settings (scheme_id, finalized_at, finalized_by, grand_total)
        SELECT id, NOW(), 'old finalize', 500 FROM targets.schemes WHERE period_month = '2005-12-01'::date`);
    await pool.query(`INSERT INTO targets.incentive_payouts (scheme_id, rso_key, emp_code, rso_name, total)
        SELECT id, 'E:601', '601', 'Synthetic RSO U', 500 FROM targets.schemes WHERE period_month = '2005-12-01'::date`);
    await assert.rejects(finalizeIncentive({ month: '2005-12', user: admin }), refusedOn('the built-in template'));
    assert.deepEqual(await state('2005-12'), { slabs: 0, settings: 1, periods: 1, finalized: true, payouts: 1, finalizes: 0 });
    assert.deepEqual((await loadIncentivePayout({ month: '2005-12', user: admin })).rows.map((r) => [r.rso_key, r.total]), [['E:601', 500]]);

    /* The admin saves July's plan as it was shown: June's rule is carried into July, and July keeps its own periods count. */
    const saved = await ok(saveIncentive, { body: { month: july, config: shown } });
    assert.deepEqual([saved.source, saved.kittyBill, saved.settings.kitty_periods_count], ['saved', { ...rule, base: 'final_price_with_tax' }, 2]);
    const own = await withEngines(() => loadIncentivePayout({ month: july, user: admin, live: true }));
    assert.equal('plan_source' in own, false);
    assert.deepEqual(own.rows.map((r) => [r.rso_key, r.total]), [['E:501', 3100]], 'the same plan, now July\'s own: not a rupee moves');
    const run = await withEngines(() => finalizeIncentive({ month: july, user: admin, reason: 'Synthetic finalize', sourceRef: 'test' }));
    assert.deepEqual([run.finalized, run.count, run.grandTotal], [true, 1, 3100]);
    assert.deepEqual(await state(july), { slabs: 1, settings: 1, periods: 2, finalized: true, payouts: 1, finalizes: 1 });
});

/* ═════ 8. Owner 10-Oct-2026: "Bill value from" (see 1d, 2b) on real rows ═════
   The worked examples the owner's decision was checked against, through the
   real statement, once on each base. A sale line carries both prices: its MRP
   with tax (the report's MRPWITHTAX) and its final sale price with tax; the
   SLS and Draw discounts are the Kitty. The rule is the October one: minimum
   share 50, 25 / 50 / 100, the owner's mix, Others not counted. */

/** One sale line with both of its prices, in showroom A. */
const pricedLine = (month, { invno, category, mrp, amount, day = '03', rso = 'SYNTH-301', sls = null, draw = null, qty = 1, tag = `${invno}-${category}` }) => pool.query(
    `INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, mrpwithtax, finalsalepricewithtax, slsdisc, drawdisc, _branch_id, rsoname, _main_category, cat, nw, dmdwt, totaldiscount, taxamount)
     VALUES ($1,'A',$2,$3,$4,$5,$6,$7,$8,1,$9,$10,'Fixture',0,0,0,0)`,
    [`${month}-${day}`, invno, tag, qty, mrp, amount, sls, draw, rso, category]);
/** A month's plan holding this bill rule. A ladder of its own, so the month does not fall back to the template ladders. */
const billPlan = (kittyBill) => ({
    settings: SETTINGS, tagBonuses: [], gates: [], specialTags: [], kittyBill,
    slabBasis: { diamond: 'own_target', antique: 'own_target' },
    slabs: { collection: [{ threshold_pct: 90, rate: 1000, rate_type: 'flat' }] },
});
/** Save the month's rule as a Super admin and work the month out: the payout, the statements that read the sale
 *  lines for the bills, and an RSO's Kitty on bill head. */
const billsUnder = async (month, rule) => {
    await ok(saveIncentive, { user: superAdmin, body: { month, config: billPlan(rule) } });
    const run = await recording(() => withEngines(() => computeIncentive({ month, user: admin })));
    return { payout: run.result, statements: run.statements.filter((sql) => /slsdisc/.test(sql)),
        row: (code = 301) => run.result.rows.find((r) => r.rso_key === `E:${code}`), head: (code = 301) => run.result.rows.find((r) => r.rso_key === `E:${code}`)?.heads.kitty_bill };
};
/** A bill row of the head for a bill sold by one RSO in showroom A on the 3rd. */
const billListed = (month, invno, value, kitty, share, mix, paidAs, rate) => ({ invno, showroom: 'A', date: `${month}-03`, bill_value: value, kitty_amount: kitty,
    share_pct: share, mix, paid_as: paidAs, rate, amount: rate });

/* The bills of the worked examples, written once for the two tests that read
   them (one per base). One RSO, 301. R09 and R11 are the same piece sold and
   returned on one bill; the source may store a return's figures with either
   sign, so each comes in both spellings. */
let workedExampleBills = null;
const workedExamples = () => (workedExampleBills ||= (async () => {
    const month = '2006-01';
    await ok(saveRso, { body: { month, rows: [{ emp_code: '301', rso_name: 'Synthetic RSO 301', branch_id: 1, salary: 10000, heads: [] }] } });
    await neutralScoring(month);
    const line = (invno, category, mrp, amount, extra = {}) => pricedLine(month, { invno, category, mrp, amount, ...extra });
    /* 1. The owner's draw bill: MRP 80,335.85, a Draw discount of 70,000, final sale price 10,336. */
    await line('R01', 'gold-plain', 80335.85, 10336, { draw: 70000 });
    /* 2. The owner's other bill: an SLS discount of 3,150 on an MRP of 83,211. */
    await line('R02', 'gold-plain', 83211, 80061, { sls: 3150 });
    /* 3a. A discount of exactly half the MRP. 3b. One paisa short of half. */
    await line('R03A', 'gold-plain', 100000, 50000, { draw: 50000 });
    await line('R03B', 'gold-plain', 100000, 50000.01, { draw: 49999.99 });
    /* 4. A discount of about a third of the MRP. */
    await line('R04', 'gold-plain', 91650, 56650, { draw: 35000 });
    /* 5. The whole price went into the discount: a Diamond piece with a final sale price of 0. */
    await line('R05', 'diamond-jewellery', 70000, 0, { draw: 70000 });
    /* 6a. No MRP on the line. 6b. An MRP of 0. 7. An MRP below the final sale price. Each is a gap in the data. */
    await line('R06A', 'gold-plain', null, 10000, { draw: 6000 });
    await line('R06B', 'gold-plain', 0, 10000, { draw: 6000 });
    await line('R07', 'gold-plain', 5000, 10000, { draw: 4000 });
    /* 8. Two lines: Gold Plain at full price, and a Diamond piece of 80,000 with 60,000 of Draw discount. */
    await line('R08', 'gold-plain', 20000, 20000); await line('R08', 'diamond-jewellery', 80000, 20000, { draw: 60000 });
    /* 9. A piece sold and returned on the same bill, the return carrying the same three figures. */
    await line('R09P', 'gold-plain', 80000, 10000, { draw: 70000, tag: 'P-1' });
    await line('R09P', 'gold-plain', 80000, 10000, { draw: 70000, tag: 'P-1', qty: -1, day: '10' });
    await line('R09N', 'gold-plain', 80000, 10000, { draw: 70000, tag: 'N-1' });
    await line('R09N', 'gold-plain', -80000, -10000, { draw: -70000, tag: 'N-1', qty: -1, day: '10' });
    /* 10. The owner's first example: a final sale price of 10,00,000 after 4,00,000 + 3,00,000 of discount, so an MRP of 17,00,000. */
    await line('R10', 'gold-plain', 1700000, 1000000, { sls: 400000, draw: 300000 });
    /* 11. As 9, but the return line carries no discount: the bill keeps its 70,000 of Kitty, so only its value can
       keep it out. The return must take the whole value back on either base. */
    await line('R11P', 'gold-plain', 80000, 10000, { draw: 70000, tag: 'Q-1' });
    await line('R11P', 'gold-plain', 80000, 10000, { tag: 'Q-1', qty: -1, day: '10' });
    await line('R11N', 'gold-plain', 80000, 10000, { draw: 70000, tag: 'M-1' });
    await line('R11N', 'gold-plain', -80000, -10000, { tag: 'M-1', qty: -1, day: '10' });
    return month;
})());

/* Rows 11 and 12 of the worked examples (added to them on 10-Oct-2026, with
   the corrected rule for what a line counts for on MRP) and one bill beyond
   them, Z01. They have a month of their own, so that not a figure of the
   bills above moves. Each has a second line with a quantity of 0, which is
   how the sales sync stores a blank quantity. Such a line is not a return,
   and on MRP it must still count against the bill: at its final sale price
   when it has no MRP (T11), at its MRP when that is the greater (T12), and
   when its price is 0 and its MRP is negative (Z01). T11 and T12 are the two
   rows; R11P and R11N above are another bill, not row 11. One RSO, 301. */
let laterExampleBills = null;
const laterExamples = () => (laterExampleBills ||= (async () => {
    const month = '2006-04';
    await ok(saveRso, { body: { month, rows: [{ emp_code: '301', rso_name: 'Synthetic RSO 301', branch_id: 1, salary: 10000, heads: [] }] } });
    await neutralScoring(month);
    const line = (invno, category, mrp, amount, extra = {}) => pricedLine(month, { invno, category, mrp, amount, ...extra });
    /* 11. A negative line with no quantity and no MRP, beside a piece that has no MRP either and 12,000 of Draw discount. */
    await line('T11', 'gold-plain', null, 20000, { draw: 12000 });
    await line('T11', 'gold-plain', null, -5000, { qty: 0, tag: 'T11-2' });
    /* 12. The same negative line with an MRP of 8,000, beside a piece of 30,000 sold at 20,000 with 10,000 of Draw discount. */
    await line('T12', 'gold-plain', 30000, 20000, { draw: 10000 });
    await line('T12', 'gold-plain', 8000, -5000, { qty: 0, tag: 'T12-2' });
    /* Beyond the table: a second line with a final sale price of 0 and a negative MRP. No bill above has such a line
       that is not a return, and it is the one case the third sign rule of the MRP line value decides. */
    await line('Z01', 'gold-plain', 30000, 20000, { draw: 10000 });
    await line('Z01', 'gold-plain', -8000, 0, { qty: 0, tag: 'Z01-2' });
    return month;
})());

test('PG: Bill value from MRP with tax - the worked examples: the owner\'s draw bill reads 87.13%, a third of the price no longer passes, exactly half does, a piece whose whole price went into the discount counts, a line with no usable MRP counts at its final price, and a piece returned on a line that repeats its figures nets to nothing', { skip }, async () => {
    const month = await workedExamples();
    /* Every bill with any Kitty at all, to read each bill's own figures: the minimum share is the month's number. */
    const all = await billsUnder(month, { ...ON_MRP, min_share_pct: 0.01 });
    assert.deepEqual(all.head().list.map((row) => [row.invno, row.bill_value, row.kitty_amount, row.share_pct]), [
        ['R01', 80335.85, 70000, 87.13],
        ['R02', 83211, 3150, 3.78],
        ['R03A', 100000, 50000, 50],
        ['R03B', 100000, 49999.99, 49.99],
        ['R04', 91650, 35000, 38.18],
        ['R05', 70000, 70000, 100],
        ['R06A', 10000, 6000, 60],          // no MRP: the line counts at its final sale price
        ['R06B', 10000, 6000, 60],          // an MRP of 0: the same
        ['R07', 10000, 4000, 40],           // an MRP of 5,000 below a final price of 10,000: the same
        ['R08', 100000, 60000, 60],
        ['R10', 1700000, 700000, 41.17],
    ], 'R09 and R11 are not here in either spelling: sold and returned, the bill has no value');
    assert.equal(all.head().base, 'mrp_with_tax');

    /* At the owner's 50%: six bills. 301 is paid Gold Plain 5 x 25 and Diamond 1 x 100. */
    const paid = await billsUnder(month, ON_MRP);
    assert.deepEqual(paid.head(), { bills: 6, min_share_pct: 50, base: 'mrp_with_tax', counts: { gold_plain: 5, antique: 0, diamond: 1 }, amounts: BILL_AMOUNTS,
        pay: { gold_plain: 125, antique: 0, diamond: 100 }, total: 225,
        list: [
            billListed(month, 'R01', 80335.85, 70000, 87.13, 'gold_plain', 'gold_plain', 25),
            billListed(month, 'R03A', 100000, 50000, 50, 'gold_plain', 'gold_plain', 25),
            billListed(month, 'R05', 70000, 70000, 100, 'diamond', 'diamond', 100),
            billListed(month, 'R06A', 10000, 6000, 60, 'gold_plain', 'gold_plain', 25),
            billListed(month, 'R06B', 10000, 6000, 60, 'gold_plain', 'gold_plain', 25),
            billListed(month, 'R08', 100000, 60000, 60, 'gold_plain+diamond', 'gold_plain', 25),
        ] });
    assert.deepEqual(Object.keys(paid.head()), BILL_HEAD_KEYS_ON_MRP, 'the base stands right after the minimum share');
    assert.deepEqual([paid.row().base_incentive, paid.row().total, paid.payout.grandTotal], [225, 225, 225]);
    headsReconcile(paid.row(), 'E:301');
    assert.equal(paid.statements.length, 1, 'one pass over the sale lines');
    assert.ok(paid.statements[0].includes(`${MRP_LINE_VALUE} AS amt,`));
    /* The rule is stored whole with its base, and GET returns it as stored. */
    assert.deepEqual(await storedBillRule(month), { ...ON_MRP, mix: { ...ON_MRP.mix } });
    assert.deepEqual((await ok(getIncentive, { query: { month } })).kittyBill, { ...ON_MRP, mix: { ...ON_MRP.mix } });

    /* Rows 11 and 12, and Z01. A line with a negative price and a quantity of 0 counts against the bill as it does on
       the final sale price, at the greater of its two prices: T11's has no MRP, so 5,000 comes off (20,000 - 5,000);
       T12's has an MRP of 8,000, so 8,000 comes off (30,000 - 8,000). Z01's has a price of 0 and an MRP of -8,000:
       against the bill too, 8,000 off (30,000 - 8,000). */
    const later = await laterExamples();
    const laterAll = await billsUnder(later, { ...ON_MRP, min_share_pct: 0.01 });
    assert.deepEqual(laterAll.head().list.map((row) => [row.invno, row.bill_value, row.kitty_amount, row.share_pct]), [
        ['T11', 15000, 12000, 80],
        ['T12', 22000, 10000, 45.45],
        ['Z01', 22000, 10000, 45.45],
    ]);
    /* At the owner's 50%: T11 alone, Gold Plain 1 x 25. */
    const laterPaid = await billsUnder(later, ON_MRP);
    assert.deepEqual(laterPaid.head(), { bills: 1, min_share_pct: 50, base: 'mrp_with_tax', counts: { gold_plain: 1, antique: 0, diamond: 0 }, amounts: BILL_AMOUNTS,
        pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
        list: [billListed(later, 'T11', 15000, 12000, 80, 'gold_plain', 'gold_plain', 25)] });
    assert.deepEqual([laterPaid.row().base_incentive, laterPaid.row().total, laterPaid.payout.grandTotal], [25, 25, 25]);
    headsReconcile(laterPaid.row(), 'E:301');
    /* What choosing MRP must never move. Neither line of T11 has an MRP, and one of them has a negative price and no
       quantity: the bill as it is read on MRP against the same bill as it is read on the final sale price. */
    const laterOnFinal = await billsUnder(later, { ...ON_FINAL, min_share_pct: 0.01 });
    const bill = (run, invno) => run.head().list.find((row) => row.invno === invno);
    assert.deepEqual(bill(laterAll, 'T11'), bill(laterOnFinal, 'T11'),
        'under mrp_with_tax a line with no MRP counts exactly what it counts on the final price, also when its price is negative and its quantity is 0');
});

test('PG: Bill value from final sale price with tax - the same bills as the 9-Oct-2026 release reads them: the draw bill reads 677.24%, a third of the price passes; a rule that names this base and one stored before the option give one result and one statement, whatever MRP the lines carry', { skip }, async () => {
    const month = await workedExamples();
    const all = await billsUnder(month, { ...ON_FINAL, min_share_pct: 0.01 });
    assert.deepEqual(all.head().list.map((row) => [row.invno, row.bill_value, row.kitty_amount, row.share_pct]), [
        ['R01', 10336, 70000, 677.24],
        ['R02', 80061, 3150, 3.93],
        ['R03A', 50000, 50000, 100],
        ['R03B', 50000.01, 49999.99, 99.99],
        ['R04', 56650, 35000, 61.78],
        ['R06A', 10000, 6000, 60],
        ['R06B', 10000, 6000, 60],
        ['R07', 10000, 4000, 40],
        ['R08', 40000, 60000, 150],
        ['R10', 1000000, 700000, 70],
    ], 'R05 is not here either: on the final sale price its value is 0');

    /* At 50%: eight Gold Plain bills, 200. R08 is Gold Plain + Diamond on either base, paid as Gold Plain. */
    const paid = await billsUnder(month, ON_FINAL);
    assert.deepEqual(paid.head(), { bills: 8, min_share_pct: 50, counts: { gold_plain: 8, antique: 0, diamond: 0 }, amounts: BILL_AMOUNTS,
        pay: { gold_plain: 200, antique: 0, diamond: 0 }, total: 200,
        list: [
            billListed(month, 'R01', 10336, 70000, 677.24, 'gold_plain', 'gold_plain', 25),
            billListed(month, 'R03A', 50000, 50000, 100, 'gold_plain', 'gold_plain', 25),
            billListed(month, 'R03B', 50000.01, 49999.99, 99.99, 'gold_plain', 'gold_plain', 25),
            billListed(month, 'R04', 56650, 35000, 61.78, 'gold_plain', 'gold_plain', 25),
            billListed(month, 'R06A', 10000, 6000, 60, 'gold_plain', 'gold_plain', 25),
            billListed(month, 'R06B', 10000, 6000, 60, 'gold_plain', 'gold_plain', 25),
            billListed(month, 'R08', 40000, 60000, 150, 'gold_plain+diamond', 'gold_plain', 25),
            billListed(month, 'R10', 1000000, 700000, 70, 'gold_plain', 'gold_plain', 25),
        ] });
    assert.deepEqual(Object.keys(paid.head()), BILL_HEAD_KEYS, 'the released head: it names no base');
    assert.deepEqual([paid.row().base_incentive, paid.row().total, paid.payout.grandTotal], [200, 200, 200]);
    headsReconcile(paid.row(), 'E:301');
    assert.equal(paid.statements.length, 1, 'one pass over the sale lines');
    assert.equal(statementDigest(paid.statements[0]), RELEASED_BILL_STATEMENT, 'the statement the 9-Oct-2026 release sends, to the character');
    assert.equal(/mrpwithtax/i.test(paid.statements[0]), false, 'so the MRP on a line cannot move it');

    /* The same month with its rule as every save before 10-Oct-2026 stored it: without the key. Nothing is migrated,
       and nothing moves: the whole result and the statement are the same. */
    await pool.query(`UPDATE targets.incentive_settings t SET kitty_bill = t.kitty_bill - 'base'::text
        FROM targets.schemes m WHERE m.id = t.scheme_id AND m.period_month = $1::date`, [`${month}-01`]);
    assert.deepEqual(await storedBillRule(month), { ...OCT_BILL_RULE, mix: { ...OCT_BILL_RULE.mix } });
    const before = await recording(() => withEngines(() => computeIncentive({ month, user: admin })));
    assert.deepEqual(before.result, paid.payout);
    assert.deepEqual(before.statements.filter((sql) => /slsdisc/.test(sql)), paid.statements);

    /* Rows 11 and 12, and Z01, as the 9-Oct-2026 release reads them: the line with a quantity of 0 counts at its
       final sale price, whatever its MRP. T11 and T12: 20,000 - 5,000. Z01: 20,000 and nothing off. */
    const later = await laterExamples();
    const laterAll = await billsUnder(later, { ...ON_FINAL, min_share_pct: 0.01 });
    assert.deepEqual(laterAll.head().list.map((row) => [row.invno, row.bill_value, row.kitty_amount, row.share_pct]), [
        ['T11', 15000, 12000, 80],
        ['T12', 15000, 10000, 66.66],
        ['Z01', 20000, 10000, 50],
    ]);
    /* At 50%: all three, Z01 at exactly half. Gold Plain 3 x 25. */
    const laterPaid = await billsUnder(later, ON_FINAL);
    assert.deepEqual(laterPaid.head(), { bills: 3, min_share_pct: 50, counts: { gold_plain: 3, antique: 0, diamond: 0 }, amounts: BILL_AMOUNTS,
        pay: { gold_plain: 75, antique: 0, diamond: 0 }, total: 75,
        list: [
            billListed(later, 'T11', 15000, 12000, 80, 'gold_plain', 'gold_plain', 25),
            billListed(later, 'T12', 15000, 10000, 66.66, 'gold_plain', 'gold_plain', 25),
            billListed(later, 'Z01', 20000, 10000, 50, 'gold_plain', 'gold_plain', 25),
        ] });
    assert.deepEqual([laterPaid.row().base_incentive, laterPaid.row().total, laterPaid.payout.grandTotal], [75, 75, 75]);
    headsReconcile(laterPaid.row(), 'E:301');
    assert.deepEqual(laterPaid.statements.map(statementDigest), [RELEASED_BILL_STATEMENT], 'read with the released statement too');
});

test('PG: on MRP the items on a bill and who sold on it are read on MRP too - a piece whose whole price went into the discount keeps its category in the bill\'s mix and its RSO in the bill\'s split; on the final sale price it has neither', { skip }, async () => {
    const month = '2006-02';
    await ok(saveRso, { body: { month, rows: [301, 302].map((code) => ({ emp_code: String(code), rso_name: `Synthetic RSO ${code}`, branch_id: 1, salary: 10000, heads: [] })) } });
    await neutralScoring(month);
    const line = (invno, category, mrp, amount, extra = {}) => pricedLine(month, { invno, category, mrp, amount, ...extra });
    /* X01: a Gold Plain piece at full price and an Antique piece whose whole 70,000 went into the Draw discount. */
    await line('X01', 'gold-plain', 30000, 30000); await line('X01', 'pjws', 70000, 0, { draw: 70000 });
    /* X02: 301 sold a Gold Plain piece at full price; 302 sold the Diamond piece whose whole price went into the discount. */
    await line('X02', 'gold-plain', 30000, 30000); await line('X02', 'diamond-jewellery', 70000, 0, { draw: 70000, rso: 'SYNTH-302' });
    const part = (invno, value, share, mix, paidAs, rate, rsos = 1) => ({ invno, showroom: 'A', date: `${month}-03`, bill_value: value, kitty_amount: 70000, share_pct: share,
        mix, paid_as: paidAs, rate, ...(rsos > 1 ? { rsos } : {}), amount: rate / rsos });

    /* On MRP each bill is worth 1,00,000 with 70,000 of Kitty, 70%. X01 is Gold Plain + Antique, paid as Antique: 50.
       X02 is Gold Plain + Diamond, paid as Gold Plain, and both RSOs sold on it: 12.50 each. */
    const onMrp = await billsUnder(month, ON_MRP);
    assert.deepEqual(onMrp.head(301).list, [part('X01', 100000, 70, 'gold_plain+antique', 'antique', 50), part('X02', 100000, 70, 'gold_plain+diamond', 'gold_plain', 25, 2)]);
    assert.deepEqual(onMrp.head(302).list, [part('X02', 100000, 70, 'gold_plain+diamond', 'gold_plain', 25, 2)]);
    assert.deepEqual([onMrp.head(301).total, onMrp.head(302).total, onMrp.payout.grandTotal], [62.5, 12.5, 75]);

    /* On the final sale price the discounted piece is worth nothing, so it is no item of the bill and nobody sold it:
       each bill is 30,000 of Gold Plain with 70,000 of Kitty (233.33%), sold by 301 alone. */
    const onFinal = await billsUnder(month, ON_FINAL);
    assert.deepEqual(onFinal.head(301).list, [part('X01', 30000, 233.33, 'gold_plain', 'gold_plain', 25), part('X02', 30000, 233.33, 'gold_plain', 'gold_plain', 25)]);
    assert.deepEqual(onFinal.head(302), NO_BILL);
    assert.deepEqual([onFinal.head(301).total, onFinal.payout.grandTotal], [50, 50]);
});

test('PG: on MRP a month whose sale lines carry no MRP is paid exactly as on the final sale price - every bill, its share, its mix and its split - and the base on the head is the only difference', { skip }, async () => {
    const month = '2006-03';
    await ok(saveRso, { body: { month, rows: [301, 302].map((code) => ({ emp_code: String(code), rso_name: `Synthetic RSO ${code}`, branch_id: 1, salary: 10000, heads: [] })) } });
    await neutralScoring(month);
    /* Lines as every fixture before 10-Oct-2026 wrote them: a final sale price and no MRP. */
    const line = (invno, category, amount, extra = {}) => billLine(month, { invno, category, amount, ...extra });
    await line('F01', 'diamond-jewellery', 80000, { sls: 40000 });                                               // exactly 50%: Diamond
    await line('F02', 'gold-plain', 100000, { sls: 49990 });                                                      // 49.99%: no
    await line('F03', 'gold-plain', 20000, { day: '05' }); await line('F03', 'diamond-jewellery', 40000, { day: '05', sls: 1000 });
    await line('F03', 'pjws', 40000, { day: '05', draw: 60000 });                                                 // all three categories: Antique
    await line('F04', 'diamond-jewellery', 100000, { sls: 60000, tag: 'R-1' });
    await line('F04', 'diamond-jewellery', -100000, { sls: 60000, tag: 'R-1', qty: -1, day: '10' });              // returned: nothing
    await line('F05', 'diamond-jewellery', 100000, { sls: 60000, tag: 'R-2' });
    await line('F05', 'diamond-jewellery', 100000, { sls: -60000, tag: 'R-2', qty: -1, day: '10' });              // returned, the other spelling
    await line('F06', 'diamond-jewellery', 60000, { sls: 50000 }); await line('F06', 'gold-plain', 40000, { rso: 'SYNTH-302' });   // two RSOs: half each
    await line('F07', 'others', 10000, { draw: 6000 });                                                           // Others only: the Gold Plain rate
    await line('F08', 'diamond-jewellery', 60000, { sls: 50000, tag: 'B-1' }); await line('F08', 'gold-plain', 40000, { rso: 'SYNTH-302', tag: 'B-2' });
    await line('F08', 'gold-plain', -40000, { rso: 'SYNTH-302', tag: 'B-2', qty: -1, day: '09' });                // 302's piece came back: a Diamond bill, 301's alone
    await line('F09', 'gold-plain', 24691.34, { draw: 12345.67 });                                                // exactly 50%, in paise

    /* 301: Diamond F01 and F08, Antique F03, Gold Plain F07, F09 and half of F06 = 312.50. 302: the other half of F06. */
    const onFinal = await billsUnder(month, ON_FINAL);
    assert.deepEqual(onFinal.head(301).list.map((row) => [row.invno, row.bill_value, row.kitty_amount, row.share_pct, row.mix, row.paid_as, row.amount]), [
        ['F01', 80000, 40000, 50, 'diamond', 'diamond', 100],
        ['F06', 100000, 50000, 50, 'gold_plain+diamond', 'gold_plain', 12.5],
        ['F07', 10000, 6000, 60, '', 'gold_plain', 25],
        ['F08', 60000, 50000, 83.33, 'diamond', 'diamond', 100],
        ['F09', 24691.34, 12345.67, 50, 'gold_plain', 'gold_plain', 25],
        ['F03', 100000, 61000, 61, 'gold_plain+diamond+antique', 'antique', 50],
    ]);
    assert.deepEqual([onFinal.head(301).total, onFinal.head(302).total, onFinal.payout.grandTotal], [312.5, 12.5, 325]);
    assert.deepEqual(Object.keys(onFinal.head(301)), BILL_HEAD_KEYS);

    const onMrp = await billsUnder(month, ON_MRP);
    for (const code of [301, 302]) {
        const { base, ...head } = onMrp.head(code);
        assert.equal(base, 'mrp_with_tax', `E:${code}`);
        assert.deepEqual(head, onFinal.head(code), `E:${code}: not a figure moves`);
    }
    assert.deepEqual(withoutBillBase(onMrp.payout).rows, onFinal.payout.rows, 'nor anything else on a row');
    assert.equal(onMrp.payout.grandTotal, 325);
    /* The two statements differ only in what a sale line counts for. */
    assert.deepEqual(onMrp.statements, onFinal.statements.map((sql) => sql.replace(FINAL_LINE_VALUE, MRP_LINE_VALUE)));
    assert.equal(onMrp.statements.length, 1);

    /* The month-end snapshot stores each head whole, so a finalized month keeps saying which base it was paid on. */
    const run = await withEngines(() => finalizeIncentive({ month, user: admin, reason: 'Synthetic finalize', sourceRef: 'test' }));
    assert.deepEqual([run.finalized, run.count, run.grandTotal], [true, 2, 325]);
    const snapshot = await loadIncentivePayout({ month, user: admin });
    assert.equal(snapshot.finalized, true);
    assert.deepEqual(snapshot.rows.map((row) => [row.rso_key, row.heads.kitty_bill.base, row.total]).sort(), [['E:301', 'mrp_with_tax', 312.5], ['E:302', 'mrp_with_tax', 12.5]]);
    for (const row of snapshot.rows) assert.deepEqual(row.heads, onMrp.payout.rows.find((live) => live.rso_key === row.rso_key).heads, `${row.rso_key}: the snapshot keeps the head`);
});

/* ═════ 9. Owner 10-Oct-2026 midday: Kitty on bill by upsell ═════
   "agar 50000 sls value h or invoice amount 100000 ya usse jayda h to hum
   usko 25,50,100 wala incenitve denge ... invoice amount >= sls*2". That
   redefined the rule. It was the Kitty DISCOUNT of the sale lines (SLS + Draw
   discount) at a set share of the bill or more: sections 1c to 8 above. It is
   the bill's INVOICE AMOUNT at a set multiple of the SLS amount PAID on it or
   more, both from the Payment-Wise Collection data. Which rate a bill gets
   and who sold on it still come from its sale lines, and its one amount is
   still shared equally between its RSOs.
   A rule on the new method says so (`method: 'sls_upsell'`) and holds
   `min_multiple` in place of the share and the base. A rule saved before
   names no method and is read, checked, paid and shown as it was: a release
   must not move a saved month, so every test above stands as it is.
   The figures are the owner's ten rows of showroom CHK, 2-Oct-2026. Six of
   them are twice their SLS amount or more.
   9a needs no database and 9b runs on the scripted pool, so both always run;
   9c is the real statement on real rows. */
const UPSELL_RULE = Object.freeze({
    enabled: true, method: 'sls_upsell', min_multiple: 2, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: OCT_BILL_RULE.mix, others_as: 'ignore',
});
const upsellRule = (over = {}) => ({ ...UPSELL_RULE, mix: { ...UPSELL_RULE.mix }, ...over });
const UPSELL_RULE_KEYS = ['enabled', 'method', 'min_multiple', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as'];
const UPSELL_HEAD_KEYS = ['bills', 'method', 'min_multiple', 'counts', 'amounts', 'pay', 'total', 'list'];
const UPSELL_ROW_KEYS = ['invno', 'showroom', 'date', 'bill_value', 'sls_amount', 'multiple', 'mix', 'paid_as', 'rate', 'amount'];
/* The head of an RSO with no part in any bill, under the rule above. */
const NO_UPSELL_BILL = { bills: 0, method: 'sls_upsell', min_multiple: 2, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: BILL_AMOUNTS,
    pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [] };
/* The owner's ten rows: bill number, the RSO's emp code, Invoice_Amt, SLS. */
const OWNER_ROWS = [
    ['6851', 177, 84930, 40000], ['6874', 194, 54321, 54321], ['6875', 194, 47554, 47554], ['6877', 164, 385451, 32000], ['6881', 177, 62254, 62254],
    ['6887', 177, 299681, 54000], ['6892', 175, 115179, 48000], ['6894', 177, 119284, 16000], ['6895', 159, 120522, 120000], ['6911', 158, 82489, 40000],
];

/* ── 9a. The rule and the head, as plain values ── */

test('a bill rule that names its method is a rule by upsell - stored with its minimum multiple and with no share and no base; a method that is not the one there is, or a multiple that is not a number above 0, is refused naming the field; a rule without a method is checked exactly as before', () => {
    const lists = { settings: {}, slabs: {}, tagBonuses: [], gates: [], specialTags: [] };
    const read = (kittyBill) => validateRsoIncentivePayload({ ...lists, kittyBill });
    const refusedOn = (field, message, extra = {}) => (error) => {
        assert.deepEqual([error.status, error.code, error.details, error.message], [400, 'INVALID_TARGET_INPUT', { list: 'kittyBill', ...extra, field }, message]);
        return true;
    };
    /* As the page sends it since 10-Oct-2026 midday. */
    const sent = read(upsellRule());
    assert.deepEqual(sent.kittyBill, upsellRule());
    assert.deepEqual(Object.keys(sent.kittyBill), UPSELL_RULE_KEYS, 'the eight keys of the contract, in its order');
    /* Numbers as typed text, on only when literally true, keys the server does not know. A share and a base that come
       with it are not asked for and not stored, whatever they hold. */
    const typed = read(upsellRule({ enabled: 'true', min_multiple: ' 2.5 ', amount_diamond: '100', min_share_pct: '', base: 'mrp', note: 'x',
        mix: { ...UPSELL_RULE.mix, 'diamond+others': 'diamond' } }));
    assert.deepEqual(typed.kittyBill, upsellRule({ enabled: false, min_multiple: 2.5 }));
    assert.deepEqual(Object.keys(typed.kittyBill), UPSELL_RULE_KEYS);
    assert.deepEqual(read(upsellRule({ min_share_pct: 50, base: 'mrp_with_tax' })).kittyBill, upsellRule(), 'nor when they are valid');
    assert.deepEqual(read(typed.kittyBill).kittyBill, typed.kittyBill, 'a stored rule passes the same check unchanged');
    /* Switched off, the rule keeps its method and its multiple like its amounts. */
    assert.deepEqual(read(upsellRule({ enabled: false, min_multiple: 3 })).kittyBill, upsellRule({ enabled: false, min_multiple: 3 }));

    /* A method that is sent is never guessed at: not a near miss, not a blank. */
    for (const method of ['SLS_UPSELL', 'sls_upsell ', 'upsell', 'discount_share', 'final_price_with_tax', '', null, false, 0, 1, ['sls_upsell'], { is: 'sls_upsell' }]) {
        assert.throws(() => read(upsellRule({ method })), refusedOn('method', 'Kitty on bill: the method must be sls_upsell.'), JSON.stringify(method));
        /* It is the method that is refused, before anything the two methods do not share is looked at. */
        assert.throws(() => read({ ...OCT_BILL_RULE, method }), refusedOn('method', 'Kitty on bill: the method must be sls_upsell.'), JSON.stringify(method));
    }
    /* The multiple: a number above 0, the blank refused like every other figure of the rule. */
    for (const multiple of ['', '  ', null, undefined, 'two', true, Number.NaN]) {
        assert.throws(() => read(upsellRule({ min_multiple: multiple })), refusedOn('min_multiple', 'Kitty on bill: minimum bill ÷ SLS must be a number.'), String(multiple));
    }
    for (const multiple of [0, '0', -2]) {
        assert.throws(() => read(upsellRule({ min_multiple: multiple })), refusedOn('min_multiple', 'Kitty on bill: minimum bill ÷ SLS must be more than 0.'), String(multiple));
    }
    assert.throws(() => read(upsellRule({ min_multiple: 1e6 })), refusedOn('min_multiple', 'Kitty on bill: minimum bill ÷ SLS is too large.'));
    assert.equal(read(upsellRule({ min_multiple: 0.5 })).kittyBill.min_multiple, 0.5, 'any number above 0 is the Super admin\'s to choose');
    /* The amounts, the table and the Others choice are checked as on the discount share. */
    assert.throws(() => read(upsellRule({ amount_diamond: '' })), refusedOn('amount_diamond', 'Kitty on bill: Diamond bill amount must be a number.'));
    assert.throws(() => read(upsellRule({ amount_antique: -1 })), refusedOn('amount_antique', 'Kitty on bill: Antique bill amount cannot be negative.'));
    assert.throws(() => read(upsellRule({ mix: null })), refusedOn('mix', 'Kitty on bill: the table of which rate a bill gets is missing.'));
    const { 'diamond+antique': _pair, ...sixMixes } = UPSELL_RULE.mix;
    assert.throws(() => read(upsellRule({ mix: sixMixes })), refusedOn('mix', 'Kitty on bill: choose the rate for a Diamond + Antique bill.', { mix: 'diamond+antique' }));
    assert.throws(() => read(upsellRule({ others_as: 'count' })), refusedOn('others_as', 'Kitty on bill: Others items must be ignore or gold_plain.'));

    /* Without a method the rule is a discount-share rule, checked and stored as before 10-Oct-2026 midday: a multiple
       that comes with it is dropped like any key the server does not know, and its share is still asked for. */
    const released = read({ ...OCT_BILL_RULE, min_multiple: 2 });
    assert.deepEqual(released.kittyBill, { ...OCT_BILL_RULE, mix: { ...OCT_BILL_RULE.mix }, base: 'final_price_with_tax' });
    assert.deepEqual(Object.keys(released.kittyBill), BILL_RULE_KEYS);
    assert.deepEqual(read({ ...OCT_BILL_RULE, method: undefined }).kittyBill, released.kittyBill, 'a method of undefined is no method');
    assert.deepEqual(read({ ...ON_MRP, min_multiple: 'x' }).kittyBill, { ...ON_MRP, mix: { ...ON_MRP.mix } });
    const { min_share_pct: _share, ...noShare } = OCT_BILL_RULE;
    assert.throws(() => read({ ...noShare, min_multiple: 2 }), refusedOn('min_share_pct', 'Kitty on bill: minimum Kitty share % must be a number.'));
});

test('the Kitty on bill head of a month by upsell is the contract\'s head, key for key - the method and its minimum multiple where the share stood, and on each row the SLS amount paid on the bill and how many times over the bill is; it has none of the discount-share keys, and an RSO with no bill carries it too', () => {
    const bill = (invno, amount, sls, multiple, list = ['gold_plain'], extra = {}) => ({ invno, branch_id: 1, code: 'CHK', date: '2026-10-02',
        bill_value: amount, sls_amount: sls, multiple, present: itemsOf(list), sellers: ['E:177'], rsos: 1, ...extra });
    /* RSO 177's three bills of the owner's ten rows, as the payout contract prints them. */
    const head = kittyBillHead([bill('6894', 119284, 16000, 7.45), bill('6851', 84930, 40000, 2.12), bill('6887', 299681, 54000, 5.54)], UPSELL_RULE);
    assert.deepEqual(head, {
        bills: 3, method: 'sls_upsell', min_multiple: 2,
        counts: { gold_plain: 3, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
        pay: { gold_plain: 75, antique: 0, diamond: 0 }, total: 75,
        list: [
            { invno: '6851', showroom: 'CHK', date: '2026-10-02', bill_value: 84930, sls_amount: 40000, multiple: 2.12, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 },
            { invno: '6887', showroom: 'CHK', date: '2026-10-02', bill_value: 299681, sls_amount: 54000, multiple: 5.54, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 },
            { invno: '6894', showroom: 'CHK', date: '2026-10-02', bill_value: 119284, sls_amount: 16000, multiple: 7.45, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 },
        ],
    });
    assert.deepEqual(Object.keys(head), UPSELL_HEAD_KEYS, 'in the contract\'s order');
    for (const row of head.list) assert.deepEqual(Object.keys(row), UPSELL_ROW_KEYS, row.invno);
    /* Nothing of the discount share is left on it. */
    for (const key of ['min_share_pct', 'base']) assert.equal(key in head, false, key);
    for (const key of ['kitty_amount', 'share_pct', 'shared']) assert.equal(head.list.some((row) => key in row), false, key);

    /* No qualifying bill is a head that says so, on the month's method and rates. */
    assert.deepEqual(kittyBillHead([], UPSELL_RULE), NO_UPSELL_BILL);
    assert.deepEqual(Object.keys(kittyBillHead([], UPSELL_RULE)), UPSELL_HEAD_KEYS);
    /* The multiple is the month's own number, read as a number however it is stored. */
    assert.deepEqual([kittyBillHead([], { ...UPSELL_RULE, min_multiple: 3 }).min_multiple, kittyBillHead([], { ...UPSELL_RULE, min_multiple: '2.5' }).min_multiple], [3, 2.5]);

    /* Which rate, the split and the rounding are the ones every method has. Two RSOs on a Gold Plain bill: 12.50 each,
       the row saying between how many, right before the part. A Gold Plain + Diamond bill is paid as Gold Plain, a
       Diamond bill 100, a bill of Others items alone the Gold Plain rate. */
    const mixed = kittyBillHead([
        bill('7001', 100000, 10000, 10, ['gold_plain'], { rsos: 2 }), bill('7002', 100000, 10000, 10, ['gold_plain', 'diamond']),
        bill('7003', 100000, 10000, 10, ['diamond']), bill('7004', 100000, 10000, 10, ['others']), bill('7005', 100000, 10000, 10, ['diamond', 'others']),
    ], UPSELL_RULE);
    assert.deepEqual(mixed.list.map((row) => [row.invno, row.mix, row.paid_as, row.rate, row.rsos, row.amount]), [
        ['7001', 'gold_plain', 'gold_plain', 25, 2, 12.5], ['7002', 'gold_plain+diamond', 'gold_plain', 25, undefined, 25],
        ['7003', 'diamond', 'diamond', 100, undefined, 100], ['7004', '', 'gold_plain', 25, undefined, 25], ['7005', 'diamond', 'diamond', 100, undefined, 100],
    ]);
    assert.deepEqual(Object.keys(mixed.list[0]), ['invno', 'showroom', 'date', 'bill_value', 'sls_amount', 'multiple', 'mix', 'paid_as', 'rate', 'rsos', 'amount']);
    assert.deepEqual([mixed.bills, mixed.counts, mixed.pay, mixed.total], [5, { gold_plain: 3, antique: 0, diamond: 2 }, { gold_plain: 62.5, antique: 0, diamond: 200 }, 262.5]);
    /* Others items counted as Gold Plain: 7005 becomes Gold Plain + Diamond, 25 instead of 100. */
    const counted = kittyBillHead([bill('7005', 100000, 10000, 10, ['diamond', 'others'])], { ...UPSELL_RULE, others_as: 'gold_plain' });
    assert.deepEqual([counted.list[0].mix, counted.list[0].paid_as, counted.total], ['gold_plain+diamond', 'gold_plain', 25]);
    /* Three RSOs on a 25 bill: 8.33 each; three such bills make 25.00, the parts added unrounded and rounded once. */
    const third = (invno) => bill(invno, 100000, 10000, 10, ['gold_plain'], { rsos: 3 });
    const three = kittyBillHead([third('31'), third('32'), third('33')], UPSELL_RULE);
    assert.deepEqual([three.list.map((row) => row.amount), three.pay.gold_plain, three.total], [[8.33, 8.33, 8.33], 25, 25]);
    /* 103 bills: all 103 are counted and paid, 100 are listed, and only then does the head say how many are not. */
    const many = kittyBillHead(Array.from({ length: 103 }, (_, index) => bill(String(8000 + index), 100000, 10000, 10, ['diamond'])), UPSELL_RULE);
    assert.deepEqual([many.bills, many.counts.diamond, many.pay.diamond, many.total, many.list.length, many.list_more], [103, 103, 10300, 10300, 100, 3]);
    assert.deepEqual(Object.keys(many), [...UPSELL_HEAD_KEYS, 'list_more']);
    /* The caller says which showroom code is shown; bill 99 comes before bill 100 on the same day. */
    const ordered = kittyBillHead([bill('100', 100000, 10000, 10), bill('99', 100000, 10000, 10)], UPSELL_RULE, () => 'N18');
    assert.deepEqual(ordered.list.map((row) => [row.invno, row.showroom]), [['99', 'N18'], ['100', 'N18']]);
});

/* ── 9b. The same through computeIncentive, on the scripted pool ──
   The scripted pool of 2a knows nothing of the payment rows: there the
   statement by upsell would read no bill at all. So these runs answer it
   themselves, from the fixture's `upsellBills`, and watch every other
   statement go by. */

/** One bill as the statement by upsell answers it: its invoice amount, the SLS amount paid on it and how many times
 *  over that is (cut to 2 decimals), the items on it and the emp codes who sold on it. */
const upsellRow = (invno, amount, sls, multiple, items = ['gold_plain'], extra = {}) => ({ branch_id: 1, code: 'CHK', invno, bill_date: '2026-10-02',
    bill_value: amount, sls_amount: sls, multiple,
    has_gold_plain: items.includes('gold_plain'), has_diamond: items.includes('diamond'), has_antique: items.includes('antique'), has_others: items.includes('others'),
    sellers: ['E:177'], ...extra });
/* What the statement answers of the owner's ten rows at a multiple of 2: the six that qualify, each with its one Gold
   Plain line and its RSO. 6874, 6875, 6881 and 6895 are once their SLS amount and are not rows. */
const OWNER_BILLS = [
    upsellRow('6851', 84930, 40000, 2.12), upsellRow('6877', 385451, 32000, 12.04, ['gold_plain'], { sellers: ['E:164'] }),
    upsellRow('6887', 299681, 54000, 5.54), upsellRow('6892', 115179, 48000, 2.39, ['gold_plain'], { sellers: ['E:175'] }),
    upsellRow('6894', 119284, 16000, 7.45), upsellRow('6911', 82489, 40000, 2.06, ['gold_plain'], { sellers: ['E:158'] }),
];
const upsellFixture = (kittyBill, upsellBills = OWNER_BILLS) => ({
    month: '2026-10', kittyBill, upsellBills,
    /* A ladder of its own: the month's plan is saved, so it is not worked out on last month's or on the template. */
    slabs: [{ head_slug: 'collection', tier: 1, threshold_pct: '90.00000000', rate: '1000.00000000', rate_type: 'flat', basis: 'own_target' }],
    salaries: OWNER_ROWS.map(([, code]) => code).filter((code, index, all) => all.indexOf(code) === index).map((code) => salaryRow(code, 1)),
});
const PAYMENT_READ = /FROM payments\.collections/;
/** scriptedEngine with the read of the payment rows answered from the fixture's `upsellBills` (rows, or an Error to
 *  throw). Each such read (its statement and its parameters) is collected into `reads`, and the text of every other
 *  statement into `others`; a caller passes both in when the payout is expected to be refused. */
const scriptedUpsellRun = async (fixture, reads = [], others = [], user = { role: 'admin' }) => {
    const run = await scriptedEngine(fixture, async () => {
        const scripted = pool.query;
        pool.query = async (sql, params = []) => {
            const text = String(sql?.text ?? sql);
            if (!PAYMENT_READ.test(text)) { others.push(text); return scripted(sql, params); }
            reads.push({ sql: text, params });
            if (fixture.upsellBills instanceof Error) throw fixture.upsellBills;
            const rows = fixture.upsellBills || [];
            return { rows: rows.map((row) => ({ ...row })), rowCount: rows.length };
        };
        try { return await service.computeIncentive({ month: fixture.month, user }); } finally { pool.query = scripted; }
    });
    return { ...run, reads, others };
};
/** A bill row of the head for one of the owner's bills: Gold Plain, sold by one RSO in showroom 1 on the 2nd. */
const upsellListed = (invno, amount, sls, multiple) => ({ invno, showroom: 'S1', date: '2026-10-02', bill_value: amount, sls_amount: sls, multiple,
    mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 });

test('ENGINE: by upsell every RSO of the month carries the new head - of the owner\'s ten rows 177 has three bills and 75, 164, 175 and 158 one bill and 25 each, 194 and 159 a head with no bill - read with ONE statement over the payment rows and the sale lines, the multiple bound as a parameter and the sale lines never read for their discounts', async () => {
    const run = await scriptedUpsellRun(upsellFixture(UPSELL_RULE));
    const { payout, by, reads, others } = run;
    assert.deepEqual([...by.keys()].sort(), ['E:158', 'E:159', 'E:164', 'E:175', 'E:177', 'E:194']);
    /* 177: bills 6851 (2.12 times), 6887 (5.54) and 6894 (7.45), each a Gold Plain bill: 3 x 25. The contract's own head. */
    assert.deepEqual(by.get('E:177').heads.kitty_bill, { ...NO_UPSELL_BILL, bills: 3, counts: { gold_plain: 3, antique: 0, diamond: 0 }, pay: { gold_plain: 75, antique: 0, diamond: 0 }, total: 75,
        list: [upsellListed('6851', 84930, 40000, 2.12), upsellListed('6887', 299681, 54000, 5.54), upsellListed('6894', 119284, 16000, 7.45)] });
    for (const [code, listed] of [[164, upsellListed('6877', 385451, 32000, 12.04)], [175, upsellListed('6892', 115179, 48000, 2.39)], [158, upsellListed('6911', 82489, 40000, 2.06)]]) {
        assert.deepEqual(by.get(`E:${code}`).heads.kitty_bill, { ...NO_UPSELL_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 },
            pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25, list: [listed] }, `E:${code}`);
    }
    /* 194's two bills and 159's one are once their SLS amount: no bill, and the head says so. */
    for (const code of [194, 159]) assert.deepEqual(by.get(`E:${code}`).heads.kitty_bill, NO_UPSELL_BILL, `E:${code}`);
    for (const row of payout.rows) {
        assert.deepEqual(Object.keys(row.heads), ['kitty_bill'], row.rso_key);
        assert.deepEqual(Object.keys(row.heads.kitty_bill), UPSELL_HEAD_KEYS, `${row.rso_key}: the contract's keys, in its order`);
        for (const key of ['min_share_pct', 'base']) assert.equal(key in row.heads.kitty_bill, false, `${row.rso_key}: ${key}`);
        for (const bill of row.heads.kitty_bill.list) assert.deepEqual(Object.keys(bill), UPSELL_ROW_KEYS, `${row.rso_key}: bill ${bill.invno}`);
    }
    /* A head like any other: in the base incentive that the scorecard then scales. */
    assert.deepEqual([177, 164, 175, 158, 194, 159].map((code) => by.get(`E:${code}`).base_incentive), [75, 25, 25, 25, 0, 0]);
    assert.equal(payout.base_grand_total, 150);
    assert.equal('plan_source' in payout, false, 'the month has a plan of its own');

    /* One statement. It reads the payment rows and the sale lines, a sale line counting at its final sale price as
       the released reader counts it; it reads no discount and no MRP. */
    assert.equal(reads.length, 1, 'one statement');
    const [{ sql, params }] = reads;
    assert.match(sql, /FROM payments\.collections/);
    assert.match(sql, /FROM sales\.transactions/);
    assert.equal(sql.split(FINAL_LINE_VALUE).length, 2, 'what a sale line counts for stands in it once');
    assert.ok(sql.includes(`${FINAL_LINE_VALUE} AS amt,`));
    assert.equal(/slsdisc|drawdisc|mrpwithtax/i.test(sql), false);
    /* The test is made in SQL, on the sums of the payment rows, against the multiple as a parameter. */
    assert.match(sql, /i\.sls_amount > 0 AND i\.invoice_amount > 0\s+AND i\.invoice_amount >= i\.sls_amount \* \$5::numeric/);
    assert.deepEqual(params, ['2026-10-01', 'gold-plain', 'diamond-jewellery', 'pjws', 2]);
    assert.equal(/sls_upsell/.test(sql), false, 'nothing the rule holds is placed into the statement');
    /* A bill whose sale lines add up to nothing or less sold nothing, whoever its return lines name: it is left out on
       the sum of ALL its lines, which is the bill value the discount-share reader leaves it out on. That sum is taken
       once and tested once, against 0, and measures nothing else: the bill is tested and shown on its invoice amount. */
    assert.match(sql, /SELECT showroom, invno, MAX\(branch_id\) AS branch_id, SUM\(amt\) AS sale_value,/);
    assert.match(sql, /WHERE s\.sellers IS NOT NULL AND s\.sale_value > 0\s+AND i\.sls_amount > 0/);
    assert.equal(sql.split('sale_value').length, 3, 'summed once, tested once');
    /* The discount-share reader is not sent, and an admin's own list of RSOs is the whole roster. */
    assert.equal(others.some((text) => /slsdisc/.test(text)), false);
    assert.equal(salaryReads(run), 1);

    /* Another month's multiple reaches the same statement as its parameter: 3, or 2.5 stored as typed text. */
    for (const [stored, bound] of [[3, 3], ['2.5', 2.5]]) {
        const other = await scriptedUpsellRun(upsellFixture(upsellRule({ min_multiple: stored })));
        assert.deepEqual([other.reads.length, other.reads[0].sql === sql, other.reads[0].params], [1, true, ['2026-10-01', 'gold-plain', 'diamond-jewellery', 'pjws', bound]]);
        assert.equal(other.by.get('E:177').heads.kitty_bill.min_multiple, bound);
    }
});

test('ENGINE: by upsell a bill\'s one amount is still shared between the RSOs who sold on it and nobody else - two get 12.50 each, one RSO beside a Floor Manager gets it all, a bill with no RSO pays nobody - at the rate of its mix, and a showroom manager sees the split the admin sees', async () => {
    /* 301 is an RSO of showroom 1 and 302 of showroom 2. 900 is a Floor Manager with a saved RSO salary row (paid by
       role: named under not_rso); 901 sold with no payout row at all. */
    const fixture = {
        ...upsellFixture(UPSELL_RULE, [
            upsellRow('2001', 100000, 10000, 10, ['gold_plain'], { sellers: ['E:301', 'E:302'] }),                      // 25 between two RSOs
            upsellRow('2002', 100000, 10000, 10, ['gold_plain'], { sellers: ['E:301', 'E:900'] }),                      // 25: a Floor Manager and one RSO
            upsellRow('2003', 100000, 10000, 10, ['diamond'], { sellers: ['E:900', 'E:901'] }),                          // 100: nobody who is an RSO of the month
            upsellRow('2004', 100000, 40000, 2.5, ['gold_plain', 'diamond'], { sellers: ['E:302'], branch_id: 2 }),     // Gold Plain + Diamond: paid as Gold Plain
            upsellRow('2005', 100000, 50000, 2, ['diamond'], { sellers: ['E:302'], branch_id: null, code: 'N18' }),     // Diamond only, exactly double
        ]),
        salaries: [salaryRow(301, 1), salaryRow(302, 2), salaryRow(900, 1)],
        roles: [{ emp_code: '900', role: 'floor_manager', is_active: true, staff_record: false }],
    };
    const as = (user) => scriptedUpsellRun(fixture, [], [], user);
    const admin = await as({ role: 'admin' });
    assert.deepEqual([...admin.by.keys()].sort(), ['E:301', 'E:302']);
    assert.deepEqual(admin.payout.not_rso.map((row) => [row.rso_key, row.role]), [['E:900', 'floor_manager']], 'the Floor Manager is paid by their role, not here');
    const half = { invno: '2001', showroom: 'S1', date: '2026-10-02', bill_value: 100000, sls_amount: 10000, multiple: 10, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 };
    /* 301: half of 2001 and the whole of 2002 (the Floor Manager is not counted, so the row carries no rsos) = 37.50. */
    assert.deepEqual(admin.by.get('E:301').heads.kitty_bill, { ...NO_UPSELL_BILL, bills: 2, counts: { gold_plain: 2, antique: 0, diamond: 0 }, pay: { gold_plain: 37.5, antique: 0, diamond: 0 }, total: 37.5,
        list: [half, { invno: '2002', showroom: 'S1', date: '2026-10-02', bill_value: 100000, sls_amount: 10000, multiple: 10, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 }] });
    /* 302: the other half of 2001, 2004 at the Gold Plain rate and the Diamond 2005 = 137.50. A bill whose rows
       resolved to no branch shows the code they carry. */
    assert.deepEqual(admin.by.get('E:302').heads.kitty_bill, { ...NO_UPSELL_BILL, bills: 3, counts: { gold_plain: 2, antique: 0, diamond: 1 }, pay: { gold_plain: 37.5, antique: 0, diamond: 100 }, total: 137.5,
        list: [half,
            { invno: '2004', showroom: 'S2', date: '2026-10-02', bill_value: 100000, sls_amount: 40000, multiple: 2.5, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, amount: 25 },
            { invno: '2005', showroom: 'N18', date: '2026-10-02', bill_value: 100000, sls_amount: 50000, multiple: 2, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 }] });
    /* Bill 2003 was sold by nobody who is an RSO of the month: nobody is paid for it. */
    assert.equal([...admin.by.values()].some((row) => row.heads.kitty_bill.list.some((bill) => bill.invno === '2003')), false);
    assert.deepEqual([admin.by.get('E:301').base_incentive, admin.by.get('E:302').base_incentive, admin.payout.base_grand_total], [37.5, 137.5, 175]);

    /* The manager of showroom 1 sees 301 only, with the half the admin sees: the split is worked out on the month's
       whole roster, which is read a second time for a viewer whose own list is one showroom's. An RSO's own login too. */
    const figures = (run, key) => [run.by.get(key).heads, run.by.get(key).base_incentive];
    const manager = await as({ role: 'branch_manager', branch_ids: [1] });
    assert.deepEqual([[...manager.by.keys()], figures(manager, 'E:301')], [['E:301'], figures(admin, 'E:301')]);
    const rso = await as({ role: 'user', emp_code: '302', branch_ids: [2] });
    assert.deepEqual([[...rso.by.keys()], figures(rso, 'E:302')], [['E:302'], figures(admin, 'E:302')]);
    assert.deepEqual([salaryReads(admin), salaryReads(manager), salaryReads(rso)], [1, 2, 1]);
    for (const seen of [admin, manager, rso]) assert.equal(seen.reads.length, 1, 'one statement, whoever is looking');
});

test('ENGINE: by upsell a read that fails, a payments table that is not there, a bill read without its sellers or a saved rule a save would refuse stops the payout and names the source - a refused rule sends no statement and never falls back to the discount share; a rule that is off reads nothing', async () => {
    const refused = (error) => {
        assert.deepEqual([error.status, error.code], [409, 'INCENTIVE_UNAVAILABLE']);
        assert.deepEqual(error.details.failed_sources.map((source) => [source.source, source.label]), [['kitty_bill_upsell', 'Kitty on bill (payment-wise collection and sale lines)']]);
        assert.match(error.message, /Could not read: Kitty on bill \(payment-wise collection and sale lines\)\./);
        assert.match(error.message, /nothing was saved/i);
        return true;
    };
    /* OWNER_DECISIONS batch 19: a failed read is never a ₹0. */
    await assert.rejects(scriptedUpsellRun(upsellFixture(UPSELL_RULE, Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' }))), refused);
    /* The payment rows are not an optional source: without their table there is no figure, which is not "no bills". */
    await assert.rejects(scriptedUpsellRun(upsellFixture(UPSELL_RULE, Object.assign(new Error('relation "payments.collections" does not exist'), { code: '42P01' }))), refused);
    await assert.rejects(scriptedUpsellRun(upsellFixture(UPSELL_RULE, Object.assign(new Error('column "sls" does not exist'), { code: '42703' }))), refused);
    /* A bill read without the list of who sold on it is a read gone wrong, never a bill that pays nobody. */
    await assert.rejects(scriptedUpsellRun(upsellFixture(UPSELL_RULE, [upsellRow('6851', 84930, 40000, 2.12, ['gold_plain'], { sellers: null })])), refused);

    /* A stored rule that could not have come through a save is not paid on a guess: not by upsell on a guessed
       multiple, and not on the discount share either. Nothing of it is placed into a statement; none is sent. */
    for (const over of [{ method: 'upsell' }, { method: 'SLS_UPSELL' }, { method: null }, { method: '' }, { method: 0 }, { method: 'sls_upsell; DROP TABLE payments.collections' },
        { min_multiple: 0 }, { min_multiple: -2 }, { min_multiple: '' }, { min_multiple: null }, { min_multiple: 'two' }, { min_multiple: '2; DROP TABLE payments.collections' },
        { amount_diamond: '' }, { others_as: 'count' }, { mix: null },
        /* A method that is not the one there is, on a rule that would pass as a discount-share rule. */
        { method: 'discount_share', min_share_pct: 50, base: 'final_price_with_tax' }]) {
        const reads = [], others = [];
        await assert.rejects(scriptedUpsellRun(upsellFixture(upsellRule(over)), reads, others), refused, JSON.stringify(over));
        assert.deepEqual(reads, [], `${JSON.stringify(over)}: no statement over the payment rows was sent`);
        assert.equal(others.some((text) => /slsdisc/.test(text)), false, `${JSON.stringify(over)}: nor the discount-share statement`);
    }

    /* Switched off: no head and no read. */
    const off = await scriptedUpsellRun(upsellFixture(upsellRule({ enabled: false })));
    assert.deepEqual([off.reads, Object.keys(off.by.get('E:177').heads), off.by.get('E:177').base_incentive, salaryReads(off)], [[], [], 0, 1]);
    assert.equal(off.others.some((text) => /slsdisc|payments\./.test(text)), false);
});

test('ENGINE: a month whose rule names no method is read as released - on the final sale price the released statement, to the character, on either base the released head, and not one statement over the payment rows; a month with no rule reads neither source', async () => {
    for (const [label, rule, lineValue, headKeys] of [
        ['a rule saved before 10-Oct-2026', OCT_BILL_RULE, FINAL_LINE_VALUE, BILL_HEAD_KEYS],
        ['a rule on the final sale price', ON_FINAL, FINAL_LINE_VALUE, BILL_HEAD_KEYS],
        ['a rule on MRP', ON_MRP, MRP_LINE_VALUE, BILL_HEAD_KEYS_ON_MRP],
    ]) {
        /* The month's payment rows hold the owner's six qualifying bills: they must not matter here. */
        const run = await scriptedUpsellRun({ ...billFixture(rule), upsellBills: OWNER_BILLS });
        assert.deepEqual(run.reads, [], `${label}: no statement over the payment rows`);
        assert.equal(run.others.some((text) => /payments\./.test(text)), false, label);
        const billReads = run.others.filter((text) => /slsdisc/.test(text));
        assert.equal(billReads.length, 1, `${label}: one pass over the sale lines`);
        assert.ok(billReads[0].includes(`${lineValue} AS amt,`), label);
        if (lineValue === FINAL_LINE_VALUE) assert.equal(statementDigest(billReads[0]), RELEASED_BILL_STATEMENT, `${label}: the statement the 9-Oct-2026 release sends, to the character`);
        /* The released head and the released figures: 487.50 for 301, 12.50 for 302, nothing for 303. */
        assert.deepEqual(run.payout.rows.map((row) => row.rso_key).sort(), ['E:301', 'E:302', 'E:303'], label);
        for (const row of run.payout.rows) {
            assert.deepEqual(Object.keys(row.heads.kitty_bill), headKeys, `${label}: ${row.rso_key}`);
            for (const key of ['method', 'min_multiple']) assert.equal(key in row.heads.kitty_bill, false, `${label}: ${row.rso_key} has no ${key}`);
            for (const bill of row.heads.kitty_bill.list) {
                assert.deepEqual(Object.keys(bill).filter((key) => key !== 'rsos'), ['invno', 'showroom', 'date', 'bill_value', 'kitty_amount', 'share_pct', 'mix', 'paid_as', 'rate', 'amount'], `${label}: bill ${bill.invno}`);
            }
        }
        assert.deepEqual([run.by.get('E:301').base_incentive, run.by.get('E:302').base_incentive, run.by.get('E:303').base_incentive, run.payout.base_grand_total], [487.5, 12.5, 0, 500], label);
    }
    /* No rule, or a discount-share rule that is off: neither source is read and there is no head. */
    for (const [label, rule] of [['never set', null], ['saved but off', { ...OCT_BILL_RULE, enabled: false }]]) {
        const run = await scriptedUpsellRun({ ...billFixture(rule), upsellBills: OWNER_BILLS });
        assert.deepEqual([run.reads, run.others.some((text) => /slsdisc|payments\./.test(text)), Object.keys(run.by.get('E:301').heads)], [[], false, []], label);
    }
});

test('ENGINE: a month whose own plan is not saved is worked out on last month\'s rule, method and all - by upsell it reads the payment rows and has the new head; on a rule from before the method it sends the released statement and has the released head', async () => {
    const lastMonth = (kittyBill) => ({ kittyBill, settings: { kitty_periods_count: 1 },
        slabs: [{ head_slug: 'collection', tier: 1, threshold_pct: '90.00000000', rate: '1000.00000000', rate_type: 'flat', basis: 'own_target' }] });
    /* October holds only the settings row the RSO targets import writes. Its payment rows hold the owner's first row,
       and its sale lines one bill the discount share would pay. */
    const october = (previous) => ({ month: '2026-10', settings: { kitty_periods_count: 1 }, previous, salaries: [salaryRow(177, 1)],
        upsellBills: [upsellRow('6851', 84930, 40000, 2.12)], bills: [billRow('74704', 80335.85, 70000, ['gold_plain'], { sellers: ['E:177'] })] });

    const inherited = await scriptedUpsellRun(october(lastMonth(upsellRule({ min_multiple: 2 }))));
    assert.equal(inherited.payout.plan_source, 'last_month');
    assert.deepEqual([inherited.reads.length, inherited.reads[0].params[4], inherited.others.some((text) => /slsdisc/.test(text))], [1, 2, false]);
    assert.deepEqual(inherited.by.get('E:177').heads.kitty_bill, { ...NO_UPSELL_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
        list: [upsellListed('6851', 84930, 40000, 2.12)] });
    assert.deepEqual(Object.keys(inherited.by.get('E:177').heads.kitty_bill), UPSELL_HEAD_KEYS);

    /* Last month's rule was saved before the method existed: the month is read as it always was. */
    const before = await scriptedUpsellRun(october(lastMonth(OCT_BILL_RULE)));
    assert.equal(before.payout.plan_source, 'last_month');
    assert.deepEqual([before.reads, before.others.filter((text) => /slsdisc/.test(text)).map(statementDigest)], [[], [RELEASED_BILL_STATEMENT]]);
    assert.deepEqual(before.by.get('E:177').heads.kitty_bill, { ...NO_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
        list: [{ invno: '74704', showroom: 'S1', date: '2026-10-03', bill_value: 80335.85, kitty_amount: 70000, share_pct: 87.13, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 }] });
    assert.deepEqual(Object.keys(before.by.get('E:177').heads.kitty_bill), BILL_HEAD_KEYS);
});

/* ── 9c. The same on real rows: payment rows AND sale lines, through the real statement ── */

/* The PostgreSQL fixture of this file has no payments schema: nothing read it before 10-Oct-2026. It is created here,
   from the repo's own definition, the first time a test below asks for it, so every test above runs on the database
   it always ran on. */
let paymentsSchema = null;
const paymentsReady = () => (paymentsSchema ||= (async () => {
    await pool.query(await fs.readFile(new URL('../db/payments-schema.sql', import.meta.url), 'utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS payments.collections_fixture PARTITION OF payments.collections DEFAULT');
})());
let paymentDocs = 0;
/** One Payment-Wise Collection row of a bill: its invoice amount and the SLS amount paid on it (the other payment
 *  modes play no part in the rule). */
const paymentRow = (month, { invno, amount, sls = null, day = '02', branch = 1, code = 'A', rso = null }) => pool.query(
    `INSERT INTO payments.collections (invoice_date, code, invoice_no, doc_id, rso_name, invoice_amt, sls, _branch_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [`${month}-${day}`, code, invno, `DOC-${++paymentDocs}`, rso, amount, sls, branch]);
/** Save the month's rule as a Super admin and work the month out: the payout, the statements that read the payment
 *  rows, those that read the sale lines for the discount share, and an RSO's row and Kitty on bill head. */
const upsellUnder = async (month, rule) => {
    await ok(saveIncentive, { user: superAdmin, body: { month, config: billPlan(rule) } });
    const run = await recording(() => withEngines(() => computeIncentive({ month, user: admin })));
    const row = (code) => run.result.rows.find((r) => r.rso_key === `E:${code}`);
    return { payout: run.result, paymentReads: run.statements.filter((sql) => PAYMENT_READ.test(sql)), discountReads: run.statements.filter((sql) => /slsdisc/.test(sql)),
        row, head: (code) => row(code)?.heads.kitty_bill };
};

test('PG: Kitty on bill by upsell - the owner\'s ten rows of showroom CHK through the real statement: six are twice their SLS amount or more, 177 is paid three bills and 75, 164, 175 and 158 one bill and 25 each, 194 and 159 nothing; at a multiple of 3 only 6877, 6887 and 6894 remain; scaled by the scorecard, and the finalized snapshot keeps the head', { skip }, async () => {
    const month = '2008-10';
    await paymentsReady();
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,active_since) VALUES (31,'CHK','Synthetic CHK',TRUE,'2000-01-01')`);
    const codes = [177, 194, 164, 175, 159, 158];
    await ok(saveRso, { body: { month, rows: codes.map((code) => ({ emp_code: String(code), rso_name: `Synthetic RSO ${code}`, branch_id: 31, salary: 10000, heads: [] })) } });
    const saved = await ok(saveIncentive, { user: superAdmin, body: { month, config: billPlan(upsellRule()) } });
    assert.deepEqual(saved.kittyBill, upsellRule(), 'GET returns the rule as stored');
    const stored = await storedBillRule(month);
    assert.deepEqual(stored, upsellRule());
    assert.deepEqual(Object.keys(stored).sort(), [...UPSELL_RULE_KEYS].sort(), 'no share and no base is stored');
    assert.deepEqual(Object.keys(saved.settings).sort(), Object.keys(SETTINGS).sort(), 'the rule is not inside the Kitty settings');
    /* The scorecard reads fine, scores nothing and pays 90% to everyone. */
    await neutralScoring(month);
    await pool.query(`INSERT INTO targets.score_payout_slabs (scheme_id, staff_class, tier, up_to_pct, payout_pct)
        SELECT id, 'rso', 1, NULL, 90 FROM targets.schemes WHERE period_month = $1::date`, [`${month}-01`]);
    /* Each bill: its Payment-Wise Collection row, and one Gold Plain sale line sold by the RSO named. */
    for (const [invno, rso, amount, sls] of OWNER_ROWS) {
        await paymentRow(month, { invno, amount, sls, branch: 31, code: 'CHK', rso: `SYNTH-${rso}` });
        await billLine(month, { invno, category: 'gold-plain', amount, day: '02', branch: 31, code: 'CHK', rso: `SYNTH-${rso}` });
    }

    const listed = (invno, amount, sls, multiple) => ({ invno, showroom: 'CHK', date: `${month}-02`, bill_value: amount, sls_amount: sls, multiple,
        mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 });
    const one = (bill) => ({ ...NO_UPSELL_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25, list: [bill] });
    const { result: payout, statements } = await recording(() => withEngines(() => computeIncentive({ month, user: admin })));
    const by = new Map(payout.rows.map((r) => [r.rso_key, r]));
    assert.deepEqual([...by.keys()].sort(), codes.map((code) => `E:${code}`).sort());
    /* 177: 84,930 on 40,000 (2.12 times), 2,99,681 on 54,000 (5.54) and 1,19,284 on 16,000 (7.45). Not 62,254 on 62,254. */
    assert.deepEqual(by.get('E:177').heads.kitty_bill, { ...NO_UPSELL_BILL, bills: 3, counts: { gold_plain: 3, antique: 0, diamond: 0 }, pay: { gold_plain: 75, antique: 0, diamond: 0 }, total: 75,
        list: [listed('6851', 84930, 40000, 2.12), listed('6887', 299681, 54000, 5.54), listed('6894', 119284, 16000, 7.45)] });
    assert.deepEqual(Object.keys(by.get('E:177').heads.kitty_bill), UPSELL_HEAD_KEYS);
    assert.deepEqual(by.get('E:164').heads.kitty_bill, one(listed('6877', 385451, 32000, 12.04)));
    assert.deepEqual(by.get('E:175').heads.kitty_bill, one(listed('6892', 115179, 48000, 2.39)));
    assert.deepEqual(by.get('E:158').heads.kitty_bill, one(listed('6911', 82489, 40000, 2.06)));
    /* 194 (54,321 on 54,321; 47,554 on 47,554) and 159 (1,20,522 on 1,20,000): a head with no bill. */
    assert.deepEqual(by.get('E:194').heads.kitty_bill, NO_UPSELL_BILL);
    assert.deepEqual(by.get('E:159').heads.kitty_bill, NO_UPSELL_BILL);
    /* A head like any other: in the base incentive, then scaled by the scorecard's 90%. */
    assert.deepEqual(codes.map((code) => [by.get(`E:${code}`).base_incentive, by.get(`E:${code}`).payout_pct, by.get(`E:${code}`).total]),
        [[75, 90, 67.5], [0, 90, 0], [25, 90, 22.5], [25, 90, 22.5], [0, 90, 0], [25, 90, 22.5]]);
    assert.equal(payout.grandTotal, 135);
    assert.equal('plan_source' in payout, false, 'the month has its own saved plan');
    for (const row of payout.rows) headsReconcile(row, row.rso_key);
    assert.equal(statements.filter((sql) => PAYMENT_READ.test(sql)).length, 1, 'one statement over the payment rows and the sale lines');
    assert.equal(statements.some((sql) => /slsdisc/.test(sql)), false, 'the discount-share statement is not sent');

    /* The multiple is the month's own number: at 3 only 6877 (12.04), 6887 (5.54) and 6894 (7.45) remain. */
    const atThree = await upsellUnder(month, upsellRule({ min_multiple: 3 }));
    assert.deepEqual(codes.map((code) => [atThree.head(code).bills, atThree.head(code).min_multiple, atThree.head(code).list.map((row) => row.invno)]),
        [[2, 3, ['6887', '6894']], [0, 3, []], [1, 3, ['6877']], [0, 3, []], [0, 3, []], [0, 3, []]]);
    assert.equal(atThree.payout.grandTotal, 67.5);
    /* Bill 6892 is 2.3995 times its SLS amount, shown cut to 2.39 and never rounded up to 2.40. At a multiple of 2.4
       it is not paid; at 2.3995 it is, exactly on it. */
    assert.deepEqual((await upsellUnder(month, upsellRule({ min_multiple: 2.4 }))).head(175).list, []);
    assert.deepEqual((await upsellUnder(month, upsellRule({ min_multiple: 2.3995 }))).head(175).list.map((row) => [row.invno, row.multiple]), [['6892', 2.39]]);
    /* Switched off, the rule stays stored and nothing is read or paid. */
    const off = await upsellUnder(month, upsellRule({ enabled: false }));
    assert.deepEqual([off.head(177), off.paymentReads, off.discountReads, (await storedBillRule(month)).enabled], [undefined, [], [], false]);

    /* Back at 2, the month-end snapshot stores each head whole: the saved payout shows the same bills. */
    const live = await upsellUnder(month, upsellRule());
    assert.deepEqual(live.payout.rows.map((r) => [r.rso_key, r.heads]).sort(), payout.rows.map((r) => [r.rso_key, r.heads]).sort());
    const run = await withEngines(() => finalizeIncentive({ month, user: admin, reason: 'Synthetic finalize', sourceRef: 'test' }));
    assert.deepEqual([run.finalized, run.count, run.grandTotal], [true, 6, 135]);
    const snapshot = await loadIncentivePayout({ month, user: admin });
    assert.equal(snapshot.finalized, true);
    for (const row of snapshot.rows) assert.deepEqual(row.heads, by.get(row.rso_key).heads, `${row.rso_key}: the snapshot keeps the head`);
});

test('PG: by upsell the test is made on the sums of a bill\'s payment rows, exactly - twice is in and a paisa short is out, no SLS never qualifies, a missing invoice amount leaves the bill out - and the bill is one number in one showroom in the month, on both sides; its rate and its RSOs come from its sale lines, and a bill with no sale line or no seller pays nobody', { skip }, async () => {
    const month = '2008-12';
    await paymentsReady();
    /* 301 and 302 are RSOs. 193 has a saved RSO salary row too, and is a Floor Manager today: paid by role, not an RSO of the month. */
    await pool.query(`INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id) VALUES
        ('193','Synthetic FM U','fm193@example.invalid','x','floor_manager',1)`);
    await ok(saveRso, { body: { month, rows: [[301, 1], [302, 2], [193, 1]].map(([code, branch_id]) => ({ emp_code: String(code), rso_name: `Synthetic RSO ${code}`, branch_id, salary: 10000, heads: [] })) } });
    await neutralScoring(month);
    const pay = (invno, amount, sls, extra = {}) => paymentRow(month, { invno, amount, sls, ...extra });
    const line = (invno, category, amount, extra = {}) => billLine(month, { invno, category, amount, day: '02', ...extra });
    const B = { branch: 2, code: 'B' };

    /* U01: 1,00,000 on an SLS of 50,000 is exactly twice: in. The same bill number in showroom B, and in the next
       month, is another bill: with the payment rows of either added to it, U01 would be under twice (1.6 times, 1.1
       times), and with next month's sale line it would be 302's bill too. */
    await pay('U01', 100000, 50000); await line('U01', 'gold-plain', 100000);
    await pay('U01', 60000, 50000, B); await line('U01', 'gold-plain', 60000, { ...B, rso: 'SYNTH-302' });
    await paymentRow('2009-01', { invno: 'U01', amount: 10000, sls: 50000 });
    await billLine('2009-01', { invno: 'U01', category: 'diamond-jewellery', amount: 10000, day: '02', rso: 'SYNTH-302' });
    /* U02: one paisa short of twice (1.99 times): out. */
    await pay('U02', 99999.99, 50000); await line('U02', 'gold-plain', 99999.99);
    /* U03, U04: no SLS on the bill, as 0 and as a blank: never, whatever the invoice amount. U23: nor a negative SLS. */
    await pay('U03', 500000, 0); await line('U03', 'gold-plain', 500000);
    await pay('U04', 500000, null); await line('U04', 'gold-plain', 500000);
    await pay('U23', 100000, -20000); await line('U23', 'gold-plain', 100000);
    /* U05: two payment rows, 1,00,000 with an SLS of 40,000 and then -30,000: 70,000 on 40,000 is 1.75 times: out.
       U06: the second row is -10,000: 90,000 on 40,000 is 2.25 times: in, dated the earlier of its rows. */
    await pay('U05', 100000, 40000); await pay('U05', -30000, null, { day: '09' }); await line('U05', 'gold-plain', 70000);
    await pay('U06', 100000, 40000, { day: '04' }); await pay('U06', -10000, null, { day: '09' }); await line('U06', 'gold-plain', 90000, { day: '04' });
    /* U22: the SLS amount is summed too: 1,00,000 on 20,000 + 40,000 is 1.66 times: out. U22B: 1,50,000 on 60,000 over two rows is 2.5 times: in. */
    await pay('U22', 100000, 20000); await pay('U22', 0, 40000, { day: '03' }); await line('U22', 'gold-plain', 100000);
    await pay('U22B', 100000, 30000); await pay('U22B', 50000, 30000, { day: '03' }); await line('U22B', 'gold-plain', 150000);
    /* U07: one of its payment rows has no invoice amount. A missing figure is not 0: the bill is left out (read as 0 it would be 10 times). */
    await pay('U07', 100000, 10000); await pay('U07', null, 0, { day: '03' }); await line('U07', 'gold-plain', 100000);
    /* U08: no sale line in the month (its line is dated the month before): no category and no RSO, nobody.
       U09: sold by nobody with an emp code: nobody. U12: sold by 777, who has no payout row this month: nobody. */
    await pay('U08', 100000, 10000); await billLine('2008-11', { invno: 'U08', category: 'gold-plain', amount: 100000, day: '30' });
    await pay('U09', 100000, 10000); await line('U09', 'gold-plain', 100000, { rso: 'WALK IN' });
    await pay('U12', 100000, 10000); await line('U12', 'gold-plain', 100000, { rso: 'SYNTH-777' });
    /* U10: two RSOs on the bill, 12.50 each. U11: the Floor Manager and one RSO, the RSO gets the whole 25. */
    await pay('U10', 100000, 10000); await line('U10', 'gold-plain', 60000, { tag: 'S-1' }); await line('U10', 'gold-plain', 40000, { rso: 'SYNTH-302', tag: 'S-2' });
    await pay('U11', 100000, 10000); await line('U11', 'gold-plain', 60000, { rso: 'SYNTH-193', tag: 'F-1' }); await line('U11', 'gold-plain', 40000, { tag: 'F-2' });
    /* U13: Gold Plain + Diamond is paid as Gold Plain. U14: Diamond only, 100. U15: Antique with an Others item, which is not counted: 50. */
    await pay('U13', 100000, 10000); await line('U13', 'gold-plain', 60000); await line('U13', 'diamond-jewellery', 40000);
    await pay('U14', 100000, 10000); await line('U14', 'diamond-jewellery', 100000);
    await pay('U15', 100000, 10000); await line('U15', 'pjws', 70000); await line('U15', 'others', 30000);
    /* U16: under twice in showroom A (1.8 times), 20 times in showroom B, where 302 sold a Diamond piece on it. Merged
       they would read 4.83 times with two sellers and two categories. B's bill is 302's alone, at the Diamond rate. */
    await pay('U16', 90000, 50000); await line('U16', 'gold-plain', 90000);
    await pay('U16', 200000, 10000, B); await line('U16', 'diamond-jewellery', 200000, { ...B, rso: 'SYNTH-302' });
    /* U17: the owner's draw bill of the morning of 10-Oct-2026, 10,336 on an SLS of 10,000 (1.03 times): out. */
    await pay('U17', 10336, 10000); await line('U17', 'gold-plain', 10336);
    /* U18: payment rows that resolved to no branch meet their sale lines through the showroom code, trimmed and
       upper-cased. The same bill number under another such code is another bill: there it is 1.11 times, and 302
       sold it, so read as one bill with the first it would pay 302 as well. */
    await pay('U18', 90000, 30000, { branch: null, code: ' new ' }); await line('U18', 'pjws', 90000, { branch: null, code: 'NEW' });
    await pay('U18', 10000, 9000, { branch: null, code: 'OLD' }); await line('U18', 'gold-plain', 10000, { branch: null, code: 'old', rso: 'SYNTH-302' });
    /* Rows and lines with a blank bill number are not a bill: pooled, these would meet as one of 2,00,000 on 20,000. */
    await pay('   ', 100000, 10000); await pay(null, 100000, 10000, { day: '03' });
    await line('', 'gold-plain', 100000, { tag: 'BLANK-1' }); await line('   ', 'gold-plain', 100000, { tag: 'BLANK-2' });
    /* U20: the bill number is trimmed on both sides, whichever side carries the spaces. */
    await pay(' U20 ', 100000, 10000); await line('U20 ', 'gold-plain', 100000);
    /* U21: 301 sold a Diamond piece on it; 302 sold a Gold Plain piece that came back in the month. A returned piece
       takes its value back out of who sold it and of the items on the bill: a Diamond bill, 301's alone. */
    await pay('U21', 60000, 10000); await line('U21', 'diamond-jewellery', 60000, { tag: 'B-1' });
    await line('U21', 'gold-plain', 40000, { rso: 'SYNTH-302', tag: 'B-2' }); await line('U21', 'gold-plain', -40000, { rso: 'SYNTH-302', tag: 'B-2', qty: -1, day: '09' });

    const run = await upsellUnder(month, upsellRule());
    assert.deepEqual(run.payout.rows.map((r) => r.rso_key).sort(), ['E:301', 'E:302']);
    assert.deepEqual(run.payout.not_rso.map((r) => [r.rso_key, r.role]), [['E:193', 'floor_manager']]);
    const paid = (invno, amount, sls, multiple, mix, paidAs, rate, extra = {}) => ({ invno, showroom: 'A', date: `${month}-02`, bill_value: amount, sls_amount: sls, multiple,
        mix, paid_as: paidAs, rate, amount: rate, ...extra });
    /* 301: Gold Plain U01, U11, U13, U20, U22B, U06 and half of U10 = 162.50; Antique U15 and U18 = 100; Diamond U14 and U21 = 200: 462.50. */
    assert.deepEqual(run.head(301), { bills: 11, method: 'sls_upsell', min_multiple: 2, counts: { gold_plain: 7, antique: 2, diamond: 2 }, amounts: BILL_AMOUNTS,
        pay: { gold_plain: 162.5, antique: 100, diamond: 200 }, total: 462.5,
        list: [
            paid('U01', 100000, 50000, 2, 'gold_plain', 'gold_plain', 25),
            paid('U10', 100000, 10000, 10, 'gold_plain', 'gold_plain', 25, { rsos: 2, amount: 12.5 }),
            paid('U11', 100000, 10000, 10, 'gold_plain', 'gold_plain', 25),
            paid('U13', 100000, 10000, 10, 'gold_plain+diamond', 'gold_plain', 25),
            paid('U14', 100000, 10000, 10, 'diamond', 'diamond', 100),
            paid('U15', 100000, 10000, 10, 'antique', 'antique', 50),
            paid('U18', 90000, 30000, 3, 'antique', 'antique', 50, { showroom: 'NEW' }),
            paid('U20', 100000, 10000, 10, 'gold_plain', 'gold_plain', 25),
            paid('U21', 60000, 10000, 6, 'diamond', 'diamond', 100),
            paid('U22B', 150000, 60000, 2.5, 'gold_plain', 'gold_plain', 25),
            paid('U06', 90000, 40000, 2.25, 'gold_plain', 'gold_plain', 25, { date: `${month}-04` }),      // listed by date, then bill number
        ] });
    /* 302: the other half of U10, and showroom B's U16 alone. Nothing for B's U01 (1.2 times) or for the piece that came back on U21. */
    assert.deepEqual(run.head(302), { bills: 2, method: 'sls_upsell', min_multiple: 2, counts: { gold_plain: 1, antique: 0, diamond: 1 }, amounts: BILL_AMOUNTS,
        pay: { gold_plain: 12.5, antique: 0, diamond: 100 }, total: 112.5,
        list: [
            paid('U10', 100000, 10000, 10, 'gold_plain', 'gold_plain', 25, { rsos: 2, amount: 12.5 }),
            paid('U16', 200000, 10000, 20, 'diamond', 'diamond', 100, { showroom: 'B' }),
        ] });
    assert.deepEqual([run.row(301).base_incentive, run.row(301).total, run.row(302).base_incentive, run.row(302).total, run.payout.grandTotal], [462.5, 462.5, 112.5, 112.5, 575]);
    headsReconcile(run.row(301), 'E:301'); headsReconcile(run.row(302), 'E:302');
    assert.deepEqual([run.paymentReads.length, run.discountReads.length], [1, 0], 'one statement, and the sale lines are not read for their discounts');

    /* Others items counted as Gold Plain: U15 becomes Gold Plain + Antique, still paid as Antique in the owner's table. */
    const counted = (await upsellUnder(month, upsellRule({ others_as: 'gold_plain' }))).head(301);
    assert.deepEqual(counted.list.find((row) => row.invno === 'U15'), paid('U15', 100000, 10000, 10, 'gold_plain+antique', 'antique', 50));
    assert.equal(counted.total, 462.5);
    /* At a multiple of 1.99, U02 is in too; at 1.75, U05 as well, exactly on it; U22 (1.66) and U16 in showroom A stay as they are. */
    const lower = (await upsellUnder(month, upsellRule({ min_multiple: 1.99 }))).head(301);
    assert.deepEqual([lower.bills, lower.list.find((row) => row.invno === 'U02')], [12, paid('U02', 99999.99, 50000, 1.99, 'gold_plain', 'gold_plain', 25)]);
    const lowest = (await upsellUnder(month, upsellRule({ min_multiple: 1.75 }))).head(301);
    assert.deepEqual([lowest.bills, lowest.list.filter((row) => ['U05', 'U16', 'U22'].includes(row.invno)).map((row) => [row.invno, row.bill_value, row.sls_amount, row.multiple, row.date])],
        [14, [['U05', 70000, 40000, 1.75, `${month}-02`], ['U16', 90000, 50000, 1.8, `${month}-02`]]]);
});

test('PG: by upsell a bill whose pieces all came back in the month pays nobody, as it never did on the discount share - whether the return line carries its seller\'s name, another\'s or none, and although its payment row still stands - while a bill only part of which came back is tested and shown on the invoice amount of its payment rows', { skip }, async () => {
    const month = '2009-06';
    await paymentsReady();
    await ok(saveRso, { body: { month, rows: [301, 302].map((code) => ({ emp_code: String(code), rso_name: `Synthetic RSO ${code}`, branch_id: 1, salary: 10000, heads: [] })) } });
    await neutralScoring(month);
    const line = (invno, category, amount, extra = {}) => billLine(month, { invno, category, amount, day: '02', ...extra });
    /* W01 to W05: one Diamond piece of 84,930 sold by 301 on the 2nd with an SLS discount of 60,000, and a payment row
       of 84,930 of which 40,000 was paid by SLS (2.12 times). A payment row is not known to change when a piece comes
       back, so it stands on all five. On W01 nothing came back. */
    for (const invno of ['W01', 'W02', 'W03', 'W04', 'W05']) {
        await paymentRow(month, { invno, amount: 84930, sls: 40000 });
        await line(invno, 'diamond-jewellery', 84930, { sls: 60000, tag: `${invno}-D` });
    }
    /* On the other four the piece came back on the 9th, on a line that does not repeat the discount. W02: under 301's
       own name, so 301's lines add up to 0 and the bill has no seller. W03: under 302's name. W04: under no name.
       W05: under 302's name, at more than it was sold at. On these three 301 is still a seller, for the return is not
       set against 301's lines; but the bill's lines add up to nothing (W05: to less), so nothing was sold on it and
       it has no category. Paid, each would be 25 to 301: the Gold Plain rate, which a bill with no main category gets. */
    const back = (invno, amount, rso) => line(invno, 'diamond-jewellery', amount, { rso, tag: `${invno}-D`, qty: -1, day: '09' });
    await back('W02', -84930, 'SYNTH-301'); await back('W03', -84930, 'SYNTH-302'); await back('W04', -84930, ''); await back('W05', -85000, 'SYNTH-302');
    /* W06: two Gold Plain pieces sold by 302, 70,000 and 30,000 (this one with an SLS discount of 20,000), and a
       payment row of 1,00,000 of which 40,000 was paid by SLS. The 70,000 piece came back on the 12th: 30,000 is left. */
    await paymentRow(month, { invno: 'W06', amount: 100000, sls: 40000 });
    await line('W06', 'gold-plain', 70000, { rso: 'SYNTH-302', tag: 'W06-1' }); await line('W06', 'gold-plain', 30000, { rso: 'SYNTH-302', sls: 20000, tag: 'W06-2' });
    await line('W06', 'gold-plain', -70000, { rso: 'SYNTH-302', tag: 'W06-1', qty: -1, day: '12' });

    /* On the discount share, as the month was read before 10-Oct-2026 midday: the Kitty discount is above 0 on all
       six, and only W01 (70.64%) and W06 are bills, the two whose value is above 0. A piece that came back takes its
       value out of the bill there: W06 is a bill of 30,000, with 20,000 of Kitty. */
    const before = await billsUnder(month, ON_FINAL);
    assert.deepEqual(before.head(301), { ...NO_BILL, bills: 1, counts: { gold_plain: 0, antique: 0, diamond: 1 }, pay: { gold_plain: 0, antique: 0, diamond: 100 }, total: 100,
        list: [{ invno: 'W01', showroom: 'A', date: `${month}-02`, bill_value: 84930, kitty_amount: 60000, share_pct: 70.64, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 }] });
    assert.deepEqual(before.head(302), { ...NO_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
        list: [{ invno: 'W06', showroom: 'A', date: `${month}-02`, bill_value: 30000, kitty_amount: 20000, share_pct: 66.66, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 }] });

    /* By upsell the same two are bills, and the four whose piece came back still pay nobody: not 301, who sold it,
       and not 302, whose name is on a return. W06 is tested and shown on its invoice amount as its payment row gives
       it, 1,00,000 (2.5 times), not on what is left of its sale lines (30,000: 0.75 times). */
    const run = await upsellUnder(month, upsellRule());
    assert.deepEqual(run.payout.rows.map((r) => r.rso_key).sort(), ['E:301', 'E:302']);
    assert.deepEqual(run.head(301), { ...NO_UPSELL_BILL, bills: 1, counts: { gold_plain: 0, antique: 0, diamond: 1 }, pay: { gold_plain: 0, antique: 0, diamond: 100 }, total: 100,
        list: [{ invno: 'W01', showroom: 'A', date: `${month}-02`, bill_value: 84930, sls_amount: 40000, multiple: 2.12, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 }] });
    assert.deepEqual(run.head(302), { ...NO_UPSELL_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
        list: [{ invno: 'W06', showroom: 'A', date: `${month}-02`, bill_value: 100000, sls_amount: 40000, multiple: 2.5, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 }] });
    assert.deepEqual([run.row(301).base_incentive, run.row(301).total, run.row(302).base_incentive, run.row(302).total, run.payout.grandTotal], [100, 100, 25, 25, 125]);
    headsReconcile(run.row(301), 'E:301'); headsReconcile(run.row(302), 'E:302');
    assert.deepEqual([run.paymentReads.length, run.discountReads.length], [1, 0], 'one statement, and the sale lines are not read for their discounts');
});

test('PG: a month saved on the discount share stays on it, statement and all, whatever its payment rows hold, until a Super admin saves the rule again; that save moves it to upsell, from MRP as October 2026 stands, and a page from before can no longer put it back', { skip }, async () => {
    const month = '2009-03';
    await paymentsReady();
    await ok(saveRso, { body: { month, rows: [{ emp_code: '301', rso_name: 'Synthetic RSO 301', branch_id: 1, salary: 10000, heads: [] }] } });
    await neutralScoring(month);
    /* V01: the owner's draw bill of the morning. MRP 80,335.85, Draw discount 70,000, final sale price 10,336, of
       which 10,000 was paid by SLS. V02: the owner's first row of the midday, 84,930 with 40,000 paid by SLS, no discount. */
    await pricedLine(month, { invno: 'V01', category: 'gold-plain', mrp: 80335.85, amount: 10336, draw: 70000 });
    await paymentRow(month, { invno: 'V01', amount: 10336, sls: 10000, day: '03' });
    await pricedLine(month, { invno: 'V02', category: 'gold-plain', mrp: 84930, amount: 84930 });
    await paymentRow(month, { invno: 'V02', amount: 84930, sls: 40000, day: '03' });
    const stateOf = async (rule) => {
        const run = await upsellUnder(month, rule);
        return { head: run.head(301), total: run.payout.grandTotal, paymentReads: run.paymentReads, discountReads: run.discountReads };
    };

    /* As October 2026 was saved on 10-Oct-2026 in the morning: the discount share on MRP. V01 reads 87.13% and is paid; V02 has no Kitty discount. */
    const onMrp = await stateOf(ON_MRP);
    assert.deepEqual(onMrp.head, { bills: 1, min_share_pct: 50, base: 'mrp_with_tax', counts: { gold_plain: 1, antique: 0, diamond: 0 }, amounts: BILL_AMOUNTS,
        pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25, list: [billListed(month, 'V01', 80335.85, 70000, 87.13, 'gold_plain', 'gold_plain', 25)] });
    assert.deepEqual([onMrp.paymentReads, onMrp.discountReads.length, onMrp.discountReads[0].includes(`${MRP_LINE_VALUE} AS amt,`)], [[], 1, true]);
    /* On the final sale price, named or as the 9-Oct-2026 release stored it: the released statement, to the character, and the released head. */
    const onFinal = await stateOf(ON_FINAL);
    assert.deepEqual(onFinal.head, { ...NO_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
        list: [billListed(month, 'V01', 10336, 70000, 677.24, 'gold_plain', 'gold_plain', 25)] });
    assert.deepEqual([onFinal.paymentReads, onFinal.discountReads.map(statementDigest)], [[], [RELEASED_BILL_STATEMENT]]);
    await pool.query(`UPDATE targets.incentive_settings t SET kitty_bill = t.kitty_bill - 'base'::text
        FROM targets.schemes m WHERE m.id = t.scheme_id AND m.period_month = $1::date`, [`${month}-01`]);
    const before = await recording(() => withEngines(() => computeIncentive({ month, user: admin })));
    assert.deepEqual(before.result.rows[0].heads.kitty_bill, onFinal.head);
    assert.deepEqual([before.statements.filter((sql) => PAYMENT_READ.test(sql)), before.statements.filter((sql) => /slsdisc/.test(sql)).map(statementDigest)], [[], [RELEASED_BILL_STATEMENT]]);

    /* The Super admin opens Edit and saves on the new screen. From MRP, as October stands: the save is taken (a rule
       by upsell has no base to have left out), and the stored rule is the new one whole, with no share and no base. */
    assert.deepEqual((await stateOf(ON_MRP)).head, onMrp.head);
    const moved = await stateOf(upsellRule());
    assert.deepEqual(await storedBillRule(month), upsellRule());
    /* V02 is 2.12 times its SLS amount and is paid; the draw bill, 1.03 times, no longer is. */
    assert.deepEqual(moved.head, { ...NO_UPSELL_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
        list: [{ invno: 'V02', showroom: 'A', date: `${month}-03`, bill_value: 84930, sls_amount: 40000, multiple: 2.12, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 }] });
    assert.deepEqual([moved.paymentReads.length, moved.discountReads], [1, []]);

    /* A page loaded before the release still holds the old rule. Its save, a Super admin's or an admin's, would put
       the month back on the discount share: refused, the rule stays. */
    for (const user of [superAdmin, admin]) {
        for (const old of [ON_MRP, ON_FINAL, OCT_BILL_RULE]) {
            const reply = await call(saveIncentive, { user, body: { month, config: billPlan({ ...old, mix: { ...old.mix } }) } });
            assert.deepEqual([reply.status, reply.body], [422, { message: 'Load the saved configuration before saving.', code: 'CONFIG_NOT_LOADED' }], `${user.role}: ${old.base}`);
        }
    }
    assert.deepEqual(await storedBillRule(month), upsellRule());
    const still = await recording(() => withEngines(() => computeIncentive({ month, user: admin })));
    assert.deepEqual(still.result.rows[0].heads.kitty_bill, moved.head);
});

/* ═════ 10. Owner 10-Oct-2026 afternoon: the rule in the owner's formula, and a bill is one showroom code + bill number ═════
   "muje upsell pr dena h ab yaha (Invoice_Amt-SLS)/Invoice_Amt: if Value Get
   >=50% usko dena h 25,50,100 wala samjhe ab ye final h", and then:
   "(Invoice_Amt − SLS) ÷ Invoice_Amt ≥ 50% → ₹25 / ₹50 / ₹100. aap ye lgao or
   haa bill number or showroom code ko mila k ek unique id bnana fir
   calculation krna kyoki chk me bhi bill number 6085 hoga to dlk me bhi".
   Two things change, and only these two.
   The rule is entered, stored, tested and shown as an upsell %: (invoice
   amount − SLS amount) ÷ invoice amount, at the month's `min_upsell_pct` or
   more. At the owner's 50 that is the test a multiple of 2 makes, so the same
   six of the owner's ten rows qualify. A rule saved by the release of that
   midday holds `min_multiple` and no `min_upsell_pct`: it stays a rule by
   multiple, tested, paid and shown as section 9 has it, until a Super admin
   saves the rule again.
   And a bill is one showroom CODE + bill number, on its payment rows and on
   its sale lines alike, for a rule by upsell % and for one by multiple: the
   showroom of a row is the code of the branch its _branch_id names, and the
   row's own code where that names none.
   10a needs no database and 10b runs on the scripted pool, so both always
   run; 10c is the real statement on real rows. */
const PCT_RULE = Object.freeze({
    enabled: true, method: 'sls_upsell', min_upsell_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: OCT_BILL_RULE.mix, others_as: 'ignore',
});
const pctRule = (over = {}) => ({ ...PCT_RULE, mix: { ...PCT_RULE.mix }, ...over });
const PCT_RULE_KEYS = ['enabled', 'method', 'min_upsell_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as'];
const PCT_HEAD_KEYS = ['bills', 'method', 'min_upsell_pct', 'counts', 'amounts', 'pay', 'total', 'list'];
const PCT_ROW_KEYS = ['invno', 'showroom', 'date', 'bill_value', 'sls_amount', 'upsell_pct', 'mix', 'paid_as', 'rate', 'amount'];
/* The head of an RSO with no part in any bill, under the rule above. */
const NO_PCT_BILL = { bills: 0, method: 'sls_upsell', min_upsell_pct: 50, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: BILL_AMOUNTS,
    pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [] };
/* The two fixed texts by which the statement of a rule by upsell % differs from that of a rule by multiple: the test
   a bill is put to, and the figure its row shows. */
const PCT_TEST = '(i.invoice_amount - i.sls_amount) * 100 >= i.invoice_amount * $5::numeric';
const MULTIPLE_TEST = 'i.invoice_amount >= i.sls_amount * $5::numeric';
const PCT_SHOWN = 'TRUNC((i.invoice_amount - i.sls_amount) * 100 / NULLIF(i.invoice_amount, 0), 2)::float AS upsell_pct';
const MULTIPLE_SHOWN = 'TRUNC(i.invoice_amount / NULLIF(i.sls_amount, 0), 2)::float AS multiple';

/* ── 10a. The rule and the head, as plain values ── */

test('a rule by upsell that holds a minimum upsell % is a rule by upsell % - stored with its eight keys in the contract\'s order and with no multiple, share or base; a % that is not a number, not above 0 or not below 100 is refused naming the field; a rule that holds both figures is one by upsell %; a rule by upsell without the key is still one by multiple, checked and stored as released', () => {
    const lists = { settings: {}, slabs: {}, tagBonuses: [], gates: [], specialTags: [] };
    const read = (kittyBill) => validateRsoIncentivePayload({ ...lists, kittyBill });
    const refusedOn = (field, message, extra = {}) => (error) => {
        assert.deepEqual([error.status, error.code, error.details, error.message], [400, 'INVALID_TARGET_INPUT', { list: 'kittyBill', ...extra, field }, message]);
        return true;
    };
    /* As the page sends it since 10-Oct-2026 afternoon. */
    const sent = read(pctRule());
    assert.deepEqual(sent.kittyBill, pctRule());
    assert.deepEqual(Object.keys(sent.kittyBill), PCT_RULE_KEYS, 'the eight keys of the contract, in its order');
    /* Numbers as typed text, on only when literally true, keys the server does not know. A multiple, a share and a base
       that come with it are not asked for and not stored, whatever they hold. */
    const typed = read(pctRule({ enabled: 'true', min_upsell_pct: ' 33.33 ', amount_diamond: '100', min_multiple: '', min_share_pct: '', base: 'mrp', note: 'x',
        mix: { ...PCT_RULE.mix, 'diamond+others': 'diamond' } }));
    assert.deepEqual(typed.kittyBill, pctRule({ enabled: false, min_upsell_pct: 33.33 }));
    assert.deepEqual(Object.keys(typed.kittyBill), PCT_RULE_KEYS);
    assert.deepEqual(read(typed.kittyBill).kittyBill, typed.kittyBill, 'a stored rule passes the same check unchanged');
    /* A rule that holds both figures (no release stores one) is a rule by upsell %: the multiple is dropped, valid or not. */
    for (const multiple of [2, 3, '2', 0, 'x', null]) {
        const both = read(pctRule({ min_multiple: multiple, min_share_pct: 50, base: 'mrp_with_tax' }));
        assert.deepEqual(both.kittyBill, pctRule(), String(multiple));
        assert.deepEqual(Object.keys(both.kittyBill), PCT_RULE_KEYS, String(multiple));
    }
    /* Switched off, the rule keeps its method and its % like its amounts. */
    assert.deepEqual(read(pctRule({ enabled: false, min_upsell_pct: 60 })).kittyBill, pctRule({ enabled: false, min_upsell_pct: 60 }));

    /* The %: a number, the blank and the null refused like every other figure of the rule. */
    for (const pct of ['', '  ', null, 'half', '50%', true, Number.NaN, {}]) {
        assert.throws(() => read(pctRule({ min_upsell_pct: pct })), refusedOn('min_upsell_pct', 'Kitty on bill: minimum upsell % must be a number.'), String(pct));
    }
    /* Above 0. */
    for (const pct of [0, '0', -5, '-0.01']) {
        assert.throws(() => read(pctRule({ min_upsell_pct: pct })), refusedOn('min_upsell_pct', 'Kitty on bill: minimum upsell % must be more than 0.'), String(pct));
    }
    /* Below 100: an upsell of 100% cannot happen on a bill that has an SLS amount. */
    for (const pct of [100, '100', 100.01, 150, 999999]) {
        assert.throws(() => read(pctRule({ min_upsell_pct: pct })), refusedOn('min_upsell_pct', 'Kitty on bill: minimum upsell % must be less than 100.'), String(pct));
    }
    /* Its numeric limit is the one the multiple and the share have. */
    assert.throws(() => read(pctRule({ min_upsell_pct: 1e6 })), refusedOn('min_upsell_pct', 'Kitty on bill: minimum upsell % is too large.'));
    assert.deepEqual([0.01, 33.33, 33.34, 99.99, '99.99999999'].map((pct) => read(pctRule({ min_upsell_pct: pct })).kittyBill.min_upsell_pct), [0.01, 33.33, 33.34, 99.99, 99.99999999],
        'any number above 0 and below 100 is the Super admin\'s to choose, and it is stored as typed: nothing is worked out of it');
    /* The key is there, so the rule is one by upsell %: a blank or a null in it is refused on the %, with a valid
       multiple beside it too. It is never read as a rule by multiple. */
    for (const pct of ['', null]) {
        assert.throws(() => read(pctRule({ min_upsell_pct: pct, min_multiple: 2 })), refusedOn('min_upsell_pct', 'Kitty on bill: minimum upsell % must be a number.'), String(pct));
        assert.throws(() => read(upsellRule({ min_upsell_pct: pct })), refusedOn('min_upsell_pct', 'Kitty on bill: minimum upsell % must be a number.'), String(pct));
    }
    /* The method is checked first, as released. */
    for (const method of ['SLS_UPSELL', 'upsell', '', null, 0]) {
        assert.throws(() => read(pctRule({ method })), refusedOn('method', 'Kitty on bill: the method must be sls_upsell.'), JSON.stringify(method));
        assert.throws(() => read(pctRule({ method, min_upsell_pct: '' })), refusedOn('method', 'Kitty on bill: the method must be sls_upsell.'), JSON.stringify(method));
    }
    /* The amounts, the table and the Others choice are checked as on every other rule. */
    assert.throws(() => read(pctRule({ amount_diamond: '' })), refusedOn('amount_diamond', 'Kitty on bill: Diamond bill amount must be a number.'));
    assert.throws(() => read(pctRule({ amount_antique: -1 })), refusedOn('amount_antique', 'Kitty on bill: Antique bill amount cannot be negative.'));
    assert.throws(() => read(pctRule({ mix: null })), refusedOn('mix', 'Kitty on bill: the table of which rate a bill gets is missing.'));
    const { 'diamond+antique': _pair, ...sixMixes } = PCT_RULE.mix;
    assert.throws(() => read(pctRule({ mix: sixMixes })), refusedOn('mix', 'Kitty on bill: choose the rate for a Diamond + Antique bill.', { mix: 'diamond+antique' }));
    assert.throws(() => read(pctRule({ others_as: 'count' })), refusedOn('others_as', 'Kitty on bill: Others items must be ignore or gold_plain.'));

    /* Without the key (a page loaded before that afternoon's release) the rule is one by multiple, checked and
       stored exactly as the release of that midday did: its multiple is asked for, and its eight keys are that release's. */
    for (const released of [read(upsellRule()), read(upsellRule({ min_upsell_pct: undefined }))]) {
        assert.deepEqual(released.kittyBill, upsellRule());
        assert.deepEqual(Object.keys(released.kittyBill), UPSELL_RULE_KEYS);
    }
    const { min_multiple: _multiple, ...noMultiple } = upsellRule();
    assert.throws(() => read(noMultiple), refusedOn('min_multiple', 'Kitty on bill: minimum bill ÷ SLS must be a number.'));
    /* Without a method the % is a key the server does not know: a discount-share rule, checked and stored as before. */
    const discount = read({ ...OCT_BILL_RULE, min_upsell_pct: 50 });
    assert.deepEqual(discount.kittyBill, { ...OCT_BILL_RULE, mix: { ...OCT_BILL_RULE.mix }, base: 'final_price_with_tax' });
    assert.deepEqual(Object.keys(discount.kittyBill), BILL_RULE_KEYS);
    assert.deepEqual(read({ ...ON_MRP, min_upsell_pct: '' }).kittyBill, { ...ON_MRP, mix: { ...ON_MRP.mix } });
});

test('the Kitty on bill head of a month by upsell % is the contract\'s head, key for key - the minimum upsell % where a rule by multiple has its multiple, and on each row the bill\'s upsell % where that one says how many times over the bill is; it has none of the keys of a multiple or of the discount share, an RSO with no bill carries it too, and the head of a month still on a multiple is the released head whatever its bills carry', () => {
    const bill = (invno, amount, sls, pct, list = ['gold_plain'], extra = {}) => ({ invno, branch_id: 1, code: 'CHK', date: '2026-10-02',
        bill_value: amount, sls_amount: sls, upsell_pct: pct, present: itemsOf(list), sellers: ['E:177'], rsos: 1, ...extra });
    /* RSO 177's three bills of the owner's ten rows, as the payout contract prints them. */
    const head = kittyBillHead([bill('6894', 119284, 16000, 86.58), bill('6851', 84930, 40000, 52.9), bill('6887', 299681, 54000, 81.98)], PCT_RULE);
    assert.deepEqual(head, {
        bills: 3, method: 'sls_upsell', min_upsell_pct: 50,
        counts: { gold_plain: 3, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
        pay: { gold_plain: 75, antique: 0, diamond: 0 }, total: 75,
        list: [
            { invno: '6851', showroom: 'CHK', date: '2026-10-02', bill_value: 84930, sls_amount: 40000, upsell_pct: 52.9, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 },
            { invno: '6887', showroom: 'CHK', date: '2026-10-02', bill_value: 299681, sls_amount: 54000, upsell_pct: 81.98, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 },
            { invno: '6894', showroom: 'CHK', date: '2026-10-02', bill_value: 119284, sls_amount: 16000, upsell_pct: 86.58, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 },
        ],
    });
    assert.deepEqual(Object.keys(head), PCT_HEAD_KEYS, 'in the contract\'s order');
    for (const row of head.list) assert.deepEqual(Object.keys(row), PCT_ROW_KEYS, row.invno);
    /* Nothing of a multiple or of the discount share is on it. */
    for (const key of ['min_multiple', 'min_share_pct', 'base']) assert.equal(key in head, false, key);
    for (const key of ['multiple', 'kitty_amount', 'share_pct', 'shared']) assert.equal(head.list.some((row) => key in row), false, key);

    /* No qualifying bill is a head that says so, on the month's % and rates. */
    assert.deepEqual(kittyBillHead([], PCT_RULE), NO_PCT_BILL);
    assert.deepEqual(Object.keys(kittyBillHead([], PCT_RULE)), PCT_HEAD_KEYS);
    /* The % is the month's own number, read as a number however it is stored. */
    assert.deepEqual([kittyBillHead([], { ...PCT_RULE, min_upsell_pct: 60 }).min_upsell_pct, kittyBillHead([], { ...PCT_RULE, min_upsell_pct: '33.33' }).min_upsell_pct], [60, 33.33]);
    /* A rule that holds both figures is one by upsell %, and so is its head. */
    assert.deepEqual(kittyBillHead([], { ...PCT_RULE, min_multiple: 2 }), NO_PCT_BILL);

    /* A month still on a multiple has the head the midday release gave it, and a month on the discount share its own,
       key for key, although a bill here carries every figure there is. */
    const every = { ...bill('6851', 84930, 40000, 52.9), multiple: 2.12, kitty_amount: 60000, share_pct: 70.64 };
    assert.deepEqual(kittyBillHead([every], UPSELL_RULE), { ...NO_UPSELL_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
        list: [{ invno: '6851', showroom: 'CHK', date: '2026-10-02', bill_value: 84930, sls_amount: 40000, multiple: 2.12, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 }] });
    assert.deepEqual(Object.keys(kittyBillHead([every], UPSELL_RULE)), UPSELL_HEAD_KEYS);
    assert.deepEqual(Object.keys(kittyBillHead([every], UPSELL_RULE).list[0]), UPSELL_ROW_KEYS);
    assert.deepEqual(kittyBillHead([every], OCT_BILL_RULE).list[0],
        { invno: '6851', showroom: 'CHK', date: '2026-10-02', bill_value: 84930, kitty_amount: 60000, share_pct: 70.64, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 });
    assert.deepEqual(Object.keys(kittyBillHead([every], OCT_BILL_RULE)), BILL_HEAD_KEYS);
    assert.deepEqual(kittyBillHead([every], PCT_RULE).list[0],
        { invno: '6851', showroom: 'CHK', date: '2026-10-02', bill_value: 84930, sls_amount: 40000, upsell_pct: 52.9, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 });

    /* Which rate, the split and the rounding are the ones every rule has. Two RSOs on a Gold Plain bill: 12.50 each,
       the row saying between how many, right before the part. A Gold Plain + Diamond bill is paid as Gold Plain, a
       Diamond bill 100. */
    const mixed = kittyBillHead([bill('7001', 100000, 10000, 90, ['gold_plain'], { rsos: 2 }), bill('7002', 100000, 10000, 90, ['gold_plain', 'diamond']),
        bill('7003', 100000, 10000, 90, ['diamond'])], PCT_RULE);
    assert.deepEqual(mixed.list.map((row) => [row.invno, row.mix, row.paid_as, row.rate, row.rsos, row.amount]), [
        ['7001', 'gold_plain', 'gold_plain', 25, 2, 12.5], ['7002', 'gold_plain+diamond', 'gold_plain', 25, undefined, 25], ['7003', 'diamond', 'diamond', 100, undefined, 100]]);
    assert.deepEqual(Object.keys(mixed.list[0]), ['invno', 'showroom', 'date', 'bill_value', 'sls_amount', 'upsell_pct', 'mix', 'paid_as', 'rate', 'rsos', 'amount']);
    assert.deepEqual([mixed.bills, mixed.counts, mixed.pay, mixed.total], [3, { gold_plain: 2, antique: 0, diamond: 1 }, { gold_plain: 37.5, antique: 0, diamond: 100 }, 137.5]);
    /* 103 bills: all 103 are counted and paid, 100 are listed, and only then does the head say how many are not. */
    const many = kittyBillHead(Array.from({ length: 103 }, (_, index) => bill(String(8000 + index), 100000, 10000, 90, ['diamond'])), PCT_RULE);
    assert.deepEqual([many.bills, many.counts.diamond, many.pay.diamond, many.total, many.list.length, many.list_more], [103, 103, 10300, 10300, 100, 3]);
    assert.deepEqual(Object.keys(many), [...PCT_HEAD_KEYS, 'list_more']);
});

/* ── 10b. The same through computeIncentive, on the scripted pool ── */

/** One bill as the statement by upsell % answers it: its invoice amount, the SLS amount paid on it and its upsell %
 *  (cut to 2 decimals), the items on it and the emp codes who sold on it. */
const pctRow = (invno, amount, sls, pct, items = ['gold_plain'], extra = {}) => ({ branch_id: 1, code: 'CHK', invno, bill_date: '2026-10-02',
    bill_value: amount, sls_amount: sls, upsell_pct: pct,
    has_gold_plain: items.includes('gold_plain'), has_diamond: items.includes('diamond'), has_antique: items.includes('antique'), has_others: items.includes('others'),
    sellers: ['E:177'], ...extra });
/* What the statement answers of the owner's ten rows at 50%: the six that qualify, each with the owner's own figure.
   6874, 6875 and 6881 are an upsell of 0% and 6895 one of 0.43%: not rows. */
const OWNER_PCT_BILLS = [
    pctRow('6851', 84930, 40000, 52.9), pctRow('6877', 385451, 32000, 91.69, ['gold_plain'], { sellers: ['E:164'] }),
    pctRow('6887', 299681, 54000, 81.98), pctRow('6892', 115179, 48000, 58.32, ['gold_plain'], { sellers: ['E:175'] }),
    pctRow('6894', 119284, 16000, 86.58), pctRow('6911', 82489, 40000, 51.5, ['gold_plain'], { sellers: ['E:158'] }),
];
/** A bill row of the head for one of the owner's bills: Gold Plain, sold by one RSO in showroom 1 on the 2nd. */
const pctListed = (invno, amount, sls, pct) => ({ invno, showroom: 'S1', date: '2026-10-02', bill_value: amount, sls_amount: sls, upsell_pct: pct,
    mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 });

test('ENGINE: by upsell % every RSO of the month carries the head of the contract - of the owner\'s ten rows 177 has three bills and 75, 164, 175 and 158 one bill and 25 each, 194 and 159 a head with no bill - read with ONE statement whose test is (invoice - SLS) x 100 >= invoice x the %, the % bound as a parameter as it is stored; the statement of a month by multiple differs from it by the test and the figure shown and by nothing else, and both make a bill of one showroom code + bill number', async () => {
    const run = await scriptedUpsellRun(upsellFixture(PCT_RULE, OWNER_PCT_BILLS));
    const { payout, by, reads, others } = run;
    assert.deepEqual([...by.keys()].sort(), ['E:158', 'E:159', 'E:164', 'E:175', 'E:177', 'E:194']);
    /* 177: bills 6851 (52.90%), 6887 (81.98%) and 6894 (86.58%), each a Gold Plain bill: 3 x 25. The contract's own head. */
    assert.deepEqual(by.get('E:177').heads.kitty_bill, { ...NO_PCT_BILL, bills: 3, counts: { gold_plain: 3, antique: 0, diamond: 0 }, pay: { gold_plain: 75, antique: 0, diamond: 0 }, total: 75,
        list: [pctListed('6851', 84930, 40000, 52.9), pctListed('6887', 299681, 54000, 81.98), pctListed('6894', 119284, 16000, 86.58)] });
    for (const [code, listed] of [[164, pctListed('6877', 385451, 32000, 91.69)], [175, pctListed('6892', 115179, 48000, 58.32)], [158, pctListed('6911', 82489, 40000, 51.5)]]) {
        assert.deepEqual(by.get(`E:${code}`).heads.kitty_bill, { ...NO_PCT_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 },
            pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25, list: [listed] }, `E:${code}`);
    }
    /* 194's two bills and 159's one are an upsell of 0% and of 0.43%: no bill, and the head says so. */
    for (const code of [194, 159]) assert.deepEqual(by.get(`E:${code}`).heads.kitty_bill, NO_PCT_BILL, `E:${code}`);
    for (const row of payout.rows) {
        assert.deepEqual(Object.keys(row.heads), ['kitty_bill'], row.rso_key);
        assert.deepEqual(Object.keys(row.heads.kitty_bill), PCT_HEAD_KEYS, `${row.rso_key}: the contract's keys, in its order`);
        for (const key of ['min_multiple', 'min_share_pct', 'base']) assert.equal(key in row.heads.kitty_bill, false, `${row.rso_key}: ${key}`);
        for (const bill of row.heads.kitty_bill.list) assert.deepEqual(Object.keys(bill), PCT_ROW_KEYS, `${row.rso_key}: bill ${bill.invno}`);
    }
    /* A head like any other: in the base incentive that the scorecard then scales. The same six bills as by a multiple of 2. */
    assert.deepEqual([177, 164, 175, 158, 194, 159].map((code) => by.get(`E:${code}`).base_incentive), [75, 25, 25, 25, 0, 0]);
    assert.equal(payout.base_grand_total, 150);

    /* One statement over the payment rows and the sale lines. Its test is the owner's formula with the division
       multiplied out, on the sums of the payment rows, against the % as a parameter; a bill with no SLS amount is
       still out, and so is one with no invoice amount. */
    assert.equal(reads.length, 1, 'one statement');
    const [{ sql, params }] = reads;
    assert.match(sql, /FROM payments\.collections/);
    assert.match(sql, /FROM sales\.transactions/);
    assert.match(sql, /WHERE s\.sellers IS NOT NULL AND s\.sale_value > 0\s+AND i\.sls_amount > 0 AND i\.invoice_amount > 0\s+AND \(i\.invoice_amount - i\.sls_amount\) \* 100 >= i\.invoice_amount \* \$5::numeric$/);
    assert.deepEqual(params, ['2026-10-01', 'gold-plain', 'diamond-jewellery', 'pjws', 50]);
    /* What a row shows is cut in SQL, never rounded, and never worked out here. */
    assert.ok(sql.includes(`${PCT_SHOWN},`));
    assert.equal(sql.split('$5').length, 2, 'the % stands in the statement once, in the test');
    /* Nothing the rule holds is placed into the statement, and a sale line is read as the midday release read it. */
    assert.equal(/sls_upsell|min_upsell_pct|min_multiple|multiple/.test(sql), false);
    assert.equal(sql.split(FINAL_LINE_VALUE).length, 2, 'what a sale line counts for stands in it once');
    assert.equal(/slsdisc|drawdisc|mrpwithtax/i.test(sql), false);
    assert.equal(others.some((text) => /slsdisc/.test(text)), false, 'the discount-share reader is not sent');
    assert.equal(salaryReads(run), 1);

    /* Another month's % reaches the same statement as its parameter, as it is stored: nothing is subtracted from 100
       or divided here, where a double would move the boundary. 33.33 and 33.34 are the two sides of 1,50,000 on 1,00,000. */
    for (const [stored, bound] of [[60, 60], ['33.33', 33.33], [33.34, 33.34], [99.99, 99.99], [0.01, 0.01]]) {
        const other = await scriptedUpsellRun(upsellFixture(pctRule({ min_upsell_pct: stored }), OWNER_PCT_BILLS));
        assert.deepEqual([other.reads.length, other.reads[0].sql === sql, other.reads[0].params], [1, true, ['2026-10-01', 'gold-plain', 'diamond-jewellery', 'pjws', bound]], String(stored));
        assert.equal(other.by.get('E:177').heads.kitty_bill.min_upsell_pct, bound);
    }
    /* A rule that holds both figures is read by upsell %, on its %: the multiple beside it takes no part. */
    const both = await scriptedUpsellRun(upsellFixture(pctRule({ min_multiple: 3 }), OWNER_PCT_BILLS));
    assert.deepEqual([both.reads.length, both.reads[0].sql === sql, both.reads[0].params[4]], [1, true, 50]);
    assert.deepEqual(both.by.get('E:177').heads.kitty_bill, by.get('E:177').heads.kitty_bill);

    /* A month still on a multiple: the same statement but for the two fixed texts, with the multiple as its parameter. */
    const byMultiple = await scriptedUpsellRun(upsellFixture(UPSELL_RULE));
    const released = byMultiple.reads[0];
    assert.equal(released.sql, sql.replace(PCT_TEST, () => MULTIPLE_TEST).replace(PCT_SHOWN, () => MULTIPLE_SHOWN));
    assert.notEqual(released.sql, sql);
    assert.deepEqual(released.params, ['2026-10-01', 'gold-plain', 'diamond-jewellery', 'pjws', 2]);
    assert.equal(/upsell_pct/.test(released.sql), false);
    assert.deepEqual(Object.keys(byMultiple.by.get('E:177').heads.kitty_bill), UPSELL_HEAD_KEYS);

    /* The unique id of a bill, for both: the showroom is the code of the row's branch, else the row's own code,
       trimmed and upper-cased, read through a HISTORICAL join on each side; each side is grouped by showroom + bill
       number, a row with no showroom takes no part, and the two sides meet where both parts are equal. */
    for (const text of [sql, released.sql]) {
        assert.ok(text.includes('SELECT UPPER(BTRIM(COALESCE(b.code, p.code))) AS showroom, p.branch_id, p.invno,'), 'the showroom of a payment row');
        assert.ok(text.includes('SELECT UPPER(BTRIM(COALESCE(b.code, l.code))) AS showroom, l.branch_id, l.invno,'), 'the showroom of a sale line');
        assert.deepEqual(text.match(/-- HISTORICAL:[^\n]*\n\s*LEFT JOIN core\.branches b ON b\.id = [pl]\.branch_id/g).map((join) => join.slice(-11)), ['p.branch_id', 'l.branch_id']);
        assert.equal(text.split('core.branches').length, 3, 'two joins, each marked');
        assert.equal(/is_active/i.test(text), false, 'a HISTORICAL join does not filter');
        assert.match(text, /SELECT showroom, invno, MAX\(branch_id\) AS branch_id, MIN\(invoice_date\) AS first_day,/);
        assert.match(text, /FROM paid\s+WHERE showroom <> ''\s+GROUP BY showroom, invno\s/);
        assert.match(text, /FROM line\s+WHERE showroom <> ''\s+GROUP BY showroom, invno, emp\s/);
        assert.match(text, /FROM seller\s+GROUP BY showroom, invno\s/);
        assert.match(text, /JOIN sold s ON s\.showroom = i\.showroom AND s\.invno = i\.invno\s+WHERE/);
        assert.equal(/IS NOT DISTINCT FROM|code_key/.test(text), false, 'nothing of the branch-id key is left');
        /* The bill's code is the showroom, and its branch id the one its payment rows carry, else its sale lines. */
        assert.match(text, /SELECT COALESCE\(i\.branch_id, s\.branch_id\) AS branch_id, i\.showroom AS code, i\.invno,/);
    }
});

test('ENGINE: by upsell % a read that fails, a payments table that is not there, a bill read without its sellers or a saved rule a save would refuse stops the payout and names the source - a refused rule sends no statement and is never paid on a multiple or on the discount share instead; a rule that is off reads nothing', async () => {
    const refused = (error) => {
        assert.deepEqual([error.status, error.code], [409, 'INCENTIVE_UNAVAILABLE']);
        assert.deepEqual(error.details.failed_sources.map((source) => [source.source, source.label]), [['kitty_bill_upsell', 'Kitty on bill (payment-wise collection and sale lines)']]);
        assert.match(error.message, /Could not read: Kitty on bill \(payment-wise collection and sale lines\)\./);
        assert.match(error.message, /nothing was saved/i);
        return true;
    };
    /* OWNER_DECISIONS batch 19: a failed read is never a ₹0. */
    await assert.rejects(scriptedUpsellRun(upsellFixture(PCT_RULE, Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' }))), refused);
    /* The payment rows are not an optional source, and neither is the branch table the showroom codes come from. */
    await assert.rejects(scriptedUpsellRun(upsellFixture(PCT_RULE, Object.assign(new Error('relation "payments.collections" does not exist'), { code: '42P01' }))), refused);
    await assert.rejects(scriptedUpsellRun(upsellFixture(PCT_RULE, Object.assign(new Error('relation "core.branches" does not exist'), { code: '42P01' }))), refused);
    await assert.rejects(scriptedUpsellRun(upsellFixture(PCT_RULE, Object.assign(new Error('column "sls" does not exist'), { code: '42703' }))), refused);
    await assert.rejects(scriptedUpsellRun(upsellFixture(PCT_RULE, [pctRow('6851', 84930, 40000, 52.9, ['gold_plain'], { sellers: null })])), refused);

    /* A stored rule that could not have come through a save is not paid on a guess. A % a save would refuse stops
       the payout although a multiple a save would take stands beside it: the rule is one by upsell %, and is never
       read by its multiple. Nothing of it is placed into a statement; none is sent. */
    for (const over of [{ min_upsell_pct: 0 }, { min_upsell_pct: -5 }, { min_upsell_pct: 100 }, { min_upsell_pct: 150 }, { min_upsell_pct: '' }, { min_upsell_pct: null },
        { min_upsell_pct: 'half' }, { min_upsell_pct: '50; DROP TABLE payments.collections' },
        { min_upsell_pct: null, min_multiple: 2 }, { min_upsell_pct: '', min_multiple: 2 }, { min_upsell_pct: 100, min_multiple: 2 }, { min_upsell_pct: 0, min_share_pct: 50, base: 'final_price_with_tax' },
        { method: 'upsell' }, { method: null }, { amount_diamond: '' }, { others_as: 'count' }, { mix: null }]) {
        const reads = [], others = [];
        await assert.rejects(scriptedUpsellRun(upsellFixture(pctRule(over), OWNER_PCT_BILLS), reads, others), refused, JSON.stringify(over));
        assert.deepEqual(reads, [], `${JSON.stringify(over)}: no statement over the payment rows was sent`);
        assert.equal(others.some((text) => /slsdisc/.test(text)), false, `${JSON.stringify(over)}: nor the discount-share statement`);
    }

    /* Switched off: no head and no read. */
    const off = await scriptedUpsellRun(upsellFixture(pctRule({ enabled: false }), OWNER_PCT_BILLS));
    assert.deepEqual([off.reads, Object.keys(off.by.get('E:177').heads), off.by.get('E:177').base_incentive, salaryReads(off)], [[], [], 0, 1]);
    assert.equal(off.others.some((text) => /slsdisc|payments\./.test(text)), false);
});

test('ENGINE: a month whose own plan is not saved is worked out on last month\'s rule, whatever shape it was saved in - by upsell % it sends the statement by upsell % with last month\'s % and has the head of the contract; on a multiple it sends the statement by multiple and has the released head', async () => {
    const lastMonth = (kittyBill) => ({ kittyBill, settings: { kitty_periods_count: 1 },
        slabs: [{ head_slug: 'collection', tier: 1, threshold_pct: '90.00000000', rate: '1000.00000000', rate_type: 'flat', basis: 'own_target' }] });
    /* October holds only the settings row the RSO targets import writes. */
    const october = (previous, upsellBills) => ({ month: '2026-10', settings: { kitty_periods_count: 1 }, previous, salaries: [salaryRow(177, 1)], upsellBills });

    const inherited = await scriptedUpsellRun(october(lastMonth(pctRule({ min_upsell_pct: 60 })), [pctRow('6887', 299681, 54000, 81.98)]));
    assert.equal(inherited.payout.plan_source, 'last_month');
    assert.deepEqual([inherited.reads.length, inherited.reads[0].params[4], inherited.reads[0].sql.includes(PCT_TEST), inherited.others.some((text) => /slsdisc/.test(text))], [1, 60, true, false]);
    assert.deepEqual(inherited.by.get('E:177').heads.kitty_bill, { ...NO_PCT_BILL, min_upsell_pct: 60, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
        list: [pctListed('6887', 299681, 54000, 81.98)] });
    assert.deepEqual(Object.keys(inherited.by.get('E:177').heads.kitty_bill), PCT_HEAD_KEYS);

    /* Last month's rule was saved by the midday release, on a multiple of 3: the month is read and shown as that release did. */
    const onMultiple = await scriptedUpsellRun(october(lastMonth(upsellRule({ min_multiple: 3 })), [upsellRow('6887', 299681, 54000, 5.54)]));
    assert.equal(onMultiple.payout.plan_source, 'last_month');
    assert.deepEqual([onMultiple.reads.length, onMultiple.reads[0].params[4], onMultiple.reads[0].sql.includes(MULTIPLE_TEST), onMultiple.reads[0].sql.includes(PCT_TEST)], [1, 3, true, false]);
    assert.deepEqual(onMultiple.by.get('E:177').heads.kitty_bill, { ...NO_UPSELL_BILL, min_multiple: 3, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25,
        list: [upsellListed('6887', 299681, 54000, 5.54)] });
    assert.deepEqual(Object.keys(onMultiple.by.get('E:177').heads.kitty_bill), UPSELL_HEAD_KEYS);
});

/* ── 10c. The same on real rows: payment rows AND sale lines, through the real statement ── */

/* Showrooms CHK and DLK, the owner's own two. CHK is the showroom section 9c made; each is made here only if it is not there. */
const ownerShowrooms = () => pool.query(`INSERT INTO core.branches(id,code,name,is_active,active_since) VALUES
    (31,'CHK','Synthetic CHK',TRUE,'2000-01-01'), (32,'DLK','Synthetic DLK',TRUE,'2000-01-01') ON CONFLICT DO NOTHING`);

test('PG: Kitty on bill by upsell % - the owner\'s ten rows of showroom CHK through the real statement: six have an upsell of 50% or more and read the owner\'s own figures, cut and never rounded; 177 is paid three bills and 75, 164, 175 and 158 one bill and 25 each, 194 and 159 nothing; at 60% only 6877, 6887 and 6894 remain; scaled by the scorecard, and the finalized snapshot keeps the head', { skip }, async () => {
    const month = '2011-10';
    await paymentsReady();
    await ownerShowrooms();
    const codes = [177, 194, 164, 175, 159, 158];
    await ok(saveRso, { body: { month, rows: codes.map((code) => ({ emp_code: String(code), rso_name: `Synthetic RSO ${code}`, branch_id: 31, salary: 10000, heads: [] })) } });
    const saved = await ok(saveIncentive, { user: superAdmin, body: { month, config: billPlan(pctRule()) } });
    assert.deepEqual(saved.kittyBill, pctRule(), 'GET returns the rule as stored');
    const stored = await storedBillRule(month);
    assert.deepEqual(stored, pctRule());
    assert.deepEqual(Object.keys(stored).sort(), [...PCT_RULE_KEYS].sort(), 'no multiple, no share and no base is stored');
    assert.deepEqual(Object.keys(saved.settings).sort(), Object.keys(SETTINGS).sort(), 'the rule is not inside the Kitty settings');
    /* The scorecard reads fine, scores nothing and pays 90% to everyone. */
    await neutralScoring(month);
    await pool.query(`INSERT INTO targets.score_payout_slabs (scheme_id, staff_class, tier, up_to_pct, payout_pct)
        SELECT id, 'rso', 1, NULL, 90 FROM targets.schemes WHERE period_month = $1::date`, [`${month}-01`]);
    /* Each bill: its Payment-Wise Collection row, and one Gold Plain sale line sold by the RSO named. */
    for (const [invno, rso, amount, sls] of OWNER_ROWS) {
        await paymentRow(month, { invno, amount, sls, branch: 31, code: 'CHK', rso: `SYNTH-${rso}` });
        await billLine(month, { invno, category: 'gold-plain', amount, day: '02', branch: 31, code: 'CHK', rso: `SYNTH-${rso}` });
    }

    const listed = (invno, amount, sls, pct) => ({ invno, showroom: 'CHK', date: `${month}-02`, bill_value: amount, sls_amount: sls, upsell_pct: pct,
        mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 });
    const one = (bill) => ({ ...NO_PCT_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 25, antique: 0, diamond: 0 }, total: 25, list: [bill] });
    const { result: payout, statements } = await recording(() => withEngines(() => computeIncentive({ month, user: admin })));
    const by = new Map(payout.rows.map((r) => [r.rso_key, r]));
    assert.deepEqual([...by.keys()].sort(), codes.map((code) => `E:${code}`).sort());
    /* 177: an upsell of 44,930 on 84,930 (52.90%), of 2,45,681 on 2,99,681 (81.98%) and of 1,03,284 on 1,19,284 (86.58%). Not 0 on 62,254. */
    assert.deepEqual(by.get('E:177').heads.kitty_bill, { ...NO_PCT_BILL, bills: 3, counts: { gold_plain: 3, antique: 0, diamond: 0 }, pay: { gold_plain: 75, antique: 0, diamond: 0 }, total: 75,
        list: [listed('6851', 84930, 40000, 52.9), listed('6887', 299681, 54000, 81.98), listed('6894', 119284, 16000, 86.58)] });
    assert.deepEqual(Object.keys(by.get('E:177').heads.kitty_bill), PCT_HEAD_KEYS);
    for (const row of by.get('E:177').heads.kitty_bill.list) assert.deepEqual(Object.keys(row), PCT_ROW_KEYS, row.invno);
    /* 91.6980…% reads 91.69: cut, never rounded up. */
    assert.deepEqual(by.get('E:164').heads.kitty_bill, one(listed('6877', 385451, 32000, 91.69)));
    assert.deepEqual(by.get('E:175').heads.kitty_bill, one(listed('6892', 115179, 48000, 58.32)));
    assert.deepEqual(by.get('E:158').heads.kitty_bill, one(listed('6911', 82489, 40000, 51.5)));
    /* 194 (0% twice) and 159 (522 on 1,20,522: 0.43%): a head with no bill. */
    assert.deepEqual(by.get('E:194').heads.kitty_bill, NO_PCT_BILL);
    assert.deepEqual(by.get('E:159').heads.kitty_bill, NO_PCT_BILL);
    /* A head like any other: in the base incentive, then scaled by the scorecard's 90%. */
    assert.deepEqual(codes.map((code) => [by.get(`E:${code}`).base_incentive, by.get(`E:${code}`).payout_pct, by.get(`E:${code}`).total]),
        [[75, 90, 67.5], [0, 90, 0], [25, 90, 22.5], [25, 90, 22.5], [0, 90, 0], [25, 90, 22.5]]);
    assert.equal(payout.grandTotal, 135);
    for (const row of payout.rows) headsReconcile(row, row.rso_key);
    assert.equal(statements.filter((sql) => PAYMENT_READ.test(sql)).length, 1, 'one statement over the payment rows and the sale lines');
    assert.equal(statements.some((sql) => /slsdisc/.test(sql)), false, 'the discount-share statement is not sent');

    /* The % is the month's own number: at 60 only 6877 (91.69), 6887 (81.98) and 6894 (86.58) remain. */
    const atSixty = await upsellUnder(month, pctRule({ min_upsell_pct: 60 }));
    assert.deepEqual(codes.map((code) => [atSixty.head(code).bills, atSixty.head(code).min_upsell_pct, atSixty.head(code).list.map((row) => row.invno)]),
        [[2, 60, ['6887', '6894']], [0, 60, []], [1, 60, ['6877']], [0, 60, []], [0, 60, []], [0, 60, []]]);
    assert.equal(atSixty.payout.grandTotal, 67.5);
    /* Bill 6892 is an upsell of 58.3257…%, shown cut to 58.32 and never rounded up to 58.33. At 58.33 it is not
       paid; at 58.32 it is. */
    assert.deepEqual((await upsellUnder(month, pctRule({ min_upsell_pct: 58.33 }))).head(175).list, []);
    assert.deepEqual((await upsellUnder(month, pctRule({ min_upsell_pct: 58.32 }))).head(175).list.map((row) => [row.invno, row.upsell_pct]), [['6892', 58.32]]);
    /* Switched off, the rule stays stored and nothing is read or paid. */
    const off = await upsellUnder(month, pctRule({ enabled: false }));
    assert.deepEqual([off.head(177), off.paymentReads, off.discountReads, (await storedBillRule(month)).enabled], [undefined, [], [], false]);

    /* Back at 50, the month-end snapshot stores each head whole: the saved payout shows the same bills. */
    const live = await upsellUnder(month, pctRule());
    assert.deepEqual(live.payout.rows.map((r) => [r.rso_key, r.heads]).sort(), payout.rows.map((r) => [r.rso_key, r.heads]).sort());
    const run = await withEngines(() => finalizeIncentive({ month, user: admin, reason: 'Synthetic finalize', sourceRef: 'test' }));
    assert.deepEqual([run.finalized, run.count, run.grandTotal], [true, 6, 135]);
    const snapshot = await loadIncentivePayout({ month, user: admin });
    assert.equal(snapshot.finalized, true);
    for (const row of snapshot.rows) assert.deepEqual(row.heads, by.get(row.rso_key).heads, `${row.rso_key}: the snapshot keeps the head`);
});

test('PG: by upsell % the test is made on the sums of a bill\'s payment rows, exactly - 50% is in and a paisa short is out, 33.3333…% is in at 33.33 and out at 33.34, no SLS never qualifies, a missing invoice amount leaves the bill out - and a bill is one showroom code + bill number on both sides: 6085 of CHK and 6085 of DLK are two bills, a payment row that was not resolved to a branch meets the sale lines of its showroom that were and the other way round, rows resolved and not resolved add up to one bill, and rows with no showroom never meet; a month still on a multiple of 2 pays the same bills', { skip }, async () => {
    const month = '2011-12';
    await paymentsReady();
    await ownerShowrooms();
    /* 301 and 302 are RSOs. 195 has a saved RSO salary row too, and is a Floor Manager today: paid by role, not an RSO of the month. */
    await pool.query(`INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id) VALUES
        ('195','Synthetic FM P','fm195@example.invalid','x','floor_manager',1) ON CONFLICT DO NOTHING`);
    await ok(saveRso, { body: { month, rows: [[301, 1], [302, 2], [195, 1]].map(([code, branch_id]) => ({ emp_code: String(code), rso_name: `Synthetic RSO ${code}`, branch_id, salary: 10000, heads: [] })) } });
    await neutralScoring(month);
    const pay = (invno, amount, sls, extra = {}) => paymentRow(month, { invno, amount, sls, ...extra });
    const line = (invno, category, amount, extra = {}) => billLine(month, { invno, category, amount, day: '02', ...extra });
    const CHK = { branch: 31, code: 'CHK' }, DLK = { branch: 32, code: 'DLK' }, UNRESOLVED_CHK = { branch: null, code: 'CHK' };

    /* P01: 1,00,000 on an SLS of 50,000 is an upsell of exactly 50%: in. The same bill number in the next month is
       another bill: with that month's payment row added P01 would read 9.09%, and with its sale line it would be 302's too. */
    await pay('P01', 100000, 50000); await line('P01', 'gold-plain', 100000);
    await paymentRow('2012-01', { invno: 'P01', amount: 10000, sls: 50000 });
    await billLine('2012-01', { invno: 'P01', category: 'diamond-jewellery', amount: 10000, day: '02', rso: 'SYNTH-302' });
    /* P02: one paisa short, 49.99999…%: out. P03: 1,50,000 on 1,00,000 is 33.3333…%: out. */
    await pay('P02', 99999.99, 50000); await line('P02', 'gold-plain', 99999.99);
    await pay('P03', 150000, 100000); await line('P03', 'gold-plain', 150000);
    /* P04, P05: no SLS on the bill, as 0 and as a blank: never, though by the formula alone each would read 100%.
       P18: nor a negative SLS. P06: an SLS above the invoice amount, an upsell below 0. */
    await pay('P04', 500000, 0); await line('P04', 'gold-plain', 500000);
    await pay('P05', 500000, null); await line('P05', 'gold-plain', 500000);
    await pay('P18', 100000, -20000); await line('P18', 'gold-plain', 100000);
    await pay('P06', 30000, 40000); await line('P06', 'gold-plain', 30000);
    /* P07: two payment rows, 1,00,000 with an SLS of 40,000 and then -30,000: 70,000 on 40,000 is 42.85%: out.
       P08: the second row is -10,000: 90,000 on 40,000 is 55.55%: in, dated the earlier of its rows. */
    await pay('P07', 100000, 40000); await pay('P07', -30000, null, { day: '09' }); await line('P07', 'gold-plain', 70000);
    await pay('P08', 100000, 40000, { day: '04' }); await pay('P08', -10000, null, { day: '09' }); await line('P08', 'gold-plain', 90000, { day: '04' });
    /* P09: one of its payment rows has no invoice amount. A missing figure is not 0: the bill is left out (read as 0 it would be 90%). */
    await pay('P09', 100000, 10000); await pay('P09', null, 0, { day: '03' }); await line('P09', 'gold-plain', 100000);
    /* P10: the owner's draw bill of the morning of 10-Oct-2026, 10,336 on an SLS of 10,000: 3.25%: out. */
    await pay('P10', 10336, 10000); await line('P10', 'gold-plain', 10336);
    /* P11: no sale line in the month (its line is dated the month before): nobody. P12: sold by nobody with an emp
       code: nobody. P13: its piece came back in the month under no name, so its sale lines add up to nothing: nobody. */
    await pay('P11', 100000, 10000); await billLine('2011-11', { invno: 'P11', category: 'gold-plain', amount: 100000, day: '30' });
    await pay('P12', 100000, 10000); await line('P12', 'gold-plain', 100000, { rso: 'WALK IN' });
    await pay('P13', 100000, 10000); await line('P13', 'gold-plain', 100000, { tag: 'P13-1' }); await line('P13', 'gold-plain', -100000, { rso: '', tag: 'P13-1', qty: -1, day: '09' });
    /* P14: two RSOs on the bill, 12.50 each. P15: the Floor Manager and one RSO, the RSO gets the whole 25. */
    await pay('P14', 100000, 10000); await line('P14', 'gold-plain', 60000, { tag: 'S-1' }); await line('P14', 'gold-plain', 40000, { rso: 'SYNTH-302', tag: 'S-2' });
    await pay('P15', 100000, 10000); await line('P15', 'gold-plain', 60000, { rso: 'SYNTH-195', tag: 'F-1' }); await line('P15', 'gold-plain', 40000, { tag: 'F-2' });
    /* P16: Gold Plain + Diamond is paid as Gold Plain. P17: Diamond only, 100. */
    await pay('P16', 100000, 10000); await line('P16', 'gold-plain', 60000); await line('P16', 'diamond-jewellery', 40000);
    await pay('P17', 100000, 10000); await line('P17', 'diamond-jewellery', 100000);

    /* The owner's own example. Bill 6085 of CHK: 1,00,000 on 40,000 is 60%: in, sold by 301. Bill 6085 of DLK:
       40,000 on 40,000 is 0%: out, sold by 302. Pooled on the number alone they would read 1,40,000 on 80,000
       (42.85%) and CHK's bill would not be paid; with the sale lines crossed, 302 would be paid for 301's bill. */
    await pay('6085', 100000, 40000, CHK); await line('6085', 'gold-plain', 100000, CHK);
    await pay('6085', 40000, 40000, DLK); await line('6085', 'gold-plain', 40000, { ...DLK, rso: 'SYNTH-302' });
    /* Q1: the payment row was not resolved to a branch and carries the code CHK; the sale line was resolved. One bill.
       Q2: the other way round. Under the key of the midday release (the branch id, else the code) neither pair met. */
    await pay('Q1', 100000, 40000, UNRESOLVED_CHK); await line('Q1', 'gold-plain', 100000, CHK);
    await pay('Q2', 100000, 40000, CHK); await line('Q2', 'gold-plain', 100000, UNRESOLVED_CHK);
    /* Q3: two payment rows of one showroom and bill number, one resolved and one not: 60,000 with an SLS of 40,000,
       and 40,000 with none. One bill of 1,00,000 on 40,000, 60%: in. As two bills they read 33.33% and no SLS at all. */
    await pay('Q3', 60000, 40000, CHK); await pay('Q3', 40000, null, { ...UNRESOLVED_CHK, day: '03' }); await line('Q3', 'gold-plain', 100000, CHK);
    /* Q4: the payment row is CHK's by its branch although its own code text is another (a showroom whose code was
       corrected): its showroom is the branch's code, so it meets sale lines that carry that code and no branch. */
    await pay('Q4', 100000, 40000, { branch: 31, code: 'CHQ' }); await line('Q4', 'gold-plain', 100000, UNRESOLVED_CHK);
    /* Q5: the code in another case and with spaces, on a row with no branch: showroom CHK. */
    await pay('Q5', 100000, 40000, { branch: null, code: ' chk ' }); await line('Q5', 'gold-plain', 100000, CHK);
    /* Q6: rows with no showroom at all, no branch and a blank code on both sides, never meet on the bill number alone. */
    await pay('Q6', 100000, 40000, { branch: null, code: '  ' }); await line('Q6', 'gold-plain', 100000, { branch: null, code: '' });
    /* Q7: the sale line carries a branch id that no branch has: its showroom is its own code. */
    await pay('Q7', 100000, 40000, CHK); await line('Q7', 'gold-plain', 100000, { branch: 999, code: 'chk' });
    /* Q8: paid in CHK and sold, under the same number, in DLK: two showrooms, so no bill has both sides. Nobody. */
    await pay('Q8', 100000, 40000, CHK); await line('Q8', 'gold-plain', 100000, DLK);
    /* Q9: as Q4, on the sale side. The sale line is CHK's by its branch although its own code text is another; the
       payment row carries the code CHK and no branch. One bill. */
    await pay('Q9', 100000, 40000, UNRESOLVED_CHK); await line('Q9', 'gold-plain', 100000, { branch: 31, code: 'CHQ' });

    const keyed = (head) => Object.fromEntries(head.list.map((row) => [`${row.invno}@${row.showroom}`, row]));
    const IN_A = ['P01@A', 'P08@A', 'P14@A', 'P15@A', 'P16@A', 'P17@A'], IN_CHK = ['6085@CHK', 'Q1@CHK', 'Q2@CHK', 'Q3@CHK', 'Q4@CHK', 'Q5@CHK', 'Q7@CHK', 'Q9@CHK'];

    /* First as the midday release saved a month: by a multiple of 2. The same fourteen bills are 301's, with how many
       times over on each row, and the unique id is the same one: 6085 of CHK alone, Q1 to Q5, Q7 and Q9 met, Q6 and Q8 not. */
    const onMultiple = await upsellUnder(month, upsellRule());
    assert.deepEqual(Object.keys(onMultiple.head(301)), UPSELL_HEAD_KEYS);
    assert.deepEqual(Object.fromEntries(Object.entries(keyed(onMultiple.head(301))).map(([key, row]) => [key, [row.bill_value, row.sls_amount, row.multiple, row.amount, 'upsell_pct' in row]])), {
        'P01@A': [100000, 50000, 2, 25, false], 'P08@A': [90000, 40000, 2.25, 25, false], 'P14@A': [100000, 10000, 10, 12.5, false], 'P15@A': [100000, 10000, 10, 25, false],
        'P16@A': [100000, 10000, 10, 25, false], 'P17@A': [100000, 10000, 10, 100, false],
        ...Object.fromEntries(IN_CHK.map((key) => [key, [100000, 40000, 2.5, 25, false]])),
    });
    assert.deepEqual([onMultiple.head(301).bills, onMultiple.head(301).counts, onMultiple.head(301).pay, onMultiple.head(301).total],
        [14, { gold_plain: 13, antique: 0, diamond: 1 }, { gold_plain: 312.5, antique: 0, diamond: 100 }, 412.5]);
    assert.deepEqual([Object.keys(keyed(onMultiple.head(302))), onMultiple.head(302).total], [['P14@A'], 12.5]);

    /* The Super admin saves the rule again, as an upsell % of 50. */
    const run = await upsellUnder(month, pctRule());
    assert.deepEqual(await storedBillRule(month), pctRule());
    assert.deepEqual(run.payout.rows.map((r) => r.rso_key).sort(), ['E:301', 'E:302']);
    assert.deepEqual(run.payout.not_rso.map((r) => [r.rso_key, r.role]), [['E:195', 'floor_manager']]);
    const paid = (invno, showroom, amount, sls, pct, mix, paidAs, rate, extra = {}) => ({ invno, showroom, date: `${month}-02`, bill_value: amount, sls_amount: sls, upsell_pct: pct,
        mix, paid_as: paidAs, rate, amount: rate, ...extra });
    const inChk = (invno) => paid(invno, 'CHK', 100000, 40000, 60, 'gold_plain', 'gold_plain', 25);
    const head = run.head(301);
    assert.deepEqual(Object.keys(head), PCT_HEAD_KEYS);
    assert.deepEqual(keyed(head), {
        'P01@A': paid('P01', 'A', 100000, 50000, 50, 'gold_plain', 'gold_plain', 25),
        'P08@A': paid('P08', 'A', 90000, 40000, 55.55, 'gold_plain', 'gold_plain', 25, { date: `${month}-04` }),
        'P14@A': paid('P14', 'A', 100000, 10000, 90, 'gold_plain', 'gold_plain', 25, { rsos: 2, amount: 12.5 }),
        'P15@A': paid('P15', 'A', 100000, 10000, 90, 'gold_plain', 'gold_plain', 25),
        'P16@A': paid('P16', 'A', 100000, 10000, 90, 'gold_plain+diamond', 'gold_plain', 25),
        'P17@A': paid('P17', 'A', 100000, 10000, 90, 'diamond', 'diamond', 100),
        /* Each of these is ONE bill of showroom CHK, shown under the branch's own code. */
        '6085@CHK': inChk('6085'), 'Q1@CHK': inChk('Q1'), 'Q2@CHK': inChk('Q2'), 'Q3@CHK': inChk('Q3'), 'Q4@CHK': inChk('Q4'), 'Q5@CHK': inChk('Q5'), 'Q7@CHK': inChk('Q7'),
        'Q9@CHK': inChk('Q9'),
    });
    /* 301: Gold Plain 12 x 25 and half of P14 = 312.50; Diamond P17 = 100: 412.50. The same bills as on the multiple of 2. */
    assert.deepEqual([head.bills, head.min_upsell_pct, head.counts, head.pay, head.total, head.list.length],
        [14, 50, { gold_plain: 13, antique: 0, diamond: 1 }, { gold_plain: 312.5, antique: 0, diamond: 100 }, 412.5, 14]);
    assert.deepEqual(Object.keys(keyed(head)).sort(), [...IN_A, ...IN_CHK].sort());
    /* 302: the other half of P14, and nothing else: not DLK's 6085 (0%), not next month's P01, not Q8. */
    assert.deepEqual(run.head(302), { ...NO_PCT_BILL, bills: 1, counts: { gold_plain: 1, antique: 0, diamond: 0 }, pay: { gold_plain: 12.5, antique: 0, diamond: 0 }, total: 12.5,
        list: [paid('P14', 'A', 100000, 10000, 90, 'gold_plain', 'gold_plain', 25, { rsos: 2, amount: 12.5 })] });
    assert.deepEqual([run.row(301).base_incentive, run.row(301).total, run.row(302).base_incentive, run.row(302).total, run.payout.grandTotal], [412.5, 412.5, 12.5, 12.5, 425]);
    headsReconcile(run.row(301), 'E:301'); headsReconcile(run.row(302), 'E:302');
    assert.deepEqual([run.paymentReads.length, run.discountReads.length], [1, 0], 'one statement, and the sale lines are not read for their discounts');

    /* A rule that holds both figures (no release stores one) is read by upsell %, on its %: not a bill moves. */
    await pool.query(`UPDATE targets.incentive_settings t SET kitty_bill = t.kitty_bill || '{"min_multiple": 9}'::jsonb
        FROM targets.schemes m WHERE m.id = t.scheme_id AND m.period_month = $1::date`, [`${month}-01`]);
    const both = await withEngines(() => computeIncentive({ month, user: admin }));
    assert.deepEqual(both.rows.map((r) => [r.rso_key, r.heads]).sort(), run.payout.rows.map((r) => [r.rso_key, r.heads]).sort());

    /* The compare is exact, never a double. At 49.99, P02 is in and reads 49.99, cut from 49.99999…%. */
    const under = (await upsellUnder(month, pctRule({ min_upsell_pct: 49.99 }))).head(301);
    assert.deepEqual([under.bills, keyed(under)['P02@A']], [15, paid('P02', 'A', 99999.99, 50000, 49.99, 'gold_plain', 'gold_plain', 25)]);
    /* At 33.33, P03 (33.3333…%) is in and reads 33.33, with P07 (42.85%); at 33.34 P03 is out and P07 stays. */
    const third = (await upsellUnder(month, pctRule({ min_upsell_pct: 33.33 }))).head(301);
    assert.deepEqual([third.bills, keyed(third)['P03@A'], keyed(third)['P07@A']],
        [17, paid('P03', 'A', 150000, 100000, 33.33, 'gold_plain', 'gold_plain', 25), paid('P07', 'A', 70000, 40000, 42.85, 'gold_plain', 'gold_plain', 25)]);
    const overThird = (await upsellUnder(month, pctRule({ min_upsell_pct: 33.34 }))).head(301);
    assert.deepEqual([overThird.bills, 'P03@A' in keyed(overThird), keyed(overThird)['P07@A'].upsell_pct], [16, false, 42.85]);
    /* At 3.25 the draw bill is in and reads 3.25. However low the %, a bill with no SLS amount, or with more SLS than
       invoice, is never in, DLK's 6085 (0%) is not 302's, and the rows that are no bill stay none. */
    const lowest = await upsellUnder(month, pctRule({ min_upsell_pct: 0.01 }));
    assert.deepEqual(keyed(lowest.head(301))['P10@A'], paid('P10', 'A', 10336, 10000, 3.25, 'gold_plain', 'gold_plain', 25));
    assert.deepEqual(Object.keys(keyed(lowest.head(301))).sort(), [...IN_A, ...IN_CHK, 'P02@A', 'P03@A', 'P07@A', 'P10@A'].sort());
    assert.deepEqual(Object.keys(keyed(lowest.head(302))), ['P14@A']);
});

/* ═════════ 11. Owner 16-Oct-2026: a Super admin undoes a finalize ═════════
   "galti se finaliz ho gya oct ka showroom manager ka to ab wo live nhi
   calculate kr paa rha h": October's Showroom Manager payout was finalized
   by mistake and a finalized month is read from its snapshot only. The undo
   removes ONE class's snapshot of ONE month (reason required, Super admin
   only) and records it as 'unfinalize' with the removed snapshot as its
   before-state. Here through the real tables and the real audit CHECK: the
   other classes, the plan and the month lock stay as they were, the month
   reads live again, and its next Finalize is a first one. */
const AUDIT_MIGRATION = new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url);
const configEvents = async (schemeId) => (await pool.query(
    `SELECT action, reason, source_ref, actor_role, before_state, after_state FROM audit.entity_change_events
      WHERE entity_type = 'incentive_config' AND entity_id = $1 ORDER BY id`, [schemeId])).rows;
const staffSnapshot = async (schemeId, staffClass) => ({
    run: (await pool.query('SELECT finalized_at, finalized_by, grand_total::text AS grand_total FROM targets.staff_payout_runs WHERE scheme_id=$1 AND staff_class=$2',
        [schemeId, staffClass])).rows[0] ?? null,
    rows: (await pool.query('SELECT subject_key, total::text AS total FROM targets.staff_payouts WHERE scheme_id=$1 AND staff_class=$2 ORDER BY subject_key',
        [schemeId, staffClass])).rows,
});
const rsoSnapshot = async (schemeId) => ({
    settings: (await pool.query('SELECT * FROM targets.incentive_settings WHERE scheme_id=$1', [schemeId])).rows,
    rows: (await pool.query('SELECT rso_key, total::text AS total FROM targets.incentive_payouts WHERE scheme_id=$1 ORDER BY rso_key', [schemeId])).rows,
});

test('PG: undo finalize - a Super admin undoes the Showroom Manager finalize of a locked month: that class\'s snapshot and run go, the Floor Manager and RSO snapshots stay, the month reads live for the admin and the manager and finalizes again as a first finalize; the RSO undo clears the stamp and keeps the settings row and the plan; every undo is one "unfinalize" event holding the removed snapshot, and an audit CHECK from before it refuses the undo until the migration is re-run', { skip }, async () => {
    const month = '2013-10';
    const why = { reason: 'Finalized by mistake before the month closed' };
    /* The Floor Manager roster also reads hr.staff, which the fixture above does not create; one Floor Manager on it. */
    const schema = await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
    await pool.query(schema.match(/CREATE TABLE IF NOT EXISTS hr\.staff \([\s\S]*?\n\);/)[0]);
    await pool.query(`INSERT INTO hr.staff (emp_code, full_name, staff_role, branch_id) VALUES ('6190', 'Synthetic FM S', 'floor_manager', 1)`);
    await ok(saveStore, { body: { month, rows: [1, 2].map((branch_id) => ({ branch_id, head_slug: 'sale', method: 'absolute', param: 100000 })) } });
    await ok(saveRso, { body: { month, rows: [
        { emp_code: '611', rso_name: 'Synthetic RSO 611', branch_id: 1, salary: 20000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 120000 }] },
    ] } });
    await incentive(month, { slabs: { kitty: CARRY_LADDER } });
    await ok(saveStaffIncentive, { query: { staff_class: 'store_manager' }, body: { month, config: { staff_class: 'store_manager',
        slabs: { sale: [{ threshold_pct: 0, rate: 1000, rate_type: 'flat' }], diamond: [], antique: [], kitty: [] } } } });
    await neutralScoring(month);
    for (const branch of [1, 2]) await sale(branch, '2013-10-05', `SYNTH-61${branch}`, 'gold-plain', 25000);
    await kittyMonth(month, 611, 1, 32000, 4000);   // 26.7% of 1,20,000 on gross: the 3% slab, paid on the net 4,000 = 120
    const schemeId = (await pool.query('SELECT id FROM targets.schemes WHERE period_month = $1::date', [`${month}-01`])).rows[0].id;
    await setLock(month, true, admin, { sourceRef: 'test' });   // finalize and its undo do not look at the month lock

    for (const staffClass of ['store_manager', 'floor_manager']) await withEngines(() => finalizeStaffPayout({ month, staffClass, user: admin, sourceRef: 'test' }));
    const rsoFinal = await withEngines(() => finalizeIncentive({ month, user: admin, sourceRef: 'test' }));
    assert.deepEqual([rsoFinal.count, rsoFinal.grandTotal], [1, 120]);
    const smFrozen = await staffSnapshot(schemeId, 'store_manager');
    assert.deepEqual([smFrozen.run.grand_total, smFrozen.rows.length], ['2000.00', 2], 'two showroom managers, 1,000 each');
    const fmFrozen = await staffSnapshot(schemeId, 'floor_manager');
    assert.ok(fmFrozen.run, 'the Floor Manager class is finalized too');
    const rsoFrozen = await rsoSnapshot(schemeId);
    const planBefore = await ok(getIncentive, { query: { month } });
    const smFinalizeEvent = (await configEvents(schemeId)).find((e) => e.action === 'finalize' && e.after_state.staff_class === 'store_manager');

    /* An Admin, the class already undone, and a reason left out: refused, nothing written. */
    const eventsAtStart = (await configEvents(schemeId)).length;
    const byAdmin = await call(undoFinalize, { user: admin, body: { month, staff_class: 'store_manager', ...why } });
    assert.deepEqual([byAdmin.status, byAdmin.body.code], [403, 'SUPER_ADMIN_ONLY']);
    const noReason = await call(undoFinalize, { user: superAdmin, body: { month, staff_class: 'store_manager' } });
    assert.deepEqual([noReason.status, noReason.body.code], [422, 'REASON_REQUIRED']);
    assert.deepEqual(await staffSnapshot(schemeId, 'store_manager'), smFrozen);

    /* The Showroom Manager undo. */
    const undone = await ok(undoFinalize, { user: superAdmin, body: { month, staff_class: 'store_manager', ...why } });
    assert.deepEqual(undone, { unfinalized: true, staff_class: 'store_manager', count: 2, grandTotal: 2000 });
    assert.deepEqual(await staffSnapshot(schemeId, 'store_manager'), { run: null, rows: [] });
    assert.deepEqual(await staffSnapshot(schemeId, 'floor_manager'), fmFrozen, 'the Floor Manager snapshot is untouched');
    assert.deepEqual(await rsoSnapshot(schemeId), rsoFrozen, 'the RSO snapshot is untouched');
    assert.equal((await pool.query('SELECT status FROM targets.schemes WHERE id=$1', [schemeId])).rows[0].status, 'locked', 'the month stays locked');
    const events = await configEvents(schemeId);
    assert.equal(events.length, eventsAtStart + 1, 'one event');
    const undoEvent = events.at(-1);
    assert.deepEqual([undoEvent.action, undoEvent.reason, undoEvent.source_ref, undoEvent.actor_role],
        ['unfinalize', why.reason, 'POST /api/targets/incentive-unfinalize', 'super_admin']);
    assert.deepEqual(undoEvent.before_state, smFinalizeEvent.after_state, 'the removed snapshot is exactly what the finalize stored, every row');
    assert.deepEqual(undoEvent.after_state, { period_month: month, part: 'staff_payout_snapshot', staff_class: 'store_manager', run: null, payouts: [] });

    /* Live again, for the admin and for the showroom manager themselves, with the figures the snapshot held. */
    const live = await withEngines(() => loadStaffPayout({ month, staffClass: 'store_manager', user: admin }));
    assert.deepEqual([live.finalized, live.finalized_at, live.grandTotal, live.rows.length], [false, null, 2000, 2]);
    const own = await withEngines(() => loadStaffPayout({ month, staffClass: 'store_manager', user: { role: 'manager', branch_ids: [1], emp_code: '901' } }));
    assert.deepEqual([own.finalized, own.rows.map((r) => r.emp_code)], [false, ['901']]);
    assert.equal((await withEngines(() => loadStaffPayout({ month, staffClass: 'floor_manager', user: admin }))).finalized, true);
    assert.equal((await loadIncentivePayout({ month, user: admin })).finalized, true);

    /* Nothing left to undo. */
    const again = await call(undoFinalize, { user: superAdmin, body: { month, staff_class: 'store_manager', ...why } });
    assert.deepEqual([again.status, again.body], [409, { message: 'This month\'s Showroom Manager incentive is not finalized; there is nothing to undo.', code: 'NOT_FINALIZED' }]);
    assert.equal((await configEvents(schemeId)).length, eventsAtStart + 1);

    /* Finalize & Save again: a first finalize, from nothing. */
    const refinal = await withEngines(() => finalizeStaffPayout({ month, staffClass: 'store_manager', user: admin, sourceRef: 'test' }));
    assert.deepEqual([refinal.finalized, refinal.count, refinal.grandTotal], [true, 2, 2000]);
    assert.deepEqual((await configEvents(schemeId)).at(-1).before_state, { period_month: month, part: 'staff_payout_snapshot', staff_class: 'store_manager', run: null, payouts: [] });
    assert.equal((await withEngines(() => loadStaffPayout({ month, staffClass: 'store_manager', user: admin }))).finalized, true);

    /* The RSO undo: no class named. The stamp is cleared and the rows go; the settings row and the plan stay. */
    const rsoUndone = await ok(undoFinalize, { user: superAdmin, body: { month, ...why } });
    assert.deepEqual(rsoUndone, { unfinalized: true, staff_class: 'rso', count: 1, grandTotal: 120 });
    const rsoAfter = await rsoSnapshot(schemeId);
    assert.equal(rsoAfter.settings.length, 1, 'the settings row is kept');
    const { finalized_at: _at, finalized_by: _by, grand_total: _total, ...planSettings } = rsoFrozen.settings[0];
    assert.deepEqual(rsoAfter.settings[0], { ...planSettings, finalized_at: null, finalized_by: null, grand_total: null });
    assert.deepEqual(rsoAfter.rows, []);
    assert.deepEqual(await ok(getIncentive, { query: { month } }), planBefore, 'the plan reads back exactly as before, config_version and all');
    const rsoEvent = (await configEvents(schemeId)).at(-1);
    assert.deepEqual([rsoEvent.action, rsoEvent.before_state.part, rsoEvent.before_state.run.grand_total, rsoEvent.before_state.payouts.map((p) => [p.rso_key, p.total])],
        ['unfinalize', 'rso_payout_snapshot', '120.00', [['E:611', '120.00']]]);
    assert.deepEqual(rsoEvent.after_state, { period_month: month, part: 'rso_payout_snapshot', run: null, payouts: [] });
    const rsoLive = await withEngines(() => loadIncentivePayout({ month, user: admin }));
    assert.deepEqual([rsoLive.finalized, rsoLive.finalized_at, rsoLive.grandTotal], [false, null, 120]);
    const rsoAgain = await withEngines(() => finalizeIncentive({ month, user: admin, sourceRef: 'test' }));
    assert.deepEqual([rsoAgain.grandTotal, rsoAgain.previousGrandTotal, rsoAgain.grandTotalChanged], [120, null, false], 'no previous total: a first finalize');
    assert.deepEqual((await staffSnapshot(schemeId, 'floor_manager')), fmFrozen);

    /* A database still on the audit CHECK from before 'unfinalize' (publish Step 5 not run): the undo is refused and
       rolled back, the Floor Manager month stays finalized. NOT VALID keeps the events above out of the old check. */
    await pool.query(`ALTER TABLE audit.entity_change_events DROP CONSTRAINT entity_change_events_action_check;
        ALTER TABLE audit.entity_change_events ADD CONSTRAINT entity_change_events_action_check
            CHECK (action IN ('create','update','delete','deactivate','lock','unlock','copy','finalize')) NOT VALID;`);
    try {
        const refused = await call(undoFinalize, { user: superAdmin, body: { month, staff_class: 'floor_manager', ...why } });
        assert.deepEqual([refused.status, refused.body], [409, { code: 'ENTITY_AUDIT_NOT_CONFIGURED',
            message: 'Undo finalize needs the database update of this release, which has not been applied yet. Nothing was changed: the month stays finalized.' }]);
        assert.deepEqual(await staffSnapshot(schemeId, 'floor_manager'), fmFrozen, 'nothing was removed');
    } finally {
        await pool.query(await fs.readFile(AUDIT_MIGRATION, 'utf8'));   // the deploy's migration run widens the CHECK again
    }
    const check = (await pool.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'entity_change_events_action_check'`)).rows;
    assert.equal(check.length, 1);
    assert.match(check[0].def, /'finalize'::text, 'unfinalize'::text/);
    const fmUndone = await ok(undoFinalize, { user: superAdmin, body: { month, staff_class: 'floor_manager', ...why } });
    assert.deepEqual([fmUndone.unfinalized, fmUndone.staff_class, fmUndone.count], [true, 'floor_manager', fmFrozen.rows.length]);
    assert.deepEqual(await staffSnapshot(schemeId, 'floor_manager'), { run: null, rows: [] });
    assert.equal((await withEngines(() => loadStaffPayout({ month, staffClass: 'store_manager', user: admin }))).finalized, true, 'the Showroom Manager re-finalize stays');
});

test('PG: undo finalize - an RSO month finalized with only a settings row (no plan of its own, as Finalize left it before 9-Oct-2026) keeps its snapshot until its plan is saved; a payout read that straddles an undo\'s commit gets the live payout, never a frozen ₹0', { skip }, async () => {
    const month = '2014-03';
    const why = { reason: 'Finalized by mistake before the month closed' };
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 }] } });
    await ok(saveRso, { body: { month, rows: [
        { emp_code: '681', rso_name: 'Synthetic RSO 681', branch_id: 1, salary: 20000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 120000 }] },
    ] } });
    const schemeId = (await pool.query('SELECT id FROM targets.schemes WHERE period_month = $1::date', [`${month}-01`])).rows[0].id;
    await pool.query(`INSERT INTO targets.incentive_payouts (scheme_id, rso_key, emp_code, rso_name, branch_id, branch_code, total, breakdown)
        VALUES ($1,'E:681','681','Synthetic RSO 681',1,'A',1500,'{}'::jsonb)`, [schemeId]);
    await pool.query(`INSERT INTO targets.incentive_settings (scheme_id, finalized_at, finalized_by, grand_total) VALUES ($1, NOW(), 'admin@example.invalid', 1500)`, [schemeId]);
    assert.equal((await ok(getIncentive, { query: { month } })).source, 'default', 'no plan of its own');
    const frozen = await rsoSnapshot(schemeId);
    const eventsAtStart = (await configEvents(schemeId)).length;

    /* Finalize would refuse this month, so the undo does: the snapshot and its paid figures stay. */
    const refused = await call(undoFinalize, { user: superAdmin, body: { month, ...why } });
    assert.deepEqual([refused.status, refused.body], [409, { code: 'INCENTIVE_PLAN_NOT_SAVED',
        message: 'Save this month\'s plan on Set RSO Incentive before undoing its finalize: without its own plan the month could not be finalized again. Nothing was changed: the month stays finalized.' }]);
    assert.deepEqual(await rsoSnapshot(schemeId), frozen, 'nothing was removed');
    assert.equal((await configEvents(schemeId)).length, eventsAtStart, 'no event');
    const stillFrozen = await loadIncentivePayout({ month, user: admin });
    assert.deepEqual([stillFrozen.finalized, stillFrozen.grandTotal], [true, 1500]);

    /* With the month's own plan saved, the undo goes through and the month finalizes again. */
    await incentive(month, { slabs: { kitty: CARRY_LADDER } });
    assert.deepEqual(await ok(undoFinalize, { user: superAdmin, body: { month, ...why } }), { unfinalized: true, staff_class: 'rso', count: 1, grandTotal: 1500 });
    assert.equal((await withEngines(() => loadIncentivePayout({ month, user: admin }))).finalized, false);
    const refinal = await withEngines(() => finalizeIncentive({ month, user: admin, sourceRef: 'test' }));
    assert.deepEqual([refinal.finalized, refinal.count], [true, 1], 'finalized again, the RSO\'s row in its snapshot');

    /* The undo commits between the reader's stamp read and its rows read. */
    await pool.query(`INSERT INTO targets.staff_payouts (scheme_id, staff_class, subject_key, emp_code, name, branch_id, branch_code, total, breakdown)
        VALUES ($1,'store_manager','B:1','901','Synthetic manager',1,'A',1000,'{}'::jsonb)`, [schemeId]);
    await pool.query(`INSERT INTO targets.staff_payout_runs (scheme_id, staff_class, finalized_at, finalized_by, grand_total) VALUES ($1,'store_manager',NOW(),'admin@example.invalid',1000)`, [schemeId]);
    const straddled = async (load, body) => {
        const query = pool.query;
        let fired = false;
        pool.query = async function interleaved(sql, ...rest) {
            const out = await query.call(pool, sql, ...rest);
            if (!fired && /^SELECT finalized_at FROM targets\.(staff_payout_runs|incentive_settings) WHERE/.test(String(sql))) {
                fired = true;
                const wrapped = pool.query;
                pool.query = query;   // the undo runs on the real pool, and commits before the rows are read
                try { await ok(undoFinalize, { user: superAdmin, body }); } finally { pool.query = wrapped; }
            }
            return out;
        };
        try {
            const payout = await withEngines(load);
            assert.ok(fired, 'the undo ran between the two reads');
            return payout;
        } finally { pool.query = query; }
    };
    const sm = await straddled(() => loadStaffPayout({ month, staffClass: 'store_manager', user: admin }), { month, staff_class: 'store_manager', ...why });
    assert.deepEqual([sm.finalized, sm.finalized_at], [false, null], 'the Showroom Manager reader gets the live payout');
    assert.ok(sm.computed_at);
    assert.deepEqual(await staffSnapshot(schemeId, 'store_manager'), { run: null, rows: [] });
    const rso = await straddled(() => loadIncentivePayout({ month, user: admin }), { month, ...why });
    assert.deepEqual([rso.finalized, rso.finalized_at], [false, null], 'the RSO reader gets the live payout');
    assert.deepEqual((await rsoSnapshot(schemeId)).rows, []);
});
