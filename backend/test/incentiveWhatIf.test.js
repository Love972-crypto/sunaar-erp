/* Owner 22-Oct-2026 — the incentive "what if" (row.what_if), worked out by
   backend/src/services/incentiveWhatIf.js inside both payout engines.

   10:50 IST, the spec: "agar store 80% kr leta to is value pr kitna earn hota
   · agar 5 pr ye mil rha h to 10 pr kitna milta, 11 pr kitna · or ese har
   incentive pr chahiye, UI me bhi or Excel me bhi, sabhi conditions ko leke ·
   bs special tag jese mt krna". 11:05 IST: everyone we pay sees it, the RSO
   too; every slab and every condition; scoring in every figure; and a plan
   changed tomorrow changes it with no code change.

   No database: every statement the engines send is answered from a fixture
   (the scripted pool of rsoIncentiveMath.test.js, section 2a, with a scorecard
   that READS, because the what-if is only worked out when the scorecard was
   read). The engine is the working copy of targets.service.js, re-imported
   from a data: URL like rsoIncentiveMath.test.js does, so its private
   packPayoutBreakdown / unpackPayoutBreakdown can be reached. Proven here:
     - the Nimra-like row of the owner's screenshot (MMK, October 2026, read
       on 22 October): every ladder, the two conditions, the combined figures;
     - own target, Kitty monthly and K ≥ 2, collection, scoring tiers, staff;
     - ONE number (reviewed 22-Oct-2026): a slab and a condition on the same
       measure move together (staff Sale and the 80% rule; RSO Collection and
       Kitty's collection condition; two heads' store-sale conditions), each
       against the engine with the target moved;
     - rupees added are scored as the scorecard would then score them (store
       sale, Kitty New Value, the App Payment Share's collection), each
       against the engine with the rupees added; whatIf false (the finalizes)
       sends none;
     - the self-check: a capture that does not reproduce the payout drops the
       key and warns once; a what-if that throws leaves the payout as it was;
     - when the key is absent (finalized snapshot, scorecard unread, a month
       that is over or has not begun) and who gets it (an RSO login, its own
       row only);
     - round 2 (owner 22-Oct-2026, 13:35 "agar cycle nikl gya to usko mt
       cherdo", 13:37 "curnet opporchunaty ke base pr"): only a running month
       has a what-if, and "every head at its top slab" leaves a Kitty cycle
       that is over on the slab it reached (the month's conditions still
       apply to it, as the payout applies them);
     - a different plan on the same figures changes the what-if by itself;
     - payouts unchanged: with what_if removed, every payload of this file
       deep-equals what the engine without the what-if returns. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pool } from '../src/config/db.js';
import { attachRsoWhatIf, runRsoEngine } from '../src/services/incentiveWhatIf.js';

/* ─── the engine, from source ─────────────────────────────────────────── */
const serviceUrl = new URL('../src/services/targets.service.js', import.meta.url);
const require = createRequire(serviceUrl);
const rewrite = (text) => text.replace(/^(import[^\n]+from )'([^']+)'/gm,
    (_, prefix, specifier) => `${prefix}'${specifier.startsWith('.') ? new URL(specifier, serviceUrl).href : pathToFileURL(require.resolve(specifier)).href}'`);
const load = (text, extra = '') => import(`data:text/javascript;base64,${Buffer.from(`${rewrite(text)}\n${extra}`).toString('base64')}`);
const SOURCE = await fs.readFile(serviceUrl, 'utf8');
const service = await load(SOURCE, 'export { packPayoutBreakdown, unpackPayoutBreakdown, kittyCarryWindows, showroomShare, scoredTotal };');
/** The same engine with one piece of its text swapped (a fault, or a capture that is off). */
const variant = (from, to) => {
    assert.equal(SOURCE.split(from).length, 2, `the text to swap is in the source once: ${from.slice(0, 60)}`);
    return load(SOURCE.replace(from, () => to));
};

/** The engine as it was before the what-if: the newest committed
 *  targets.service.js that does not import incentiveWhatIf.js. null when git
 *  cannot be read here. */
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const gitText = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const beforeWhatIf = await (async () => {
    try {
        const commits = gitText('log', '-n', '40', '--format=%H', '--', 'backend/src/services/targets.service.js').split('\n').filter(Boolean);
        for (const commit of commits) {
            const text = gitText('show', `${commit}:backend/src/services/targets.service.js`);
            if (!text.includes('incentiveWhatIf')) return { commit, engine: await load(text) };
        }
    } catch { /* no git here */ }
    return null;
})();

/* ─── the scripted pool ───────────────────────────────────────────────── */
const BRANCHES = [{ id: 1, code: 'MMK', name: 'Showroom MMK' }, { id: 2, code: 'CHK', name: 'Showroom CHK' },
    ...[3, 4, 5, 6, 7, 8].map((id) => ({ id, code: `S${id}`, name: `Showroom ${id}` }))];
const SETTINGS = { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: '0.00000000', kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' };
/** The owner's default scorecard tiers (score ≤ 90 → 90%, ≤ 100.99 → 100%, ≤ 124.99 → 110%, above → 120%). */
const TIERS = [[90, 90], [100.99, 100], [124.99, 110], [null, 120]];

/** Answers every statement from `fixture`. A scorecard of one manual
 *  parameter ("Mystery Audit", weight 100, target 100%): a showroom's typed
 *  value IS its score. `fixture.scoring` = 'fail' makes the scorecard read
 *  throw; `fixture.scoringOff` lists showrooms whose scorecard is off. */
const scripted = async (fixture, fn) => {
    const query = pool.query, connect = pool.connect, warn = console.warn;
    const warnings = [];
    const answer = (list = []) => {
        if (list instanceof Error) throw list;
        return { rows: list.map((row) => ({ ...row })), rowCount: list.length };
    };
    pool.query = async (sql, params = []) => {
        const text = String(sql?.text ?? sql);
        if (/FROM targets\.schemes WHERE period_month/.test(text)) return answer(String(params[0]).startsWith(fixture.month) ? [{ id: 1, status: 'draft' }] : []);
        if (/SELECT finalized_at FROM targets\.incentive_settings/.test(text)) return answer([{ finalized_at: fixture.finalizedAt ?? null }]);
        if (/FROM targets\.incentive_payouts WHERE scheme_id/.test(text)) return answer(fixture.snapshot ?? []);
        if (/SELECT finalized_at FROM targets\.staff_payout_runs/.test(text)) return answer([]);
        if (/FROM targets\.score_cards WHERE scheme_id=\$1 AND staff_class=\$2/.test(text)) {
            if (fixture.scoring === 'fail') throw Object.assign(new Error('the scorecard cannot be read in this fixture'), { code: '57P01' });
            if (fixture.scoreCards) return answer(fixture.scoreCards);
            return answer([{ param_key: 'mystery_audit', label: 'Mystery Audit', section: 1, measure: 'percent', source: 'manual', source_key: null,
                target_value: '100.00000000', target_method: 'pct', weightage: '100.00000000', is_active: true }]);
        }
        /* The App Payment Share's APPCOLLECTION (RSO), and the showroom collection of the staff scorecard. */
        if (/APPCOLLECTION/.test(text)) return answer(fixture.appCollection ?? []);
        if (/FROM targets\.score_payout_slabs WHERE scheme_id=\$1 AND staff_class=\$2/.test(text)) {
            return answer((fixture.tiers ?? TIERS).map(([upTo, payout]) => ({ up_to_pct: upTo == null ? null : upTo.toFixed(8), payout_pct: payout.toFixed(8) })));
        }
        if (/FROM targets\.score_applicability WHERE scheme_id=\$1/.test(text)) return answer((fixture.scoringOff ?? []).map((id) => ({ branch_id: id })));
        if (/FROM targets\.score_manual WHERE scheme_id=\$1/.test(text)) {
            return answer(Object.entries(fixture.scores ?? {}).map(([id, value]) => ({ param_key: 'mystery_audit', branch_id: Number(id), value: value.toFixed(8) })));
        }
        if (/FROM targets\.incentive_slabs WHERE scheme_id=\$1 AND staff_class='rso'/.test(text)) return answer(fixture.slabs ?? []);
        if (/FROM targets\.incentive_slabs\s+WHERE scheme_id=\$1 AND staff_class=\$2/.test(text)) return answer((fixture.staffSlabs ?? []).filter((s) => s.staff_class === params[1]));
        if (/FROM targets\.incentive_tag_bonuses/.test(text)) return answer(fixture.tagBonuses ?? []);
        if (/FROM targets\.incentive_gates/.test(text)) return answer(fixture.gates ?? []);
        if (/FROM targets\.incentive_settings WHERE scheme_id/.test(text)) return answer([{ ...SETTINGS, ...fixture.settings, kitty_bill: fixture.kittyBill ?? null }]);
        if (/FROM targets\.rso_salary/.test(text)) return answer(fixture.salaries ?? []);
        if (/FROM targets\.rso_targets/.test(text)) return answer(fixture.rsoTargets ?? []);
        if (/SELECT emp_code, role, is_active/.test(text)) return answer(fixture.roles ?? []);
        if (/SELECT id, code, name FROM core\.branches/.test(text)) return answer(BRANCHES);
        if (/FROM targets\.store_targets st/.test(text)) return answer(fixture.storeTargets ?? []);
        if (/FROM sales\.transactions st/.test(text)) return answer(fixture.storeSale ?? []);
        if (/WITH base AS/.test(text)) return answer(fixture.split ?? []);
        if (/DISTINCT ON \(q\.emp\)/.test(text)) return answer(fixture.primary ?? []);
        if (/OVER \(PARTITION BY q\.emp\)/.test(text)) return answer(fixture.spread ?? []);
        if (/slsdisc/.test(text)) return answer(fixture.bills ?? []);
        if (/SUM\(collection_value\), 0\)\)::float AS v\s+FROM collections\.daily_performance/.test(text)) return answer(fixture.collection ?? []);
        if (/SUM\(net_value_total\)[\s\S]*FROM kitty\.monthly_performance WHERE period_month = \$1 AND rso_key IS NOT NULL GROUP BY rso_key/.test(text)) return answer(fixture.kittyNet ?? []);
        if (/SUM\(net_value_total\)[\s\S]*FROM kitty\.monthly_performance WHERE period_month = \$1 AND _branch_id IS NOT NULL GROUP BY _branch_id/.test(text)) return answer(fixture.kittyNetBranch ?? []);
        if (/SUM\(new_value_total\)[\s\S]*FROM kitty\.monthly_performance\s+WHERE period_month = \$1\s+GROUP BY rso_key, _branch_id/.test(text)) return answer(fixture.kittyGross ?? []);
        if (text.includes('AS has_kitty_periods')) return answer([{ has_kitty_periods: true }]);
        if (/FROM core\.v_active_branches[\s\S]*id\s*=\s*ANY/i.test(text)) return answer(fixture.kittyRoster ?? []);
        if (/FROM kitty\.period_performance WHERE period_month = \$1 AND period_no > 0 GROUP BY period_no/.test(text)) return answer(fixture.kittyWindows ?? []);
        if (/FROM kitty\.period_performance\s+WHERE period_month = \$1 AND period_no > 0 AND rso_key IS NOT NULL/.test(text)) return answer(fixture.kittyPeriods ?? []);
        if (/\) roster/.test(text)) return answer(fixture.roster ?? []);
        return answer();
    };
    pool.connect = async () => ({ query: (...args) => pool.query(...args), release() {} });
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    try {
        const payout = await fn();
        return { payout, warnings, whatIfWarnings: warnings.filter((w) => w.startsWith('[what-if]')), by: new Map(payout.rows.map((row) => [row.rso_key, row])) };
    } finally { pool.query = query; pool.connect = connect; console.warn = warn; }
};
const ADMIN = Object.freeze({ role: 'admin' });
const rsoRun = (fixture, { engine = service, user = ADMIN } = {}) => scripted(fixture,
    () => engine.computeIncentive({ month: fixture.month, user, ...(fixture.today ? { today: fixture.today } : {}) }));
