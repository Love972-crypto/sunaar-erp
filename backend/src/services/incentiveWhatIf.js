/* ─── Incentive "what if": slab ladders, if-conditions-met, scoring tiers ───
   Owner 22-Oct-2026, 10:30 IST, on Sales → Incentive (₹): the Excel should
   carry every person's full details, and "agar ye karoge to itna ho jayega":
   what a person (or their showroom) must do to reach the next slab and what
   the incentive then becomes, on the page and in the file. The download of
   today stays as it is ("abhi jese download ho rha h wo to chahiye he
   chahiye").
   Owner 22-Oct-2026, 10:50 IST, the spec: "agar store 80% kr leta to is value
   pr kitna earn hota · agar 5 pr ye mil rha h to 10 pr kitna milta, 11 pr
   kitna · or ese har incentive pr chahiye, UI me bhi or Excel me bhi, sabhi
   conditions ko leke · bs special tag jese mt krna · haa agar usne becha h to
   dikh to rha h, or report me abhi aa jaye sb jo ki already h".
   Owner 22-Oct-2026, 11:05 IST, asked who sees it: everyone we pay an
   incentive to, the RSO too — "not only store target": in their incentive,
   every slab there is and every condition there is, what the incentive would
   be if they were fulfilled; with scoring when scoring is on; "with every
   possibility"; and "kal ko change ho to ye uske hisab se khud ko adjust kr
   le" — a plan changed tomorrow changes this with no code change. Same in
   Excel.
   Owner 22-Oct-2026, 13:35–13:37 IST (round 2, "make it simple"): a Kitty
   cycle that is over is left alone ("agar cycle nikl gya to usko mt
   cherdo"), and everything is "curnet opporchunaty ke base pr" — on the
   current opportunity. So the what-if is worked out only while the month is
   running on the IST date `today`: a month that is over, or has not begun,
   gets no row.what_if at all (the page and the Excel then say "This month is
   over, so there is nothing more to reach."). And "every head at its top
   slab" moves only what can still move: a month-level head and a RUNNING
   Kitty cycle go to their top slab; a cycle that is over keeps the slab it
   reached and one not started stays as it is. A month-level condition
   (collection 75%, store sale 80%, showroom Kitty …) is still a current
   opportunity, and today's payout rule applies the month's condition to
   every cycle, the finished ones too — so met, it still re-prices them, as
   the payout would (never a figure the payout would not pay).

   So, for one payout row, this module works out row.what_if (the shape is
   the build's contract §A):
     · heads — every slab-based head (RSO: Diamond, Antique, Kitty and each of
       its cycles, Collection; staff: Sale, Diamond, Antique, Kitty) as its
       WHOLE ladder. For every slab: what its own rate pays on TODAY's value
       ("is value par": the own sale less special-tag sale, Kitty NET or a
       carry cycle's Final Value, the collection, the showroom's figures —
       "5 par ye, 10 par kitna"); what the head and the whole incentive pay if
       that slab is reached, with today's conditions and with every condition
       of the head met; and — only while the month (or that Kitty cycle) is
       running — how many rupees must be added to reach it and what the head
       and the whole incentive then pay;
     · gates — every condition working against the person today, and every
       up-condition not met: the incentive on today's values had only that
       condition been met ("agar store 80% kar leta");
     · combined — every condition met at once; every head (and the running
       Kitty cycle — a cycle that is over keeps its slab) on its top slab
       with every condition met; and that again at the scorecard's best
       payout tier;
     · score — the incentive on today's base at every payout tier of the
       scorecard.
   Every viewer of a row is sent its what-if (owner, 11:05: "Everyone, RSO
   too"): there is no role test here. The rows are already scoped by role
   before they reach this module (an RSO login has only its own row).
   Nothing is hard-coded: every ladder, threshold, rate, condition (its
   measure, direction and slabs moved), Kitty cycle, carry and cut, and every
   scoring tier is what the engine read from the month's saved plan for this
   very computation, and the output has as many slabs, cycles, conditions and
   tiers as the plan has. Staff gates come from their class's saved plan;
   an untouched old plan retains the original two sale-below-80% gates.
   Nothing here changes a payout figure, is stored in a finalized snapshot
   (packPayoutBreakdown never packs it) or reads the database: every input is
   a figure computeIncentive / computeStaffPayout already loaded, captured in
   a side Map while the heads are worked out.

   What every figure assumes: ONLY the one thing named changes. An extra sale
   is an ordinary sale, not on a special tag and not on a tag-bonus tag, so
   special pay and the tag-bonus base do not grow. An extra Diamond / Antique
   sale by an RSO is also a sale of their showroom (pooled for an RSO who
   moved): the showroom's category and total sale grow with it, so the share
   and every store condition are read again (the other category's share falls
   with it). Extra Kitty New Value is a new enrolment: gross and NET grow alike
   (and the showroom's Kitty). Extra collection also moves the Kitty collection
   condition. A staff Sale slab is reached by the showroom selling more of
   other categories (the Diamond / Antique shares fall with it), a staff share
   by more of that category. Rupees added are read by the scorecard too, as
   computeRsoScoring / computeStaffScoring read them: the store sale (Store
   Target), the Kitty New Value (Kitty Achievement In Value) and, for an RSO,
   the collection an App Payment Share is a share of (more collection with the
   same app payment LOWERS that score). A typed manual score stays as typed.
   So "what must be added" and what it then pays are scored at the payout %
   the scorecard would then give, not today's.
   A condition "met", a slab "reached" and the combined figures add no rupee:
   they are on today's values ("is value par"), so the scorecard reads today's
   figures and its payout % is today's (the best-tier figure says so itself).
   A condition met on its own is its measure raised to its threshold; "if
   reached" sets the measure that picks the slab to that slab (its threshold,
   or today's measure when today's already picks it); the value paid on stays
   today's. ONE NUMBER, read alike everywhere (reviewed 22-Oct-2026): where a
   head's slab and a condition read the same measure, moving it moves both —
   the staff Sale slab and the "store sale below 80%" rule are both the
   showroom's sale ÷ its sale target; the RSO Collection slab and Kitty's
   collection condition are both collection ÷ collection target; two heads'
   conditions on the store sale read one store sale. So "if the store had
   made 80%" also puts the Sale head on its 80% slab, and "if collection had
   reached 100%" also puts the Collection head on its 100% slab. Special
   tags, the tag bonus, Kitty on bill and other special pay get no ladder
   (owner: "special tag jese mt krna"); they stay in the details exactly as
   today, and are in every incentive total as today.

   Why a self-check: the what-if re-runs the engine's maths here (the "mini
   engine"), and a ladder that disagreed with the payout would show the owner
   a wrong number. Before a row is given its what-if, the mini engine runs it
   with no change and must give, to the paisa, every head's total, each Kitty
   cycle's total, the base incentive and the scored total the real engine
   gave. A row that differs gets no what-if, and the payout logs one warning
   with the count of such rows (never one per row, never a name). Any
   exception here leaves every row without a what-if and the payout exactly
   as it was. The Kitty carry, the showroom share and the scored total are
   the engine's own functions, handed in (`primitives`), never copies. The
   scorecard is re-read from the very addends the scoring engine summed (its
   parameters' figures, captured beside its result), and a row whose
   scorecard those addends do not give back to the 0.1 is dropped the same
   way. */

import { legacyStaffGates, staffGateKey, staffHeadPayout } from './incentiveGates.js';

