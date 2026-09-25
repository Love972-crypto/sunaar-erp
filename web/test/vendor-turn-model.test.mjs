import test from 'node:test';
import assert from 'node:assert/strict';
import {
    known, NOT_REPORTED, VERDICT_KEYS, VERDICT_META, BUCKET_KEYS, verdictOf, rotationLabel, moneyLabel,
    verdictScope, toggleBucket, bucketScopeKey, rememberBuckets, bucketFigures, coverageLabel, stuckCaption, turnShares,
    networkTotals,
} from '../src/pages/sales/vendorTurnModel.js';

test('vendor turn has four disjoint verdicts: Fast, OK, Slow and Dead (owner, 24-Sep-2026)', () => {
    assert.deepEqual(VERDICT_KEYS, ['green', 'amber', 'red', 'dead']);
    assert.deepEqual(VERDICT_KEYS.map((key) => VERDICT_META[key].label), ['Fast', 'OK', 'Slow', 'Dead']);
    assert.deepEqual(VERDICT_KEYS.map((key) => VERDICT_META[key].tone), ['success', 'warning', 'danger', 'neutral']);
    assert.deepEqual(BUCKET_KEYS, ['all', 'green', 'amber', 'red', 'dead']);
    /* Dead is the existing dead-stock trigger, not a new threshold. */
    assert.match(VERDICT_META.dead.rule, /25% or more of today's stock is 365\+ days old/);
    assert.match(VERDICT_META.red.rule, /dead stock under 25%/);
});

test('the fallback verdict mirrors the SQL: the rules unchanged, Slow split on its own dead trigger', () => {
    /* The server label wins. */
    assert.equal(verdictOf({ verdict: 'dead', turnPctPerMonth: 9, avgRotationDays: 10, soldLifetime: 5 }), 'dead');
    assert.equal(verdictOf({ turnPctPerMonth: 3, avgRotationDays: 90, soldLifetime: 5 }), 'green');
    assert.equal(verdictOf({ turnPctPerMonth: 3, avgRotationDays: 91, soldLifetime: 5 }), 'amber');
    assert.equal(verdictOf({ turnPctPerMonth: 1.49, avgRotationDays: 10, soldLifetime: 5 }), 'red');
    assert.equal(verdictOf({ turnPctPerMonth: 2, avgRotationDays: 271, soldLifetime: 5 }), 'red');
    assert.equal(verdictOf({ turnPctPerMonth: 2, avgRotationDays: 100, soldLifetime: 5, deadStockPct: 25 }), 'dead');
    assert.equal(verdictOf({ turnPctPerMonth: 2, avgRotationDays: 100, soldLifetime: 5, deadStockPct: 24.9 }), 'amber');
    /* Slow by turn AND dead: Dead. Slow by turn alone: Slow. */
    assert.equal(verdictOf({ turnPctPerMonth: 1, avgRotationDays: 100, soldLifetime: 5, deadStockPct: 50 }), 'dead');
    assert.equal(verdictOf({ turnPctPerMonth: 1, avgRotationDays: 100, soldLifetime: 5, deadStockPct: 10 }), 'red');
    /* A Fast vendor with dead stock stays Fast: Dead splits Slow only. */
    assert.equal(verdictOf({ turnPctPerMonth: 6, avgRotationDays: 10, soldLifetime: 5, deadStockPct: 100 }), 'green');
    /* An unreported ratio is read as 0, exactly as the SQL verdict reads it. */
    assert.equal(verdictOf({ turnPctPerMonth: null, avgRotationDays: null, soldLifetime: 0, deadStockPct: null }), 'red');
    /* Every fallback verdict folds back to one of the three rule outcomes. */
    const fold = (v) => (v === 'dead' ? 'red' : v);
    for (const turn of [null, 0, 1.4, 2, 3, 9]) {
        for (const rot of [null, 0, 60, 120, 300]) {
            for (const dead of [null, 0, 24.9, 25, 80]) {
                const row = { turnPctPerMonth: turn, avgRotationDays: rot, soldLifetime: 5, deadStockPct: dead };
                const v = verdictOf(row);
                assert.ok(['green', 'amber', 'red'].includes(fold(v)), JSON.stringify(row));
                if (v === 'dead') assert.ok(dead >= 25, `Dead only through the dead trigger: ${JSON.stringify(row)}`);
                if (v === 'red') assert.ok(!(dead >= 25), `Slow never carries the dead trigger: ${JSON.stringify(row)}`);
            }
        }
    }
});

test('missing figures read "Not reported"; a reported zero or negative keeps its value', () => {
    assert.equal(known(0), true);
    assert.equal(known(null), false);
    assert.equal(known(''), false);
    assert.equal(known('abc'), false);
    assert.equal(moneyLabel(null), NOT_REPORTED);
    assert.equal(moneyLabel(undefined), NOT_REPORTED);
    assert.equal(moneyLabel(0), '₹0');
    /* Net returns above sales: the old detail printed a literal ₹0 here. */
    assert.equal(moneyLabel(-120000), '₹-1.2 L');
    assert.equal(moneyLabel(1250000), '₹12.5 L');
    assert.equal(rotationLabel({ avgRotationDays: null, soldLifetime: 10 }), NOT_REPORTED);
    assert.equal(rotationLabel({ avgRotationDays: 0, soldLifetime: 0 }), NOT_REPORTED);
    assert.equal(rotationLabel({ avgRotationDays: 0, soldLifetime: 4 }), '0 d');
    assert.equal(rotationLabel({ avgRotationDays: 1200, soldLifetime: 4 }), '1,200 d');
});

test('a bucket click filters to that verdict; clicking it again or All clears it', () => {
    assert.deepEqual(toggleBucket([], 'dead'), ['dead']);
    assert.deepEqual(toggleBucket(['dead'], 'dead'), []);
    assert.deepEqual(toggleBucket(['red'], 'dead'), ['dead']);
    assert.deepEqual(toggleBucket(['red', 'amber'], 'red'), ['amber']);
    assert.deepEqual(toggleBucket(['red', 'amber'], 'all'), []);
    assert.equal(verdictScope([]), 'all');
    assert.equal(verdictScope(['green', 'amber', 'red', 'dead']), 'all');
    /* Three of four is a real filter now (it used to mean "all"). */
    assert.equal(verdictScope(['green', 'amber', 'red']), null);
    assert.equal(verdictScope(['dead']), 'dead');
    assert.equal(verdictScope(['amber', 'red']), null);
    assert.equal(verdictScope(['bogus']), 'all');
});

const SERVER_BUCKETS = {
    all: { count: 18, stuckRs: 1340000, stuckKnown: 17 },
    green: { count: 6, stuckRs: 250000, stuckKnown: 6 },
    amber: { count: 8, stuckRs: 180000, stuckKnown: 7 },
    red: { count: 3, stuckRs: 0, stuckKnown: 3 },
    dead: { count: 1, stuckRs: null, stuckKnown: 0 },
};

test('every bucket shows its count and ₹ stuck at once, straight from the server', () => {
    const filters = { from: '2026-09-01', to: '2026-09-24', q: '', minPieces: 50, mainCategories: [], basis: 'pieces' };
    const key = bucketScopeKey(filters);

    /* Nothing loaded yet: every figure is unknown, not 0. */
    const empty = bucketFigures({ key: null }, key);
    for (const bucket of BUCKET_KEYS) {
        assert.deepEqual(empty[bucket], { count: null, stuck: null, known: null }, bucket);
        assert.equal(stuckCaption(empty[bucket]), null, `${bucket}: no ₹ line before the count is known`);
    }

    const memo = rememberBuckets({ key: null }, key, SERVER_BUCKETS);
    const figures = bucketFigures(memo, key);
    assert.deepEqual(figures.all, { count: 18, stuck: 1340000, known: 17 });
    assert.deepEqual(figures.dead, { count: 1, stuck: null, known: 0 });
    /* The four verdict buckets are disjoint and add up to All. */
    assert.equal(VERDICT_KEYS.reduce((sum, bucket) => sum + figures[bucket].count, 0), figures.all.count);

    /* The ₹ line: complete, partial (with its coverage), a real ₹0, unknown. */
    assert.deepEqual(stuckCaption(figures.green), { text: '₹2.5 L stuck', missing: false, coverage: null });
    assert.deepEqual(stuckCaption(figures.amber), { text: '₹1.8 L stuck', missing: false, coverage: '7 of 8 vendors' });
    assert.deepEqual(stuckCaption(figures.all), { text: '₹13.4 L stuck', missing: false, coverage: '17 of 18 vendors' });
    assert.deepEqual(stuckCaption(figures.red), { text: '₹0 stuck', missing: false, coverage: null }, 'a real ₹0 stays ₹0');
    assert.deepEqual(stuckCaption(figures.dead), { text: '₹ Not reported', missing: true, coverage: null },
        'no member reported a value: Not reported, never ₹0');
});

test('the buckets survive a verdict change but never another filter', () => {
    const filters = { from: '2026-09-01', to: '2026-09-24', q: '', minPieces: 50, mainCategories: [], basis: 'pieces' };
    const key = bucketScopeKey(filters);
    let memo = rememberBuckets({ key: null }, key, SERVER_BUCKETS);
    /* The verdict, the sort and the page are not part of the key, so a
       bucket's own list (and its pages and sorts) keeps them. */
    assert.equal(bucketScopeKey({ ...filters, verdicts: ['dead'], sortBy: 'stockvalue', page: 3 }), key);
    assert.equal(bucketScopeKey({ ...filters, verdicts: ['green', 'amber'], sortBy: 'rotation', page: 1 }), key);
    assert.equal(rememberBuckets(memo, key, SERVER_BUCKETS), memo, 'the same answer is not stored twice');
    assert.equal(rememberBuckets(memo, key, null), memo, 'a response without buckets keeps the last ones');
    /* Another filter: the old buckets are never shown for the new question. */
    const other = bucketScopeKey({ ...filters, mainCategories: ['pjws'] });
    assert.deepEqual(bucketFigures(memo, other).all, { count: null, stuck: null, known: null });
    memo = rememberBuckets(memo, other, { ...SERVER_BUCKETS, all: { count: 2, stuckRs: 50000, stuckKnown: 2 } });
    assert.equal(memo.key, other);
    assert.deepEqual(bucketFigures(memo, other).all, { count: 2, stuck: 50000, known: 2 });
    assert.deepEqual(bucketFigures(memo, key).all, { count: null, stuck: null, known: null });
});

test('coverage names how many vendors a partial ₹ total covers', () => {
    assert.equal(coverageLabel(7, 8), '7 of 8 vendors');
    assert.equal(coverageLabel(1200, 1500), '1,200 of 1,500 vendors');
    assert.equal(coverageLabel(8, 8), null, 'complete: no coverage note');
    assert.equal(coverageLabel(0, 8), null, 'nothing known: the figure itself is Not reported');
    assert.equal(coverageLabel(0, 0), null);
    assert.equal(coverageLabel(null, 8), null);
});

test('the filter scope key changes with every filter the buckets depend on', () => {
    const base = { from: '2026-09-01', to: '2026-09-24', q: 'abc', minPieces: 50, mainCategories: ['pjws'], basis: 'pieces' };
    assert.equal(bucketScopeKey(base), bucketScopeKey({ ...base }));
    assert.notEqual(bucketScopeKey(base), bucketScopeKey({ ...base, minPieces: 100 }));
    assert.notEqual(bucketScopeKey(base), bucketScopeKey({ ...base, q: '' }));
    assert.notEqual(bucketScopeKey(base), bucketScopeKey({ ...base, mainCategories: [] }));
});

test('turn bars run from the best vendor on screen; an unreported turn has no bar', () => {
    const rows = [{ t: 4 }, { t: 2 }, { t: null }, { t: 0 }, { t: -1 }, { t: 8 }];
    assert.deepEqual(turnShares(rows, (row) => row.t), [0.5, 0.25, null, 0, 0, 1]);
    /* No positive turn on the page: every reported bar is empty, still not missing. */
    assert.deepEqual(turnShares([{ t: 0 }, { t: null }], (row) => row.t), [0, null]);
    assert.deepEqual(turnShares([], (row) => row.t), []);
});

/* VT-01 (restored 25-Sep-2026): the old KPI row's network totals for the
   vendors in view - received, sold, in stock, dead (365+) and clearance
   (270-364) pieces and the average turn - read straight from summary.*. */
test('network totals: the server sums for the vendors in view, in pieces or in weight, never 0 for a missing figure', () => {
    const summary = {
        vendorCount: 18, totalReceived: 1600, totalSold: 1340, totalInStock: 260, totalDead: 4, totalClearance: 6, avgTurn: 3.4,
        totalWtReceived: null, totalWtSold: null, totalWtInStock: null, totalWtDead: null, avgWtTurn: null,
    };
    const line = (totals) => `${totals.heading}: ${totals.items.map((item) => `${item.value} ${item.label}`).join(' · ')}`;
    assert.equal(line(networkTotals(summary)),
        'Totals for the 18 vendors in view: 1,600 pcs received · 1,340 pcs sold lifetime · 260 pcs in stock today · '
        + '4 pcs dead (365+ days) · 6 pcs in clearance (270–364 days) · 3.40%/mo avg turn (vendors with 100+ pcs)');
    assert.deepEqual(networkTotals(summary).items.map((item) => item.key), ['received', 'sold', 'stock', 'dead', 'clearance', 'turn']);
    /* A real zero stays 0; an average with no qualifying vendor is not reported, never 0%. */
    const zero = networkTotals({ ...summary, vendorCount: 1, totalDead: 0, totalClearance: 0, avgTurn: null });
    assert.equal(zero.heading, 'Totals for the 1 vendor in view');
    assert.deepEqual(zero.items.filter((item) => ['dead', 'clearance', 'turn'].includes(item.key)).map((item) => item.value), ['0 pcs', '0 pcs', NOT_REPORTED]);
    /* Weight mode: received / sold / stock / dead by weight; clearance has no weight figure, so it stays in pieces. */
    const weighed = networkTotals({ ...summary, totalWtReceived: 12500.5, totalWtSold: 9800, totalWtInStock: 2700.25, totalWtDead: 150, avgWtTurn: 2.1 },
        { weightOn: true, weightUnit: 'g' });
    assert.equal(line(weighed),
        'Totals for the 18 vendors in view, by g: 12,500.5 g received · 9,800.0 g sold lifetime · 2,700.3 g in stock today · '
        + '150.0 g dead (365+ days) · 6 pcs in clearance (270–364 days) · 2.10%/mo avg turn by g (vendors with 100+ pcs)');
    const carats = networkTotals({ ...summary, totalWtDead: null, totalWtInStock: 1.5 }, { weightOn: true, weightUnit: 'ct' });
    assert.deepEqual(carats.items.slice(2, 4).map((item) => item.value), ['1.50 ct', NOT_REPORTED], 'a weight the server did not send is not reported');
    /* Weight asked for but refused by the server (weightOn false): pieces. */
    assert.equal(networkTotals(summary, { weightOn: false, weightUnit: 'g' }).items[0].value, '1,600 pcs');
    /* Loading (no summary) or nothing in view: no line at all. */
    assert.equal(networkTotals(null), null);
    assert.equal(networkTotals({}), null);
    assert.equal(networkTotals({ ...summary, vendorCount: 0 }), null);
});