const staffRun = (fixture, { engine = service, user = ADMIN, staffClass = 'store_manager' } = {}) => scripted(fixture,
    () => engine.computeStaffPayout({ month: fixture.month, staffClass, user, ...(fixture.today && engine === service ? { today: fixture.today } : {}) }));

/* ─── fixture helpers ─────────────────────────────────────────────────── */
const ladder = (head, rows, basis = 'own_target') => rows.map(([threshold, rate, type = 'pct'], index) => ({ head_slug: head, tier: index + 1,
    threshold_pct: threshold.toFixed(8), rate: rate.toFixed(8), rate_type: type, basis }));
const staffLadder = (staffClass, head, rows) => rows.map(([threshold, rate, type], index) => ({ staff_class: staffClass, head_slug: head, tier: index + 1,
    threshold_pct: threshold.toFixed(8), rate: rate.toFixed(8), rate_type: type }));
const gate = (head, metric, threshold, direction = 'down', slabs = 1) => ({ head_slug: head, gate_metric: metric, gate_category: null,
    threshold_pct: threshold.toFixed(8), slabs_down: slabs, direction });
const salaryRow = (code, branch) => ({ rso_key: `E:${code}`, rso_name: `Synthetic RSO ${code}`, emp_code: String(code), salary: '100000.00', branch_id: branch });
const target = (code, head, value) => ({ rso_key: `E:${code}`, head_slug: head, method: 'absolute', multiple: null, param: value.toFixed(4), resolved_value: value.toFixed(2) });
const split = (code, category, total, extra = {}) => ({ rso_key: `E:${code}`, main_category: category, total_sale: total, special_sale: 0,
    special_pct_pay: 0, special_flat_pay: 0, sub_tag: 0, ...extra });
const storeTarget = (branch, head, value) => ({ branch_id: branch, head_slug: head, resolved_value: value.toFixed(2) });
const OCT = { 3: [['2026-10-01', '2026-10-10'], ['2026-10-11', '2026-10-20'], ['2026-10-21', '2026-10-31']], 2: [['2026-10-01', '2026-10-15'], ['2026-10-16', '2026-10-31']] };
const storedWindows = (k, rsos) => OCT[k].map(([s, e], i) => ({ period_no: i + 1, s, e, n: rsos }));
const OCT_BILL_RULE = Object.freeze({
    enabled: true, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: Object.freeze({ gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique', 'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond',
        'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique' }),
    others_as: 'ignore',
});
const diamondBill = (invno, code) => ({ branch_id: 1, code: 'MMK', invno, bill_date: '2026-10-05', bill_value: 100000, kitty_amount: 60000, share_pct: 60,
    has_gold_plain: false, has_diamond: true, has_antique: false, has_others: false, sellers: [`E:${code}`] });
/** A row as it would be with no what-if. */
const without = (row) => { const { what_if: _, ...rest } = row; return rest; };
const payloadWithout = (payout) => ({ ...payout, rows: payout.rows.map(without) });
const headOf = (row, head) => row.what_if.heads.find((h) => h.head === head);

/* The Nimra-like row of the owner's screenshot: MMK, October 2026, read on
   22 October. Diamond on showroom share 7.74% (72,87,216 of 9,40,44,430),
   own sale 5,43,017; Antique 29.57%, own 57,39,261; the showroom made 72.34%
   of its sale target (one slab down on both). Kitty K = 3 on "Carry to next
   cycle, cut on last": P1 New Value 1,25,000, PreMature 26,000 (Final Value
   99,000); P2 1,75,000 / 3,000 / 1,72,000; P3 running at 0; collection 60%
   of its target, under 75% (one slab down on Kitty). Kitty on bill: two
   Diamond bills, 200. Scorecard 95% → the 100% tier. RSO 772 sells in CHK,
   which made its target, has no collection target and a scorecard that is
   off: nothing works against them. */
const nimraFixture = (over = {}) => ({
    month: '2026-10', today: '2026-10-22',
    slabs: [...ladder('diamond', [[0, 0.2], [5, 0.25], [7.5, 0.3], [10, 0.35]], 'showroom_share'),
        ...ladder('antique', [[0, 0.15], [20, 0.2], [25, 0.25], [35, 0.3]], 'showroom_share'),
        ...ladder('kitty', [[0, 3], [50, 5], [100, 8.5], [150, 10]])],
    gates: [gate('diamond', 'store_total_sale', 80), gate('antique', 'store_total_sale', 80), gate('kitty', 'collection', 75)],
    settings: { kitty_periods_count: 3, kitty_negative_basis: 'carry_next_period', kitty_negative_deduct_pct: '10.00000000' },
    kittyBill: OCT_BILL_RULE,
    salaries: [salaryRow(771, 1), salaryRow(772, 2)],
    rsoTargets: [target(771, 'kitty', 123000), target(771, 'collection', 500000), target(772, 'kitty', 90000)],
    storeSale: [{ branch_id: 1, sale: 94044430, diamond: 7287216, antique: 27809000 }, { branch_id: 2, sale: 9000000, diamond: 900000, antique: 2000000 }],
    storeTargets: [storeTarget(1, 'sale', 130000000), storeTarget(2, 'sale', 10000000)],
    split: [split(771, 'diamond-jewellery', 543017), split(771, 'pjws', 5739261), split(772, 'diamond-jewellery', 300000), split(772, 'pjws', 200000)],
    primary: [{ rso_key: 'E:771', branch_id: 1, code: 'MMK' }, { rso_key: 'E:772', branch_id: 2, code: 'CHK' }],
    kittyWindows: storedWindows(3, 2),
    kittyPeriods: [[771, 1, 125000, 99000], [771, 2, 175000, 172000], [771, 3, 0, 0], [772, 1, 30000, 30000], [772, 2, 30000, 30000], [772, 3, 0, 0]]
        .map(([code, no, gross, net]) => ({ rso_key: `E:${code}`, period_no: no, gross, net })),
    kittyNet: [{ rso_key: 'E:771', v: 271000 }, { rso_key: 'E:772', v: 60000 }],
    kittyGross: [{ rso_key: 'E:771', _branch_id: 1, v: 300000 }, { rso_key: 'E:772', _branch_id: 2, v: 60000 }],
    collection: [{ rso_key: 'E:771', v: 300000 }],
    bills: [diamondBill('5001', 771), diamondBill('5002', 771)],
    scores: { 1: 95, 2: 95 }, scoringOff: [2],
    ...over,
});

const slabCol = (part, key) => part.slabs.map((s) => s[key]);

test('Kitty projections wait for the opening cycle and resume on its first confirmed zero', async () => {
    const ready = nimraFixture({ today: '2026-10-21' });
    const pending = await rsoRun({ ...ready,
        kittyWindows: ready.kittyWindows.filter((w) => w.period_no < 3),
        kittyPeriods: ready.kittyPeriods.filter((p) => p.period_no < 3),
    });
    const before = pending.by.get('E:771');
    assert.equal(before.heads.kitty.periods[2].sync_pending, true);
    assert.equal(before.what_if, undefined);
    assert.deepEqual(pending.whatIfWarnings, []);

    const after = (await rsoRun(ready)).by.get('E:771');
    assert.equal(after.heads.kitty.periods[2].actual, 0);
    assert.deepEqual(after.heads.kitty.periods.slice(0, 2), before.heads.kitty.periods.slice(0, 2));
    assert.equal(headOf(after, 'kitty').parts[2].period.running, true);
});

test('a showroom opening in P3 gets projections for its trading cycle', async () => {
    for (const basis of ['fixed_pct', 'carry_next_period']) {
        const fx = nimraFixture();
        fx.settings = { ...fx.settings, kitty_negative_basis: basis };
        fx.kittyRoster = [{ id: 1, active_since: '2026-10-21' }, { id: 2, active_since: '2020-01-01' }];
        fx.kittyWindows.forEach((w) => { w.branch_ids = w.period_no === 3 ? [1, 2] : [2]; });
        fx.kittyPeriods = fx.kittyPeriods.filter(p => p.rso_key !== 'E:771' || p.period_no === 3);
        const { by, whatIfWarnings } = await rsoRun(fx);
        const row = by.get('E:771');
        assert.deepEqual(row.heads.kitty.periods.map(p => p.total), [null, null, 0]);
        assert.deepEqual(headOf(row, 'kitty').parts.map(p => p.period.no), [3]);
        assert.deepEqual(whatIfWarnings, []);
    }
});

test('Nimra-like row: the payout is exactly the screenshot, and the Diamond ladder pays each slab\'s own rate on today\'s own sale of 5,43,017', async () => {
    const { by, whatIfWarnings } = await rsoRun(nimraFixture());
    const row = by.get('E:771');
    assert.deepEqual(whatIfWarnings, [], 'every row reproduced the payout');
    /* The payout itself, as the page shows it. */
    assert.equal(row.heads.diamond.share_pct, 7.74);
    assert.equal(row.heads.diamond.slab_pay, 1357.54);
    assert.equal(row.heads.antique.share_pct, 29.57);
    assert.equal(row.heads.antique.slab_pay, 11478.52);
    assert.deepEqual(row.heads.kitty.periods.map((p) => [p.final_value, p.slab_rate, p.total]), [[99000, 8.5, 8415], [172000, 8.5, 14620], [0, 3, 0]]);
    assert.equal(row.heads.kitty_bill.total, 200);
    assert.equal(row.base_incentive, 36071.06);
    assert.equal(row.total, 36071.06, '95% is the 100% tier');

    const w = row.what_if;
    assert.equal(w.as_of, '2026-10-22');
    assert.equal(w.running, true);
    assert.deepEqual(w.heads.map((h) => h.head), ['diamond', 'antique', 'kitty'], 'no ladder for Kitty on bill or special tags');
    const dia = headOf(row, 'diamond');
    assert.deepEqual([dia.basis, dia.measure, dia.value_kind, dia.shift], ['showroom_share', 'share', 'own_sale', { down: 1, up: 0 }]);
    const [part] = dia.parts;
    assert.deepEqual([part.period, part.value, part.now_pct, part.target, part.reached, part.paid, part.pay, part.negative],
        [null, 543017, 7.74, null, 3, 2, 1357.54, false]);
    /* "5 par ye, 10 par kitna": 0.2%, 0.25%, 0.3%, 0.35% of 5,43,017. */
    assert.deepEqual(slabCol(part, 'pay_on_value'), [1086.03, 1357.54, 1629.05, 1900.56]);
    assert.deepEqual(slabCol(part, 'from_pct'), [0, 5, 7.5, 10]);
    assert.deepEqual(slabCol(part, 'rate'), [0.2, 0.25, 0.3, 0.35]);
    assert.deepEqual(slabCol(part, 'rate_type'), ['pct', 'pct', 'pct', 'pct']);
});

test('Nimra-like row: "agar store 80% kar leta" is one condition moving Diamond and Antique a slab up; collection at 75% lifts P1 and P2 to 10%, each with its cycle number', async () => {
    const row = (await rsoRun(nimraFixture())).by.get('E:771');
    const gates = row.what_if.gates;
    assert.equal(gates.length, 2, 'one scenario per condition, not per head');
    const store = gates.find((g) => g.metric === 'store_total_sale');
    assert.deepEqual({ ...store, changes: null }, { metric: 'store_total_sale', category: null, dir: 'down', threshold_pct: 80, now_pct: 72.34,
        showrooms: ['MMK'], more: 9955570, changes: null, base_from: 36071.06, base_to: 39212.2, total_from: 36071.06, total_to: 39212.2, gain: 3141.14 });
    assert.deepEqual(store.changes, [
        { head: 'diamond', period_no: null, from: 1357.54, to: 1629.05, slab_from: 2, slab_to: 3, rate_from: 0.25, rate_to: 0.3, rate_type_from: 'pct', rate_type_to: 'pct' },
        { head: 'antique', period_no: null, from: 11478.52, to: 14348.15, slab_from: 2, slab_to: 3, rate_from: 0.2, rate_to: 0.25, rate_type_from: 'pct', rate_type_to: 'pct' },
    ]);
    const coll = gates.find((g) => g.metric === 'collection');
    assert.deepEqual([coll.dir, coll.threshold_pct, coll.now_pct, coll.showrooms, coll.more, coll.gain, coll.total_to], ['down', 75, 60, null, 75000, 4065, 40136.06]);
    assert.deepEqual(coll.changes, [
        { head: 'kitty', period_no: 1, from: 8415, to: 9900, slab_from: 3, slab_to: 4, rate_from: 8.5, rate_to: 10, rate_type_from: 'pct', rate_type_to: 'pct' },
        { head: 'kitty', period_no: 2, from: 14620, to: 17200, slab_from: 3, slab_to: 4, rate_from: 8.5, rate_to: 10, rate_type_from: 'pct', rate_type_to: 'pct' },
    ], 'P3 is already on its lowest slab at 0: nothing changes there');
    /* Nothing here moved a payout figure. */
    assert.equal(row.total, 36071.06);
});