/* The engine's own small helpers, written the same way, so the same numbers
   come out (the self-check proves it on every row). */
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const pickIdx = (slabs, ach) => { let i = -1; for (let k = 0; k < slabs.length; k++) if (ach >= Number(slabs[k].threshold_pct)) i = k; return i; };
const pickStaffIdx = (ladder, val) => (val == null ? -1 : pickIdx(ladder, val));
const pctOf = (a, t) => (t > 0 ? (a / t) * 100 : 0);
const clampIdx = (slabs, idx, down, up) => Math.min(slabs.length - 1, Math.max(0, idx - down + up));
/** A % shown for a condition: cut to 2 decimals, never rounded up across a threshold. */
const cut2 = (n) => (n == null ? null : Math.floor(n * 100) / 100);
const NO_SHIFT = Object.freeze({ down: 0, up: 0, fired: Object.freeze([]) });

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const asOfDate = (today) => (typeof today === 'string' && YMD.test(today) ? today : null);
const monthBounds = (month) => {
    const ym = String(month).slice(0, 7);
    const [y, m] = ym.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` };
};
/** The month is running on `today`: it has started and not ended. */
const monthRunning = (month, today) => {
    if (!today) return false;
    const { from, to } = monthBounds(month);
    return from <= today && today <= to;
};
const windowRunning = (win, today) => Boolean(today) && String(win.from) <= today && today <= String(win.to);
const windowNotStarted = (win, today) => Boolean(today) && String(win.from) > today;
const windowEnded = (win, today) => Boolean(today) && String(win.to) < today;

/* ═══════════════════════════ scenarios ═══════════════════════════
   One mini-engine run applies one scenario, any of:
     add      — extra business: RSO { kind: 'own_sale', head, amount } ·
                { kind: 'kitty', period (a cycle no, or null for the month),
                amount } · { kind: 'collection', amount }; staff
                { kind: 'store_sale', amount } (other categories) ·
                { kind: 'store_category', head, amount } ·
                { kind: 'store_kitty', amount };
     gate     — one condition met on its own: RSO { key, value } (its measure
                raised to its threshold); staff { key: 'store_sale_80' };
     allMet   — every condition in the person's favour: true (every head) or
                a list of heads (that head's conditions): each measure those
                conditions read is raised to their threshold, so another
                head's condition — or slab — on the same measure reads the
                same number;
     force    — { head, period, idx }: that part's reached slab is slab idx,
                its value unchanged (where a condition reads the measure that
                picks it, that measure is set to the slab: measureForSlab);
     top      — every ladder head and every RUNNING Kitty cycle reaches its
                top slab (a cycle that is over keeps the slab it reached, one
                not started stays as it is: cycleForcedIdx);
     payoutPct — a scoring payout % in place of today's.
   Only `add` puts rupees in, so only `add` re-reads the scorecard. */
const NO_CHANGE = Object.freeze({});
const allMetFor = (sc, head) => sc.allMet === true || (Array.isArray(sc.allMet) && sc.allMet.includes(head));
const forcedIdx = (sc, head, periodNo, slabs) => {
    if (!slabs?.length) return null;
    if (sc.top) return slabs.length - 1;
    const f = sc.force;
    return f && f.head === head && (f.period ?? null) === (periodNo ?? null) ? f.idx : null;
};
/** The slab a Kitty cycle is forced to. `force` as asked; `top` only while
 *  the cycle can still move (owner 22-Oct-2026, 13:35: "agar cycle nikl gya
 *  to usko mt cherdo"; 13:37: "curnet opporchunaty ke base pr"): a cycle
 *  that is over keeps the slab it reached, one not started stays as it is.
 *  The month's conditions still apply to every cycle (they are the month's,
 *  as the engine applies them). */
const cycleForcedIdx = (sc, win, slabs, today) => {
    if (!sc.top) return forcedIdx(sc, 'kitty', win.no, slabs);
    return slabs?.length && !windowEnded(win, today) && !windowNotStarted(win, today) ? slabs.length - 1 : null;
};

/** Direction-aware conditions on one head, as the engine's gateShift: each
 *  side takes its strongest single rule; a measure with no target (null) does
 *  not apply. A condition "met" is never a flag here: its measure was raised
 *  to its threshold (world.raise), so every head and condition reading that
 *  measure sees the same number. `fired` lists the rules in effect. */
const shiftOf = (rules, metricOf) => {
    let down = 0, up = 0; const fired = [];
    for (const g of rules) {
        const m = metricOf(g);
        if (m == null) continue;
        if (g.direction === 'up') {
            if (m >= Number(g.threshold_pct)) { up = Math.max(up, Number(g.slabs_down) || 1); fired.push(g); }
        } else if (m < Number(g.threshold_pct)) { down = Math.max(down, Number(g.slabs_down) || 1); fired.push(g); }
    }
    return { down, up, fired };
};

/** The measure that makes `slabs` pick slab k ("if reached"): today's
 *  measure when it already picks k, else k's own threshold — the least that
 *  reaches it, so a condition between two thresholds is read as at the slab's
 *  start. (A forced slab k is always reachable: ladderPart only forces one
 *  that is, and the top slab always is.) */
const measureForSlab = (slabs, k, now) => (now != null && pickIdx(slabs, now) === k ? now : Number(slabs[k].threshold_pct));

/* ─── the scorecard, re-read ───
   computeRsoScoring / computeStaffScoring sum one addend per active
   parameter, ((ach || 0) / 100) × weight (or a typed manual score), and
   round the sum to 0.1. Captured beside their result, each addend is kept as
   it was summed, except the three an added rupee moves, kept as their
   figures: store_sale (actual = the store sale), kitty_value (actual = the
   Kitty New Value), app_payment (base = the collection). The same sum in the
   same order with nothing added gives back the engine's score exactly. */
const ZERO_DELTA = Object.freeze({ storeSale: 0, kittyGross: 0, collection: 0 });
const hasDelta = (d) => Boolean(d && (d.storeSale || d.kittyGross || d.collection));
/** payoutFor of the scoring engines, over the captured tiers. */
const payoutForTiers = (tiers, scorePct) => {
    for (const t of tiers) if (t.up_to_pct == null || scorePct <= Number(t.up_to_pct)) return Number(t.payout_pct);
    return tiers.length ? Number(tiers[tiers.length - 1].payout_pct) : 100;
};
const scoreWith = (score, delta) => {
    let total = 0;
    for (const p of score.parts) {
        if (p.kind == null) { total += p.add; continue; }
        let actual = p.actual, base = p.base;
        if (p.kind === 'store_sale') actual += delta.storeSale;
        else if (p.kind === 'kitty_value') actual += delta.kittyGross;
        else if (p.kind === 'app_payment') base += delta.collection;
        const targetVal = base * p.tpct / 100;
        const ach = targetVal > 0 ? (actual / targetVal) * 100 : null;
        total += ((ach || 0) / 100) * p.w;
    }
    const scorePct = round1(total);
    return { score_pct: scorePct, payout_pct: payoutForTiers(score.tiers, scorePct) };
};
/** The payout % a run is scored at: an override (the best tier), else the
 *  scorecard re-read when rupees were added, else today's. */
const payoutPctOf = (scenario, ctx, delta) => {
    if (scenario.payoutPct != null) return scenario.payoutPct;
    if (ctx.scorePct == null) return null;
    return ctx.score && hasDelta(delta) ? scoreWith(ctx.score, delta).payout_pct : ctx.scorePct;
};

/** Which pooled figure a condition reads, as storeMetric / the Kitty
 *  collection condition read it: a Diamond or Antique head's category
 *  condition reads its own category; collection applies to Kitty only. */
const poolKeyOf = (metric, head) => {
    if (metric === 'store_total_sale') return 'sale';
    if (metric === 'kitty_vs_store_kitty') return 'kitty';
    if (metric === 'store_category_sale') return head === 'diamond' || head === 'antique' ? head : null;
    if (metric === 'collection') return head === 'kitty' ? 'collection' : null;
    return null;
};
const METRIC_OF_KEY = { sale: ['store_total_sale', null], diamond: ['store_category_sale', 'diamond'], antique: ['store_category_sale', 'antique'],
    kitty: ['kitty_vs_store_kitty', null], collection: ['collection', null] };

/** The fewest whole rupees `e` (≥ 1) at which measure(e) reaches `threshold`,
 *  starting from the exact answer `guess` and checked on the engine's own
 *  measure both ways, so a float never shows an amount that falls a paisa
 *  short. null when it cannot be reached. */
const reachAt = (measure, threshold, guess) => {
    if (!Number.isFinite(guess)) return null;
    const th = Number(threshold);
    let e = Math.max(1, Math.ceil(guess));
    for (let i = 0; i < 4 && !(measure(e) >= th); i++) e += 1;
    if (!(measure(e) >= th)) return null;
    for (let i = 0; i < 4 && e > 1 && measure(e - 1) >= th; i++) e -= 1;
    return e;
};

/** Slab k can be the one a measure reaches: no later slab has the same
 *  threshold (pickIdx always takes the last of equal thresholds). */
const reachable = (slabs, k) => pickIdx(slabs, Number(slabs[k].threshold_pct)) === k;

/** A New Value that makes the carry's own pick (New Value ÷ Target, target
 *  100) land on slab k: halfway to the next threshold, or above the top one.
 *  Only the slab pick reads it; what is paid is the cycle's Final Value,
 *  which a New Value does not move. null when no value lands on k. */
const pickValueFor = (slabs, k) => {
    const th = Number(slabs[k].threshold_pct);
    const next = k + 1 < slabs.length ? Number(slabs[k + 1].threshold_pct) : null;
    const v = next == null ? th + 1 : (th + next) / 2;
    return pickIdx(slabs, (v / 100) * 100) === k ? v : null;
};

/* ═══════════════════════════ RSO mini engine ═══════════════════════════
   One row of computeIncentive, from its captured inputs, with one scenario. */

const rsoWorld = (input, sc, P) => {
    const add = sc.add || null;
    const amount = add ? Number(add.amount) || 0 : 0;
    const ownHead = add?.kind === 'own_sale' ? add.head : null;
    const kittyAdd = add?.kind === 'kitty';
    const collAdd = add?.kind === 'collection';
    const pool = (key) => {
        const p = input.pools[key] || { actual: 0, target: 0 };
        if ((ownHead && (key === 'sale' || key === ownHead)) || (kittyAdd && key === 'kitty')) return { actual: p.actual + amount, target: p.target };
        return p;
    };
    const collActual = collAdd ? input.coll.actual + amount : input.coll.actual;
    /* Each measure as the engine reads it (after any rupees added): the
       pooled store figures storeMetric divides, and the collection % the
       Kitty condition and the Collection head both read. null = no target. */
    const measureNow = (key) => {
        if (key === 'collection') return input.coll.target > 0 ? pctOf(collActual, input.coll.target) : null;
        const p = pool(key);
        return p.target > 0 ? (p.actual / p.target) * 100 : null;
    };
    /* A measure moved by the scenario (a condition met, a slab reached): one
       number, read by every head and condition that reads that measure. */
    const moved = new Map();
    const measure = (key) => (moved.has(key) ? moved.get(key) : measureNow(key));
    return {
        sc, add, amount, collActual,
        cs: (h) => (ownHead === h.head ? { ...h.cs, total: h.cs.total + amount } : h.cs),
        /* The showroom share as showroomShare works it out (whole paise). An
           RSO with no showroom on record has none, whatever they sell. */
        share: (head) => {
            const s = input.share[head];
            let actual = s.actual, total = s.total;
            if (ownHead && s.ids > 0) { total += amount; if (head === ownHead) actual += amount; }
            return P.showroomShare([0], () => actual, () => total);
        },
        measure,
        /** That measure is at least `th` (a condition met); a measure with no target has none to meet. */
        raise: (key, th) => { const m = measure(key); if (m != null && m < th) moved.set(key, th); },
        /** That measure is `value` (the slab a head is forced to). */
        setMeasure: (key, value) => { moved.set(key, value); },
        metric: (metric, head) => {
            const key = poolKeyOf(metric, head);
            return key == null ? null : measure(key);
        },
        /** The rupees added that the scorecard reads (an add scenario only). */
        scoreDelta: { storeSale: ownHead ? amount : 0, kittyGross: kittyAdd ? amount : 0, collection: collAdd ? amount : 0 },
    };
};

/** Every condition of one head met: each measure its rules read raised to
 *  the rule's threshold (the highest of them wins, so every rule is met). */
const raiseRules = (w, rules, head) => {
    for (const g of rules) {
        const key = poolKeyOf(g.gate_metric, head);
        if (key != null) w.raise(key, Number(g.threshold_pct));
    }
};

/** The slab a Diamond / Antique head's measure picks (before conditions),
 *  as computeIncentive picks it, or the forced one. */
const rsoCategoryPick = (h, w) => {
    const slabs = h.slabs;
    const cs = w.cs(h);
    let idx, sharePct = null;
    if (h.basis === 'showroom_share') {
        const pooled = w.share(h.head);
        sharePct = pooled.share_pct;
        idx = pickIdx(slabs, pooled.share ?? 0);
    } else idx = pickIdx(slabs, pctOf(cs.total, h.target));
    const forced = forcedIdx(w.sc, h.head, null, slabs);
    if (forced != null) idx = forced;
    return { cs, idx, sharePct };
};

/** Kitty reads its conditions: the monthly head only on a NET of 0 or more
 *  (the engine cuts a negative NET with no condition read); the cycles always
 *  (their shift is the month's). */
const kittyReadsRules = (k, w) => {
    if (k.mode !== 'monthly') return true;
    const more = w.add?.kind === 'kitty' && w.add.period == null ? w.amount : 0;
    return (more ? k.net + more : k.net) >= 0;
};

/** A Diamond / Antique head, step for step as computeIncentive. */
const rsoCategoryHead = (h, w, pick) => {
    const slabs = h.slabs;
    const { cs, idx, sharePct } = pick;
    const { down, up, fired } = idx >= 0 ? shiftOf(h.gates, (g) => w.metric(g.gate_metric, h.head)) : NO_SHIFT;
    const effIdx = idx < 0 ? -1 : clampIdx(slabs, idx, down, up);
    const slab = effIdx >= 0 ? slabs[effIdx] : null;
    const rate = Number(slab?.rate || 0);
    const base = Math.max(0, cs.total - cs.special);
    const slabPay = !slab ? 0 : (slab.rate_type === 'flat' ? rate : base * rate / 100);
    const bonus = h.bonus;
    const bonusPay = (slab && bonus && (effIdx + 1) >= Number(bonus.min_tier || 1)) ? Math.max(0, cs.subTag) * Number(bonus.bonus_pct || 0) / 100 : 0;
    const specialPay = cs.specialPct + cs.specialFlat;
    return { total: slabPay + bonusPay + specialPay, pay: slabPay, bonus: bonusPay, cut: 0, idx, effIdx, rate: slab ? rate : null, rateType: slab ? RSO_RATE_TYPE(slab) : null, down, up, fired,
        value: base, nowPct: h.basis === 'showroom_share' ? sharePct : round1(pctOf(cs.total, h.target)) };
};

const kittyWindowsOf = (k, w) => (w.add?.kind === 'kitty' && w.add.period != null
    ? k.windows.map((win) => (win.no === w.add.period ? { ...win, gross: Number(win.gross) + w.amount, net: Number(win.net) + w.amount } : win))
    : k.windows);
const kittyShift = (k, w) => shiftOf(k.gates, (g) => w.metric(g.gate_metric, 'kitty'));

/** Kitty on "Carry to next cycle, cut on last": kittyCarryWindows itself
 *  (injected). A forced slab is fed to it as a New Value that picks that slab
 *  (pickValueFor); the Final Value it pays on is untouched. */
const rsoKittyCarry = (k, w, P, today) => {
    const { down, up, fired } = kittyShift(k, w);
    const windows = kittyWindowsOf(k, w);
    const forcedAt = windows.map((win) => {
        const f = cycleForcedIdx(w.sc, win, k.slabs, today);
        return f != null && pickValueFor(k.slabs, f) != null ? f : null;
    });
    const fed = windows.map((win, i) => (forcedAt[i] == null ? win : { ...win, target: 100, gross: pickValueFor(k.slabs, forcedAt[i]) }));
    const carried = P.kittyCarryWindows(fed, k.slabs, { down, up, cutPct: k.cutPct, today });
    const periods = carried.periods.map((p, i) => {
        if (p.not_trading) return { no: p.no, total: null };
        const win = windows[i];
        const ach = win.target > 0 ? ((Number(win.gross) || 0) / win.target) * 100 : 0;
        const idx = forcedAt[i] ?? pickIdx(k.slabs, ach);
        const paid = !p.not_started && p.final_value != null && p.final_value >= 0;
        return { no: p.no, total: p.total, pay: p.pay, cut: p.negative_cut, rate: p.slab_rate, rateType: p.slab_rate == null ? null : 'pct',
            idx: p.not_started ? -1 : idx, effIdx: paid ? clampIdx(k.slabs, idx, down, up) : -1,
            value: p.not_started ? null : p.final_value, nowPct: round1(ach), notStarted: Boolean(p.not_started) };
    });
    return { total: carried.pay - carried.cut, pay: carried.pay, cut: carried.cut, down, up, fired, periods };
};

/** Kitty K ≥ 2 on "fixed_pct" / "prev_period_slab", as computeIncentive. */
const rsoKittyPeriods = (k, w, today) => {
    const { down, up, fired } = kittyShift(k, w);
    const windows = kittyWindowsOf(k, w);
    let lastPaid = null;
    let sumPay = 0, sumCut = 0;
    const periods = windows.map((win) => {
        if (win.not_trading) return { no: win.no, total: null };
        const notStarted = windowNotStarted(win, today);
        const pAch = pctOf(win.gross, win.target);
        let idx = pickIdx(k.slabs, pAch);
        const forced = cycleForcedIdx(w.sc, win, k.slabs, today);
        if (forced != null) idx = forced;
        let pPay = 0, pCut = 0, pRate = null, effIdx = -1;
        if (win.net < 0) {
            const usePrev = k.prevSlab && lastPaid;
            const cutRate = usePrev ? lastPaid.rate : k.cutPct;
            pCut = Math.abs(win.net) * cutRate / 100;
        } else {
            effIdx = clampIdx(k.slabs, idx, down, up);
            const slab = k.slabs[effIdx] || k.slabs[0];
            pRate = Math.max(0, Number(slab?.rate || 0));
            pPay = win.net * pRate / 100;
            if (pPay > 0) lastPaid = { no: win.no, rate: pRate };
        }
        sumPay += pPay; sumCut += pCut;
        return { no: win.no, total: r2(pPay - pCut), pay: pPay, cut: pCut, rate: pRate, rateType: pRate == null ? null : 'pct',
            idx: notStarted ? -1 : idx, effIdx: notStarted ? -1 : effIdx, value: notStarted ? null : win.net, nowPct: round1(pAch), notStarted };
    });
    return { total: sumPay - sumCut, pay: sumPay, cut: sumCut, down, up, fired, periods };
};

/** Kitty K = 1, or the monthly fallback while the cycles resync. */
const rsoKittyMonth = (k, w) => {
    const more = w.add?.kind === 'kitty' && w.add.period == null ? w.amount : 0;
    const gross = more ? k.gross + more : k.gross;
    const net = more ? k.net + more : k.net;
    const ach = pctOf(gross, k.target);
    let idx = pickIdx(k.slabs, ach);
    const forced = forcedIdx(w.sc, 'kitty', null, k.slabs);
    if (forced != null) idx = forced;
    let kittyPay = 0, negCut = 0, down = 0, up = 0, fired = [], effIdx = -1, rate = null;
    if (net < 0) negCut = Math.abs(net) * k.cutPct / 100;
    else {
        ({ down, up, fired } = kittyShift(k, w));
        effIdx = clampIdx(k.slabs, idx, down, up);
        const slab = k.slabs[effIdx] || k.slabs[0];
        rate = Math.max(0, Number(slab?.rate || 0));
        kittyPay = net * rate / 100;
    }
    return { total: kittyPay - negCut, pay: kittyPay, cut: negCut, idx, effIdx, rate, rateType: rate == null ? null : 'pct', down, up, fired,
        value: net, nowPct: round1(ach), net };
};

/** The Collection head as computeIncentive: its slab is picked by the
 *  collection % — the world's one number, which Kitty's collection condition
 *  reads too — and paid on the collection itself. */
const rsoCollectionHead = (col, w) => {
    const actual = w.collActual;
    const ach = w.measure('collection');
    let idx = pickIdx(col.slabs, ach);
    const forced = forcedIdx(w.sc, 'collection', null, col.slabs);
    if (forced != null) idx = forced;
    const slab = idx >= 0 ? col.slabs[idx] : null;
    const pay = !slab ? 0 : (slab.rate_type === 'flat' ? Number(slab.rate || 0) : actual * Number(slab.rate || 0) / 100);
    return { total: pay, pay, cut: 0, idx, effIdx: idx, rate: slab ? Number(slab.rate || 0) : null, rateType: slab ? RSO_RATE_TYPE(slab) : null, down: 0, up: 0, fired: [],
        value: actual, nowPct: round1(ach) };
};

/** Every head, the base and the scored total of one RSO row, in the order
 *  and with the arithmetic computeIncentive adds them. */
export const runRsoEngine = (input, sc, ctx) => {
    const scenario = sc || NO_CHANGE;
    const w = rsoWorld(input, scenario, ctx.P);
    /* The measures the scenario moves, before any head reads them: a forced
       Collection slab sets the collection % (Kitty's condition then reads
       it); a condition met raises its measure; "every condition met" raises
       every measure the head's rules read — of a head that reads them (one
       that reached a slab; Kitty monthly on a NET of 0 or more), as the
       engine reads them. */
    const col = input.collection;
    if (col) {
        const f = forcedIdx(scenario, 'collection', null, col.slabs);
        if (f != null) w.setMeasure('collection', measureForSlab(col.slabs, f, w.measure('collection')));
    }
    if (scenario.gate) w.raise(scenario.gate.key, Number(scenario.gate.value));
    const picks = input.heads.map((h) => rsoCategoryPick(h, w));
    if (scenario.allMet) {
        input.heads.forEach((h, i) => { if (allMetFor(scenario, h.head) && picks[i].idx >= 0) raiseRules(w, h.gates, h.head); });
        if (input.kitty && allMetFor(scenario, 'kitty') && kittyReadsRules(input.kitty, w)) raiseRules(w, input.kitty.gates, 'kitty');
    }
    const heads = {};
    let total = 0;
    input.heads.forEach((h, i) => { const res = rsoCategoryHead(h, w, picks[i]); heads[h.head] = res; total += res.total; });
    if (input.otherSpecial > 0) { total += input.otherSpecial; heads.special_other = { total: input.otherSpecial }; }
    if (input.kitty) {
        const k = input.kitty;
        const res = k.mode === 'carry' ? rsoKittyCarry(k, w, ctx.P, ctx.today)
            : k.mode === 'periods' ? rsoKittyPeriods(k, w, ctx.today) : rsoKittyMonth(k, w);
        heads.kitty = res;
        total += res.total;
    }
    if (input.collection) { const res = rsoCollectionHead(input.collection, w); heads.collection = res; total += res.total; }
    if (input.kittyBill != null) { total += input.kittyBill; heads.kitty_bill = { total: input.kittyBill }; }
    const base = r2(total);
    const pct = payoutPctOf(scenario, ctx, w.scoreDelta);
    return { heads, base, payoutPct: pct, total: pct == null ? base : ctx.P.scoredTotal(base, pct), world: w };
};

/* ═══════════════════════════ staff mini engine ═══════════════════════════
   One row of computeStaffPayout, with one scenario. */

const staffHeadPay = (ladder, thresholdVal, baseValue, rules, metricOf, forced) => {
    const paid = staffHeadPayout(ladder, thresholdVal, baseValue, rules, metricOf, forced);
    return paid ? { ...paid, total: r2(paid.pay), cut: 0 } : null;
};

export const runStaffEngine = (input, sc, ctx) => {
    const scenario = sc || NO_CHANGE;
    const add = scenario.add || null;
    const amount = add ? Number(add.amount) || 0 : 0;
    let { sale, diamond, antique, kittyVal, kittyNetVal } = input;
    let collectionVal = input.collectionVal ?? null;
    if (add?.kind === 'store_sale') sale += amount;
    else if (add?.kind === 'store_category') { if (add.head === 'diamond') diamond += amount; else antique += amount; sale += amount; }
    else if (add?.kind === 'store_kitty') { kittyVal += amount; kittyNetVal += amount; }
    else if (add?.kind === 'store_collection' && collectionVal != null) collectionVal += amount;
    const L = input.ladders;
    const saleAchNow = input.saleTarget > 0 ? (sale / input.saleTarget) * 100 : null;
    const diaPct = sale > 0 ? (diamond / sale) * 100 : 0;
    const antPct = sale > 0 ? (antique / sale) * 100 : 0;
    const kittyAch = input.kittyTarget > 0 ? (kittyVal / input.kittyTarget) * 100 : null;
    const forced = (key) => forcedIdx(scenario, key, null, L[key]);
    const rules = Array.isArray(input.gates) ? input.gates : legacyStaffGates();
    const headMeasures = { sale: saleAchNow, diamond: diaPct, antique: antPct, kitty: kittyAch };
    const known = (key, value) => input.gateMeasures?.[key] === null ? null : value;
    const measures = {
        sale: known('sale', saleAchNow), kitty: known('kitty', kittyAch),
        diamond: known('diamond', input.diamondTarget > 0 ? diamond / input.diamondTarget * 100 : null),
        antique: known('antique', input.antiqueTarget > 0 ? antique / input.antiqueTarget * 100 : null),
        collection: known('collection', input.collectionTarget > 0 && collectionVal != null ? collectionVal / input.collectionTarget * 100 : null),
    };
    /* A slab and a gate reading the same achievement share ONE measure.
       Changing only a condition keeps today's payout bases unchanged. */
    const setMeasure = (key, value) => {
        if (measures[key] == null) return;
        measures[key] = value;
        if (key === 'sale' || key === 'kitty') headMeasures[key] = value;
    };
    const raise = (key, value) => { if (measures[key] != null) setMeasure(key, Math.max(measures[key], value)); };
    for (const key of ['sale', 'kitty']) {
        const idx = forced(key);
        if (headMeasures[key] != null && idx != null) {
            headMeasures[key] = measureForSlab(L[key], idx, headMeasures[key]);
            setMeasure(key, headMeasures[key]);
        }
    }
    if (scenario.gate) {
        const legacy = scenario.gate.key === 'store_sale_80';
        raise(legacy ? 'sale' : scenario.gate.key, legacy ? 80 : Number(scenario.gate.value));
    }
    for (const head of ['sale', 'diamond', 'antique', 'kitty']) {
        if (!L[head]?.length || !allMetFor(scenario, head) || (forced(head) ?? pickStaffIdx(L[head], headMeasures[head])) < 0) continue;
        for (const rule of rules.filter((g) => g.head_slug === head)) raise(staffGateKey(rule), Number(rule.threshold_pct));
    }
    const heads = {};
    let total = 0;
    const add_ = (key, h, measure, value) => { if (h) { heads[key] = { ...h, measure, value }; total += h.total; } };
    const values = { sale, diamond, antique, kitty: kittyNetVal };
    for (const head of ['sale', 'diamond', 'antique', 'kitty']) add_(head,
        staffHeadPay(L[head], headMeasures[head], values[head], rules.filter((g) => g.head_slug === head),
            (g) => measures[staffGateKey(g)] ?? null, forced(head)), headMeasures[head], values[head]);
    const base = r2(total);
    /* The scorecard reads the showroom's sale and its Kitty New Value. */
    const delta = { storeSale: add?.kind === 'store_sale' || add?.kind === 'store_category' ? amount : 0, kittyGross: add?.kind === 'store_kitty' ? amount : 0, collection: add?.kind === 'store_collection' ? amount : 0 };
    const pct = payoutPctOf(scenario, ctx, delta);
    return { heads, base, payoutPct: pct, total: pct == null ? base : ctx.P.scoredTotal(base, pct),
        measures, rules, saleAch: saleAchNow };
};

/* ═══════════════════════════ self-check ═══════════════════════════ */

/** The mini engine, run with no change, gives exactly what the engine gave. */
const matchesEngine = (row, run) => {
    const keys = Object.keys(row.heads || {});
    if (keys.length !== Object.keys(run.heads).length) return false;
    for (const key of keys) {
        const theirs = row.heads[key], mine = run.heads[key];
        if (!mine || r2(mine.total) !== theirs.total) return false;
        if ('slab_down' in theirs && 'down' in mine && mine.down !== theirs.slab_down) return false;
        if ('slab_down' in theirs && 'down' in mine && (mine.up ?? 0) !== (theirs.slab_up ?? 0)) return false;
        if ('slab_rate' in theirs && theirs.slab_rate != null && 'rate' in mine && (mine.rate ?? 0) !== theirs.slab_rate) return false;
        if ('slab_pay' in theirs && 'pay' in mine && r2(mine.pay) !== theirs.slab_pay) return false;
    }
    const periods = row.heads.kitty?.periods;
    if (periods) {
        const mine = run.heads.kitty?.periods;
        if (!mine || mine.length !== periods.length) return false;
        for (let i = 0; i < periods.length; i++) {
            const amount = mine[i].total == null ? null : r2(mine[i].total);
            if (amount !== periods[i].total || mine[i].no !== periods[i].no) return false;
        }
    }
    return run.base === row.base_incentive && run.total === row.total;
};

/* ═══════════════════════════ builders ═══════════════════════════ */

/** The score tiers in the order the scoring engine reads them; from_pct is
 *  the first score (on its 0.1 grid) above the tier before. */
const nextOnGrid = (upTo) => (Math.floor(Number(upTo) * 10 + 1e-9) + 1) / 10;
const scoreLadder = (sc, tiers, base, row, P) => {
    if (!sc || sc.skipped || !Array.isArray(sc.params) || !sc.params.length) return null;
    const list = Array.isArray(tiers) && tiers.length ? tiers : [{ up_to_pct: null, payout_pct: 100 }];
    let nowIdx = list.findIndex((t) => t.up_to_pct == null || sc.total_score_pct <= Number(t.up_to_pct));
    if (nowIdx < 0) nowIdx = list.length - 1;
    /* Never a wrong number: the tier read as today's must be the payout % and the total the row has. */
    if (Number(list[nowIdx].payout_pct) !== Number(sc.payout_pct) || P.scoredTotal(base, sc.payout_pct) !== row.total) return undefined;
    return {
        score_pct: sc.total_score_pct, payout_pct: sc.payout_pct, base, negative: base < 0,
        tiers: list.map((t, i) => ({
            from_pct: i === 0 ? 0 : (list[i - 1].up_to_pct == null ? null : nextOnGrid(list[i - 1].up_to_pct)),
            up_to_pct: t.up_to_pct == null ? null : Number(t.up_to_pct), payout_pct: Number(t.payout_pct),
            total: P.scoredTotal(base, Number(t.payout_pct)), now: i === nowIdx,
        })),
    };
};
const bestPayoutPct = (score) => Math.max(...score.tiers.map((t) => t.payout_pct));

const RSO_RATE_TYPE = (slab) => (slab.rate_type === 'flat' ? 'flat' : 'pct');
const KITTY_RATE_TYPE = () => 'pct';
const STAFF_RATE_TYPE = (slab) => (slab.rate_type === 'pct' ? 'pct' : 'flat');

/** One part of a head ladder: every slab of `slabs`, with what it pays on
 *  today's value, what the part and the whole incentive pay if it is reached
 *  (today's conditions; every condition of the head met) and, while `open`,
 *  what must be added to reach it. `partOf(run)` is this part in a mini-engine
 *  run; `reach(k)` the extra business for slab k as { amount, sc } or null;
 *  `withGates` is false for a head with no condition at all (its all-met
 *  figures are then the plain ones). */
const ladderPart = ({ run, part, head, period = null, target = null, slabs, rateTypeOf, floorRate = false, open, reach, partOf, withGates }) => {
    const periodNo = period?.no ?? null;
    const started = part.value != null;
    const value = part.value;
    return {
        period,
        value: value == null ? null : r2(value),
        now_pct: part.nowPct ?? null,
        target: target ?? null,
        reached: part.idx >= 0 ? part.idx + 1 : null,
        paid: part.effIdx >= 0 ? part.effIdx + 1 : null,
        pay: r2(part.pay),
        negative: value != null && value < 0,
        slabs: slabs.map((slab, k) => {
            const rateType = rateTypeOf(slab);
            const rate = Number(slab.rate || 0);
            const payRate = floorRate ? Math.max(0, rate) : rate;
            const canReach = reachable(slabs, k);
            /* If reached: the part's reached slab set to k, its value unchanged. */
            let ifReached = null, ifAllMet = null;
            if (started && canReach) {
                const force = { head, period: periodNo, idx: k };
                const a = run({ force });
                const pa = partOf(a);
                if (pa && pa.idx === k) {
                    ifReached = { paid: pa.effIdx >= 0 ? pa.effIdx + 1 : null, pay: r2(pa.pay), total: a.total };
                    if (!withGates) ifAllMet = ifReached;
                    else {
                        const b = run({ force, allMet: [head] });
                        const pb = partOf(b);
                        ifAllMet = { paid: pb.effIdx >= 0 ? pb.effIdx + 1 : null, pay: r2(pb.pay), total: b.total };
                    }
                }
            }
            /* What must be added to reach it (running only, slabs above the one reached). */
            let after = null;
            if (open && canReach && k > part.idx) {
                const need = reach(k);
                if (need) {
                    const r = run(need.sc);
                    const pr = partOf(r);
                    if (pr && pr.idx >= k) after = { more: need.amount, pays_after: r2(pr.pay), total_after: r.total };   // re-verified: really reached
                }
            }
            return {
                no: k + 1, from_pct: Number(slab.threshold_pct), rate, rate_type: rateType,
                pay_on_value: value == null || value < 0 ? null : (rateType === 'flat' ? payRate : r2(value * payRate / 100)),
                paid_if_reached: ifReached?.paid ?? null, pay_if_reached: ifReached?.pay ?? null, total_if_reached: ifReached?.total ?? null,
                paid_if_reached_all_met: ifAllMet?.paid ?? null, pay_if_reached_all_met: ifAllMet?.pay ?? null,
                total_if_reached_all_met: ifAllMet?.total ?? null,
                more: after?.more ?? null, pays_after: after?.pays_after ?? null, total_after: after?.total_after ?? null,
            };
        }),
    };
};

/** The parts that differ between two runs: slab, slab pay, cut or tag bonus.
 *  Beside the contract's fields each change says whether each side's slab is
 *  a % or flat ₹ (rate_type_from / rate_type_to), so a flat rate is never
 *  worded as a %, and gives cut_from / cut_to and bonus_from / bonus_to when
 *  a Kitty cut or a tag bonus moves with it. */
const partChanges = (order, before, after) => {
    const out = [];
    const entry = (head, periodNo, a, b) => {
        if (!a || !b) return;
        if (a.effIdx === b.effIdx && r2(a.pay) === r2(b.pay) && r2(a.cut) === r2(b.cut) && r2(a.bonus) === r2(b.bonus)) return;
        out.push({ head, period_no: periodNo, from: r2(a.pay), to: r2(b.pay), slab_from: a.effIdx >= 0 ? a.effIdx + 1 : null,
            slab_to: b.effIdx >= 0 ? b.effIdx + 1 : null, rate_from: a.rate ?? null, rate_to: b.rate ?? null,
            rate_type_from: a.rateType ?? null, rate_type_to: b.rateType ?? null,
            ...(r2(a.cut) !== r2(b.cut) ? { cut_from: r2(a.cut), cut_to: r2(b.cut) } : {}),
            ...(r2(a.bonus) !== r2(b.bonus) ? { bonus_from: r2(a.bonus), bonus_to: r2(b.bonus) } : {}) });
    };
    for (const head of order) {
        const a = before.heads[head], b = after.heads[head];
        if (!a || !b) continue;
        if (a.periods) a.periods.forEach((p, i) => entry(head, p.no, p, b.periods[i]));
        else entry(head, null, a, b);
    }
    return out;
};
const scenarioTotals = (run0, run1) => ({ base_from: run0.base, base_to: run1.base, total_from: run0.total, total_to: run1.total, gain: r2(run1.total - run0.total) });

/** The person-level "everything fulfilled" figures (contract: Combined). */
const combinedEntries = ({ run, run0, order, ladderHeads, score, scorePct }) => {
    const out = [];
    const entry = (key, sc, payoutPct) => {
        const run1 = run(sc);
        return { key, changes: partChanges(order, run0, run1), payout_pct: payoutPct ?? null, ...scenarioTotals(run0, run1) };
    };
    const same = (e) => e.gain === 0 && !e.changes.length && e.base_to === e.base_from;
    const all = entry('all_conditions', { allMet: true }, scorePct);
    if (!same(all)) out.push(all);
    if (ladderHeads > 0) {
        /* Always: "the most on today's figures" — every month-level head and the running Kitty cycle on its top slab, every
           condition met; a Kitty cycle that is over keeps the slab it reached (owner 22-Oct-2026, 13:35–13:37). */
        out.push(entry('all_top', { top: true, allMet: true }, scorePct));
        if (score) {
            const best = entry('all_top_best_score', { top: true, allMet: true, payoutPct: bestPayoutPct(score) }, bestPayoutPct(score));
            if (!same(best)) out.push(best);
        }
    }
    return out;
};

/** The RSO row's what-if, or null when its self-check fails. */
const buildRsoWhatIf = (row, input, ctx) => {
    const run0 = runRsoEngine(input, NO_CHANGE, ctx);
    if (!matchesEngine(row, run0)) return null;
    const score = scoreLadder(ctx.sc, ctx.tiers, row.base_incentive, row, ctx.P);
    if (score === undefined) return null;
    const { running, today } = ctx;
    const run = (sc) => runRsoEngine(input, sc, ctx);
    const heads = [];

    for (const h of input.heads) {
        const res = run0.heads[h.head];
        const share = h.basis === 'showroom_share';
        const s = input.share[h.head];
        const cs = h.cs;
        const reach = (k) => {
            const th = Number(h.slabs[k].threshold_pct);
            let e;
            if (share) {
                if (!(s.ids > 0) || th >= 100) return null;
                /* e ≥ (t·T − 100·c) ÷ (100 − t): the category and the total sale both grow by e. */
                e = reachAt((x) => ctx.P.showroomShare([0], () => s.actual + x, () => s.total + x).share ?? 0, th, (th * s.total - 100 * s.actual) / (100 - th));
            } else {
                if (!(h.target > 0)) return null;
                e = reachAt((x) => pctOf(cs.total + x, h.target), th, th * h.target / 100 - cs.total);
            }
            return e == null ? null : { amount: e, sc: { add: { kind: 'own_sale', head: h.head, amount: e } } };
        };
        heads.push({ head: h.head, basis: h.basis, measure: share ? 'share' : 'target', value_kind: 'own_sale',
            shift: { down: res.down, up: res.up },
            parts: [ladderPart({ run, part: res, head: h.head, target: share ? null : h.target, slabs: h.slabs, rateTypeOf: RSO_RATE_TYPE,
                open: running, reach, partOf: (r) => r.heads[h.head], withGates: h.gates.length > 0 })] });
    }

    if (input.kitty) {
        const k = input.kitty;
        const res = run0.heads.kitty;
        const withGates = k.gates.length > 0;
        if (k.mode === 'monthly') {
            const reach = (j) => {
                const th = Number(k.slabs[j].threshold_pct);
                if (!(k.target > 0)) return null;
                const e = reachAt((x) => pctOf(k.gross + x, k.target), th, th * k.target / 100 - k.gross);
                return e == null ? null : { amount: e, sc: { add: { kind: 'kitty', period: null, amount: e } } };
            };
            heads.push({ head: 'kitty', basis: 'kitty_month', measure: 'target', value_kind: 'kitty_net', shift: { down: res.down, up: res.up },
                parts: [ladderPart({ run, part: res, head: 'kitty', target: k.target, slabs: k.slabs, rateTypeOf: KITTY_RATE_TYPE, floorRate: true,
                    open: running, reach, partOf: (r) => r.heads.kitty, withGates })] });
        } else {
            heads.push({ head: 'kitty', basis: 'kitty_cycles', measure: 'target', value_kind: k.mode === 'carry' ? 'kitty_final' : 'kitty_net',
                shift: { down: res.down, up: res.up },
                parts: res.periods.map((p, i) => {
                    const win = k.windows[i];
                    if (win.not_trading) return null;
                    const gross = Number(win.gross) || 0;
                    const reach = (j) => {
                        const th = Number(k.slabs[j].threshold_pct);
                        if (!(win.target > 0)) return null;
                        const e = reachAt((x) => pctOf(gross + x, win.target), th, th * win.target / 100 - gross);
                        return e == null ? null : { amount: e, sc: { add: { kind: 'kitty', period: win.no, amount: e } } };
                    };
                    return ladderPart({ run, part: p, head: 'kitty',
                        period: { no: p.no, from: win.from, to: win.to, running: windowRunning(win, today), not_started: p.notStarted },
                        target: win.target, slabs: k.slabs, rateTypeOf: KITTY_RATE_TYPE, floorRate: true,
                        open: running && windowRunning(win, today), reach, partOf: (r) => r.heads.kitty.periods[i], withGates });
                }).filter(Boolean) });
        }
    }

    if (input.collection) {
        const col = input.collection;
        const res = run0.heads.collection;
        const reach = (j) => {
            const th = Number(col.slabs[j].threshold_pct);
            const e = reachAt((x) => pctOf(col.actual + x, col.target), th, th * col.target / 100 - col.actual);
            return e == null ? null : { amount: e, sc: { add: { kind: 'collection', amount: e } } };
        };
        heads.push({ head: 'collection', basis: 'collection', measure: 'target', value_kind: 'collection', shift: { down: 0, up: 0 },
            parts: [ladderPart({ run, part: res, head: 'collection', target: col.target, slabs: col.slabs, rateTypeOf: RSO_RATE_TYPE,
                open: running, reach, partOf: (r) => r.heads.collection, withGates: false })] });
    }

    const order = [...input.heads.map((h) => h.head), ...(input.kitty ? ['kitty'] : []), ...(input.collection ? ['collection'] : [])];
    return { as_of: today, running, heads, gates: rsoGateScenarios(input, run0, ctx, run, order),
        combined: combinedEntries({ run, run0, order, ladderHeads: heads.length, score, scorePct: ctx.scorePct }), score };
};

/** Every condition against the RSO today, and every up-condition not met:
 *  one scenario per measure and threshold, whichever heads it moves. A down
 *  condition counts only where it was read (the head reached a slab; Kitty
 *  monthly with a NET of 0 or more), as the engine reads it. */
const rsoGateScenarios = (input, run0, ctx, run, order) => {
    const w0 = run0.world;
    const found = new Map();
    const consider = (rules, head, evaluated) => {
        for (const g of rules) {
            const key = poolKeyOf(g.gate_metric, head);
            if (key == null) continue;
            const m = w0.metric(g.gate_metric, head);
            if (m == null) continue;
            const th = Number(g.threshold_pct);
            if (!(m < th)) continue;   // met today: a down rule is not against them, an up rule already pays
            if (g.direction !== 'up' && !evaluated) continue;   // the head reached no slab: the condition was not read
            const id = `${key}|${th}`;
            const seen = found.get(id);
            if (!seen) found.set(id, { key, th, now: m, dir: g.direction === 'up' ? 'up' : 'down' });
            else if (g.direction !== 'up') seen.dir = 'down';
        }
    };
    for (const h of input.heads) consider(h.gates, h.head, run0.heads[h.head].idx >= 0);
    if (input.kitty) consider(input.kitty.gates, 'kitty', input.kitty.mode !== 'monthly' || run0.heads.kitty.net >= 0);
    return [...found.values()].map(({ key, th, now, dir }) => {
        const run1 = run({ gate: { key, value: th } });
        const [metric, category] = METRIC_OF_KEY[key];
        const p = key === 'collection' ? input.coll : input.pools[key];
        const more = ctx.running && p && p.target > 0
            ? reachAt((x) => ((p.actual + x) / p.target) * 100, th, th * p.target / 100 - p.actual) : null;
        return { metric, category, dir, threshold_pct: th, now_pct: cut2(now), showrooms: key === 'collection' ? null : input.showrooms,
            more, changes: partChanges(order, run0, run1), ...scenarioTotals(run0, run1) };
    });
};

/** The staff row's what-if, or null when its self-check fails. */
const buildStaffWhatIf = (row, input, ctx) => {
    const run0 = runStaffEngine(input, NO_CHANGE, ctx);
    if (!matchesEngine(row, run0)) return null;
    const score = scoreLadder(ctx.sc, ctx.tiers, row.base_incentive, row, ctx.P);
    if (score === undefined) return null;
    const { running, today } = ctx;
    const run = (sc) => runStaffEngine(input, sc, ctx);
    const heads = [];
    const L = input.ladders;
    const hasRules = (head) => run0.rules.some((gate) => gate.head_slug === head);
    const shift = (head) => ({ down: run0.heads[head].down, up: run0.heads[head].up || 0 });
    const part = (key, target, reach, withGates) => {
        const res = run0.heads[key];
        return ladderPart({ run, part: { ...res, nowPct: res.measure == null ? null : round1(res.measure) }, head: key, target, slabs: L[key],
            rateTypeOf: STAFF_RATE_TYPE, open: running, reach, partOf: (r) => r.heads[key], withGates });
    };
    const reachBy = (measure, th, guess, sc) => {
        const e = reachAt(measure, th, guess);
        return e == null ? null : { amount: e, sc: sc(e) };
    };
    if (run0.heads.sale) {
        heads.push({ head: 'sale', basis: 'store_target', measure: 'target', value_kind: 'store_sale', shift: shift('sale'),
            parts: [part('sale', input.saleTarget, (k) => {
                const th = Number(L.sale[k].threshold_pct);
                if (!(input.saleTarget > 0)) return null;
                return reachBy((x) => ((input.sale + x) / input.saleTarget) * 100, th, th * input.saleTarget / 100 - input.sale,
                    (e) => ({ add: { kind: 'store_sale', amount: e } }));
            }, hasRules('sale'))] });
    }
    for (const key of ['diamond', 'antique']) {
        if (!run0.heads[key]) continue;
        const cat = input[key];
        heads.push({ head: key, basis: 'store_share', measure: 'share', value_kind: 'store_category_sale', shift: shift(key),
            parts: [part(key, null, (k) => {
                const th = Number(L[key][k].threshold_pct);
                if (th >= 100) return null;
                return reachBy((x) => (input.sale + x > 0 ? ((cat + x) / (input.sale + x)) * 100 : 0), th, (th * input.sale - 100 * cat) / (100 - th),
                    (e) => ({ add: { kind: 'store_category', head: key, amount: e } }));
            }, hasRules(key))] });
    }
    if (run0.heads.kitty) {
        heads.push({ head: 'kitty', basis: 'store_target', measure: 'target', value_kind: 'store_kitty_net', shift: shift('kitty'),
            parts: [part('kitty', input.kittyTarget, (k) => {
                const th = Number(L.kitty[k].threshold_pct);
                if (!(input.kittyTarget > 0)) return null;
                return reachBy((x) => ((input.kittyVal + x) / input.kittyTarget) * 100, th, th * input.kittyTarget / 100 - input.kittyVal,
                    (e) => ({ add: { kind: 'store_kitty', amount: e } }));
            }, hasRules('kitty'))] });
    }
    const order = ['sale', 'diamond', 'antique', 'kitty'];
    const found = new Map();
    for (const gate of run0.rules) {
        const head = run0.heads[gate.head_slug];
        if (!head || (gate.direction !== 'up' && head.idx < 0)) continue;
        const key = staffGateKey(gate), now = run0.measures[key], th = Number(gate.threshold_pct);
        if (now == null || !(now < th)) continue;
        const id = `${key}|${th}`;
        const seen = found.get(id);
        if (!seen) found.set(id, { key, now, th, dir: gate.direction === 'up' ? 'up' : 'down' });
        else if (gate.direction !== 'up') seen.dir = 'down';
    }
    const pools = {
        sale: { actual: input.sale, target: input.saleTarget }, diamond: { actual: input.diamond, target: input.diamondTarget },
        antique: { actual: input.antique, target: input.antiqueTarget }, kitty: { actual: input.kittyVal, target: input.kittyTarget },
        collection: { actual: input.collectionVal, target: input.collectionTarget },
    };
    const gates = [...found.values()].map(({ key, now, th, dir }) => {
        const run1 = run({ gate: { key, value: th } });
        const [metric, category] = METRIC_OF_KEY[key];
        const pool = pools[key];
        return { metric: key === 'sale' && th === 80 && dir === 'down' ? 'store_sale_80' : metric,
            category, dir, threshold_pct: th, now_pct: cut2(now), showrooms: input.showroom ? [input.showroom] : null,
            more: running && pool?.target > 0 && pool.actual != null
                ? reachAt((x) => ((pool.actual + x) / pool.target) * 100, th, th * pool.target / 100 - pool.actual) : null,
            changes: partChanges(order, run0, run1), ...scenarioTotals(run0, run1) };
    });
    return { as_of: today, running, heads, gates,
        combined: combinedEntries({ run, run0, order, ladderHeads: heads.length, score, scorePct: ctx.scorePct }), score };
};

/* ═══════════════════════════ attach ═══════════════════════════ */

/** The row's scorecard, as captured beside the scoring result, gives back
 *  its score and payout % exactly (or the row is not scored at all). A
 *  scored row without its captured addends cannot be re-read, so it is not
 *  given a what-if rather than one scored at a % that might be wrong. */
const scorecardReproduced = (ctx) => {
    if (ctx.scorePct == null) return true;
    if (!ctx.score) return false;
    const again = scoreWith(ctx.score, ZERO_DELTA);
    return again.score_pct === ctx.sc.total_score_pct && again.payout_pct === ctx.sc.payout_pct;
};

const attach = (build, { rows, inputs, captureError = null, scoreOf, tiers = null, scoreInputsOf = () => null, month, today, primitives }) => {
    try {
        /* Owner 22-Oct-2026, 13:37 ("curnet opporchunaty ke base pr"): only
           while the month is running on the IST date `today`. A month that is
           over, or has not begun, gets no what-if — nothing is worked out, no
           row is given the key and nothing is warned. */
        const asOf = asOfDate(today);
        const running = monthRunning(month, asOf);
        if (!running) return;
        if (captureError) throw captureError;
        const built = [];
        let failed = 0;
        for (const row of rows) {
            // Every scenario quotes a whole-row payout. Wait for the missing Kitty
            // cycle before projecting a slab or a total from these figures.
            if (row.heads?.kitty?.periods_pending || row.heads?.kitty?.not_trading) continue;
            const input = inputs.get(row.rso_key);
            const sc = scoreOf(row);
            const scorePct = sc && !sc.skipped ? sc.payout_pct : null;
            const parts = scorePct == null ? null : scoreInputsOf(row);
            const score = Array.isArray(parts) ? { parts, tiers: Array.isArray(tiers) ? tiers : [] } : null;
            const ctx = { P: primitives, today: asOf, running, sc, tiers, scorePct, score };
            const what = input && scorecardReproduced(ctx) ? build(row, input, ctx) : null;
            if (what) built.push([row, what]); else failed += 1;
        }
        /* Set only once every row is worked out: an exception above leaves none. */
        for (const [row, what] of built) row.what_if = what;
        if (failed) console.warn(`[what-if] ${failed} row(s) did not reproduce the payout exactly and are shown without the what-if.`);
    } catch (e) {
        console.warn('[what-if] not worked out; the payout is unchanged:', e?.message);
    }
};

/** Give each live RSO payout row its what_if (contract §A), while the month
 *  is running on `today` (round 2: none for a month over or not begun). Never throws.
 *  inputs: Map(rso_key → captured inputs, or null when a key was seen twice);
 *  scoreOf(row): the row's scorecard entry; tiers: the scorecard's payout
 *  slabs as the scoring engine reads them; scoreInputsOf(row): the addends
 *  its score was summed from (see scoreWith); primitives: the engine's own
 *  { kittyCarryWindows, showroomShare, scoredTotal }. */
export const attachRsoWhatIf = (args) => attach(buildRsoWhatIf, args);

/** The same for a live staff payout (Showroom Manager, Floor Manager, Other Staff). */
export const attachStaffWhatIf = (args) => attach(buildStaffWhatIf, args);