test('Nimra-like row: the Kitty ladder has one part per cycle - P1 and P2 closed (no "more"), P3 running with what each slab needs and pays after the one slab down', async () => {
    const row = (await rsoRun(nimraFixture())).by.get('E:771');
    const kitty = headOf(row, 'kitty');
    assert.deepEqual([kitty.basis, kitty.measure, kitty.value_kind, kitty.shift], ['kitty_cycles', 'target', 'kitty_final', { down: 1, up: 0 }]);
    assert.deepEqual(kitty.parts.map((p) => p.period), [
        { no: 1, from: '2026-10-01', to: '2026-10-10', running: false, not_started: false },
        { no: 2, from: '2026-10-11', to: '2026-10-20', running: false, not_started: false },
        { no: 3, from: '2026-10-21', to: '2026-10-31', running: true, not_started: false },
    ]);
    const [p1, p2, p3] = kitty.parts;
    assert.deepEqual([p1.value, p1.now_pct, p1.target, p1.reached, p1.paid, p1.pay], [99000, 304.9, 41000, 4, 3, 8415]);
    assert.deepEqual(slabCol(p1, 'pay_on_value'), [2970, 4950, 8415, 9900]);
    assert.deepEqual([p2.value, p2.reached, p2.paid, p2.pay], [172000, 4, 3, 14620]);
    for (const p of [p1, p2]) for (const key of ['more', 'pays_after', 'total_after']) assert.deepEqual(slabCol(p, key), [null, null, null, null], `closed cycle: ${key}`);
    assert.deepEqual([p3.value, p3.reached, p3.paid, p3.pay], [0, 1, 1, 0], 'the one slab down clamps to the lowest slab');
    /* 50% of 41,000 is 20,500 more New Value: reaches 5%, paid 3% after the one slab down, on a Final Value of 20,500. */
    assert.deepEqual(slabCol(p3, 'more'), [null, 20500, 41000, 61500]);
    assert.deepEqual(slabCol(p3, 'pays_after'), [null, 615, 2050, 5227.5]);
    assert.deepEqual(slabCol(p3, 'total_after'), [null, 36686.06, 38121.06, 41298.56]);
    /* If reached, P1 at the top slab with today's conditions pays 8.5% (one down), with the collection condition met 10%. The
       condition is the month's, so met it lifts P2 too: the incentive then is the collection scenario's 40,136.06. */
    assert.deepEqual([p1.slabs[3].paid_if_reached, p1.slabs[3].pay_if_reached, p1.slabs[3].paid_if_reached_all_met, p1.slabs[3].pay_if_reached_all_met],
        [3, 8415, 4, 9900]);
    assert.deepEqual([p1.slabs[3].total_if_reached, p1.slabs[3].total_if_reached_all_met], [36071.06, 40136.06]);
});

test('Nimra-like row: if the Diamond 0.35% slab is reached it pays 0.3% with today\'s store sale and 0.35% with the condition met; Diamond "more" is the share formula, re-verified', async () => {
    const row = (await rsoRun(nimraFixture())).by.get('E:771');
    const [part] = headOf(row, 'diamond').parts;
    const top = part.slabs[3];
    assert.deepEqual([top.paid_if_reached, top.pay_if_reached, top.total_if_reached], [3, 1629.05, 36342.57]);
    /* Diamond's condition met is the store at 80% - one store sale, which Antique's condition reads too, so Antique is a slab
       up as well (0.25% of 57,39,261 = 14,348.15): 36,071.06 - 1,357.54 + 1,900.56 - 11,478.52 + 14,348.15. */
    assert.deepEqual([top.paid_if_reached_all_met, top.pay_if_reached_all_met, top.total_if_reached_all_met], [4, 1900.56, 39483.71]);
    /* The slab reached today, with its condition met, is the "agar store 80% kar leta" figure itself. */
    assert.equal(part.slabs[2].total_if_reached_all_met, row.what_if.gates.find((g) => g.metric === 'store_total_sale').total_to);
    /* The lowest slab, if it were the one reached, is paid as the lowest (the one down clamps). */
    assert.deepEqual([part.slabs[0].paid_if_reached, part.slabs[0].pay_if_reached], [1, 1086.03]);
    /* Slabs 1-3 are reached already: nothing to add. The 10% slab: e >= (10 x 9,40,44,430 - 100 x 72,87,216) / 90 = 23,52,474.44 -> 23,52,475,
       sold by the RSO, so the showroom's total sale grows too (74.15%: still one slab down) - 0.3% of 28,95,492 = 8,686.48. */
    assert.deepEqual(slabCol(part, 'more'), [null, null, null, 2352475]);
    assert.deepEqual(slabCol(part, 'pays_after'), [null, null, null, 8686.48]);
    assert.equal(part.slabs[3].total_after, 43400);
    /* Re-verified: a rupee less does not reach 10%. */
    const share = (extra) => service.showroomShare([1], () => 7287216 + extra, () => 94044430 + extra).share;
    assert.ok(share(2352475) >= 10 && share(2352474) < 10);
});

test('Nimra-like row: the combined figures - every condition met, every head at its top slab, and that at the best scoring tier; a row with nothing against it has no "every condition met"', async () => {
    const { by } = await rsoRun(nimraFixture());
    const row = by.get('E:771');
    const combined = Object.fromEntries(row.what_if.combined.map((c) => [c.key, c]));
    assert.deepEqual(Object.keys(combined), ['all_conditions', 'all_top', 'all_top_best_score']);
    const all = combined.all_conditions;
    assert.deepEqual([all.payout_pct, all.base_to, all.total_to, all.gain], [100, 43277.2, 43277.2, 7206.14]);
    assert.deepEqual(all.changes.map((c) => [c.head, c.period_no, c.rate_to, c.to]),
        [['diamond', null, 0.3, 1629.05], ['antique', null, 0.25, 14348.15], ['kitty', 1, 10, 9900], ['kitty', 2, 10, 17200]]);
    /* Round 2 leaves this as it was: P1 and P2 are over but had already REACHED the top slab (paid a slab down only for
       the collection condition, which "every condition met" meets); only the running P3 is moved to the top. */
    const top = combined.all_top;
    assert.deepEqual([top.payout_pct, top.base_to, top.total_to], [100, 46418.34, 46418.34]);
    assert.deepEqual(top.changes.map((c) => [c.head, c.period_no, c.slab_to, c.rate_to]),
        [['diamond', null, 4, 0.35], ['antique', null, 4, 0.3], ['kitty', 1, 4, 10], ['kitty', 2, 4, 10], ['kitty', 3, 4, 10]]);
    const best = combined.all_top_best_score;
    assert.deepEqual([best.payout_pct, best.base_to, best.total_to, best.gain], [120, 46418.34, 55702.01, 19630.95]);
    /* Scoring in every figure: the tiers on today's base. */
    assert.deepEqual(row.what_if.score, { score_pct: 95, payout_pct: 100, base: 36071.06, negative: false, tiers: [
        { from_pct: 0, up_to_pct: 90, payout_pct: 90, total: 32463.95, now: false },
        { from_pct: 90.1, up_to_pct: 100.99, payout_pct: 100, total: 36071.06, now: true },
        { from_pct: 101, up_to_pct: 124.99, payout_pct: 110, total: 39678.17, now: false },
        { from_pct: 125, up_to_pct: null, payout_pct: 120, total: 43285.27, now: false },
    ] });
    /* 772: CHK made its target, no collection target, scorecard off. */
    const other = by.get('E:772');
    assert.deepEqual(other.what_if.gates, []);
    assert.equal(other.what_if.score, null, 'scorecard off: no tiers');
    assert.deepEqual(other.what_if.combined.map((c) => c.key), ['all_top'], 'nothing against them, no scorecard: only the top-slab figure');
});

/* ─── own target ──────────────────────────────────────────────────────── */
const ownFixture = (over = {}) => ({
    month: '2026-10', today: '2026-10-22',
    slabs: ladder('diamond', [[50, 0.25], [80, 0.5], [100, 0.75], [120, 1]]),
    tagBonuses: [{ head_slug: 'diamond', main_category: null, tag_threshold: '70000.00', bonus_pct: '0.50000000', min_tier: 3 }],
    gates: [gate('diamond', 'store_total_sale', 80), gate('diamond', 'store_category_sale', 110, 'up')],
    salaries: [salaryRow(801, 3), salaryRow(802, 3), salaryRow(803, 4)],
    rsoTargets: [target(801, 'diamond', 1000003), target(802, 'diamond', 400000), target(803, 'diamond', 1000000)],
    storeSale: [{ branch_id: 3, sale: 9000000, diamond: 1000000, antique: 0 }, { branch_id: 4, sale: 7500000, diamond: 1000000, antique: 0 }],
    storeTargets: [storeTarget(3, 'sale', 10000000), storeTarget(4, 'sale', 10000000), storeTarget(3, 'diamond', 1000000), storeTarget(4, 'diamond', 1000000)],
    split: [split(801, 'diamond-jewellery', 912345.67, { sub_tag: 100000 }), split(802, 'diamond-jewellery', 500000, { sub_tag: 100000 }),
        split(803, 'diamond-jewellery', 300000, { sub_tag: 100000 })],
    primary: [{ rso_key: 'E:801', branch_id: 3, code: 'S3' }, { rso_key: 'E:802', branch_id: 3, code: 'S3' }, { rso_key: 'E:803', branch_id: 4, code: 'S4' }],
    scores: { 3: 80, 4: 80 },
    ...over,
});

test('own target: "more" is exact to the rupee (ceil), the tag bonus that starts at slab 3 shows in the incentive after, the top slab has no "more", and below the lowest slab the first slab\'s "more" is paid with the condition applied', async () => {
    const { by, whatIfWarnings } = await rsoRun(ownFixture());
    assert.deepEqual(whatIfWarnings, []);
    /* 801: 9,12,345.67 of 10,00,003 = 91.2%, the 0.5% slab; scored at 90%. */
    const r801 = by.get('E:801');
    const [p] = headOf(r801, 'diamond').parts;
    assert.deepEqual([p.reached, p.paid, p.target, p.now_pct], [2, 2, 1000003, 91.2]);
    /* 100% needs 87,657.33 more: 87,658 whole rupees (87,657 falls short). */
    assert.deepEqual(slabCol(p, 'more'), [null, null, 87658, 287658]);
    assert.deepEqual(slabCol(p, 'pays_after'), [null, null, 7500.03, 12000.04]);
    /* At slab 3 the tag bonus (0.5% of 1,00,000 = 500) starts: 7,500.0275 + 500 = 8,000.03, x 90% = 7,200.03 (scored). */
    assert.equal(p.slabs[2].total_after, 7200.03);
    assert.equal(r801.total, 4105.56, '0.5% of 9,12,345.67 = 4,561.73, x 90%');
    /* The up condition (Diamond store sale at 110%) is not met: listed, direction up. */
    const up = r801.what_if.gates.find((g) => g.metric === 'store_category_sale');
    assert.deepEqual([up.dir, up.category, up.threshold_pct, up.now_pct, up.more], ['up', 'diamond', 110, 100, 100000]);
    assert.deepEqual(up.changes.map((c) => [c.head, c.slab_from, c.slab_to, c.bonus_from, c.bonus_to]), [['diamond', 2, 3, 0, 500]]);
    /* 802: 125% is the top slab: nothing above it to add. */
    const [top] = headOf(by.get('E:802'), 'diamond').parts;
    assert.deepEqual([top.reached, top.paid], [4, 4]);
    assert.deepEqual(slabCol(top, 'more'), [null, null, null, null]);
    /* 803: 30% is below the lowest slab (no slab, no condition read); the store at 75% would take the first slab down - it clamps. */
    const r803 = by.get('E:803');
    const [low] = headOf(r803, 'diamond').parts;
    assert.deepEqual([low.reached, low.paid, low.pay], [null, null, 0]);
    assert.deepEqual(slabCol(low, 'more'), [200000, 500000, 700000, 900000]);
    /* Every condition applied as the engine would: the extra Diamond sale is the showroom's too. +2,00,000: store 77% (one down)
       but Diamond store 120% of its target (the 110% up condition, one up) - the 0.25% slab, 1,250. +5,00,000: store 80% (no
       down), Diamond 150% (one up) - the 100% slab's 0.75% of 8,00,000 = 6,000; then 1% of 10,00,000 and of 12,00,000 (top). */
    assert.deepEqual(slabCol(low, 'pays_after'), [1250, 6000, 10000, 12000]);
    assert.equal(r803.what_if.gates.some((g) => g.metric === 'store_total_sale'), false, 'a down condition is not against a head that reached no slab');
    /* If reached: the 120% slab with today's store (75%) pays the 100% one; with the condition met (and the up one) the top. */
    assert.deepEqual([low.slabs[3].paid_if_reached, low.slabs[3].paid_if_reached_all_met], [3, 4]);
});

/* ─── Kitty month, K ≥ 2 prev_period_slab, an up condition ─────────────── */
const kittyMonthFixture = () => ({
    month: '2026-10', today: '2026-10-22',
    slabs: ladder('kitty', [[0, 3], [100, 5]]),
    settings: { kitty_periods_count: 1, kitty_negative_deduct_pct: '10.00000000' },
    salaries: [salaryRow(811, 5)],
    rsoTargets: [target(811, 'kitty', 100000)],
    kittyNet: [{ rso_key: 'E:811', v: -5000 }], kittyGross: [{ rso_key: 'E:811', _branch_id: 5, v: 20000 }],
    scores: { 5: 95 },
});
const prevSlabFixture = () => ({
    month: '2026-10', today: '2026-10-25',
    slabs: ladder('kitty', [[0, 3], [100, 5]]),
    gates: [gate('kitty', 'kitty_vs_store_kitty', 90, 'up')],
    settings: { kitty_periods_count: 3, kitty_negative_basis: 'prev_period_slab', kitty_negative_deduct_pct: '10.00000000' },
    salaries: [salaryRow(812, 6)],
    rsoTargets: [target(812, 'kitty', 120000)],
    storeTargets: [storeTarget(6, 'kitty', 1000000)],
    kittyWindows: storedWindows(3, 1),
    kittyPeriods: [[1, 50000, 50000], [2, 10000, -2000], [3, 0, 0]].map(([no, gross, net]) => ({ rso_key: 'E:812', period_no: no, gross, net })),
    kittyNet: [{ rso_key: 'E:812', v: 48000 }], kittyGross: [{ rso_key: 'E:812', _branch_id: 6, v: 60000 }],
    scores: { 6: 95 },
});
const collectionFixture = () => ({
    month: '2026-10', today: '2026-10-22',
    slabs: [...ladder('collection', [[90, 0.5], [100, 1], [110, 1.5]]), ...ladder('kitty', [[0, 3], [100, 5]])],
    gates: [gate('kitty', 'collection', 100)],
    salaries: [salaryRow(821, 7)],
    rsoTargets: [target(821, 'collection', 1000000), target(821, 'kitty', 100000)],
    collection: [{ rso_key: 'E:821', v: 950000 }],
    kittyNet: [{ rso_key: 'E:821', v: 120000 }], kittyGross: [{ rso_key: 'E:821', _branch_id: 7, v: 120000 }],
    scores: { 7: 95 },
});

test('Kitty: a negative month NET is negative with no pay on value; K = 3 on "prev_period_slab" walks the cut; an up condition not met is a scenario with dir up', async () => {
    const monthly = await rsoRun(kittyMonthFixture());
    const m = monthly.by.get('E:811');
    assert.equal(m.base_incentive, -500, 'cut 10% of the negative NET');
    const [part] = headOf(m, 'kitty').parts;
    assert.deepEqual([headOf(m, 'kitty').basis, part.value, part.negative, part.paid], ['kitty_month', -5000, true, null]);
    assert.deepEqual(slabCol(part, 'pay_on_value'), [null, null]);
    /* 80,000 more New Value reaches 100%: NET -5,000 + 80,000 = 75,000 at 5%. */
    assert.deepEqual(slabCol(part, 'more'), [null, 80000]);
    assert.deepEqual(slabCol(part, 'pays_after'), [null, 3750]);
    assert.equal(m.what_if.score.negative, true);
    assert.deepEqual(m.what_if.score.tiers.map((t) => t.total), [-500, -500, -500, -500], 'a negative base is kept in full at every tier');

    const prev = await rsoRun(prevSlabFixture());
    const r = prev.by.get('E:812');
    /* P1 125% -> 5% = 2,500; P2 negative, cut at P1's 5% = 100; P3 0. */
    assert.deepEqual(r.heads.kitty.periods.map((p) => p.total), [2500, -100, 0]);
    const kitty = headOf(r, 'kitty');
    assert.equal(kitty.value_kind, 'kitty_net');
    assert.deepEqual(kitty.parts.map((p) => [p.value, p.negative, p.paid]), [[50000, false, 2], [-2000, true, null], [0, false, 1]]);
    /* If P1 had reached only the 0% slab, P1 pays 3% and P2's cut walks back to 3%: 1,500 - 60. */
    assert.deepEqual([kitty.parts[0].slabs[0].pay_if_reached, kitty.parts[0].slabs[0].total_if_reached], [1500, 1440]);
    /* Store Kitty at 6% of its target: the up condition (90%) is not met. Met, every paid window moves up a slab. */
    const up = r.what_if.gates.find((g) => g.metric === 'kitty_vs_store_kitty');
    assert.deepEqual([up.dir, up.threshold_pct, up.now_pct, up.more], ['up', 90, 6, 840000]);
    assert.deepEqual(up.changes.map((c) => [c.period_no, c.rate_from, c.rate_to]), [[3, 3, 5]], 'P1 is already on the top slab; P2 is negative');
});

/* ─── collection ──────────────────────────────────────────────────────── */
test('collection: the head\'s ladder, its "more", and the Kitty collection condition as a scenario with what must be collected', async () => {
    const { by } = await rsoRun(collectionFixture());
    const row = by.get('E:821');
    const col = headOf(row, 'collection');
    assert.deepEqual([col.basis, col.value_kind, col.shift], ['collection', 'collection', { down: 0, up: 0 }]);
    const [p] = col.parts;
    assert.deepEqual([p.value, p.target, p.reached, p.paid, p.pay], [950000, 1000000, 1, 1, 4750]);
    assert.deepEqual(slabCol(p, 'pay_on_value'), [4750, 9500, 14250]);
    assert.deepEqual(slabCol(p, 'more'), [null, 50000, 150000]);
    /* 50,000 more: collection 1% of 10,00,000 = 10,000, and the Kitty condition is met (5%, 6,000 not 3,600). */
    assert.deepEqual(slabCol(p, 'pays_after'), [null, 10000, 16500]);
    assert.equal(p.slabs[1].total_after, 16000);
    /* No condition on the collection head: the all-met figures are the plain ones. */
    for (const s of p.slabs) assert.deepEqual([s.paid_if_reached_all_met, s.pay_if_reached_all_met, s.total_if_reached_all_met], [s.paid_if_reached, s.pay_if_reached, s.total_if_reached]);
    const cg = row.what_if.gates.find((g) => g.metric === 'collection');
    assert.deepEqual([cg.dir, cg.threshold_pct, cg.now_pct, cg.more, cg.showrooms], ['down', 100, 95, 50000, null]);
    /* Collection at 100% is also the Collection head's 100% slab - one collection %, read by both - paid on today's
       collection of 9,50,000 (1% = 9,500): the condition is met "is value par", nothing collected yet. */
    assert.deepEqual(cg.changes, [
        { head: 'kitty', period_no: null, from: 3600, to: 6000, slab_from: 1, slab_to: 2, rate_from: 3, rate_to: 5, rate_type_from: 'pct', rate_type_to: 'pct' },
        { head: 'collection', period_no: null, from: 4750, to: 9500, slab_from: 1, slab_to: 2, rate_from: 0.5, rate_to: 1, rate_type_from: 'pct', rate_type_to: 'pct' },
    ]);
    assert.deepEqual([cg.total_from, cg.total_to], [8350, 15500]);
});

/* ─── one number: a slab and a condition on the same measure ──────────── */
/* Reviewed 22-Oct-2026: the staff Sale slab and the "store sale below 80%" rule are both the showroom's sale ÷ its sale
   target; the RSO Collection slab and Kitty's collection condition are both collection ÷ collection target. Moving one
   without the other gave two incentives for the same store (₹8,850 on the Sale ladder, ₹7,350 on the 80% line). The
   ground truth here is the engine itself, with the TARGET moved so the measure lands where the what-if says, the value
   paid on left as it is ("is value par"). */
test('one number (staff): "if the store made 80%", the Sale ladder\'s 80% slab and "every condition met" are the engine\'s own figure for a store at 80%', async () => {
    const row = (await staffRun(staffFixture())).by.get('store_manager:901');
    const atPct = async (fx, pct) => (await staffRun(staffFixture({ storeSale: fx.storeSale,
        storeTargets: [storeTarget(1, 'sale', fx.storeSale[0].sale * 100 / pct), storeTarget(1, 'kitty', 500000)] }))).by.get('store_manager:901');
    const real80 = await atPct(staffFixture(), 80);
    assert.deepEqual([real80.heads.sale.total, real80.heads.diamond.total, real80.heads.antique.total, real80.total], [2500, 1350, 1500, 8850]);
    const [sale] = headOf(row, 'sale').parts;
    const gate80 = row.what_if.gates.find((g) => g.metric === 'store_sale_80');
    const all = row.what_if.combined.find((c) => c.key === 'all_conditions');
    assert.deepEqual([gate80.total_to, sale.slabs[1].total_if_reached, sale.slabs[1].total_if_reached_all_met, all.total_to], [8850, 8850, 8850, 8850]);
    assert.equal(sale.slabs[2].total_if_reached, (await atPct(staffFixture(), 100)).total, 'the 100% slab');
    /* Diamond's "if reached, every condition met" is the store at 80%: the Sale head is on its 80% slab there too. */
    const [dia] = headOf(row, 'diamond').parts;
    assert.equal(dia.slabs[1].total_if_reached_all_met, 8850);
    /* A store at 90% today: its lowest Sale slab (from 0%), if that were the slab, is a store under 80%, so the rule takes
       Diamond and Antique a slab down (the engine at 40%: 1,000 + 810 + 500 + 3,500). */
    const fx90 = staffFixture({ storeSale: [{ branch_id: 1, sale: 9000000, diamond: 810000, antique: 2400000 }] });
    const row90 = (await staffRun(fx90)).by.get('store_manager:901');
    const real40 = await atPct(fx90, 40);
    assert.deepEqual([real40.heads.diamond.slab_down, real40.heads.antique.slab_down, real40.total], [1, 1, 5810]);
    assert.equal(headOf(row90, 'sale').parts[0].slabs[0].total_if_reached, real40.total);
    assert.equal(headOf(row90, 'sale').parts[0].slabs[1].total_if_reached, row90.total, 'the slab reached today, at today\'s 90%');
});

test('one number (RSO): the Collection ladder and Kitty\'s collection condition read one collection % - each slab, the condition and "every condition met" are the engine\'s own figures', async () => {
    const fx = collectionFixture();
    const row = (await rsoRun(fx)).by.get('E:821');
    const atPct = async (pct) => (await rsoRun({ ...fx, rsoTargets: [target(821, 'collection', 950000 * 100 / pct), target(821, 'kitty', 100000)] })).by.get('E:821');
    const real100 = await atPct(100);
    assert.deepEqual([real100.heads.collection.pay, real100.heads.kitty.total, real100.total], [9500, 6000, 15500]);
    const [col] = headOf(row, 'collection').parts;
    assert.deepEqual([col.slabs[1].pay_if_reached, col.slabs[1].total_if_reached], [9500, 15500], 'at 100% Kitty\'s condition (< 100%) no longer takes it down');
    const real110 = await atPct(110);
    assert.deepEqual([col.slabs[2].pay_if_reached, col.slabs[2].total_if_reached], [real110.heads.collection.pay, real110.total]);
    assert.equal(row.what_if.gates.find((g) => g.metric === 'collection').total_to, real100.total);
    assert.equal(row.what_if.combined.find((c) => c.key === 'all_conditions').total_to, real100.total);
    /* Collecting the 50,000 is more again: the head is then paid on 10,00,000 (1% = 10,000). */
    assert.equal(col.slabs[1].total_after, 16000);
});

/* ─── rupees added are scored as the scorecard would score them ───────── */
const card = (key, label, sourceKey, targetPct, weight) => ({ param_key: key, label, section: 1, measure: 'percent', source: sourceKey ? 'auto' : 'manual',
    source_key: sourceKey, target_value: targetPct.toFixed(8), target_method: 'pct', weightage: weight.toFixed(8), is_active: true });
/** The owner's kind of scorecard: Store Target (the store sale) 40, Kitty Achievement In Value 10, and a typed Mystery Audit 50. */
const SALE_KITTY_CARD = [card('store_target', 'Store Target', 'store_sale', 90, 40), card('kitty_value', 'Kitty Achievement In Value', 'kitty_value', 90, 10),
    card('mystery_audit', 'Mystery Audit', null, 100, 50)];
/** Nimra-like on that scorecard: store 72.34% of a 90% target = 32.15 of 40, Kitty 3,00,000 of 1,23,000 at 90% = 27.1 of 10,
 *  audit 60 = 30: 89.3, the 90% tier. */
const scoredNimraFixture = (over = {}) => nimraFixture({ scoreCards: SALE_KITTY_CARD, scores: { 1: 60, 2: 95 }, ...over });
/** The collection RSO on an App Payment Share (APPCOLLECTION ÷ collection, 50% target, weight 40) and an audit of 90 (weight
 *  60): 4,30,000 of 9,50,000 = 90.5% of target = 36.2, + 54 = 90.2, the 100% tier. */
const appShareFixture = (over = {}) => ({ ...collectionFixture(), scoreCards: [card('application_payment_share', 'Application Payment Share', 'app_payment', 50, 40),
    card('mystery_audit', 'Mystery Audit', null, 100, 60)], scores: { 7: 90 }, appCollection: [{ rso_key: 'E:821', app: 430000 }], ...over });

test('rupees added are scored as the scorecard would then score them: more store sale or Kitty New Value can lift the tier, more collection can lower the App Payment Share - each as the engine itself', async () => {
    const fx = scoredNimraFixture();
    const row = (await rsoRun(fx)).by.get('E:771');
    assert.deepEqual([row.scoring.total_score_pct, row.payout_pct, row.total], [89.3, 90, 32463.95]);
    /* Diamond's top slab needs 23,52,475 more; sold, the store is at 74.15% of target: score 90.1, the 100% tier. */
    const [dia] = headOf(row, 'diamond').parts;
    const more = dia.slabs[3].more;
    const sold = (await rsoRun(scoredNimraFixture({
        split: fx.split.map((s) => (s.rso_key === 'E:771' && s.main_category === 'diamond-jewellery' ? { ...s, total_sale: s.total_sale + more } : s)),
        storeSale: fx.storeSale.map((s) => (s.branch_id === 1 ? { ...s, sale: s.sale + more, diamond: s.diamond + more } : s)) }))).by.get('E:771');
    assert.deepEqual([sold.scoring.total_score_pct, sold.payout_pct, sold.total], [90.1, 100, 43400]);
    assert.equal(dia.slabs[3].total_after, sold.total);
    /* Kitty P3: the New Value enrolled is the month's Kitty New Value too. */
    const p3 = headOf(row, 'kitty').parts[2];
    for (const s of p3.slabs.filter((x) => x.more != null)) {
        const enrolled = (await rsoRun(scoredNimraFixture({
            kittyPeriods: fx.kittyPeriods.map((p) => (p.rso_key === 'E:771' && p.period_no === 3 ? { ...p, gross: p.gross + s.more, net: p.net + s.more } : p)),
            kittyGross: fx.kittyGross.map((k) => (k.rso_key === 'E:771' ? { ...k, v: k.v + s.more } : k)),
            kittyNet: fx.kittyNet.map((k) => (k.rso_key === 'E:771' ? { ...k, v: k.v + s.more } : k)) }))).by.get('E:771');
        assert.equal(s.total_after, enrolled.total, `P3 slab ${s.no}`);
    }
    assert.deepEqual(slabCol(p3, 'total_after'), [null, 36686.06, 38121.06, 41298.56], 'each lifts the score past 90 (the 100% tier)');
    /* A condition met or a slab reached adds no rupee: today's 90%. */
    assert.equal(row.what_if.gates.find((g) => g.metric === 'store_total_sale').total_to, 35290.98, '39,212.20 x 90%');
    assert.equal(dia.slabs[3].total_if_reached, 32708.31, '36,342.57 x 90%');

    /* Showroom Manager on the same scorecard (store 75% of a 90% target, audit 75): 79.7, the 90% tier. */
    const sfx = staffFixture({ scoreCards: SALE_KITTY_CARD, scores: { 1: 75 } });
    const srow = (await staffRun(sfx)).by.get('store_manager:901');
    assert.deepEqual([srow.scoring.total_score_pct, srow.payout_pct], [79.7, 90]);
    for (const s of headOf(srow, 'sale').parts[0].slabs.filter((x) => x.more != null)) {
        const real = (await staffRun(staffFixture({ scoreCards: SALE_KITTY_CARD, scores: { 1: 75 },
            storeSale: [{ ...sfx.storeSale[0], sale: sfx.storeSale[0].sale + s.more }] }))).by.get('store_manager:901');
        assert.equal(s.total_after, real.total, `Sale slab ${s.no}`);
    }
    assert.equal(headOf(srow, 'sale').parts[0].slabs[2].total_after, 9675, '25,00,000 more: score 90.8, the 100% tier');
    for (const s of headOf(srow, 'kitty').parts[0].slabs.filter((x) => x.more != null)) {
        const real = (await staffRun(staffFixture({ scoreCards: SALE_KITTY_CARD, scores: { 1: 75 },
            kittyGross: sfx.kittyGross.map((k) => ({ ...k, v: k.v + s.more })), kittyNetBranch: sfx.kittyNetBranch.map((k) => ({ ...k, v: k.v + s.more })) })))
            .by.get('store_manager:901');
        assert.equal(s.total_after, real.total, `staff Kitty slab ${s.no}`);
    }

    /* More collection with the same app payment lowers the App Payment Share: at the 100% slab 88.4, the 90% tier. */
    const cfx = appShareFixture();
    const crow = (await rsoRun(cfx)).by.get('E:821');
    assert.deepEqual([crow.scoring.total_score_pct, crow.payout_pct], [90.2, 100]);
    const [col] = headOf(crow, 'collection').parts;
    for (const s of col.slabs.filter((x) => x.more != null)) {
        const real = (await rsoRun(appShareFixture({ collection: [{ rso_key: 'E:821', v: 950000 + s.more }] }))).by.get('E:821');
        assert.equal(s.total_after, real.total, `collection slab ${s.no}`);
    }
    assert.equal(col.slabs[1].total_after, 14400, '16,000 at the 90% tier, not 16,000 at today\'s 100%');
});

test('self-check: a scorecard its captured addends do not give back drops those rows, warns once, and changes no figure', async () => {
    const off = await variant('whatIfScoreInputs.set(rk, whatIfParts);', 'whatIfScoreInputs.set(rk, whatIfParts.map((p) => (p.kind ? { ...p, actual: p.actual * 2 } : p)));');
    const good = await rsoRun(scoredNimraFixture());
    const bad = await rsoRun(scoredNimraFixture(), { engine: off });
    /* 772's showroom has its scorecard off: nothing to give back, it keeps its what-if. */
    assert.deepEqual(bad.payout.rows.map((r) => [r.rso_key, 'what_if' in r]).sort(), [['E:771', false], ['E:772', true]]);
    assert.equal(bad.whatIfWarnings.length, 1);
    assert.match(bad.whatIfWarnings[0], /^\[what-if\] 1 row\(s\) did not reproduce the payout exactly/);
    assert.deepEqual(payloadWithout(bad.payout), payloadWithout(good.payout));
});

test('whatIf false (what both finalizes pass): the same payout with no row carrying a what_if', async () => {
    const fx = nimraFixture();
    const on = await rsoRun(fx);
    const off = await scripted(fx, () => service.computeIncentive({ month: fx.month, user: ADMIN, today: fx.today, whatIf: false }));
    assert.equal(off.payout.rows.some((r) => 'what_if' in r), false);
    assert.deepEqual(off.payout, payloadWithout(on.payout));
    const loaded = await scripted(fx, () => service.loadIncentivePayout({ month: fx.month, user: ADMIN, whatIf: false }));
    assert.equal(loaded.payout.rows.some((r) => 'what_if' in r), false);
    const sfx = staffFixture();
    const staffOn = await staffRun(sfx);
    const staffOff = await scripted(sfx, () => service.computeStaffPayout({ month: sfx.month, staffClass: 'store_manager', user: ADMIN, today: sfx.today, whatIf: false }));
    assert.equal(staffOff.payout.rows.some((r) => 'what_if' in r), false);
    assert.deepEqual(staffOff.payout, payloadWithout(staffOn.payout));
});

/* ─── scoring tiers ───────────────────────────────────────────────────── */
test('scoring tiers: each tier starts on the 0.1 grid above the one before (90 -> 90.1, 100.99 -> 101), the incentive at each on today\'s base, today\'s marked', async () => {
    const row = (await rsoRun(ownFixture())).by.get('E:801');
    assert.deepEqual(row.what_if.score.tiers.map((t) => [t.from_pct, t.up_to_pct, t.payout_pct, t.total, t.now]), [
        [0, 90, 90, 4105.56, true], [90.1, 100.99, 100, 4561.73, false], [101, 124.99, 110, 5017.9, false], [125, null, 120, 5474.08, false],
    ]);
    assert.deepEqual([row.what_if.score.score_pct, row.what_if.score.payout_pct, row.what_if.score.base], [80, 90, 4561.73]);
});

/* ─── staff ───────────────────────────────────────────────────────────── */
const staffFixture = (over = {}) => ({
    month: '2026-10', today: '2026-10-22',
    staffSlabs: [...staffLadder('store_manager', 'sale', [[0, 1000, 'flat'], [80, 2500, 'flat'], [100, 5000, 'flat']]),
        ...staffLadder('store_manager', 'diamond', [[0, 0.1, 'pct'], [8, 0.2, 'pct'], [10, 0.3, 'pct']]),
        ...staffLadder('store_manager', 'antique', [[0, 500, 'flat'], [25, 1500, 'flat']]),
        ...staffLadder('store_manager', 'kitty', [[0, 1, 'pct'], [100, 2, 'pct']])],
    roster: [{ emp_code: '901', full_name: 'Synthetic manager', branch_id: 1 }],
    storeSale: [{ branch_id: 1, sale: 7500000, diamond: 675000, antique: 2000000 }],
    storeTargets: [storeTarget(1, 'sale', 10000000), storeTarget(1, 'kitty', 500000)],
    kittyGross: [{ rso_key: 'E:771', _branch_id: 1, v: 400000 }],
    kittyNetBranch: [{ _branch_id: 1, v: 350000 }],
    scores: { 1: 95 },
    ...over,
});

test('staff: the Sale ladder in flat rupees, the 80% condition moving Diamond and Antique, the Diamond share "more" formula, Kitty paid as a % of NET', async () => {
    const { by, whatIfWarnings } = await staffRun(staffFixture());
    assert.deepEqual(whatIfWarnings, []);
    const row = by.get('store_manager:901');
    /* Sale 75% -> 1,000; Diamond 9% -> 0.2%, one down (store < 80%) -> 0.1% of 6,75,000 = 675; Antique 26.67% -> 1,500, down -> 500; Kitty 80% -> 1% of 3,50,000 = 3,500. */
    assert.deepEqual(Object.fromEntries(Object.entries(row.heads).map(([k, h]) => [k, h.total])), { sale: 1000, diamond: 675, antique: 500, kitty: 3500 });
    assert.equal(row.total, 5675);
    const w = row.what_if;
    assert.deepEqual(w.heads.map((h) => [h.head, h.basis, h.measure, h.value_kind]), [
        ['sale', 'store_target', 'target', 'store_sale'], ['diamond', 'store_share', 'share', 'store_category_sale'],
        ['antique', 'store_share', 'share', 'store_category_sale'], ['kitty', 'store_target', 'target', 'store_kitty_net']]);
    const [sale] = headOf(row, 'sale').parts;
    assert.deepEqual(slabCol(sale, 'rate_type'), ['flat', 'flat', 'flat']);
    assert.deepEqual(slabCol(sale, 'pay_on_value'), [1000, 2500, 5000]);
    /* 80% needs 5,00,000 more of other categories: Sale pays 2,500, and the whole incentive moves with it - the 80% rule
       stops, Diamond is 8.44% of 80,00,000 (0.2% of 6,75,000 = 1,350), Antique 25% (1,500): 2,500 + 1,350 + 1,500 + 3,500. */
    assert.deepEqual(slabCol(sale, 'more'), [null, 500000, 2500000]);
    assert.deepEqual(slabCol(sale, 'pays_after'), [null, 2500, 5000]);
    assert.equal(sale.slabs[1].total_after, 8850);
    const [dia] = headOf(row, 'diamond').parts;
    assert.deepEqual([dia.value, dia.now_pct, dia.reached, dia.paid], [675000, 9, 2, 1]);
    /* 10% share: e >= (10 x 75,00,000 - 100 x 6,75,000) / 90 = 83,333.33 -> 83,334. */
    assert.deepEqual(slabCol(dia, 'more'), [null, null, 83334]);
    const g = w.gates.find((x) => x.metric === 'store_sale_80');
    /* The store at 80% is ONE number: the 80% rule stops AND the Sale head is on its 80% slab (2,500): 2,500 + 1,350 + 1,500 + 3,500. */
    assert.deepEqual([g.dir, g.threshold_pct, g.now_pct, g.showrooms, g.more, g.total_to, g.gain], ['down', 80, 75, ['MMK'], 500000, 8850, 3175]);
    assert.deepEqual(g.changes.map((c) => [c.head, c.from, c.to, c.rate_type_from, c.rate_type_to]),
        [['sale', 1000, 2500, 'flat', 'flat'], ['diamond', 675, 1350, 'pct', 'pct'], ['antique', 500, 1500, 'flat', 'flat']],
        'a flat slab says so, so its rate is never worded as a %');
    const [kitty] = headOf(row, 'kitty').parts;
    assert.deepEqual([kitty.value, kitty.target, kitty.now_pct], [350000, 500000, 80]);
    assert.deepEqual(slabCol(kitty, 'pay_on_value'), [3500, 7000]);
    assert.deepEqual(slabCol(kitty, 'more'), [null, 100000]);
    assert.deepEqual(slabCol(kitty, 'pays_after'), [null, 9000], '2% of a NET grown by the same 1,00,000');
    assert.equal(w.score.payout_pct, 100);
    /* A flat Kitty ladder pays its rupees whatever the NET. */
    const flat = await staffRun(staffFixture({ staffSlabs: [...staffLadder('store_manager', 'kitty', [[0, 700, 'flat'], [100, 1400, 'flat']])] }));
    const [fk] = headOf(flat.by.get('store_manager:901'), 'kitty').parts;
    assert.deepEqual([slabCol(fk, 'rate_type'), slabCol(fk, 'pay_on_value'), slabCol(fk, 'pays_after')], [['flat', 'flat'], [700, 1400], [null, 1400]]);
});

const otherStaffFixture = () => staffFixture({
    staffSlabs: [...staffLadder('other_staff', 'sale', [[0, 300, 'flat'], [80, 600, 'flat']]), ...staffLadder('other_staff', 'diamond', [[0, 100, 'flat'], [8, 200, 'flat']])],
    roster: [{ emp_code: 'OS7', full_name: 'Synthetic helper', branch_id: 1 }],
});

test('staff: Other Staff (no scorecard) gets its ladders and the 80% condition, no score tiers and no best-tier figure', async () => {
    const { by, whatIfWarnings } = await staffRun(otherStaffFixture(), { staffClass: 'other_staff' });
    assert.deepEqual(whatIfWarnings, []);
    const row = by.get('other_staff:OS7');
    assert.deepEqual([row.total, row.base_incentive, 'scoring' in row], [400, 400, false], 'Sale 300 + Diamond 200 one slab down to 100');
    assert.deepEqual(row.what_if.heads.map((h) => h.head), ['sale', 'diamond']);
    assert.equal(row.what_if.score, null);
    /* The store at 80% puts Sale on its 80% slab (600) and lifts Diamond to 200: 800, which is also every head's top. */
    assert.deepEqual(row.what_if.combined.map((c) => [c.key, c.payout_pct, c.total_to]), [['all_conditions', null, 800], ['all_top', null, 800]]);
    assert.deepEqual(row.what_if.gates.map((g) => [g.metric, g.total_to, g.gain]), [['store_sale_80', 800, 400]]);
});

/* ─── when the key is absent, and who gets it ─────────────────────────── */
test('absent: a finalized snapshot row never carries what_if, packed or loaded; a scorecard that cannot be read gives no row a what_if', async () => {
    const live = await rsoRun(nimraFixture());
    const row = live.by.get('E:771');
    assert.ok(row.what_if);
    const packed = service.unpackPayoutBreakdown(JSON.parse(service.packPayoutBreakdown(row)));
    assert.equal('what_if' in packed, false, 'the snapshot envelope does not pack it');
    const snapshot = live.payout.rows.map((r) => ({ rso_key: r.rso_key, emp_code: r.emp_code, rso_name: r.name, branch_id: r.branch_id,
        branch_code: r.branch_code, total: String(r.total), breakdown: JSON.parse(service.packPayoutBreakdown(r)) }));
    const saved = await scripted(nimraFixture({ finalizedAt: '2026-11-02T10:00:00.000Z', snapshot }),
        () => service.loadIncentivePayout({ month: '2026-10', user: ADMIN }));
    assert.equal(saved.payout.finalized, true);
    assert.equal(saved.payout.rows.length, 2);
    assert.equal(saved.payout.rows.some((r) => 'what_if' in r), false);
    const unread = await rsoRun(nimraFixture({ scoring: 'fail' }));
    assert.equal(unread.payout.scoring_unavailable, true);
    assert.equal(unread.payout.rows.some((r) => 'what_if' in r), false);
    assert.deepEqual(unread.whatIfWarnings, [], 'not attempted, so nothing to warn about');
    const staffUnread = await staffRun(staffFixture({ scoring: 'fail' }));
    assert.equal(staffUnread.payout.rows.some((r) => 'what_if' in r), false);
});

/* Round 2, owner 22-Oct-2026, 13:37: "curnet opporchunaty ke base pr" - a month that is over has nothing more to reach. */
test('a month that is not running has no what_if: over (5 Nov, 15 Jan) or not begun (30 Sep), RSO and staff alike, nothing warned; the payout is the same; its first and last days are running', async () => {
    for (const today of ['2026-11-05', '2026-09-30', '2027-01-15']) {
        const rso = await rsoRun(nimraFixture({ today }));
        assert.equal(rso.payout.rows.length, 2, today);
        assert.equal(rso.payout.rows.some((r) => 'what_if' in r), false, today);
        assert.deepEqual(rso.whatIfWarnings, [], `${today}: not attempted, so nothing to warn about`);
        const staff = await staffRun(staffFixture({ today }));
        assert.equal(staff.payout.rows.length, 1, `staff ${today}`);
        assert.equal(staff.payout.rows.some((r) => 'what_if' in r), false, `staff ${today}`);
        assert.deepEqual(staff.whatIfWarnings, [], `staff ${today}`);
        const helper = await staffRun({ ...otherStaffFixture(), today }, { staffClass: 'other_staff' });
        assert.equal(helper.payout.rows.some((r) => 'what_if' in r), false, `Other Staff ${today}`);
    }
    /* Every Kitty cycle had started by 22 Oct, so read on 5 Nov the payout is the 22 Oct one, figure for figure. */
    const live = await rsoRun(nimraFixture());
    assert.deepEqual((await rsoRun(nimraFixture({ today: '2026-11-05' }))).payout, payloadWithout(live.payout));
    assert.deepEqual((await staffRun(staffFixture({ today: '2026-11-05' }))).payout, payloadWithout((await staffRun(staffFixture())).payout));
    /* A capture fault in a month that is over is not worked out either: no key, no warning, the payout as it was. */
    const captureFault = await variant("pools: { sale: storePool(gateBranches, 'sale'),", "pools: { sale: (() => { throw new Error('capture fault'); })(),");
    const faultPast = await rsoRun(nimraFixture({ today: '2026-11-05' }), { engine: captureFault });
    assert.deepEqual([faultPast.payout.rows.some((r) => 'what_if' in r), faultPast.whatIfWarnings], [false, []]);
    /* 1 Oct (P2 and P3 not started) and 31 Oct are the month running. */
    for (const today of ['2026-10-01', '2026-10-31']) {
        const run = await rsoRun(nimraFixture({ today }));
        assert.deepEqual(run.whatIfWarnings, [], today);
        assert.ok(run.payout.rows.every((r) => r.what_if?.running === true && r.what_if.as_of === today), today);
        const staff = await staffRun(staffFixture({ today }));
        assert.ok(staff.payout.rows.every((r) => r.what_if?.running === true), `staff ${today}`);
    }
});

/* ─── round 2: a Kitty cycle that is over keeps the slab it reached ───── */
/* Owner 22-Oct-2026, 13:35: "agar cycle nikl gya to usko mt cherdo"; 13:37: "curnet opporchunaty ke base pr". The
   Nimra-like row with a weaker P1: New Value 30,000 of its 41,000 target (73.2%, the 5% slab), PreMature 2,000 (Final
   Value 28,000), paid 3% today (collection 60%, under 75%: one slab down) = 840. P2 reached the top (paid 8.5%), P3 runs. */
const weakP1Fixture = (over = {}) => {
    const base = nimraFixture();
    return nimraFixture({
        kittyPeriods: base.kittyPeriods.map((p) => (p.rso_key === 'E:771' && p.period_no === 1 ? { ...p, gross: 30000, net: 28000 } : p)),
        kittyNet: [{ rso_key: 'E:771', v: 200000 }, { rso_key: 'E:772', v: 60000 }],
        kittyGross: [{ rso_key: 'E:771', _branch_id: 1, v: 205000 }, { rso_key: 'E:772', _branch_id: 2, v: 60000 }],
        ...over,
    });
};
/** K = 3 on "prev_period_slab" read on 25 Oct with no condition: P1 125% (the 5% slab of three: 3%, 5%, 8%) = 2,500,
 *  P2 25% (3% of 8,000) = 240, both over; P3 running at 12.5% (3% of 4,000) = 120. */
const endedPeriodsFixture = () => ({
    month: '2026-10', today: '2026-10-25',
    slabs: ladder('kitty', [[0, 3], [100, 5], [150, 8]]),
    settings: { kitty_periods_count: 3, kitty_negative_basis: 'prev_period_slab', kitty_negative_deduct_pct: '10.00000000' },
    salaries: [salaryRow(813, 6)],
    rsoTargets: [target(813, 'kitty', 120000)],
    kittyWindows: storedWindows(3, 1),
    kittyPeriods: [[1, 50000, 50000], [2, 10000, 8000], [3, 5000, 4000]].map(([no, gross, net]) => ({ rso_key: 'E:813', period_no: no, gross, net })),
    kittyNet: [{ rso_key: 'E:813', v: 62000 }], kittyGross: [{ rso_key: 'E:813', _branch_id: 6, v: 65000 }],
    scores: { 6: 95 },
});
const kittyChanges = (entry) => entry.changes.filter((c) => c.head === 'kitty').map((c) => [c.period_no, c.slab_from, c.slab_to, c.rate_from, c.rate_to, c.from, c.to]);

test('round 2, carry: "every head at its top slab" leaves P1 (over, below the top) on the slab it reached with the collection condition met; only the running P3 goes to the top', async () => {
    const { by, whatIfWarnings } = await rsoRun(weakP1Fixture());
    assert.deepEqual(whatIfWarnings, []);
    const row = by.get('E:771');
    assert.deepEqual(row.heads.kitty.periods.map((p) => [p.final_value, p.slab_rate, p.total]), [[28000, 3, 840], [172000, 8.5, 14620], [0, 3, 0]]);
    assert.equal(row.base_incentive, 28496.06);
    const [p1] = headOf(row, 'kitty').parts;
    assert.deepEqual([p1.period.running, p1.reached, p1.paid], [false, 2, 1]);
    const combined = Object.fromEntries(row.what_if.combined.map((c) => [c.key, c]));
    const top = combined.all_top;
    /* P1 stays on its 5% slab (collection met: no slab down) - never 10%; P2 10% (it reached the top); P3 10% of 0. */
    assert.deepEqual(kittyChanges(top), [[1, 1, 2, 3, 5, 840, 1400], [2, 3, 4, 8.5, 10, 14620, 17200], [3, 1, 4, 3, 10, 0, 0]]);
    /* 1,900.56 (Diamond 0.35%) + 17,217.78 (Antique 0.3%) + 1,400 + 17,200 + 0 + 200 (Kitty on bill); the old reading
       (P1 forced to 10%: 2,800) would have said 39,318.34. */
    assert.deepEqual([top.base_to, top.total_to, top.gain], [37918.34, 37918.34, 9422.28]);
    /* P1 in the top figure is exactly P1 with every condition met, and the engine's own P1 with collection at 75%. */
    assert.deepEqual(kittyChanges(combined.all_conditions)[0], [1, 1, 2, 3, 5, 840, 1400]);
    const met = await rsoRun(weakP1Fixture({ rsoTargets: [target(771, 'kitty', 123000), target(771, 'collection', 400000), target(772, 'kitty', 90000)] }));
    assert.equal(met.by.get('E:771').heads.kitty.periods[0].total, 1400);
    /* The best scoring tier is the same moves at 120%. */
    assert.deepEqual(kittyChanges(combined.all_top_best_score), kittyChanges(top));
    assert.equal(combined.all_top_best_score.total_to, 45502.01);

    /* Read on 15 Oct: P1 over (kept on its slab), P2 running (to the top), P3 not started (as it is: no change at all). */
    const mid = (await rsoRun(weakP1Fixture({ today: '2026-10-15' }))).by.get('E:771');
    assert.deepEqual(headOf(mid, 'kitty').parts.map((p) => [p.period.no, p.period.running, p.period.not_started]), [[1, false, false], [2, true, false], [3, false, true]]);
    assert.deepEqual(kittyChanges(mid.what_if.combined.find((c) => c.key === 'all_top')).map(([no, , to]) => [no, to]), [[1, 2], [2, 4]]);
});

test('round 2, K = 3 on "prev_period_slab": the cycles that are over keep their slabs (5% and 3%), the running one goes to the top (8%)', async () => {
    const { by, whatIfWarnings } = await rsoRun(endedPeriodsFixture());
    assert.deepEqual(whatIfWarnings, []);
    const row = by.get('E:813');
    assert.deepEqual(row.heads.kitty.periods.map((p) => p.total), [2500, 240, 120]);
    assert.deepEqual(headOf(row, 'kitty').parts.map((p) => [p.period.running, p.reached, p.paid]), [[false, 2, 2], [false, 1, 1], [true, 1, 1]]);
    /* No condition, so no "every condition met"; the top slab figure moves P3 alone: 2,500 + 240 + 8% of 4,000. */
    assert.deepEqual(row.what_if.combined.map((c) => c.key), ['all_top', 'all_top_best_score']);
    const [top, best] = row.what_if.combined;
    assert.deepEqual(kittyChanges(top), [[3, 1, 3, 3, 8, 120, 320]]);
    assert.deepEqual([top.base_from, top.base_to, top.total_to, top.gain], [2860, 3060, 3060, 200]);
    assert.deepEqual([best.payout_pct, best.total_to], [120, 3672]);
});

test('who gets it: an RSO login is sent its own row with its own what_if and no one else\'s; a showroom manager their showroom\'s; an admin every row\'s', async () => {
    const own = await rsoRun(nimraFixture(), { user: { role: 'user', emp_code: '771' } });
    assert.deepEqual(own.payout.rows.map((r) => r.rso_key), ['E:771']);
    assert.ok(own.payout.rows[0].what_if);
    assert.equal('what_if_hidden' in own.payout, false);
    const admin = await rsoRun(nimraFixture());
    assert.deepEqual(own.payout.rows[0].what_if, admin.by.get('E:771').what_if, 'the RSO sees exactly what the admin sees for them');
    assert.ok([...admin.by.values()].every((r) => r.what_if));
    const manager = await rsoRun(nimraFixture(), { user: { role: 'manager', branch_ids: [2] } });
    assert.deepEqual(manager.payout.rows.map((r) => r.rso_key), ['E:772']);
    assert.deepEqual(manager.payout.rows[0].what_if, admin.by.get('E:772').what_if);
    /* A staff payout is the same: every row its viewer is sent carries its what-if (Other Staff: its own row). */
    const helper = await staffRun(otherStaffFixture(), { staffClass: 'other_staff', user: { role: 'other_staff', emp_code: 'OS7', branch_ids: [1] } });
    assert.deepEqual(helper.payout.rows.map((r) => [r.emp_code, Boolean(r.what_if)]), [['OS7', true]]);
});

/* ─── the self-check, and a what-if that throws ───────────────────────── */
test('self-check: a capture that does not reproduce the payout leaves those rows without what_if, warns once with the count, and changes no figure', async () => {
    const off = await variant('target: Number(tgt[head] || 0), cs: sp[cat] || noSplit,', 'target: Number(tgt[head] || 0) * 2, cs: sp[cat] || noSplit,');
    const good = await rsoRun(ownFixture());
    const bad = await rsoRun(ownFixture(), { engine: off });
    assert.deepEqual(bad.payout.rows.map((r) => r.rso_key), good.payout.rows.map((r) => r.rso_key));
    /* Twice the target moves 801 (91.2% -> 45.6%) and 802 (125% -> 62.5%) off their slab; 803 is below the lowest slab
       either way, pays 0 either way, and keeps its what-if. */
    assert.deepEqual(bad.payout.rows.map((r) => [r.rso_key, 'what_if' in r]).sort(), [['E:801', false], ['E:802', false], ['E:803', true]]);
    assert.equal(bad.whatIfWarnings.length, 1);
    assert.match(bad.whatIfWarnings[0], /^\[what-if\] 2 row\(s\) did not reproduce the payout exactly/);
    assert.deepEqual(payloadWithout(bad.payout), payloadWithout(good.payout));
});

test('a what-if that throws (in the capture, or in the mini engine) leaves the payout exactly as it was, with one warning', async () => {
    const good = await rsoRun(nimraFixture());
    const captureFault = await variant("pools: { sale: storePool(gateBranches, 'sale'),", "pools: { sale: (() => { throw new Error('capture fault'); })(),");
    const engineFault = await variant('const WHAT_IF_PRIMITIVES = Object.freeze({ kittyCarryWindows, showroomShare, scoredTotal });',
        "const WHAT_IF_PRIMITIVES = Object.freeze({ kittyCarryWindows: () => { throw new Error('engine fault'); }, showroomShare, scoredTotal });");
    for (const [label, engine] of [['capture', captureFault], ['mini engine', engineFault]]) {
        const run = await rsoRun(nimraFixture(), { engine });
        assert.equal(run.payout.rows.some((r) => 'what_if' in r), false, label);
        assert.equal(run.whatIfWarnings.length, 1, label);
        assert.match(run.whatIfWarnings[0], /not worked out; the payout is unchanged/, label);
        assert.deepEqual(payloadWithout(run.payout), payloadWithout(good.payout), label);
    }
    /* attach itself never throws, whatever it is handed. */
    const rows = [{ rso_key: 'E:1', heads: {}, total: 0, base_incentive: 0 }];
    const warn = console.warn; const seen = [];
    console.warn = (...args) => seen.push(args.join(' '));
    try { attachRsoWhatIf({ rows, inputs: null, scoreOf: () => undefined, month: '2026-10', today: '2026-10-22', primitives: {} }); }
    finally { console.warn = warn; }
    assert.equal('what_if' in rows[0], false);
    assert.equal(seen.length, 1);
});

/* ─── nothing hard-coded ──────────────────────────────────────────────── */
/* The Nimra-like month, its plan saved again another way: five Diamond slabs, the Diamond store condition at 70%, a new
   Antique up condition, K = 2, and another scoring tier list. */
const changedPlanFixture = () => nimraFixture({
    slabs: [...ladder('diamond', [[0, 0.1], [4, 0.2], [6, 0.3], [8, 0.4], [12, 0.6]], 'showroom_share'),
        ...ladder('antique', [[0, 0.15], [20, 0.2], [25, 0.25], [35, 0.3]], 'showroom_share'),
        ...ladder('kitty', [[0, 3], [50, 5], [100, 8.5], [150, 10]])],
    gates: [gate('diamond', 'store_total_sale', 70), gate('antique', 'store_total_sale', 80), gate('antique', 'store_category_sale', 120, 'up'),
        gate('kitty', 'collection', 75)],
    storeTargets: [storeTarget(1, 'sale', 130000000), storeTarget(1, 'antique', 25000000), storeTarget(2, 'sale', 10000000)],
    settings: { kitty_periods_count: 2, kitty_negative_basis: 'carry_next_period', kitty_negative_deduct_pct: '10.00000000' },
    kittyWindows: storedWindows(2, 2),
    kittyPeriods: [[771, 1, 200000, 180000], [771, 2, 100000, 91000], [772, 1, 30000, 30000], [772, 2, 30000, 30000]]
        .map(([code, no, gross, net]) => ({ rso_key: `E:${code}`, period_no: no, gross, net })),
    tiers: [[80, 80], [95, 100], [null, 130]],
});

test('a different plan on the same figures changes the what-if by itself: five Diamond slabs, a new condition, K = 2, other scoring tiers', async () => {
    const { by, whatIfWarnings } = await rsoRun(changedPlanFixture());
    assert.deepEqual(whatIfWarnings, []);
    const w = by.get('E:771').what_if;
    const [dia] = headOf(by.get('E:771'), 'diamond').parts;
    assert.equal(dia.slabs.length, 5);
    assert.deepEqual([dia.reached, dia.paid], [3, 3], '7.74% reaches 6%; the store made 72.34%, above the new 70%');
    assert.deepEqual(slabCol(dia, 'rate'), [0.1, 0.2, 0.3, 0.4, 0.6]);
    assert.equal(headOf(by.get('E:771'), 'kitty').parts.length, 2);
    assert.deepEqual(headOf(by.get('E:771'), 'kitty').parts.map((p) => [p.period.from, p.period.to]), [['2026-10-01', '2026-10-15'], ['2026-10-16', '2026-10-31']]);
    assert.deepEqual(w.gates.map((g) => [g.metric, g.category, g.dir, g.threshold_pct]).sort(), [
        ['collection', null, 'down', 75], ['store_category_sale', 'antique', 'up', 120], ['store_total_sale', null, 'down', 80]]);
    assert.deepEqual(w.score.tiers.map((t) => [t.from_pct, t.up_to_pct, t.payout_pct]), [[0, 80, 80], [80.1, 95, 100], [95.1, null, 130]]);
    assert.deepEqual([w.score.payout_pct, w.combined.at(-1).key, w.combined.at(-1).payout_pct], [100, 'all_top_best_score', 130], '95% is now the 100% tier; the best is 130%');
});

/* ─── payouts unchanged ───────────────────────────────────────────────── */
/* Every scripted fixture of this file, by tab and viewer. */
const ALL_RSO_RUNS = () => [['Nimra-like', nimraFixture()], ['own target', ownFixture()], ['past month', nimraFixture({ today: '2026-11-05' })],
    ['month not begun', nimraFixture({ today: '2026-09-30' })], ['first day', nimraFixture({ today: '2026-10-01' })],
    ['weak P1, read 22 Oct', weakP1Fixture()], ['weak P1, read 15 Oct', weakP1Fixture({ today: '2026-10-15' })], ['K = 3 ended cycles', endedPeriodsFixture()],
    ['Kitty month', kittyMonthFixture()], ['Kitty prev_period_slab', prevSlabFixture()], ['collection', collectionFixture()],
    ['changed plan', changedPlanFixture()], ['scorecard unread', nimraFixture({ scoring: 'fail' })],
    ['RSO login', nimraFixture(), { role: 'user', emp_code: '771' }], ['showroom manager', nimraFixture(), { role: 'manager', branch_ids: [2] }],
    ['store sale and Kitty scorecard', scoredNimraFixture()], ['App Payment Share scorecard', appShareFixture()]];
const ALL_STAFF_RUNS = () => [['Showroom Manager', staffFixture(), 'store_manager'], ['Showroom Manager, flat Kitty',
    staffFixture({ staffSlabs: staffLadder('store_manager', 'kitty', [[0, 700, 'flat'], [100, 1400, 'flat']]) }), 'store_manager'],
['Other Staff', otherStaffFixture(), 'other_staff'], ['scorecard unread', staffFixture({ scoring: 'fail' }), 'store_manager'],
['Showroom Manager, store sale scorecard', staffFixture({ scoreCards: SALE_KITTY_CARD, scores: { 1: 75 } }), 'store_manager'],
['Showroom Manager, past month', staffFixture({ today: '2026-11-05' }), 'store_manager']];
/** The fixture's month is running on its `today` (round 2: only then is there a what-if). */
const runningOn = (fixture) => String(fixture.today).slice(0, 7) === fixture.month;

test('self-check on every fixture: each row of a payout whose scorecard was read, in a running month, has its what-if, and nothing was warned', async () => {
    for (const [label, fixture, user] of ALL_RSO_RUNS()) {
        const run = await rsoRun(fixture, user ? { user } : {});
        assert.deepEqual(run.whatIfWarnings, [], label);
        assert.ok(run.payout.rows.length > 0, label);
        assert.ok(run.payout.rows.every((r) => Boolean(r.what_if) === (!run.payout.scoring_unavailable && runningOn(fixture))), label);
    }
    for (const [label, fixture, staffClass] of ALL_STAFF_RUNS()) {
        const run = await staffRun(fixture, { staffClass });
        assert.deepEqual(run.whatIfWarnings, [], label);
        assert.ok(run.payout.rows.length > 0, label);
        assert.ok(run.payout.rows.every((r) => Boolean(r.what_if) === (!run.payout.scoring_unavailable && runningOn(fixture))), label);
    }
});

test('payouts unchanged: with what_if removed, every payload of this file deep-equals what the engine without the what-if returns', { skip: beforeWhatIf ? false : 'git is not readable here, so the engine before the what-if cannot be loaded' }, async (t) => {
    t.diagnostic(`compared with targets.service.js at ${beforeWhatIf.commit.slice(0, 7)}`);
    for (const [label, fixture, user] of ALL_RSO_RUNS()) {
        const now = await rsoRun(fixture, user ? { user } : {});
        const then = await rsoRun(fixture, { engine: beforeWhatIf.engine, ...(user ? { user } : {}) });
        assert.equal(then.payout.rows.some((r) => 'what_if' in r), false);
        assert.deepEqual(payloadWithout(now.payout), then.payout, label);
    }
    for (const [label, fixture, staffClass] of ALL_STAFF_RUNS()) {
        const now = await staffRun(fixture, { staffClass });
        const then = await staffRun(fixture, { staffClass, engine: beforeWhatIf.engine });
        assert.deepEqual(payloadWithout(now.payout), then.payout, label);
    }
});

/* ─── 200 rows ────────────────────────────────────────────────────────── */
/* 200 RSOs over eight showrooms on the Nimra-like plan, every engine branch on ordinary rows: some showrooms over 80% and
   some under, some with a collection target, some cycles negative and carried, every tenth RSO with special-tag sale and
   pay, every seventh with special pay in Gold Plain (special_other), and every 25th who sold in two showrooms (pooled). */
const crowdFixture = (n = 200) => {
    const codes = Array.from({ length: n }, (_, i) => 1000 + i);
    const branchOf = (code) => 1 + (code % 8);
    const moved = codes.filter((code) => code % 25 === 0);
    return nimraFixture({
        salaries: codes.map((code) => salaryRow(code, branchOf(code))),
        rsoTargets: codes.flatMap((code) => [target(code, 'kitty', 90000 + (code % 7) * 10000), ...(code % 3 ? [target(code, 'collection', 400000)] : [])]),
        storeSale: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ branch_id: id, sale: 60000000 + id * 7000000, diamond: 4000000 + id * 500000, antique: 15000000 + id * 1000000 })),
        storeTargets: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => storeTarget(id, 'sale', 100000000)),
        split: codes.flatMap((code) => [
            split(code, 'diamond-jewellery', 200000 + code * 37, code % 10 ? {} : { special_sale: 50000, special_pct_pay: 750, special_flat_pay: 1000 }),
            split(code, 'pjws', 1500000 + code * 91),
            ...(code % 7 ? [] : [split(code, 'gold-plain', 900000, { special_sale: 100000, special_pct_pay: 1234.56 })])]),
        primary: codes.map((code) => ({ rso_key: `E:${code}`, branch_id: branchOf(code), code: BRANCHES[branchOf(code) - 1].code })),
        spread: moved.flatMap((code) => [branchOf(code), 1 + (branchOf(code) % 8)].map((id, i) => ({ rso_key: `E:${code}`, branch_id: id,
            code: BRANCHES[id - 1].code, first_day: i ? '2026-10-12' : '2026-10-02', last_day: i ? '2026-10-22' : '2026-10-10' }))),
        kittyWindows: storedWindows(3, n),
        kittyPeriods: codes.flatMap((code) => [[1, 40000 + code, 35000 + code], [2, 30000 - code * 5, 1000 - code * 3], [3, 5000, 4000]]
            .map(([no, gross, net]) => ({ rso_key: `E:${code}`, period_no: no, gross, net }))),
        kittyNet: codes.map((code) => ({ rso_key: `E:${code}`, v: 40000 + code - code * 3 })),
        kittyGross: codes.map((code) => ({ rso_key: `E:${code}`, _branch_id: branchOf(code), v: 75000 + code - code * 5 })),
        collection: codes.map((code) => ({ rso_key: `E:${code}`, v: 200000 + code * 50 })),
        bills: [], scores: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((id) => [id, 70 + id * 6])), scoringOff: [],
    });
};

/** WHAT_IF_OUT_DIR, when set, is a folder the measurements and the sample payload are also written to (the runner prints
 *  no diagnostics of a file that passes). Never set in a normal run. */
const OUT_DIR = process.env.WHAT_IF_OUT_DIR || null;
const record = async (t, line) => {
    t.diagnostic(line);
    if (OUT_DIR) await fs.appendFile(`${OUT_DIR}/what-if-measured.txt`, `${new Date().toISOString()} ${line}\n`);
};

test('200 rows: every row gets its what-if, and the time it adds is reported', async (t) => {
    const fixture = crowdFixture();
    await rsoRun(fixture);   // warm the engine's caches
    const time = async (engine) => {
        let best = Infinity, last = null;
        for (let i = 0; i < 3; i++) {
            const started = process.hrtime.bigint();
            last = await rsoRun(fixture, { engine });
            best = Math.min(best, Number(process.hrtime.bigint() - started) / 1e6);
        }
        return { ms: best, run: last };
    };
    const now = await time(service);
    assert.equal(now.run.payout.rows.length, 200);
    assert.deepEqual(now.run.whatIfWarnings, []);
    assert.ok(now.run.payout.rows.every((r) => r.what_if), 'every row reproduced the payout and has its what-if');
    /* The branches really ran: pooled showrooms, special pay in and outside the ladders, carried cycles, both store conditions. */
    const rows = now.run.payout.rows;
    assert.ok(rows.filter((r) => r.showrooms).length >= 8 && rows.some((r) => r.heads.special_other) && rows.some((r) => r.heads.diamond.special_pay > 0));
    assert.ok(rows.some((r) => r.heads.kitty.periods.some((p) => p.carry_in < 0)));
    assert.ok(rows.some((r) => r.heads.diamond.slab_down) && rows.some((r) => !r.heads.diamond.slab_down));
    assert.ok(rows.filter((r) => r.showrooms).every((r) => r.what_if.gates.every((g) => g.showrooms === null || g.showrooms.length === 2)));
    if (beforeWhatIf) {
        await rsoRun(fixture, { engine: beforeWhatIf.engine });
        const then = await time(beforeWhatIf.engine);
        assert.deepEqual(payloadWithout(now.run.payout), then.run.payout, 'the 200 payouts are unchanged');
        await record(t, `200 RSOs: ${now.ms.toFixed(0)} ms with the what-if, ${then.ms.toFixed(0)} ms without (+${(now.ms - then.ms).toFixed(0)} ms), best of 3`);
        const kb = (payout) => (Buffer.byteLength(JSON.stringify(payout)) / 1024).toFixed(0);
        await record(t, `200 RSOs: the response is ${kb(now.run.payout)} KB with the what-if, ${kb(then.run.payout)} KB without (JSON, before gzip)`);
    } else await record(t, `200 RSOs: ${now.ms.toFixed(0)} ms with the what-if, best of 3`);
    assert.ok(now.run.payout.rows[0].what_if.heads.length >= 3);
});

/* ─── the sample payload for the page builder (only when asked) ───────── */
test('sample payload (written only when WHAT_IF_OUT_DIR names a folder)', { skip: OUT_DIR ? false : 'WHAT_IF_OUT_DIR is not set' }, async () => {
    const rso = await rsoRun(nimraFixture());
    const staff = await staffRun(staffFixture());
    const out = { note: 'Synthetic: the Nimra-like row (MMK, Oct 2026, as of 22-Oct) and one Showroom Manager row, as GET /targets/incentive-payout sends them.',
        rso_payout: { ...rso.payout, rows: [rso.by.get('E:771')] }, staff_payout: staff.payout };
    await fs.writeFile(`${OUT_DIR}/what-if-sample.json`, `${JSON.stringify(out, null, 2)}\n`);
});

/* runRsoEngine is the module's own export: a row with no inputs at all is worked out to nothing. */
test('the mini engine on an empty input is a zero, unscored', () => {
    const run = runRsoEngine({ heads: [], otherSpecial: 0, kitty: null, collection: null, kittyBill: null, pools: {}, share: {}, coll: { actual: 0, target: 0 }, showrooms: null },
        null, { P: { scoredTotal: service.scoredTotal }, today: '2026-10-22', scorePct: null });
    assert.deepEqual([run.base, run.total, run.heads], [0, 0, {}]);
});
