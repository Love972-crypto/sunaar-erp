import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import {
    KITTY_BILL_BASES, KITTY_BILL_CLASSES, KITTY_BILL_MIXES, KITTY_BILL_SHAPES, KITTY_BILL_UPSELL, KITTY_NEGATIVE_BASES, SLAB_BASIS_HEADS, defaultKittyBill, isKittyBillUpsell, kittyBillBase,
    kittyBillShape, kittyBillUpsellDraft, seedRsoIncentive, incentiveFingerprint,
    reviewRsoIncentive, rsoIncentivePayload, validateRsoIncentive, specialTagCsv,
} from '../src/pages/targets/rsoIncentiveModel.js';
import {
    buildStoreRows, clearedStoreBranches, fieldId, istDateTime, istTime, kittyCutoffSaveValue, nextCustomParamKey,
    reviewKittyCutoffs, savedRowNotes, seedStoreTargets, validMonthParam,
} from '../src/pages/targets/targetEditorModel.js';

const fixture = () => seedRsoIncentive({ settings: { kitty_negative_deduct_pct: '10.0000', kitty_periods_count: '3', kitty_negative_basis: 'prev_period_slab', kitty_basis: 'net_after_refund' }, slabs: { kitty: [{ threshold_pct: 0, rate: 2, rate_type: 'pct' }, { threshold_pct: 80, rate: 12, rate_type: 'pct' }] }, tagBonuses: [], gates: [{ head_slug: 'kitty', gate_metric: 'collection', threshold_pct: 100, slabs_down: 1, direction: 'up' }], specialTags: [{ tag_id: '0012,"quoted"\nnext', main_category: 'pjws', rate: 2.5, rate_type: 'pct' }] });

test('normalization preserves period basis, ordered ladders, upward gates and leading-zero tag identity', () => {
    const config = fixture(); assert.equal(config.settings.kitty_periods_count, 3); assert.equal(config.settings.kitty_negative_basis, 'prev_period_slab');
    assert.deepEqual(config.slabs.kitty.map((row) => row.threshold_pct), [0, 80]); assert.equal(config.gates[0].direction, 'up');
    assert.equal(config.specialTags[0].tag_id, '0012,"quoted"\nnext');
    const typed = structuredClone(config); typed.slabs.kitty[0].rate = '2.00';
    assert.equal(incentiveFingerprint(typed), incentiveFingerprint(config));
    typed.slabs.kitty[0].rate = '2.5'; assert.notEqual(incentiveFingerprint(typed), incentiveFingerprint(config));
});

test('owner 16-Oct-2026: the third negative cut basis, "Carry to next cycle, cut on last", is kept as saved and sent back as it is', () => {
    assert.deepEqual(KITTY_NEGATIVE_BASES, ['fixed_pct', 'prev_period_slab', 'carry_next_period']);
    const reply = (kitty_negative_basis) => ({ settings: { kitty_negative_deduct_pct: '10.0000', kitty_periods_count: '3', kitty_negative_basis }, slabs: {}, tagBonuses: [], gates: [], specialTags: [] });
    for (const basis of KITTY_NEGATIVE_BASES) {
        const config = seedRsoIncentive(reply(basis));
        assert.equal(config.settings.kitty_negative_basis, basis);
        /* The Deduct % is kept under every basis: under carry it cuts the last cycle (owner 16-Oct-2026, 09:05). */
        assert.equal(config.settings.kitty_negative_deduct_pct, 10);
        assert.equal(rsoIncentivePayload(config).settings.kitty_negative_basis, basis);
        /* Every save says the page knows the third basis, so the API takes a switch away from it. */
        assert.deepEqual(rsoIncentivePayload(config).kittyNegativeBases, KITTY_NEGATIVE_BASES);
        assert.deepEqual(rsoIncentivePayload(config, SUPER).kittyNegativeBases, KITTY_NEGATIVE_BASES);
        assert.deepEqual(validateRsoIncentive(config), {});
    }
    /* Anything the API does not store is the default, as before. */
    for (const basis of [undefined, null, '', 'carry', 'CARRY_NEXT_PERIOD', 'prev_period']) assert.equal(seedRsoIncentive(reply(basis)).settings.kitty_negative_basis, 'fixed_pct', String(basis));
    /* A change of basis is a change. */
    const carry = seedRsoIncentive(reply('carry_next_period'));
    assert.notEqual(incentiveFingerprint(carry), incentiveFingerprint(seedRsoIncentive(reply('fixed_pct'))));
    assert.notEqual(incentiveFingerprint(carry), incentiveFingerprint(seedRsoIncentive(reply('prev_period_slab'))));
});

test('validation prevents silent omitted rows and invalid period counts without inventing a rate ceiling', () => {
    const config = fixture(); assert.deepEqual(validateRsoIncentive(config), {});
    config.slabs.kitty[0].rate = ''; config.specialTags[0].tag_id = ' '; config.settings.kitty_periods_count = 11;
    assert.deepEqual(Object.keys(validateRsoIncentive(config)), ['inc-periods', 'inc-slab-kitty-0-rate', 'inc-special-0-tag']);
    config.settings.kitty_periods_count = 1; config.slabs.kitty[0].rate = 150.5; config.specialTags[0].tag_id = '0012';
    assert.deepEqual(validateRsoIncentive(config), {});
});

/* Negative slab thresholds, rates, bonus % and gate thresholds are still
   accepted: whether a negative RSO incentive value is ever valid is an owner
   question routed to W10-05. This pins today's behaviour so that package
   changes it deliberately rather than by accident. */
test('negative incentive values are accepted today (owner decision pending, W10-05)', () => {
    const config = fixture();
    config.slabs.kitty[0].rate = -1;
    config.slabs.kitty[0].threshold_pct = -5;
    config.gates[0].threshold_pct = -10;
    config.specialTags[0].rate = -2;
    assert.deepEqual(validateRsoIncentive(config), {});
    config.settings.kitty_negative_deduct_pct = -1;
    assert.deepEqual(Object.keys(validateRsoIncentive(config)), ['inc-negative-cut']);
});

test('CSV uses canonical escaping, preserves zero IDs and numeric rates, and neutralizes formula-like text', () => {
    const config = fixture(); config.specialTags.push({ tag_id: '=SyntheticFormula', main_category: '', rate: -2, rate_type: 'flat' });
    const csv = specialTagCsv(config.specialTags);
    assert.match(csv, /"0012,""quoted""\nnext",2.5,%/); assert.match(csv, /'=SyntheticFormula,-2,₹/);
    assert.equal(csv.split('\n')[0], 'Main Category,Tag ID,Rate,Type');
});

/* ─── Owner rules 9-Oct-2026: "Slab picked by" and "Kitty on bill" ─────────
   Both are saved per month. GET /targets/incentive sends slabBasis with both
   heads and kittyBill as the saved rule or null; a reply from before them has
   neither key. The figures below are the owner's October values, which the
   screen pre-fills (switched off) while a month has no rule saved.
   Only a Super admin may change the Kitty-on-bill rule (spec section 6), so
   the seed, the validation and the payload take { billEditable }. SUPER is
   that viewer; a call without it is anyone else, covered further down.
   Owner 10-Oct-2026 morning (spec section 12): the rule also says what its
   share is a share of, `base`: the bill's MRP with tax or its final sale
   price with tax. A rule saved before that day has no `base` and is on the
   final sale price, the way it was always paid.
   Owner 10-Oct-2026 midday (spec section 13): which bill qualifies is
   redefined. A rule on the NEW method carries `method: 'sls_upsell'` and
   `min_multiple` (the bill's invoice amount at that many times the SLS amount
   paid on it, or more) and has neither `min_share_pct` nor `base`. A rule
   saved before that has no `method`: it is on the OLD method (the Kitty
   discount as a share of the bill) and stays on it, read and returned as it
   is, until a Super admin saves it again. The screen's pre-fill and its form
   are on the new method only.
   Owner 10-Oct-2026 afternoon (spec section 14): the new method is entered,
   stored and shown as an UPSELL %, the owner's own formula, (Invoice_Amt −
   SLS) ÷ Invoice_Amt at `min_upsell_pct` or more. So a stored rule has one of
   three shapes (spec 14.1): A, no `method` (the old method); B, `method` and
   `min_multiple` (what the release of midday saved, a multiple); C, `method`
   and `min_upsell_pct` (what the screen saves now). A stored A or B stays as
   it is, read and returned in its own shape, until a Super admin saves it
   again. The screen's pre-fill and its form are shape C only. */

const SUPER = { billEditable: true };
/* The config keys PUT /targets/incentive knows. kittyNegativeBases is the
   page's own marker (owner 16-Oct-2026), sent with every save, never loaded. */
const API_KEYS = ['gates', 'kittyBill', 'kittyNegativeBases', 'settings', 'slabBasis', 'slabs', 'specialTags', 'tagBonuses'];
/* The owner's October values as a rule on the OLD method, on MRP: what the
   screen of 10-Oct-2026 morning pre-filled, and so a rule a month may hold. */
const OCTOBER_RULE = {
    enabled: false, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: {
        gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique',
        'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond',
        'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique',
    },
    others_as: 'ignore', base: 'mrp_with_tax',
};
/* What the screen pre-filled from 10-Oct-2026 midday until that afternoon,
   and so a rule a month may hold (shape B): the same amounts and rate table
   on the NEW method as a multiple, the bill at 2 times the SLS amount paid on
   it. A rule saved as a multiple is exactly these eight keys, in this order
   (spec 13.3). */
const UPSELL_PREFILL = {
    enabled: false, method: 'sls_upsell', min_multiple: 2, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: { ...OCTOBER_RULE.mix }, others_as: 'ignore',
};
const UPSELL_KEYS = ['enabled', 'method', 'min_multiple', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as'];
/* The screen's pre-fill since 10-Oct-2026 afternoon (spec 14.1): the same
   amounts and rate table by upsell %, the bill at an upsell of 50% or more. A
   rule by upsell % (shape C) is exactly these eight keys, in this order, and
   carries no `min_multiple`, no `min_share_pct` and no `base`. */
const PCT_PREFILL = {
    enabled: false, method: 'sls_upsell', min_upsell_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: { ...OCTOBER_RULE.mix }, others_as: 'ignore',
};
const PCT_KEYS = ['enabled', 'method', 'min_upsell_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as'];
/* The keys of an old-method rule as a Super admin's page reads it, in its order. */
const OLD_METHOD_KEYS = ['enabled', 'min_share_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as', 'base'];
/* A rule as the API returns it once saved: a NUMERIC may arrive as text. It
   was saved before 10-Oct-2026, so it is on the old method and has no `base`. */
const savedRule = () => ({
    enabled: true, min_share_pct: '60.00', amount_gold_plain: '30', amount_antique: 75, amount_diamond: 150,
    mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' }, others_as: 'gold_plain',
});
/* A rule saved on the new method as a multiple (shape B), as the API returns
   it: the same amounts and rate table as savedRule(), the bill at 2.5 times
   the SLS amount. */
const upsellRule = () => ({
    enabled: true, method: 'sls_upsell', min_multiple: '2.50', amount_gold_plain: '30', amount_antique: 75, amount_diamond: 150,
    mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' }, others_as: 'gold_plain',
});
/* savedRule() after the conversion of spec 13.4, as the release of midday
   made it: On, its three amounts, its rate table and its Others choice kept,
   and the multiple 2. A month saved by that release may hold exactly this
   rule (shape B at the owner's own multiple). Since that afternoon a Super
   admin's Edit and save make SAVED_RULE_AS_PCT of savedRule(), below. */
const SAVED_RULE_CONVERTED = {
    enabled: true, method: 'sls_upsell', min_multiple: 2, amount_gold_plain: 30, amount_antique: 75, amount_diamond: 150,
    mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' }, others_as: 'gold_plain',
};
/* A rule saved by upsell % (shape C), as the API returns it: the same amounts
   and rate table as savedRule(), the bill at an upsell of 60% or more. */
const pctRule = () => ({
    enabled: true, method: 'sls_upsell', min_upsell_pct: '60.00', amount_gold_plain: '30', amount_antique: 75, amount_diamond: 150,
    mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' }, others_as: 'gold_plain',
});
/* savedRule() after the conversion of spec 14.6: On, its three amounts, its
   rate table and its Others choice kept, and "Min upsell %" 50. This is what
   a Super admin's Edit makes of it, and what a Super admin's save sends. It
   is also what Edit makes of SAVED_RULE_CONVERTED: a multiple of exactly 2 is
   the same test as 50%. */
const SAVED_RULE_AS_PCT = {
    enabled: true, method: 'sls_upsell', min_upsell_pct: 50, amount_gold_plain: 30, amount_antique: 75, amount_diamond: 150,
    mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' }, others_as: 'gold_plain',
};
const reply = (extra = {}) => ({
    settings: { kitty_negative_deduct_pct: 10, kitty_periods_count: 1 },
    slabs: { diamond: [{ threshold_pct: 0, rate: 0.25, rate_type: 'pct' }] },
    tagBonuses: [], gates: [], specialTags: [], ...extra,
});

test('the screen lists both slab heads, the three rates and the seven mixes the API stores', () => {
    assert.deepEqual(SLAB_BASIS_HEADS, ['diamond', 'antique']);
    assert.deepEqual(KITTY_BILL_CLASSES, ['gold_plain', 'antique', 'diamond']);
    /* The order the "Which rate a bill gets" table lists them: one category, then two, then all three. */
    assert.deepEqual(KITTY_BILL_MIXES, ['gold_plain', 'diamond', 'antique', 'gold_plain+diamond', 'diamond+antique', 'gold_plain+antique', 'gold_plain+diamond+antique']);
    assert.deepEqual([...KITTY_BILL_MIXES].sort(), Object.keys(OCTOBER_RULE.mix).sort());
    /* The pre-fill is by upsell % (spec 14.1): Off, the bill at an upsell of 50% or more, ₹25 / ₹50 / ₹100,
       the owner's rate table, others ignored. Nothing of the old method or of the multiple is in it. */
    assert.deepEqual(defaultKittyBill(), PCT_PREFILL);
    assert.deepEqual(Object.keys(defaultKittyBill()), PCT_KEYS);
    assert.equal(defaultKittyBill().min_upsell_pct, 50);
    for (const key of ['min_multiple', 'min_share_pct', 'base']) assert.equal(Object.hasOwn(defaultKittyBill(), key), false, key);
    assert.equal(KITTY_BILL_UPSELL, 'sls_upsell');
    /* The two bases the API stores for an old-method rule. */
    assert.deepEqual(KITTY_BILL_BASES, ['mrp_with_tax', 'final_price_with_tax']);
    /* Every mix key is its rates in the fixed order gold_plain, diamond, antique, joined by "+". */
    for (const key of KITTY_BILL_MIXES) {
        const parts = key.split('+');
        assert.deepEqual(parts, ['gold_plain', 'diamond', 'antique'].filter((rate) => parts.includes(rate)), key);
    }
});

test('seed (Super admin): a month with no rule saved gets the October pre-fill switched off, and both heads on own target', () => {
    for (const data of [reply(), reply({ kittyBill: null, slabBasis: null }), reply({ kittyBill: undefined, slabBasis: undefined })]) {
        const config = seedRsoIncentive(data, SUPER);
        assert.deepEqual(config.kittyBill, PCT_PREFILL);
        assert.deepEqual(config.slabBasis, { diamond: 'own_target', antique: 'own_target' });
    }
    /* Each seed owns its copy: editing one draft never changes the next month's pre-fill. */
    const first = seedRsoIncentive(reply(), SUPER);
    first.kittyBill.mix.diamond = 'antique'; first.kittyBill.amount_diamond = 1; first.kittyBill.min_upsell_pct = 9; first.slabBasis.diamond = 'showroom_share';
    const second = seedRsoIncentive(reply(), SUPER);
    assert.deepEqual(second.kittyBill, PCT_PREFILL);
    assert.deepEqual(second.slabBasis, { diamond: 'own_target', antique: 'own_target' });
});

test('seed (Super admin): a saved rule and basis are carried as saved, numeric text as its number', () => {
    const config = seedRsoIncentive(reply({ slabBasis: { diamond: 'showroom_share', antique: 'own_target' }, kittyBill: savedRule() }), SUPER);
    assert.deepEqual(config.slabBasis, { diamond: 'showroom_share', antique: 'own_target' });
    /* savedRule() has no base: it is on the final sale price, never on the pre-fill's MRP (section 12, below). */
    assert.deepEqual(config.kittyBill, {
        enabled: true, min_share_pct: 60, amount_gold_plain: 30, amount_antique: 75, amount_diamond: 150,
        mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' }, others_as: 'gold_plain', base: 'final_price_with_tax',
    });
    /* A rule saved switched off keeps its own figures; it is not replaced by the pre-fill. */
    assert.deepEqual(seedRsoIncentive(reply({ kittyBill: { ...savedRule(), enabled: false } }), SUPER).kittyBill,
        { ...config.kittyBill, enabled: false });
    /* The seed reads the reply; it never writes into it. */
    const data = reply({ kittyBill: savedRule() });
    seedRsoIncentive(data, SUPER).kittyBill.mix.diamond = 'antique';
    assert.equal(data.kittyBill.mix.diamond, 'diamond');
});

test('seed: a missing slabBasis head is own target, and an incomplete rule never gains an invented figure', () => {
    assert.deepEqual(seedRsoIncentive(reply({ slabBasis: { antique: 'showroom_share' } })).slabBasis, { diamond: 'own_target', antique: 'showroom_share' });
    assert.deepEqual(seedRsoIncentive(reply({ slabBasis: { diamond: 'store_share', antique: '' } })).slabBasis, { diamond: 'own_target', antique: 'own_target' });
    assert.deepEqual(seedRsoIncentive(reply({ slabBasis: 'showroom_share' })).slabBasis, { diamond: 'own_target', antique: 'own_target' });
    /* Only the two heads that have the choice are kept. */
    assert.deepEqual(Object.keys(seedRsoIncentive(reply({ slabBasis: { kitty: 'showroom_share', diamond: 'showroom_share' } })).slabBasis), ['diamond', 'antique']);

    /* The rule below is a Super admin's draft; anyone else keeps it exactly as sent (section 6, further down). */
    const partial = seedRsoIncentive(reply({ kittyBill: { enabled: 'true', amount_diamond: 0, amount_antique: 'abc', mix: { diamond: 'platinum', extra: 'diamond' }, others_as: 'everything' } }), SUPER).kittyBill;
    assert.equal(partial.enabled, false, 'on only when the saved value is literally true');
    /* Blank stays blank (the save then asks for it): never 0 and never the pre-fill. A saved 0 stays 0. */
    assert.deepEqual([partial.min_share_pct, partial.amount_gold_plain, partial.amount_antique, partial.amount_diamond], ['', '', 'abc', 0]);
    assert.deepEqual(partial.mix, OCTOBER_RULE.mix, 'an unknown rate falls back to the pre-fill and an unknown mix is dropped');
    assert.equal(partial.others_as, 'ignore');
    /* Not a rule at all: the pre-fill. */
    for (const value of ['on', 5, true, []]) assert.deepEqual(seedRsoIncentive(reply({ kittyBill: value }), SUPER).kittyBill, PCT_PREFILL);
});

test('fingerprint: a typed amount equals its number; a basis, rule, figure, mix or others change is a change', () => {
    const config = seedRsoIncentive(reply({ kittyBill: savedRule() }), SUPER);
    const print = incentiveFingerprint(config);
    const typed = structuredClone(config);
    typed.kittyBill.min_share_pct = '60.0'; typed.kittyBill.amount_gold_plain = '30';
    typed.kittyBill.amount_antique = '75.00'; typed.kittyBill.amount_diamond = '150';
    assert.equal(incentiveFingerprint(typed), print);

    const changes = {
        'diamond basis': (draft) => { draft.slabBasis.diamond = 'showroom_share'; },
        'antique basis': (draft) => { draft.slabBasis.antique = 'showroom_share'; },
        'rule off': (draft) => { draft.kittyBill.enabled = false; },
        'min share': (draft) => { draft.kittyBill.min_share_pct = '50'; },
        'gold plain amount': (draft) => { draft.kittyBill.amount_gold_plain = '31'; },
        'antique amount': (draft) => { draft.kittyBill.amount_antique = ''; },
        'diamond amount': (draft) => { draft.kittyBill.amount_diamond = 100; },
        'mix': (draft) => { draft.kittyBill.mix['diamond+antique'] = 'antique'; },
        'others': (draft) => { draft.kittyBill.others_as = 'ignore'; },
        /* Owner 10-Oct-2026: the draft is on the final sale price (savedRule has no base). */
        'bill value from': (draft) => { draft.kittyBill.base = 'mrp_with_tax'; },
    };
    for (const [name, change] of Object.entries(changes)) {
        const draft = structuredClone(config); change(draft);
        assert.notEqual(incentiveFingerprint(draft), print, name);
    }
    /* The number rule reaches number fields only: a ladder, a basis or a mix
       entry that is named after a head keeps its own kind of value. */
    const parsed = JSON.parse(print);
    assert.deepEqual(parsed.slabs.diamond, [{ threshold_pct: 0, rate: 0.25, rate_type: 'pct' }]);
    assert.deepEqual(parsed.slabs.antique, []);
    assert.deepEqual(parsed.slabBasis, { diamond: 'own_target', antique: 'own_target' });
    assert.deepEqual(parsed.kittyBill.mix, config.kittyBill.mix);
    assert.equal(parsed.kittyBill.enabled, true);
});

test('validation (Super admin): Kitty on bill needs an upsell % above 0 and below 100 and amounts of 0 or more, whether the rule is on or off', () => {
    assert.deepEqual(validateRsoIncentive(seedRsoIncentive(reply(), SUPER), SUPER), {}, 'the pre-fill is a valid rule');
    const config = seedRsoIncentive(reply({ kittyBill: pctRule() }), SUPER);
    assert.deepEqual(validateRsoIncentive(config, SUPER), {});

    /* "Min upsell %" (spec 14.6: a number, more than 0 and less than 100; blank is refused), in the page's own
       words for a number field. Changed by spec section 14: the released test checked the multiple here. */
    const pctError = (value) => { const draft = structuredClone(config); draft.kittyBill.min_upsell_pct = value; return validateRsoIncentive(draft, SUPER)['inc-bill-upsell']; };
    assert.equal(pctError(''), 'Enter a number.');
    assert.equal(pctError(' '), 'Enter a number.');
    assert.equal(pctError(null), 'Enter a number.');
    assert.equal(pctError(undefined), 'Enter a number.');
    assert.equal(pctError('abc'), 'Enter a number.');
    assert.equal(pctError('50%'), 'Enter a number.');
    assert.equal(pctError(Number.NaN), 'Enter a number.');
    assert.equal(pctError(Number.POSITIVE_INFINITY), 'Enter a number.');
    assert.equal(pctError(0), 'Enter more than 0.');
    assert.equal(pctError('0'), 'Enter more than 0.');
    assert.equal(pctError('0.00'), 'Enter more than 0.');
    assert.equal(pctError(-5), 'Enter more than 0.');
    assert.equal(pctError('-50'), 'Enter more than 0.');
    /* 100 itself is refused: an upsell of 100% cannot happen on a bill that has an SLS amount. */
    assert.equal(pctError(100), 'Enter less than 100.');
    assert.equal(pctError('100'), 'Enter less than 100.');
    assert.equal(pctError('100.00'), 'Enter less than 100.');
    assert.equal(pctError(100.01), 'Enter less than 100.');
    assert.equal(pctError(150), 'Enter less than 100.');
    assert.equal(pctError('150'), 'Enter less than 100.');
    /* Everything strictly between is taken as typed: no step, no rounding and no other floor or ceiling is invented. */
    for (const value of [0.01, '0.5', 1, 33.33, '33.33', 50, '50', '50.00', 60, 99, 99.99, '99.99']) assert.equal(pctError(value), undefined, String(value));
    /* Only the % is in error: the id is the id of its field on the page, and nothing else is named. */
    const blank = structuredClone(config); blank.kittyBill.min_upsell_pct = '';
    assert.deepEqual(validateRsoIncentive(blank, SUPER), { 'inc-bill-upsell': 'Enter a number.' });
    for (const [value, message] of [[0, 'Enter more than 0.'], [100, 'Enter less than 100.'], [150, 'Enter less than 100.'], ['abc', 'Enter a number.']]) {
        const draft = structuredClone(config); draft.kittyBill.min_upsell_pct = value;
        assert.deepEqual(validateRsoIncentive(draft, SUPER), { 'inc-bill-upsell': message }, String(value));
    }

    for (const rate of KITTY_BILL_CLASSES) {
        const amountError = (value) => { const draft = structuredClone(config); draft.kittyBill[`amount_${rate}`] = value; return validateRsoIncentive(draft, SUPER); };
        assert.deepEqual(amountError(''), { [`inc-bill-amount-${rate}`]: 'Enter a number.' });
        assert.deepEqual(amountError('abc'), { [`inc-bill-amount-${rate}`]: 'Enter a number.' });
        assert.deepEqual(amountError(-1), { [`inc-bill-amount-${rate}`]: 'Enter 0 or more.' });
        for (const value of [0, '0', '25', 100.5]) assert.deepEqual(amountError(value), {}, `${rate} ${value}`);
    }

    /* The API stores the whole rule and refuses a blank figure even while the rule is off. */
    const off = structuredClone(config); off.kittyBill.enabled = false; off.kittyBill.min_upsell_pct = '';
    assert.deepEqual(Object.keys(validateRsoIncentive(off, SUPER)), ['inc-bill-upsell']);

    /* Errors come in the page's order, so the first one focused is the first on screen:
       … Gates, Kitty on bill (upsell %, Gold Plain, Antique, Diamond), Special tags. */
    const all = seedRsoIncentive(reply({
        gates: [{ head_slug: 'kitty', gate_metric: 'collection', threshold_pct: '', slabs_down: 1 }],
        kittyBill: { ...pctRule(), min_upsell_pct: 0, amount_gold_plain: '', amount_antique: -1, amount_diamond: 'x' },
        specialTags: [{ tag_id: ' ', rate: 2, rate_type: 'pct' }],
    }), SUPER);
    assert.deepEqual(Object.keys(validateRsoIncentive(all, SUPER)), ['inc-gate-0-threshold', 'inc-bill-upsell',
        'inc-bill-amount-gold_plain', 'inc-bill-amount-antique', 'inc-bill-amount-diamond', 'inc-special-0-tag']);
    /* They block the save; none of them is a review-and-save-anyway warning. */
    const review = reviewRsoIncentive(all, SUPER);
    assert.deepEqual(Object.keys(review.errors), Object.keys(validateRsoIncentive(all, SUPER)));
    assert.deepEqual(review.warnings, []);

    /* A draft that is still on the old method (the page turns it into a rule by upsell % when Edit is pressed):
       what is checked is the rule the save would send. Its share is not sent and has no field any more, so
       a blank or zero share stops nothing; its % is the conversion's 50; its amounts are checked. */
    for (const share of ['', 0, -5, 'abc', null]) {
        const old = seedRsoIncentive(reply({ kittyBill: { ...savedRule(), min_share_pct: share } }), SUPER);
        assert.equal(isKittyBillUpsell(old.kittyBill), false);
        assert.deepEqual(validateRsoIncentive(old, SUPER), {}, `share ${JSON.stringify(share)}`);
    }
    const oldAmount = seedRsoIncentive(reply({ kittyBill: { ...savedRule(), amount_antique: '' } }), SUPER);
    assert.deepEqual(validateRsoIncentive(oldAmount, SUPER), { 'inc-bill-amount-antique': 'Enter a number.' });
    /* A draft that is still stored as a multiple (spec 14.6). At exactly 2 the conversion's % is 50, a valid rule.
       At any other multiple the % is blank until the Super admin types it, and blank is refused on the field:
       nothing is worked out from the multiple, so nothing wrong can be sent in its place. */
    assert.deepEqual(validateRsoIncentive(seedRsoIncentive(reply({ kittyBill: structuredClone(SAVED_RULE_CONVERTED) }), SUPER), SUPER), {});
    const byMultiple = seedRsoIncentive(reply({ kittyBill: upsellRule() }), SUPER);   // 2.5 times
    assert.deepEqual(validateRsoIncentive(byMultiple, SUPER), { 'inc-bill-upsell': 'Enter a number.' });
    /* No id of the old method's share or of the multiple is ever reported: the page has no field of that id to focus. */
    for (const draft of [config, blank, off, all, oldAmount, byMultiple]) {
        for (const id of ['inc-bill-share', 'inc-bill-multiple']) assert.equal(Object.hasOwn(validateRsoIncentive(draft, SUPER), id), false, id);
    }
});

test('saved payload (Super admin): both slab heads, the rule on the new method with its figures as numbers, and an untouched Off pre-fill as null', () => {
    const fresh = seedRsoIncentive(reply(), SUPER);
    const payload = rsoIncentivePayload(fresh, SUPER);
    assert.deepEqual(payload.slabBasis, { diamond: 'own_target', antique: 'own_target' });
    /* Never switched on, never changed: the month stays "no rule saved" (null), as it was. */
    assert.equal(payload.kittyBill, null);
    assert.ok(Object.hasOwn(payload, 'kittyBill') && Object.hasOwn(payload, 'slabBasis'), 'both keys are always sent');
    /* Everything else goes exactly as the draft holds it. */
    for (const key of ['settings', 'slabs', 'tagBonuses', 'gates', 'specialTags']) assert.equal(payload[key], fresh[key], key);
    /* Only the keys the API knows: the draft's own kittyBillLoaded note stays on the screen. */
    assert.deepEqual(Object.keys(payload).sort(), API_KEYS);
    assert.deepEqual(Object.keys(fresh).sort(), [...API_KEYS.filter((key) => key !== 'kittyNegativeBases'), 'kittyBillLoaded'].sort());

    /* Retyping the same figures is still untouched. */
    const retyped = structuredClone(fresh);
    retyped.kittyBill.min_upsell_pct = '50.0'; retyped.kittyBill.amount_gold_plain = '25.0';
    assert.equal(rsoIncentivePayload(retyped, SUPER).kittyBill, null);

    /* Switched on: the complete rule by upsell %, every figure a number, the keys exactly those of spec 14.1. */
    const on = structuredClone(fresh);
    on.kittyBill.enabled = true; on.kittyBill.min_upsell_pct = '50'; on.kittyBill.amount_diamond = '100.50';
    assert.deepEqual(rsoIncentivePayload(on, SUPER).kittyBill, { ...PCT_PREFILL, enabled: true, amount_diamond: 100.5 });
    assert.deepEqual(Object.keys(rsoIncentivePayload(on, SUPER).kittyBill), PCT_KEYS);
    assert.equal(on.kittyBill.amount_diamond, '100.50', 'the draft keeps what was typed');
    assert.equal(JSON.stringify(rsoIncentivePayload(on, SUPER).kittyBill).includes('"100.50"'), false);
    assert.equal(rsoIncentivePayload(on, SUPER).kittyBill.min_upsell_pct, 50);
    assert.equal(Object.hasOwn(rsoIncentivePayload(on, SUPER).kittyBill, 'min_multiple'), false, 'no multiple is sent any more');

    /* Off, but something was changed: the rule is saved so the change is not lost. */
    const offPct = structuredClone(fresh); offPct.kittyBill.min_upsell_pct = '60';
    assert.deepEqual(rsoIncentivePayload(offPct, SUPER).kittyBill, { ...PCT_PREFILL, min_upsell_pct: 60 });
    const offAmount = structuredClone(fresh); offAmount.kittyBill.amount_antique = '60';
    assert.deepEqual(rsoIncentivePayload(offAmount, SUPER).kittyBill, { ...PCT_PREFILL, amount_antique: 60 });
    const offMix = structuredClone(fresh); offMix.kittyBill.mix['gold_plain+diamond'] = 'diamond';
    assert.deepEqual(rsoIncentivePayload(offMix, SUPER).kittyBill, { ...PCT_PREFILL, mix: { ...PCT_PREFILL.mix, 'gold_plain+diamond': 'diamond' } });
    const offOthers = structuredClone(fresh); offOthers.kittyBill.others_as = 'gold_plain';
    assert.deepEqual(rsoIncentivePayload(offOthers, SUPER).kittyBill, { ...PCT_PREFILL, others_as: 'gold_plain' });

    /* A rule saved by upsell % goes back as it came; switching it off keeps its figures. */
    const saved = seedRsoIncentive(reply({ slabBasis: { diamond: 'showroom_share', antique: 'showroom_share' }, kittyBill: pctRule() }), SUPER);
    assert.deepEqual(rsoIncentivePayload(saved, SUPER).slabBasis, { diamond: 'showroom_share', antique: 'showroom_share' });
    assert.deepEqual(rsoIncentivePayload(saved, SUPER).kittyBill, saved.kittyBill);
    assert.deepEqual(rsoIncentivePayload(saved, SUPER).kittyBill, { ...SAVED_RULE_AS_PCT, min_upsell_pct: 60 });
    const switchedOff = structuredClone(saved); switchedOff.kittyBill.enabled = false;
    assert.deepEqual(rsoIncentivePayload(switchedOff, SUPER).kittyBill, { ...saved.kittyBill, enabled: false });

    /* The payload is a new object: building it never changes the draft. */
    const before = incentiveFingerprint(on);
    rsoIncentivePayload(on, SUPER).kittyBill.mix.diamond = 'antique';
    assert.equal(incentiveFingerprint(on), before);

    /* A draft that never held the two keys sends neither, so the API can
       refuse the save rather than take a default the admin never saw. */
    const { slabBasis: _basis, kittyBill: _bill, ...older } = fresh;
    for (const options of [SUPER, undefined]) {
        const olderPayload = rsoIncentivePayload(older, options);
        assert.equal(Object.hasOwn(olderPayload, 'slabBasis'), false);
        assert.equal(Object.hasOwn(olderPayload, 'kittyBill'), false);
    }
});

/* The reviewer's case (9-Oct-2026): the owner's rule is saved On and a Super
   admin switches it Off. The draft then looks exactly like the screen's
   pre-fill, and it used to be sent as null: the rule was cleared, not
   switched off, so the history said "cleared" and an admin would read "Not
   set up". Null is right only for a month that never had a rule. */
test('saved payload (Super admin): a month that had a rule always gets the complete rule back; only a month with none stays null', () => {
    /* Changed by spec section 14: the pre-fill is by upsell %, so the rule that looks exactly like it is too. */
    const october = seedRsoIncentive(reply({ kittyBill: { ...PCT_PREFILL, enabled: true } }), SUPER);
    assert.equal(october.kittyBillLoaded, true);
    const switchedOff = structuredClone(october); switchedOff.kittyBill.enabled = false;
    assert.deepEqual(rsoIncentivePayload(switchedOff, SUPER).kittyBill, PCT_PREFILL);

    /* A rule already saved Off with exactly those figures survives a save of something else. */
    const savedOff = seedRsoIncentive(reply({ kittyBill: structuredClone(PCT_PREFILL) }), SUPER);
    assert.equal(savedOff.kittyBillLoaded, true);
    savedOff.settings.kitty_negative_deduct_pct = '7';
    assert.deepEqual(rsoIncentivePayload(savedOff, SUPER).kittyBill, PCT_PREFILL);

    /* A month with no rule: a draft with the very same rule is the unsaved pre-fill, and goes as null. */
    const fresh = seedRsoIncentive(reply(), SUPER);
    assert.equal(fresh.kittyBillLoaded, false);
    assert.deepEqual(fresh.kittyBill, savedOff.kittyBill);
    assert.equal(rsoIncentivePayload(fresh, SUPER).kittyBill, null);
    /* An old-method rule saved Off with the same amounts and rate table (what the screen of 10-Oct-2026 morning
       stored when its pre-fill was switched on and off again) is a rule too: after the conversion it looks
       exactly like the untouched pre-fill, and it still goes as a rule, never as null. */
    const oldOff = seedRsoIncentive(reply({ kittyBill: structuredClone(OCTOBER_RULE) }), SUPER);
    assert.equal(oldOff.kittyBillLoaded, true);
    assert.deepEqual(rsoIncentivePayload(oldOff, SUPER).kittyBill, PCT_PREFILL);
    assert.deepEqual(rsoIncentivePayload({ ...oldOff, kittyBill: kittyBillUpsellDraft(oldOff.kittyBill) }, SUPER).kittyBill, PCT_PREFILL);
    /* So is the pre-fill of the release of midday, saved Off as a multiple of 2 (spec 14.6): converted it is
       the untouched pre-fill figure for figure, and it goes as a rule by upsell %, never as null. */
    const multipleOff = seedRsoIncentive(reply({ kittyBill: structuredClone(UPSELL_PREFILL) }), SUPER);
    assert.equal(multipleOff.kittyBillLoaded, true);
    assert.deepEqual(rsoIncentivePayload(multipleOff, SUPER).kittyBill, PCT_PREFILL);
    assert.deepEqual(rsoIncentivePayload({ ...multipleOff, kittyBill: kittyBillUpsellDraft(multipleOff.kittyBill) }, SUPER).kittyBill, PCT_PREFILL);
    /* Last month's rule carried into a month with no config of its own is a rule the API sent, in any shape. */
    for (const rule of [PCT_PREFILL, UPSELL_PREFILL, OCTOBER_RULE]) {
        assert.equal(seedRsoIncentive({ ...reply({ kittyBill: structuredClone(rule) }), source: 'last_month' }, SUPER).kittyBillLoaded, true);
    }
    /* What the API sent decides, not what the screen makes of it: these are not rules. */
    for (const value of [undefined, null, 'on', 5, true, []]) assert.equal(seedRsoIncentive(reply({ kittyBill: value }), SUPER).kittyBillLoaded, false, String(value));
    /* The note is the draft's own: no payload carries it, and it is part of the dirty check like the rest. */
    for (const draft of [october, switchedOff, savedOff, fresh, oldOff, multipleOff]) assert.equal(Object.hasOwn(rsoIncentivePayload(draft, SUPER), 'kittyBillLoaded'), false);
    assert.notEqual(incentiveFingerprint(fresh), incentiveFingerprint(seedRsoIncentive(reply({ kittyBill: structuredClone(PCT_PREFILL) }), SUPER)),
        'a rule saved while the page was open is seen as a change of the saved config');
});

/* ─── Spec section 6 (owner 9-Oct-2026): Kitty on bill is Super admin only ──
   For anyone else the model keeps the rule exactly as the API sent it:
   nothing pre-filled, nothing rewritten, nothing checked, and the same value
   sent back. The API refuses (403) a save from an admin whose rule differs
   from the saved one, so a "repaired" or pre-filled rule would lock an admin
   out of saving anything on that month. Leaving the option out is that
   viewer: the safe side is the default. */
test('section 6: without billEditable the seed keeps the rule exactly as the API sent it, and null stays null', () => {
    for (const data of [reply(), reply({ kittyBill: null }), reply({ kittyBill: undefined })]) {
        for (const options of [undefined, {}, { billEditable: false }]) {
            const config = seedRsoIncentive(data, options);
            assert.ok(Object.hasOwn(config, 'kittyBill'));
            assert.equal(config.kittyBill, null, 'no pre-fill is seeded');
            assert.equal(config.kittyBillLoaded, false);
        }
    }
    /* A saved rule: numeric text is not rewritten, a key the screen does not know is kept, in the API's order. */
    const sent = { ...savedRule(), future_key: 'kept' };
    const config = seedRsoIncentive(reply({ kittyBill: sent }));
    assert.deepEqual(config.kittyBill, sent);
    assert.equal(JSON.stringify(config.kittyBill), JSON.stringify(sent));
    assert.equal(config.kittyBill.min_share_pct, '60.00');
    assert.equal(config.kittyBillLoaded, true);
    /* A rule the screen cannot fully read is kept as it is too: nothing is repaired. */
    const unreadable = { enabled: 'true', amount_antique: 'abc', mix: { diamond: 'platinum', extra: 'diamond' }, others_as: 'everything' };
    assert.deepEqual(seedRsoIncentive(reply({ kittyBill: unreadable })).kittyBill, unreadable);
    /* The draft owns its copy: it never shares an object with the reply. */
    const data = reply({ kittyBill: savedRule() });
    const draft = seedRsoIncentive(data);
    assert.notEqual(draft.kittyBill, data.kittyBill);
    draft.kittyBill.mix.diamond = 'antique';
    assert.equal(data.kittyBill.mix.diamond, 'diamond');
    /* "Slab picked by" is not part of that rule: an admin's draft carries it as before. */
    assert.deepEqual(seedRsoIncentive(reply({ slabBasis: { diamond: 'showroom_share' } })).slabBasis, { diamond: 'showroom_share', antique: 'own_target' });
});

test('section 6: without billEditable the payload returns the loaded rule untouched: none, On, Off or unreadable', () => {
    /* No rule: null goes back. Never the pre-fill, and never a missing key (which the API reads as "unchanged"). */
    const none = rsoIncentivePayload(seedRsoIncentive(reply()));
    assert.ok(Object.hasOwn(none, 'kittyBill'));
    assert.equal(none.kittyBill, null);
    assert.deepEqual(Object.keys(none).sort(), API_KEYS);

    const rules = {
        'an On rule whose figures came as text': { ...savedRule(), future_key: 'kept' },
        /* Off and equal to the screen's pre-fill: sent as null it would differ from the saved rule, and the API would refuse the whole save. */
        'an Off rule equal to the pre-fill': structuredClone(OCTOBER_RULE),
        'a rule with a blank figure and a rate the screen does not know': { enabled: true, min_share_pct: '', amount_gold_plain: 25, mix: { diamond: 'platinum' } },
    };
    for (const [name, sent] of Object.entries(rules)) {
        const wire = JSON.stringify(sent);
        for (const options of [undefined, { billEditable: false }]) {
            const draft = seedRsoIncentive(reply({ kittyBill: sent }), options);
            /* The admin changes what an admin may change. */
            draft.settings.kitty_negative_deduct_pct = '7'; draft.slabBasis.diamond = 'showroom_share';
            const payload = rsoIncentivePayload(draft, options);
            assert.equal(JSON.stringify(payload.kittyBill), wire, name);
            assert.equal(payload.slabBasis.diamond, 'showroom_share', 'the rest of the save still goes');
            assert.equal(payload.settings.kitty_negative_deduct_pct, '7');
            assert.deepEqual(Object.keys(payload).sort(), API_KEYS, 'kittyBillLoaded is never sent');
        }
    }
    /* The same loaded rule in a Super admin's hands is their draft, and since 10-Oct-2026 afternoon their save sends
       it by upsell % (spec 14.5): complete, figures as numbers, "Min upsell %" 50, and neither share nor base. */
    assert.deepEqual(rsoIncentivePayload(seedRsoIncentive(reply({ kittyBill: rules['an On rule whose figures came as text'] }), SUPER), SUPER).kittyBill,
        SAVED_RULE_AS_PCT);
});

test('section 6: without billEditable no Kitty-on-bill figure is checked, so one can never stop the rest of a save', () => {
    const broken = { ...savedRule(), min_share_pct: '', amount_gold_plain: '', amount_antique: -1, amount_diamond: 'x' };
    const config = seedRsoIncentive(reply({ kittyBill: broken }));
    for (const options of [undefined, {}, { billEditable: false }]) {
        assert.deepEqual(validateRsoIncentive(config, options), {});
        assert.deepEqual(reviewRsoIncentive(config, options), { errors: {}, warnings: [] });
    }
    /* Everything an admin can correct is checked as before, and only that. */
    config.slabs.diamond[0].rate = '';
    assert.deepEqual(Object.keys(validateRsoIncentive(config)), ['inc-slab-diamond-0-rate']);
    assert.deepEqual(Object.keys(reviewRsoIncentive(config).errors), ['inc-slab-diamond-0-rate']);
    /* The option alone decides: the same draft is checked for a Super admin, as the rule their save would send.
       Since 10-Oct-2026 midday that is the rule on the new method: its three amounts are checked, and the old
       method's blank share is not, because it is not sent and has no field (its % is the conversion's 50). */
    assert.deepEqual(Object.keys(validateRsoIncentive(config, SUPER)), ['inc-slab-diamond-0-rate',
        'inc-bill-amount-gold_plain', 'inc-bill-amount-antique', 'inc-bill-amount-diamond']);
    assert.deepEqual(Object.keys(reviewRsoIncentive(config, SUPER).errors), Object.keys(validateRsoIncentive(config, SUPER)));
});

/* ─── Spec section 12 (owner 10-Oct-2026): "Bill value from" ───────────────
   The rule's `base` says what its minimum share is a share of: the bill's MRP
   with tax, its price before discounts, or its final sale price with tax,
   what is left after them. On the owner's draw bill (₹70,000 off an MRP of
   ₹80,336) the same discount is 87% of the MRP and 677% of the final price.
   A rule saved before the choice existed has no base and was always paid on
   the final sale price, so it must read that way here: a release must not
   move a saved month.
   Since 10-Oct-2026 midday (spec section 13) all of this is the OLD method:
   a stored rule keeps its base and is read with it, and nothing new gets
   one. The pre-fill is on the new method and has no base, and a Super
   admin's save sends none. */

/* A rule as the released code (9-Oct-2026) stored it when a Super admin
   switched the pre-filled rule on and later off: the owner's October amounts
   and rate table, Off, on the old method and with no base. After the
   conversion to the new method it looks like the untouched pre-fill, which
   makes it the hardest case for the seed and for the save. */
const releasedOffRule = () => { const { base: _base, ...rule } = structuredClone(OCTOBER_RULE); return rule; };
/* The rule that is live for October 2026, as the owner's own screen showed it on the morning of
   10-Oct-2026: saved Off by the released code, so it has no base, and three rows of its rate table
   are not the pre-fill's. What the owner saved on the screen is theirs: nothing here may touch it. */
const liveOctoberRule = () => ({
    enabled: false, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: { ...OCTOBER_RULE.mix, 'diamond+antique': 'antique', 'gold_plain+antique': 'gold_plain', 'gold_plain+diamond+antique': 'gold_plain' },
    others_as: 'ignore',
});
const storedOn = (base) => ({ ...savedRule(), base });

test('section 12 seed: a stored old-method rule is on the base it names, a rule with no base is on the final sale price, and the pre-fill has no base at all', () => {
    /* The one reader the seed and the screen share. */
    assert.equal(kittyBillBase({ base: 'mrp_with_tax' }), 'mrp_with_tax');
    assert.equal(kittyBillBase({ base: 'final_price_with_tax' }), 'final_price_with_tax');
    for (const rule of [{}, { base: undefined }, { base: null }, { base: '' }, { base: 'mrp' }, { base: 'MRP_WITH_TAX' }, { base: 'mrpwithtax' }, { base: true }, { base: 1 }, { base: ['mrp_with_tax'] }, null, undefined]) {
        assert.equal(kittyBillBase(rule), 'final_price_with_tax', JSON.stringify(rule));
    }

    /* Super admin, a stored rule with each base: the base is carried, and the rest of the rule is read as it always was. */
    for (const base of KITTY_BILL_BASES) {
        const config = seedRsoIncentive(reply({ kittyBill: storedOn(base) }), SUPER);
        assert.deepEqual(config.kittyBill, {
            enabled: true, min_share_pct: 60, amount_gold_plain: 30, amount_antique: 75, amount_diamond: 150,
            mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' }, others_as: 'gold_plain', base,
        });
        assert.equal(config.kittyBillLoaded, true);
    }
    /* A stored rule without a base, or with one the API does not store: the final sale price.
       Never MRP, although a gap in the mix does fall back to the pre-fill. */
    for (const base of [undefined, null, '', 'mrp', 'MRP_WITH_TAX']) {
        assert.equal(seedRsoIncentive(reply({ kittyBill: storedOn(base) }), SUPER).kittyBill.base, 'final_price_with_tax', String(base));
    }
    assert.equal(seedRsoIncentive(reply({ kittyBill: savedRule() }), SUPER).kittyBill.base, 'final_price_with_tax');
    /* A rule the released code saved Off has the pre-fill's own figures. It is still a saved rule, on the final sale price. */
    const live = seedRsoIncentive(reply({ kittyBill: releasedOffRule() }), SUPER);
    assert.deepEqual(live.kittyBill, { ...OCTOBER_RULE, base: 'final_price_with_tax' });
    assert.equal(live.kittyBillLoaded, true);

    /* No rule at all: the pre-fill, switched off. Since 10-Oct-2026 midday it is on the new method (spec 13.1,
       by upsell % since that afternoon, spec 14.1), which has no base and no share: neither key is in it. */
    for (const key of ['base', 'min_share_pct']) assert.equal(Object.hasOwn(defaultKittyBill(), key), false, key);
    for (const kittyBill of [null, undefined]) {
        const fresh = seedRsoIncentive(reply({ kittyBill }), SUPER);
        assert.deepEqual(fresh.kittyBill, PCT_PREFILL);
        for (const key of ['base', 'min_share_pct']) assert.equal(Object.hasOwn(fresh.kittyBill, key), false, key);
        assert.equal(fresh.kittyBill.enabled, false);
        assert.equal(fresh.kittyBillLoaded, false);
    }

    /* One key order whatever order the rule was stored in, so the same rule always has the same fingerprint. */
    const reordered = { base: 'mrp_with_tax', others_as: 'gold_plain', mix: savedRule().mix, amount_diamond: 150, amount_antique: 75, amount_gold_plain: '30', min_share_pct: '60.00', enabled: true };
    assert.deepEqual(Object.keys(seedRsoIncentive(reply({ kittyBill: reordered }), SUPER).kittyBill), OLD_METHOD_KEYS);
    assert.equal(incentiveFingerprint(seedRsoIncentive(reply({ kittyBill: reordered }), SUPER)), incentiveFingerprint(seedRsoIncentive(reply({ kittyBill: storedOn('mrp_with_tax') }), SUPER)));

    /* Anyone else (spec section 6): the rule exactly as the API sent it. No base is added to a rule stored
       without one, none is corrected, and a month with no rule gets no pre-fill, so no MRP either. */
    for (const sent of [storedOn('mrp_with_tax'), storedOn('final_price_with_tax'), savedRule(), releasedOffRule(), storedOn('mrp')]) {
        const wire = JSON.stringify(sent);
        for (const options of [undefined, {}, { billEditable: false }]) {
            const config = seedRsoIncentive(reply({ kittyBill: sent }), options);
            assert.equal(JSON.stringify(config.kittyBill), wire);
            assert.equal(Object.hasOwn(config.kittyBill, 'base'), Object.hasOwn(sent, 'base'), wire);
        }
    }
    assert.equal(seedRsoIncentive(reply({ kittyBill: null })).kittyBill, null);
});

test('section 12 payload: anyone else returns the loaded rule with its base key or without it; a Super admin\'s save no longer sends a base at all; an untouched pre-fill is still null', () => {
    /* Super admin (changed by spec section 13, and by section 14 for the figure): whichever base the stored
       rule is on, and with none, the save sends the rule on the new method, by upsell % at 50, which has
       neither a base nor a share. The base a draft holds is not sent and decides nothing. */
    for (const stored of [storedOn('mrp_with_tax'), storedOn('final_price_with_tax'), savedRule(), storedOn('mrp')]) {
        const draft = seedRsoIncentive(reply({ kittyBill: stored }), SUPER);
        draft.settings.kitty_negative_deduct_pct = '7';
        const sent = rsoIncentivePayload(draft, SUPER).kittyBill;
        assert.deepEqual(sent, SAVED_RULE_AS_PCT, JSON.stringify(stored.base));
        assert.deepEqual(Object.keys(sent), PCT_KEYS);
        for (const other of KITTY_BILL_BASES) {
            const moved = structuredClone(draft); moved.kittyBill.base = other;
            assert.deepEqual(rsoIncentivePayload(moved, SUPER).kittyBill, SAVED_RULE_AS_PCT);
        }
        /* Nothing a draft can hold as its base stops a save. */
        assert.deepEqual(validateRsoIncentive(draft, SUPER), {});
    }

    /* A month with no rule: the pre-fill, untouched, is still sent as null ("never configured")... */
    const fresh = seedRsoIncentive(reply(), SUPER);
    assert.equal(rsoIncentivePayload(fresh, SUPER).kittyBill, null);
    /* ...and switched on as pre-filled it is the complete rule on the new method, with no base. */
    const on = structuredClone(fresh); on.kittyBill.enabled = true;
    assert.deepEqual(rsoIncentivePayload(on, SUPER).kittyBill, { ...PCT_PREFILL, enabled: true });
    assert.equal(Object.hasOwn(rsoIncentivePayload(on, SUPER).kittyBill, 'base'), false);

    /* A rule the released code saved Off (the October amounts and rate table, no base) is a rule: it is
       never sent as null, although after the conversion it is the pre-fill figure for figure. */
    const live = seedRsoIncentive(reply({ kittyBill: releasedOffRule() }), SUPER);
    live.settings.kitty_negative_deduct_pct = '7';
    assert.deepEqual(rsoIncentivePayload(live, SUPER).kittyBill, PCT_PREFILL);

    /* Anyone else: the loaded rule goes back exactly as it came, with the key and without it, so the API
       finds the rule it holds and the rest of the save goes through (spec 12.3: an Admin's untouched
       save is unchanged whether or not the stored rule has the key). */
    const rules = {
        'on MRP': storedOn('mrp_with_tax'),
        'on the final sale price': storedOn('final_price_with_tax'),
        'saved before the choice existed (no base)': savedRule(),
        'saved Off by the released code, the pre-fill\'s figures (no base)': releasedOffRule(),
        'the base stored first': { base: 'mrp_with_tax', ...savedRule() },
    };
    for (const [name, sent] of Object.entries(rules)) {
        const wire = JSON.stringify(sent);
        for (const options of [undefined, { billEditable: false }]) {
            const draft = seedRsoIncentive(reply({ kittyBill: sent }), options);
            draft.settings.kitty_negative_deduct_pct = '7'; draft.slabBasis.diamond = 'showroom_share';
            const payload = rsoIncentivePayload(draft, options);
            assert.equal(JSON.stringify(payload.kittyBill), wire, name);
            assert.equal(Object.hasOwn(payload.kittyBill, 'base'), Object.hasOwn(sent, 'base'), `${name}: the key is neither added nor dropped`);
            assert.equal(payload.settings.kitty_negative_deduct_pct, '7', 'the rest of the save still goes');
            assert.deepEqual(Object.keys(payload).sort(), API_KEYS);
        }
    }
    /* No rule: null goes back, never the MRP pre-fill. */
    assert.equal(rsoIncentivePayload(seedRsoIncentive(reply())).kittyBill, null);
});

/* The one month this release meets with a rule already saved (rewritten for spec section 13: the released
   test ended with the owner choosing MRP, a choice the form no longer has). The rule stays on the old method,
   as it is paid, until a Super admin opens Edit and saves. That save moves it to the new method, and
   nothing else of what the owner saved changes. It is taken here both as the screen showed it on the
   morning of 10-Oct-2026 (Off, no base) and as it would be had the owner then switched it on, on MRP. */
test('section 13: the rule live for October 2026 opens as it is stored; a Super admin\'s Edit turns the draft into a new-method rule and the save sends exactly that, its rate table as the owner saved it', () => {
    const lives = [
        [liveOctoberRule(), 'final_price_with_tax'],
        [{ ...liveOctoberRule(), enabled: true, base: 'mrp_with_tax' }, 'mrp_with_tax'],
    ];
    for (const [stored, base] of lives) {
        const at = `stored ${stored.enabled ? 'On' : 'Off'}, base ${JSON.stringify(stored.base)}`;
        /* Opened: the stored rule, on the old method and the base it is paid on. Opening the page is not an unsaved change. */
        const opened = seedRsoIncentive(reply({ kittyBill: stored }), SUPER);
        assert.equal(opened.kittyBillLoaded, true, at);
        assert.deepEqual(opened.kittyBill, { ...liveOctoberRule(), enabled: stored.enabled, base }, at);
        assert.equal(isKittyBillUpsell(opened.kittyBill), false, at);
        assert.equal(incentiveFingerprint(opened), incentiveFingerprint(seedRsoIncentive(reply({ kittyBill: stored }), SUPER)), at);
        /* Edit: the draft is the same rule on the new method, the bill at an upsell of 50% or more (changed by spec
           section 14: the released draft held the multiple 2). That is an unsaved change. */
        const converted = { enabled: stored.enabled, method: 'sls_upsell', min_upsell_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
            mix: liveOctoberRule().mix, others_as: 'ignore' };
        const editing = { ...opened, kittyBill: kittyBillUpsellDraft(opened.kittyBill) };
        assert.deepEqual(editing.kittyBill, converted, at);
        assert.equal(JSON.stringify(editing.kittyBill), JSON.stringify(converted), at);
        assert.notEqual(incentiveFingerprint(editing), incentiveFingerprint(opened), at);
        assert.deepEqual(validateRsoIncentive(editing, SUPER), {}, at);
        /* Save, with nothing touched and with something else changed: the converted rule, and only it. */
        assert.deepEqual(rsoIncentivePayload(editing, SUPER).kittyBill, converted, at);
        const other = structuredClone(editing); other.settings.kitty_negative_deduct_pct = '7';
        assert.deepEqual(rsoIncentivePayload(other, SUPER).kittyBill, converted, at);
        /* The owner switches it on (or leaves it on) and saves: the rate table is the one the owner saved, not the pre-fill's. */
        const on = structuredClone(editing); on.kittyBill.enabled = true;
        assert.deepEqual(rsoIncentivePayload(on, SUPER).kittyBill, { ...converted, enabled: true }, at);
        assert.deepEqual(rsoIncentivePayload(on, SUPER).kittyBill.mix, liveOctoberRule().mix, at);
        assert.notDeepEqual(rsoIncentivePayload(on, SUPER).kittyBill.mix, PCT_PREFILL.mix, at);
        /* An admin's save of that month, before the Super admin's save and after it: the rule exactly as it is stored. */
        for (const held of [stored, { ...converted, enabled: true }]) {
            const admin = seedRsoIncentive(reply({ kittyBill: held }));
            admin.settings.kitty_negative_deduct_pct = '7';
            assert.equal(JSON.stringify(rsoIncentivePayload(admin).kittyBill), JSON.stringify(held), at);
            assert.deepEqual(validateRsoIncentive(admin), {}, at);
        }
    }
});

/* ─── Spec section 13 (owner 10-Oct-2026 midday): Kitty on bill by upsell ───
   "50000 ka sls h to 100000 ya usse jyada ka bill amount hona chaiye": a bill
   now qualifies when its INVOICE AMOUNT is at least `min_multiple` times the
   SLS amount PAID on it (both from the Payment-Wise Collection data), where
   it used to be the Kitty discount at a share of the bill or more. A rule on
   the new method is exactly { enabled, method: 'sls_upsell', min_multiple,
   the three amounts, mix, others_as }. A rule stored without `method` is on
   the old method and nothing moves it but a Super admin's save: the seed
   keeps it as it is, Edit converts a Super admin's DRAFT (its switch,
   amounts, rate table and Others choice kept, the multiple 2), and anyone
   else returns it untouched. */

test('section 13 method: only a rule that says sls_upsell is on the new method; every rule saved before it is on the old one', () => {
    for (const rule of [{ method: 'sls_upsell' }, upsellRule(), UPSELL_PREFILL, defaultKittyBill(), { ...savedRule(), method: 'sls_upsell' }]) {
        assert.equal(isKittyBillUpsell(rule), true, JSON.stringify(rule));
    }
    const old = [{}, savedRule(), OCTOBER_RULE, releasedOffRule(), liveOctoberRule(), storedOn('mrp_with_tax'), { min_multiple: 2 },
        { method: undefined }, { method: null }, { method: '' }, { method: 'SLS_UPSELL' }, { method: 'sls-upsell' }, { method: ' sls_upsell' },
        { method: 'discount_share' }, { method: true }, { method: 1 }, { method: ['sls_upsell'] }, null, undefined, 'sls_upsell'];
    for (const rule of old) assert.equal(isKittyBillUpsell(rule), false, JSON.stringify(rule));
});

test('section 13 seed (Super admin): a stored rule stays on the method it was saved on, complete, in one key order and with no invented figure', () => {
    const seed = (kittyBill) => seedRsoIncentive(reply({ kittyBill }), SUPER);
    /* New method: the multiple and the amounts as numbers, the rest as saved, the eight keys of spec 13.3 in their order. */
    const config = seed(upsellRule());
    assert.deepEqual(config.kittyBill, { ...SAVED_RULE_CONVERTED, min_multiple: 2.5 });
    assert.deepEqual(Object.keys(config.kittyBill), UPSELL_KEYS);
    assert.equal(config.kittyBillLoaded, true);
    /* A rule saved switched off keeps its own figures; it is not replaced by the pre-fill. */
    assert.deepEqual(seed({ ...upsellRule(), enabled: false }).kittyBill, { ...config.kittyBill, enabled: false });
    /* Stored in another order, with keys of the old method left on it and one the screen does not know: the same draft. */
    const reordered = { others_as: 'gold_plain', base: 'mrp_with_tax', min_share_pct: 50, mix: upsellRule().mix, amount_diamond: '150', amount_antique: 75,
        amount_gold_plain: 30, future_key: 'x', min_multiple: 2.5, method: 'sls_upsell', enabled: true };
    assert.deepEqual(seed(reordered).kittyBill, config.kittyBill);
    assert.deepEqual(Object.keys(seed(reordered).kittyBill), UPSELL_KEYS);
    assert.equal(incentiveFingerprint(seed(reordered)), incentiveFingerprint(config));
    /* The multiple as stored: numeric text is its number, anything else stays as it is or blank. Never 2, never 0. */
    for (const [stored, read] of [['3', 3], ['2.50', 2.5], [2, 2], [0, 0], ['', ''], ['abc', 'abc'], [undefined, ''], [null, ''], [true, '']]) {
        assert.equal(seed({ ...upsellRule(), min_multiple: stored }).kittyBill.min_multiple, read, JSON.stringify(stored));
    }
    const { min_multiple: _multiple, ...noMultiple } = upsellRule();
    assert.equal(seed(noMultiple).kittyBill.min_multiple, '', 'a new-method rule stored without its multiple is blank, so the save asks for it');
    /* An incomplete rule never gains an invented figure, exactly as on the old method. */
    const partial = seed({ method: 'sls_upsell', enabled: 'true', amount_diamond: 0, amount_antique: 'abc', mix: { diamond: 'platinum', extra: 'diamond' }, others_as: 'everything' }).kittyBill;
    assert.equal(partial.enabled, false, 'on only when the saved value is literally true');
    assert.deepEqual([partial.min_multiple, partial.amount_gold_plain, partial.amount_antique, partial.amount_diamond], ['', '', 'abc', 0]);
    assert.deepEqual(partial.mix, UPSELL_PREFILL.mix, 'an unknown rate falls back to the pre-fill and an unknown mix is dropped');
    assert.equal(partial.others_as, 'ignore');
    assert.deepEqual(Object.keys(partial), UPSELL_KEYS);

    /* Old method: kept on it. Read mode shows what is stored, so the seed converts nothing: no method and no
       multiple are added, and its share and base read as they always did. */
    for (const stored of [savedRule(), storedOn('mrp_with_tax'), storedOn('final_price_with_tax'), structuredClone(OCTOBER_RULE), releasedOffRule(), liveOctoberRule()]) {
        const old = seed(stored).kittyBill;
        assert.deepEqual(Object.keys(old), OLD_METHOD_KEYS, JSON.stringify(stored));
        assert.equal(isKittyBillUpsell(old), false);
        assert.equal(old.base, kittyBillBase(stored));
        assert.equal(old.min_share_pct, Number(stored.min_share_pct));
        assert.equal(old.enabled, stored.enabled);
        assert.equal(seed(stored).kittyBillLoaded, true);
    }
    /* A stray multiple on a rule that does not say it is on the new method is not read: the rule is on the old one. */
    assert.deepEqual(seed({ ...savedRule(), min_multiple: 5 }).kittyBill, seed(savedRule()).kittyBill);

    /* The seed reads the reply; it never writes into it. */
    const data = reply({ kittyBill: upsellRule() });
    const wire = JSON.stringify(data.kittyBill);
    const draft = seedRsoIncentive(data, SUPER);
    draft.kittyBill.mix.diamond = 'antique'; draft.kittyBill.min_multiple = 9;
    assert.equal(JSON.stringify(data.kittyBill), wire);

    /* Anyone else (spec section 6): the rule exactly as the API sent it, on either method: no method, multiple,
       share or base is added, dropped or corrected, and numeric text is not rewritten. */
    for (const sent of [upsellRule(), structuredClone(UPSELL_PREFILL), reordered, noMultiple, savedRule(), storedOn('mrp_with_tax'), { ...savedRule(), min_multiple: 5 }]) {
        for (const options of [undefined, {}, { billEditable: false }]) {
            const loaded = seedRsoIncentive(reply({ kittyBill: sent }), options);
            assert.equal(JSON.stringify(loaded.kittyBill), JSON.stringify(sent));
            assert.notEqual(loaded.kittyBill, sent, 'a copy, never the reply\'s own object');
            assert.equal(loaded.kittyBillLoaded, true);
        }
    }
    assert.equal(seedRsoIncentive(reply({ kittyBill: upsellRule() })).kittyBill.min_multiple, '2.50');
});

/* Changed by spec section 14 (14.6): the draft Edit makes is by upsell %, so every expectation of this test that
   read the released conversion's multiple 2 now reads "Min upsell %" 50. What is kept of the owner's rule, and
   how, is as released. The conversion from a rule saved as a multiple is the test after this one. */
test('section 13 conversion: an old-method rule becomes a new-method draft, its switch, amounts, rate table and Others choice kept, and the upsell % 50', () => {
    /* savedRule(): On, share 60, ₹30 / ₹75 / ₹150, Gold Plain + Diamond paid as Diamond, others counted as Gold Plain. */
    assert.deepEqual(kittyBillUpsellDraft(savedRule()), SAVED_RULE_AS_PCT);
    assert.deepEqual(Object.keys(kittyBillUpsellDraft(savedRule())), PCT_KEYS);
    assert.equal(JSON.stringify(kittyBillUpsellDraft(savedRule())), JSON.stringify(SAVED_RULE_AS_PCT));
    /* From the draft a Super admin's page holds (what Edit converts): the same. */
    assert.deepEqual(kittyBillUpsellDraft(seedRsoIncentive(reply({ kittyBill: savedRule() }), SUPER).kittyBill), SAVED_RULE_AS_PCT);
    /* Whatever base it was on, On or Off: the switch is kept and the base leaves with the old method. */
    for (const base of [...KITTY_BILL_BASES, undefined]) {
        for (const enabled of [true, false]) {
            const converted = kittyBillUpsellDraft({ ...storedOn(base), enabled });
            assert.deepEqual(converted, { ...SAVED_RULE_AS_PCT, enabled }, `${base} ${enabled}`);
            for (const key of ['min_share_pct', 'base', 'min_multiple']) assert.equal(Object.hasOwn(converted, key), false, key);
        }
    }
    /* The % is 50 whatever the old share was: a share of the bill taken by the Kitty discount and the upsell on
       the SLS amount paid are different figures, so none is worked out from the other (a share of 60 does not
       become 60, nor 40). A stray multiple on an old-method rule is not read either. */
    for (const share of [50, 60, '33.33', 100, 200, 0, '', null]) assert.equal(kittyBillUpsellDraft({ ...savedRule(), min_share_pct: share }).min_upsell_pct, 50, String(share));
    for (const stray of [5, 3, 2, '', null]) assert.deepEqual(kittyBillUpsellDraft({ ...savedRule(), min_multiple: stray }), SAVED_RULE_AS_PCT, String(stray));
    assert.equal(defaultKittyBill().min_upsell_pct, 50, 'the 50 is the pre-fill\'s own');
    /* The owner's October rule of the old method, and the rule live on 10-Oct-2026 with its own rate table. */
    assert.deepEqual(kittyBillUpsellDraft(OCTOBER_RULE), PCT_PREFILL);
    assert.deepEqual(kittyBillUpsellDraft(liveOctoberRule()), { ...PCT_PREFILL, mix: liveOctoberRule().mix });
    /* What is kept is kept as it is read everywhere else: a missing amount stays blank (never the pre-fill's),
       a rate the screen does not know falls back to the pre-fill's row, On only when literally true. */
    const gaps = kittyBillUpsellDraft({ enabled: 'true', min_share_pct: 50, amount_gold_plain: '25', amount_antique: null, mix: { diamond: 'platinum' }, others_as: 'everything' });
    assert.deepEqual(gaps, { ...PCT_PREFILL, amount_gold_plain: 25, amount_antique: '', amount_diamond: '' });

    /* A rule already by upsell % needs no conversion: it comes out as it went in, its own % kept. */
    assert.deepEqual(kittyBillUpsellDraft(pctRule()), { ...SAVED_RULE_AS_PCT, min_upsell_pct: 60 });
    for (const stored of [pctRule(), structuredClone(PCT_PREFILL), null]) {
        const opened = seedRsoIncentive(reply({ kittyBill: stored }), SUPER);
        const editing = { ...opened, kittyBill: kittyBillUpsellDraft(opened.kittyBill) };
        assert.deepEqual(editing.kittyBill, opened.kittyBill);
        assert.equal(incentiveFingerprint(editing), incentiveFingerprint(opened), 'pressing Edit on it is not an unsaved change');
    }
    /* On an old-method month it is one, from the moment Edit is pressed; the stored rule itself is untouched. */
    const opened = seedRsoIncentive(reply({ kittyBill: savedRule() }), SUPER);
    const before = JSON.stringify(opened);
    const editing = { ...opened, kittyBill: kittyBillUpsellDraft(opened.kittyBill) };
    assert.notEqual(incentiveFingerprint(editing), incentiveFingerprint(opened));
    assert.equal(JSON.stringify(opened), before, 'only the draft moves');
    assert.equal(editing.kittyBillLoaded, true);

    /* Not a rule at all: the pre-fill, a copy of its own each time. */
    for (const value of [null, undefined, 'on', 5, true, []]) assert.deepEqual(kittyBillUpsellDraft(value), PCT_PREFILL, String(value));
    assert.notEqual(kittyBillUpsellDraft(null), kittyBillUpsellDraft(null));
    assert.notEqual(kittyBillUpsellDraft(null).mix, kittyBillUpsellDraft(null).mix);
    /* The conversion reads the rule: it never writes into it and shares nothing with it. */
    const rule = savedRule();
    const wire = JSON.stringify(rule);
    const draft = kittyBillUpsellDraft(rule);
    draft.mix.diamond = 'antique'; draft.amount_diamond = 1; draft.enabled = false;
    assert.equal(JSON.stringify(rule), wire);
});

/* ─── Spec section 14 (owner 10-Oct-2026 afternoon): the rule as an upsell % ──
   "(Invoice_Amt-SLS)/Invoice_Amt: if Value Get >=50% usko dena h 25,50,100
   wala": the new method is entered, stored and shown as upsell % = (invoice
   amount − SLS amount) ÷ invoice amount, at `min_upsell_pct` or more. At the
   owner's 50 that is the test the release of midday stored as a multiple of
   2. A stored rule has one of three shapes and stays the shape it was saved
   in until a Super admin saves it again; the pre-fill, the form and a Super
   admin's save are shape C only. */

test('section 14 shapes: a rule is told apart by its method and its min_upsell_pct key, the way the API tells it', () => {
    assert.deepEqual(KITTY_BILL_SHAPES, ['discount_share', 'upsell_multiple', 'upsell_pct']);
    /* A: no method. Whatever else it holds, a stray multiple or a stray % included. */
    for (const rule of [{}, savedRule(), OCTOBER_RULE, releasedOffRule(), liveOctoberRule(), storedOn('mrp_with_tax'), { min_multiple: 2 }, { min_upsell_pct: 50 },
        { ...savedRule(), min_multiple: 2, min_upsell_pct: 50 }, { method: 'discount_share', min_upsell_pct: 50 }, { method: 'SLS_UPSELL', min_upsell_pct: 50 }, null, undefined, 'sls_upsell']) {
        assert.equal(kittyBillShape(rule), 'discount_share', JSON.stringify(rule));
    }
    /* B: the method and no min_upsell_pct key. It is what the release of midday stored, with or without a readable multiple. */
    const { min_multiple: _multiple, ...noMultiple } = upsellRule();
    for (const rule of [upsellRule(), UPSELL_PREFILL, SAVED_RULE_CONVERTED, noMultiple, { method: 'sls_upsell' }, { ...upsellRule(), min_multiple: '' },
        { ...upsellRule(), min_share_pct: 50, base: 'mrp_with_tax' }, { ...upsellRule(), min_upsell_pct: undefined }]) {
        assert.equal(kittyBillShape(rule), 'upsell_multiple', JSON.stringify(rule));
    }
    /* C: the method and the key, whatever the key holds (the API then refuses a blank or a null, it does not read
       the rule as a multiple). A rule that holds both figures, which no release stores, is by % (spec 14.1). */
    for (const rule of [pctRule(), PCT_PREFILL, SAVED_RULE_AS_PCT, defaultKittyBill(), { method: 'sls_upsell', min_upsell_pct: 50 }, { ...pctRule(), min_upsell_pct: '' },
        { ...pctRule(), min_upsell_pct: null }, { ...pctRule(), min_upsell_pct: 0 }, { ...pctRule(), min_upsell_pct: 'abc' }, { ...upsellRule(), min_upsell_pct: 50 },
        { ...pctRule(), min_multiple: 2, min_share_pct: 50, base: 'mrp_with_tax' }]) {
        assert.equal(kittyBillShape(rule), 'upsell_pct', JSON.stringify(rule));
    }
    /* B and C are both on the new method; only A is on the old one. */
    for (const rule of [upsellRule(), pctRule()]) assert.equal(isKittyBillUpsell(rule), true);
    /* Every name it returns is one of the three, and a rule as the API returns it survives JSON unchanged in shape. */
    for (const rule of [savedRule(), upsellRule(), pctRule(), { ...pctRule(), min_upsell_pct: null }]) {
        assert.ok(KITTY_BILL_SHAPES.includes(kittyBillShape(rule)));
        assert.equal(kittyBillShape(JSON.parse(JSON.stringify(rule))), kittyBillShape(rule));
    }
});

test('section 14 seed (Super admin): each of the three stored shapes is carried in its own shape, complete and in its own key order', () => {
    const seed = (kittyBill) => seedRsoIncentive(reply({ kittyBill }), SUPER);
    /* C, what this screen saves: the % and the amounts as numbers, the rest as saved, the eight keys of spec 14.1 in their order. */
    const config = seed(pctRule());
    assert.deepEqual(config.kittyBill, { ...SAVED_RULE_AS_PCT, min_upsell_pct: 60 });
    assert.deepEqual(Object.keys(config.kittyBill), PCT_KEYS);
    assert.equal(JSON.stringify(config.kittyBill), JSON.stringify({ ...SAVED_RULE_AS_PCT, min_upsell_pct: 60 }));
    assert.equal(kittyBillShape(config.kittyBill), 'upsell_pct');
    assert.equal(config.kittyBillLoaded, true);
    assert.deepEqual(seed({ ...pctRule(), enabled: false }).kittyBill, { ...config.kittyBill, enabled: false });
    assert.deepEqual(seed(structuredClone(PCT_PREFILL)).kittyBill, PCT_PREFILL);
    /* Stored in another order, with keys of the other two shapes left on it and one the screen does not know: the same draft. */
    const reordered = { others_as: 'gold_plain', base: 'mrp_with_tax', min_share_pct: 50, min_multiple: 3, mix: pctRule().mix, amount_diamond: '150', amount_antique: 75,
        amount_gold_plain: 30, future_key: 'x', min_upsell_pct: 60, method: 'sls_upsell', enabled: true };
    assert.deepEqual(seed(reordered).kittyBill, config.kittyBill);
    assert.deepEqual(Object.keys(seed(reordered).kittyBill), PCT_KEYS);
    assert.equal(incentiveFingerprint(seed(reordered)), incentiveFingerprint(config));
    /* The % as stored: numeric text is its number, anything else stays as it is or blank. Never 50, never 0. */
    for (const [stored, read] of [['60', 60], ['33.33', 33.33], [50, 50], ['50.00', 50], [0, 0], [100, 100], ['', ''], ['abc', 'abc'], [null, ''], [true, '']]) {
        assert.equal(seed({ ...pctRule(), min_upsell_pct: stored }).kittyBill.min_upsell_pct, read, JSON.stringify(stored));
    }

    /* B, what the release of midday saved: it STAYS a multiple here (read mode shows what is stored, and the
       unsaved-change check compares the draft with it). Its multiple as a number, no % added, its own eight keys. */
    const multiple = seed(upsellRule());
    assert.deepEqual(multiple.kittyBill, { ...SAVED_RULE_CONVERTED, min_multiple: 2.5 });
    assert.deepEqual(Object.keys(multiple.kittyBill), UPSELL_KEYS);
    assert.equal(JSON.stringify(multiple.kittyBill), JSON.stringify({ ...SAVED_RULE_CONVERTED, min_multiple: 2.5 }));
    assert.equal(kittyBillShape(multiple.kittyBill), 'upsell_multiple');
    assert.equal(Object.hasOwn(multiple.kittyBill, 'min_upsell_pct'), false, 'a rule saved as a multiple gains no %');
    assert.equal(multiple.kittyBillLoaded, true);
    assert.deepEqual(seed(structuredClone(SAVED_RULE_CONVERTED)).kittyBill, SAVED_RULE_CONVERTED);
    assert.deepEqual(seed(structuredClone(UPSELL_PREFILL)).kittyBill, UPSELL_PREFILL);
    for (const [stored, read] of [[2, 2], ['2', 2], ['2.00', 2], [3, 3], ['', ''], ['abc', 'abc'], [null, '']]) {
        const seeded = seed({ ...upsellRule(), min_multiple: stored }).kittyBill;
        assert.equal(seeded.min_multiple, read, JSON.stringify(stored));
        assert.deepEqual(Object.keys(seeded), UPSELL_KEYS, JSON.stringify(stored));
    }

    /* A, saved before midday: as released, on its share and its base, with neither a method nor a %. */
    const old = seed(savedRule());
    assert.deepEqual(old.kittyBill, {
        enabled: true, min_share_pct: 60, amount_gold_plain: 30, amount_antique: 75, amount_diamond: 150,
        mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' }, others_as: 'gold_plain', base: 'final_price_with_tax',
    });
    assert.deepEqual(Object.keys(old.kittyBill), OLD_METHOD_KEYS);
    assert.equal(kittyBillShape(old.kittyBill), 'discount_share');
    /* A stray % on a rule that does not say it is on the new method is not read: the rule is on the old one. */
    assert.deepEqual(seed({ ...savedRule(), min_upsell_pct: 40, min_multiple: 5 }).kittyBill, old.kittyBill);

    /* The three shapes with the same switch, amounts and rate table are three different stored configs. */
    const prints = [savedRule(), upsellRule(), structuredClone(SAVED_RULE_CONVERTED), pctRule(), structuredClone(SAVED_RULE_AS_PCT)].map((rule) => incentiveFingerprint(seed(rule)));
    assert.equal(new Set(prints).size, prints.length, 'B never reads as C, not even a multiple of 2 against 50%');

    /* No rule: the pre-fill, shape C, never loaded. */
    assert.deepEqual(seed(null).kittyBill, PCT_PREFILL);
    assert.equal(seed(null).kittyBillLoaded, false);

    /* The seed reads the reply; it never writes into it. */
    for (const stored of [pctRule(), upsellRule(), savedRule()]) {
        const data = reply({ kittyBill: stored });
        const wire = JSON.stringify(data.kittyBill);
        const draft = seedRsoIncentive(data, SUPER);
        draft.kittyBill.mix.diamond = 'antique'; draft.kittyBill.min_upsell_pct = 9; draft.kittyBill.min_multiple = 9;
        assert.equal(JSON.stringify(data.kittyBill), wire);
    }

    /* Anyone else (spec section 6): the rule exactly as the API sent it, in any shape: no method, %, multiple, share
       or base is added, dropped or corrected, and numeric text is not rewritten. */
    for (const sent of [pctRule(), structuredClone(PCT_PREFILL), reordered, { ...pctRule(), min_upsell_pct: null }, upsellRule(), structuredClone(UPSELL_PREFILL), savedRule(), storedOn('mrp_with_tax')]) {
        for (const options of [undefined, {}, { billEditable: false }]) {
            const loaded = seedRsoIncentive(reply({ kittyBill: sent }), options);
            assert.equal(JSON.stringify(loaded.kittyBill), JSON.stringify(sent));
            assert.notEqual(loaded.kittyBill, sent, 'a copy, never the reply\'s own object');
            assert.equal(kittyBillShape(loaded.kittyBill), kittyBillShape(sent));
            assert.equal(loaded.kittyBillLoaded, true);
        }
    }
    assert.equal(seedRsoIncentive(reply({ kittyBill: pctRule() })).kittyBill.min_upsell_pct, '60.00');
});

test('section 14 conversion: Edit always makes a rule by upsell %; from the old method 50, from a multiple of exactly 2 it is 50, from any other multiple BLANK, from a % the stored %, from nothing the pre-fill', () => {
    /* From A (the test above, in one line): 50. */
    assert.deepEqual(kittyBillUpsellDraft(savedRule()), SAVED_RULE_AS_PCT);

    /* From B at exactly 2, the owner's own multiple and the same test as 50%: "Min upsell %" 50. The switch, the
       amounts, the rate table and the Others choice are kept, and the multiple leaves with its shape. */
    assert.deepEqual(kittyBillUpsellDraft(SAVED_RULE_CONVERTED), SAVED_RULE_AS_PCT);
    assert.equal(JSON.stringify(kittyBillUpsellDraft(SAVED_RULE_CONVERTED)), JSON.stringify(SAVED_RULE_AS_PCT));
    assert.deepEqual(kittyBillUpsellDraft(UPSELL_PREFILL), PCT_PREFILL);
    /* 2 as the API may return it (a number, or numeric text) is exactly 2. */
    for (const two of [2, '2', '2.0', '2.00', ' 2 ']) {
        const draft = kittyBillUpsellDraft({ ...upsellRule(), min_multiple: two });
        assert.deepEqual(draft, SAVED_RULE_AS_PCT, JSON.stringify(two));
        assert.equal(Object.hasOwn(draft, 'min_multiple'), false, JSON.stringify(two));
    }
    /* From B at any other multiple: BLANK. The Super admin types it; nothing is converted by arithmetic. For each
       multiple below, the figure arithmetic would give ((m − 1) ÷ m × 100: 3 → 66.67, 2.5 → 60, 4 → 75, 1 → 0)
       is not in the draft, and neither is 50. */
    for (const other of ['2.50', 2.5, 3, '3', 4, 1, 1.99, 2.01, '2.0001', 12.75, 0, -2, '', 'abc', null, true]) {
        const draft = kittyBillUpsellDraft({ ...upsellRule(), min_multiple: other });
        assert.deepEqual(draft, { ...SAVED_RULE_AS_PCT, min_upsell_pct: '' }, JSON.stringify(other));
        assert.equal(draft.min_upsell_pct, '', JSON.stringify(other));
        assert.deepEqual(Object.keys(draft), PCT_KEYS, JSON.stringify(other));
    }
    const { min_multiple: _multiple, ...noMultiple } = upsellRule();
    assert.equal(kittyBillUpsellDraft(noMultiple).min_upsell_pct, '', 'a rule saved as a multiple that holds none: blank too');
    /* From the draft a Super admin's page holds (the seed, then Edit): the same two answers. */
    const pressEdit = (stored) => { const opened = seedRsoIncentive(reply({ kittyBill: stored }), SUPER); return [opened, { ...opened, kittyBill: kittyBillUpsellDraft(opened.kittyBill) }]; };
    for (const [stored, pct] of [[structuredClone(SAVED_RULE_CONVERTED), 50], [{ ...upsellRule(), min_multiple: '2.00' }, 50], [upsellRule(), ''], [{ ...upsellRule(), min_multiple: 3 }, '']]) {
        const [opened, editing] = pressEdit(stored);
        assert.deepEqual(editing.kittyBill, { ...SAVED_RULE_AS_PCT, min_upsell_pct: pct }, JSON.stringify(stored.min_multiple));
        /* Either way it is an unsaved change from the moment Edit is pressed: saving changes the stored rule. */
        assert.notEqual(incentiveFingerprint(editing), incentiveFingerprint(opened), JSON.stringify(stored.min_multiple));
        assert.equal(kittyBillShape(opened.kittyBill), 'upsell_multiple', 'only the draft moves');
        assert.equal(editing.kittyBillLoaded, true);
    }

    /* From C: the stored %, as stored. No conversion, so pressing Edit is not an unsaved change. */
    for (const [stored, pct] of [['60.00', 60], [50, 50], ['33.33', 33.33], [0.01, 0.01], [99.99, 99.99]]) {
        const [opened, editing] = pressEdit({ ...pctRule(), min_upsell_pct: stored });
        assert.deepEqual(editing.kittyBill, { ...SAVED_RULE_AS_PCT, min_upsell_pct: pct }, JSON.stringify(stored));
        assert.equal(incentiveFingerprint(editing), incentiveFingerprint(opened), JSON.stringify(stored));
    }
    /* A rule that holds both figures is by %: its % is kept and its multiple is not read, not even a 2. */
    assert.deepEqual(kittyBillUpsellDraft({ ...pctRule(), min_multiple: 2 }), { ...SAVED_RULE_AS_PCT, min_upsell_pct: 60 });
    assert.equal(kittyBillUpsellDraft({ ...upsellRule(), min_multiple: 2, min_upsell_pct: '' }).min_upsell_pct, '', 'a blank % is not filled from the multiple');

    /* From nothing: the pre-fill, 50, and pressing Edit on it is not an unsaved change. */
    const [fresh, freshEditing] = pressEdit(null);
    assert.deepEqual(freshEditing.kittyBill, PCT_PREFILL);
    assert.equal(incentiveFingerprint(freshEditing), incentiveFingerprint(fresh));

    /* The conversion is settled: converting its own result changes nothing. */
    for (const stored of [savedRule(), upsellRule(), SAVED_RULE_CONVERTED, pctRule(), null]) {
        const once = kittyBillUpsellDraft(stored);
        assert.equal(JSON.stringify(kittyBillUpsellDraft(once)), JSON.stringify(once));
    }
    /* It reads the rule: it never writes into it. */
    const rule = upsellRule();
    const wire = JSON.stringify(rule);
    kittyBillUpsellDraft(rule).mix.diamond = 'antique';
    assert.equal(JSON.stringify(rule), wire);
});

/* Changed by spec section 14 (14.5): a Super admin's save sends shape C, so every expectation of this test that
   read a rule by multiple as what is sent now reads the rule by upsell %; a month stored as a multiple is a
   stored shape of its own, with its own rows. What anyone else returns is as released, on every shape. */
test('section 13 payload: a Super admin always sends a rule on the new method, by upsell %, exactly the eight keys of the contract; anyone else returns the stored rule untouched, in its own shape; an untouched pre-fill is null', () => {
    const converted = { ...SAVED_RULE_AS_PCT, min_upsell_pct: 60 };
    /* [what the API stores, what a Super admin's save sends for it] */
    const shapes = {
        'old method, no base': [savedRule(), SAVED_RULE_AS_PCT],
        'old method on MRP': [storedOn('mrp_with_tax'), SAVED_RULE_AS_PCT],
        'old method on the final sale price': [storedOn('final_price_with_tax'), SAVED_RULE_AS_PCT],
        'old method, Off, the October figures on MRP': [structuredClone(OCTOBER_RULE), PCT_PREFILL],
        'old method, Off, no base (saved by the code of 9-Oct-2026)': [releasedOffRule(), PCT_PREFILL],
        'a multiple of 2 (saved by the release of midday)': [structuredClone(SAVED_RULE_CONVERTED), SAVED_RULE_AS_PCT],
        'a multiple of 2 that came as text': [{ ...upsellRule(), min_multiple: '2.00' }, SAVED_RULE_AS_PCT],
        'a multiple of 2, Off and equal to that release\'s pre-fill': [structuredClone(UPSELL_PREFILL), PCT_PREFILL],
        'a multiple of 2 with keys of the old method left on it': [{ ...SAVED_RULE_CONVERTED, min_share_pct: 50, base: 'mrp_with_tax' }, SAVED_RULE_AS_PCT],
        'upsell %': [pctRule(), converted],
        'upsell %, Off and equal to the pre-fill': [structuredClone(PCT_PREFILL), PCT_PREFILL],
        'upsell % with keys of the other two shapes left on it': [{ ...pctRule(), min_multiple: 3, min_share_pct: 50, base: 'mrp_with_tax' }, converted],
    };
    for (const [name, [stored, expected]] of Object.entries(shapes)) {
        /* A Super admin: from the draft as loaded (the model converts on the way) and from the draft the page
           holds once Edit was pressed. The same rule either way, and never null: the month has a rule. */
        const opened = seedRsoIncentive(reply({ kittyBill: stored }), SUPER);
        const editing = { ...opened, kittyBill: kittyBillUpsellDraft(opened.kittyBill) };
        for (const draft of [opened, editing]) {
            const sent = rsoIncentivePayload(draft, SUPER).kittyBill;
            assert.deepEqual(sent, expected, name);
            assert.equal(JSON.stringify(sent), JSON.stringify(expected), `${name}: the keys in the contract's order`);
            assert.deepEqual(Object.keys(sent), PCT_KEYS, name);
            assert.equal(sent.method, 'sls_upsell', name);
            assert.equal(kittyBillShape(sent), 'upsell_pct', name);
            for (const key of ['min_multiple', 'min_share_pct', 'base']) assert.equal(Object.hasOwn(sent, key), false, `${name}: ${key} is not sent`);
            for (const key of ['min_upsell_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond']) assert.equal(typeof sent[key], 'number', `${name}: ${key}`);
            assert.deepEqual(Object.keys(sent.mix), KITTY_BILL_MIXES, name);
            assert.deepEqual(Object.keys(rsoIncentivePayload(draft, SUPER)).sort(), API_KEYS, name);
            assert.deepEqual(validateRsoIncentive(draft, SUPER), {}, name);
        }
    }
    /* A month stored at another multiple than 2: a Super admin's draft has no % until one is typed, so the save
       is stopped on the field before anything is sent. What the payload would carry is the blank, never a figure
       worked out from the multiple, and the API refuses a blank. Typed, it is sent as typed. */
    const others = {
        'a multiple of 2.5': upsellRule(),
        'a multiple of 3, Off': { ...upsellRule(), enabled: false, min_multiple: 3 },
        'a multiple that is blank': { ...upsellRule(), min_multiple: '' },
    };
    for (const [name, stored] of Object.entries(others)) {
        const opened = seedRsoIncentive(reply({ kittyBill: stored }), SUPER);
        const editing = { ...opened, kittyBill: kittyBillUpsellDraft(opened.kittyBill) };
        for (const draft of [opened, editing]) {
            assert.deepEqual(validateRsoIncentive(draft, SUPER), { 'inc-bill-upsell': 'Enter a number.' }, name);
            const sent = rsoIncentivePayload(draft, SUPER).kittyBill;
            assert.deepEqual(sent, { ...SAVED_RULE_AS_PCT, enabled: stored.enabled, min_upsell_pct: '' }, name);
            assert.deepEqual(Object.keys(sent), PCT_KEYS, name);
            assert.equal(Object.hasOwn(sent, 'min_multiple'), false, name);
        }
        const typed = structuredClone(editing); typed.kittyBill.min_upsell_pct = '55';
        assert.deepEqual(validateRsoIncentive(typed, SUPER), {}, name);
        assert.deepEqual(rsoIncentivePayload(typed, SUPER).kittyBill, { ...SAVED_RULE_AS_PCT, enabled: stored.enabled, min_upsell_pct: 55 }, name);
    }
    /* Anyone else: the rule exactly as the API sent it, whatever the admin changed elsewhere, on every stored shape. */
    for (const [name, stored] of [...Object.entries(shapes).map(([name, [stored]]) => [name, stored]), ...Object.entries(others)]) {
        const wire = JSON.stringify(stored);
        for (const options of [undefined, {}, { billEditable: false }]) {
            const draft = seedRsoIncentive(reply({ kittyBill: stored }), options);
            draft.settings.kitty_negative_deduct_pct = '7'; draft.slabBasis.diamond = 'showroom_share';
            const payload = rsoIncentivePayload(draft, options);
            assert.equal(JSON.stringify(payload.kittyBill), wire, name);
            for (const key of ['method', 'min_upsell_pct', 'min_multiple', 'min_share_pct', 'base']) {
                assert.equal(Object.hasOwn(payload.kittyBill, key), Object.hasOwn(stored, key), `${name}: ${key} is neither added nor dropped`);
            }
            assert.equal(isKittyBillUpsell(payload.kittyBill), isKittyBillUpsell(stored), `${name}: it stays on its method`);
            assert.equal(kittyBillShape(payload.kittyBill), kittyBillShape(stored), `${name}: it stays in its shape`);
            assert.equal(payload.settings.kitty_negative_deduct_pct, '7', 'the rest of the save still goes');
            assert.equal(payload.slabBasis.diamond, 'showroom_share');
            assert.deepEqual(Object.keys(payload).sort(), API_KEYS, name);
            assert.deepEqual(validateRsoIncentive(draft, options), {}, name);
        }
    }
    /* The three stored shapes are all in that table. */
    assert.deepEqual([...new Set([...Object.values(shapes).map(([stored]) => stored), ...Object.values(others)].map(kittyBillShape))].sort(), [...KITTY_BILL_SHAPES].sort());

    /* What a Super admin typed is what is sent, as numbers; the draft keeps the text. */
    const typed = { ...seedRsoIncentive(reply({ kittyBill: savedRule() }), SUPER) };
    typed.kittyBill = { ...kittyBillUpsellDraft(typed.kittyBill), enabled: false, min_upsell_pct: '62.50', amount_gold_plain: '40' };
    assert.deepEqual(rsoIncentivePayload(typed, SUPER).kittyBill, { ...SAVED_RULE_AS_PCT, enabled: false, min_upsell_pct: 62.5, amount_gold_plain: 40 });
    assert.equal(typed.kittyBill.min_upsell_pct, '62.50');
    assert.equal(JSON.stringify(rsoIncentivePayload(typed, SUPER).kittyBill).includes('"62.50"'), false);
    /* 33.33 goes as 33.33: the page rounds nothing on the way (the engine compares exactly, spec 14.2). */
    const exact = structuredClone(typed); exact.kittyBill.min_upsell_pct = '33.33';
    assert.equal(rsoIncentivePayload(exact, SUPER).kittyBill.min_upsell_pct, 33.33);
    assert.ok(JSON.stringify(rsoIncentivePayload(exact, SUPER).kittyBill).includes('"min_upsell_pct":33.33,'));

    /* A month with no rule. A Super admin's pre-fill, untouched, goes as null ("never configured"): as loaded,
       after Edit, and with its own figures retyped. Switched on, or with its % changed, it is a rule. */
    const fresh = seedRsoIncentive(reply(), SUPER);
    assert.equal(fresh.kittyBillLoaded, false);
    const edited = { ...fresh, kittyBill: kittyBillUpsellDraft(fresh.kittyBill) };
    const retyped = structuredClone(edited); retyped.kittyBill.min_upsell_pct = '50.00'; retyped.kittyBill.amount_diamond = '100';
    for (const draft of [fresh, edited, retyped]) {
        const payload = rsoIncentivePayload(draft, SUPER);
        assert.ok(Object.hasOwn(payload, 'kittyBill'));
        assert.equal(payload.kittyBill, null);
    }
    const on = structuredClone(edited); on.kittyBill.enabled = true;
    assert.deepEqual(rsoIncentivePayload(on, SUPER).kittyBill, { ...PCT_PREFILL, enabled: true });
    const raised = structuredClone(edited); raised.kittyBill.min_upsell_pct = '60';
    assert.deepEqual(rsoIncentivePayload(raised, SUPER).kittyBill, { ...PCT_PREFILL, min_upsell_pct: 60 });
    /* Anyone else: null goes back, never the pre-fill and never a missing key. */
    for (const options of [undefined, {}, { billEditable: false }]) {
        const none = rsoIncentivePayload(seedRsoIncentive(reply(), options), options);
        assert.ok(Object.hasOwn(none, 'kittyBill'));
        assert.equal(none.kittyBill, null);
    }
});

/* Changed by spec section 14: the figure a Super admin's save is checked on is the upsell %, on the field
   inc-bill-upsell; the released test read the multiple's id here. The first rule is one saved as a multiple
   that holds none (its % is blank after the conversion); the second is one by upsell % that holds none. */
test('section 13: without billEditable no figure of a new-method rule is checked either; for a Super admin its upsell % and amounts are', () => {
    for (const broken of [{ ...upsellRule(), min_multiple: '', amount_gold_plain: '', amount_antique: -1, amount_diamond: 'x' },
        { ...pctRule(), min_upsell_pct: '', amount_gold_plain: '', amount_antique: -1, amount_diamond: 'x' }]) {
        const config = seedRsoIncentive(reply({ kittyBill: broken }));
        for (const options of [undefined, {}, { billEditable: false }]) {
            assert.deepEqual(validateRsoIncentive(config, options), {});
            assert.deepEqual(reviewRsoIncentive(config, options), { errors: {}, warnings: [] });
            assert.equal(JSON.stringify(rsoIncentivePayload(config, options).kittyBill), JSON.stringify(broken), 'and it goes back as it came');
        }
        assert.deepEqual(validateRsoIncentive(config, SUPER), {
            'inc-bill-upsell': 'Enter a number.', 'inc-bill-amount-gold_plain': 'Enter a number.',
            'inc-bill-amount-antique': 'Enter 0 or more.', 'inc-bill-amount-diamond': 'Enter a number.',
        });
        assert.deepEqual(Object.keys(reviewRsoIncentive(config, SUPER).errors), ['inc-bill-upsell', 'inc-bill-amount-gold_plain', 'inc-bill-amount-antique', 'inc-bill-amount-diamond']);
        assert.deepEqual(reviewRsoIncentive(config, SUPER).warnings, []);
    }
});

test('section 13 fingerprint: a typed multiple equals its number, and a change of the multiple or of the method is a change', () => {
    const config = seedRsoIncentive(reply({ kittyBill: upsellRule() }), SUPER);   // multiple 2.5
    const print = incentiveFingerprint(config);
    for (const typed of ['2.5', '2.50', 2.5, '02.5']) {
        const draft = structuredClone(config); draft.kittyBill.min_multiple = typed;
        assert.equal(incentiveFingerprint(draft), print, JSON.stringify(typed));
    }
    for (const other of ['', '2', 2, 3, '2.51', 'abc', null]) {
        const draft = structuredClone(config); draft.kittyBill.min_multiple = other;
        assert.notEqual(incentiveFingerprint(draft), print, JSON.stringify(other));
    }
    /* The same amounts and rate table on the other method are another rule. */
    assert.notEqual(incentiveFingerprint(seedRsoIncentive(reply({ kittyBill: savedRule() }), SUPER)), print);
    /* The number rule reaches the multiple only as a number field: nothing else of the rule changes kind. */
    const parsed = JSON.parse(print);
    assert.deepEqual(parsed.kittyBill, { ...SAVED_RULE_CONVERTED, min_multiple: 2.5 });
    assert.equal(parsed.kittyBill.method, 'sls_upsell');
});

test('section 14 fingerprint: a typed upsell % equals its number, and a change of the %, or of the shape, is a change', () => {
    const config = seedRsoIncentive(reply({ kittyBill: pctRule() }), SUPER);   // 60%
    const print = incentiveFingerprint(config);
    for (const typed of ['60', '60.0', '60.00', 60, '060', ' 60 ']) {
        const draft = structuredClone(config); draft.kittyBill.min_upsell_pct = typed;
        assert.equal(incentiveFingerprint(draft), print, JSON.stringify(typed));
    }
    for (const other of ['', '50', 50, 59.99, '60.01', 'abc', null]) {
        const draft = structuredClone(config); draft.kittyBill.min_upsell_pct = other;
        assert.notEqual(incentiveFingerprint(draft), print, JSON.stringify(other));
    }
    /* The same switch, amounts and rate table in either older shape are another stored rule: a month saved as a
       multiple of 2 is not a month saved at 50%, so Edit on it is an unsaved change and its save is a change. */
    const fifty = incentiveFingerprint(seedRsoIncentive(reply({ kittyBill: structuredClone(SAVED_RULE_AS_PCT) }), SUPER));
    assert.notEqual(incentiveFingerprint(seedRsoIncentive(reply({ kittyBill: structuredClone(SAVED_RULE_CONVERTED) }), SUPER)), fifty);
    assert.notEqual(incentiveFingerprint(seedRsoIncentive(reply({ kittyBill: savedRule() }), SUPER)), fifty);
    /* The number rule reaches the % only as a number field: nothing else of the rule changes kind, and a
       fraction is kept as it is (33.33 is never 33). */
    const parsed = JSON.parse(print);
    assert.deepEqual(parsed.kittyBill, { ...SAVED_RULE_AS_PCT, min_upsell_pct: 60 });
    const fraction = structuredClone(config); fraction.kittyBill.min_upsell_pct = '33.33';
    assert.equal(JSON.parse(incentiveFingerprint(fraction)).kittyBill.min_upsell_pct, 33.33);
});

/* The model and the page meet in three places a model test cannot see: the
   save must go through rsoIncentivePayload, every Kitty-on-bill error id must
   be the id of an input, and the focus effect must find that input's section. */
test('page contract: the save sends the model payload, and each Kitty-on-bill error id is a field of its section', () => {
    const page = fs.readFileSync(new URL('../src/pages/targets/SetRsoIncentive.jsx', import.meta.url), 'utf8');
    assert.match(page, /targetsApi\.saveIncentive\(month,\s*rsoIncentivePayload\(config, billAccess\)\)/);
    assert.equal((page.match(/targetsApi\.saveIncentive\(/g) || []).length, 1, 'one save call, and it is the one above');
    /* Section 6: who may change the rule is read from the role in one place,
       and every seed, review and payload call of the page carries it. One
       call without it would pre-fill, check or rewrite the rule for an admin. */
    assert.match(page, /const canEditBill = user\?\.role === 'super_admin';/);
    assert.match(page, /const billAccess = \{ billEditable: canEditBill \};/);
    for (const call of ['seedRsoIncentive', 'reviewRsoIncentive', 'rsoIncentivePayload']) {
        const all = page.match(new RegExp(`${call}\\(`, 'g')) || [];
        const withAccess = page.match(new RegExp(`${call}\\([^()]*, billAccess\\)`, 'g')) || [];
        assert.ok(all.length > 0, `${call} is called`);
        assert.equal(withAccess.length, all.length, `every ${call} call passes billAccess`);
    }
    /* The page never calls the validation on its own: it would need the same option. */
    assert.doesNotMatch(page, /validateRsoIncentive/);
    /* Section 12: a rule saved before 10-Oct-2026 has no base, so the page reads a rule's base through the
       model's reader and never as bill.base, which is blank for every such rule. */
    assert.match(page, /const billBaseKey = kittyBillBase\(bill\);/);
    assert.doesNotMatch(page, /\bbill\??\.base\b/);
    /* The two sentences a viewer who is not a Super admin reads, each written once (drawn by role further down). */
    for (const sentence of ['Only a Super admin can change this section.', 'Not set up. A Super admin sets this rule.']) {
        assert.equal(page.split(sentence).length - 1, 1, sentence);
    }
    assert.match(page, /<Section id="tgx-inc-bill" title="Kitty on bill"/);
    assert.match(page, /id\.startsWith\('inc-bill-'\)\s*\?\s*'tgx-inc-bill'/);
    /* Section 14: the form is the upsell %'s, so the four ids are the % and the three amounts (changed: the
       released form's first id was the multiple's). */
    const broken = seedRsoIncentive(reply({ kittyBill: { ...pctRule(), min_upsell_pct: '', amount_gold_plain: '', amount_antique: '', amount_diamond: '' } }), SUPER);
    const ids = Object.keys(validateRsoIncentive(broken, SUPER));
    assert.deepEqual(ids, ['inc-bill-upsell', 'inc-bill-amount-gold_plain', 'inc-bill-amount-antique', 'inc-bill-amount-diamond']);
    for (const id of ids) {
        assert.ok(id.startsWith('inc-bill-'), id);
        assert.ok(page.includes(`numberField('${id}',`), `${id} has an input`);
    }
    /* The field writes the % and nothing else, with the owner's formula as its help line. */
    assert.match(page, /numberField\('inc-bill-upsell', BILL_UPSELL_LABEL, bill\.min_upsell_pct, \(value\) => setBill\(\{ min_upsell_pct: value \}\), \{ min: 0, placeholder: NOT_SET, help: BILL_UPSELL_FORMULA \}\)/);
    assert.ok(page.includes("const BILL_UPSELL_LABEL = 'Min upsell %';"));
    assert.ok(page.includes("const BILL_UPSELL_FORMULA = '(Invoice_Amt − SLS) ÷ Invoice_Amt';"), 'the minus sign U+2212 and the division sign U+00F7');
    /* The old method has no field left: neither its share nor "Bill value from" can be typed or chosen. Nor has
       the multiple since spec section 14: it is text only, for a rule that was saved as one. */
    assert.doesNotMatch(page, /numberField\('inc-bill-share'|selectField\('Bill value from'|min_share_pct: value|base: value/);
    assert.doesNotMatch(page, /numberField\('inc-bill-multiple'|min_multiple: value/);
    /* Section 13.4: editing starts in one place, the Edit button, and there a Super admin's draft is turned into
       a new-method rule by the model's conversion before the form is drawn. Any other way into edit mode
       would show the form on a rule it cannot edit. Only the draft is converted: the page never converts
       the rule it compares the draft with, and discard puts the stored rule back through the seed. */
    assert.match(page, /const startEditing = \(\) => \{\s*if \(canEditBill\) setCfg\(\(current\) => current && \{ \.\.\.current, kittyBill: kittyBillUpsellDraft\(current\.kittyBill\) \}\);\s*setEditing\(true\);\s*\};/);
    assert.match(page, /<Button label="Edit" onClick=\{startEditing\}/);
    assert.equal((page.match(/setEditing\(true\)/g) || []).length, 1, 'edit mode is entered in startEditing only');
    assert.equal((page.match(/kittyBillUpsellDraft\(/g) || []).length, 1, 'the conversion is called once, on the draft');
    assert.doesNotMatch(page, /setBaseline\([^)]*kittyBillUpsellDraft/);
    /* With no reply to seed from (the draft outlived the config query), discard puts back the config as it was
       loaded, the baseline: read mode never keeps the draft that was discarded (drawn further down). */
    assert.match(page, /const discard = \(\) => \{\s*setEditing\(false\);[^\n]*\n[^\n]*\n\s*if \(cfgQ\.data\) \{\s*const value = seedRsoIncentive\(cfgQ\.data, billAccess\);\s*setCfg\(value\);\s*setBaseline\(value\);\s*\}\s*else\s+setCfg\(baseline\);\s*\};/);
    /* Which note is shown is decided by the STORED rule (the baseline), never by the draft, which Edit has moved.
       Changed by spec section 14: the stored rule has three shapes, so the page reads its shape where the
       released page asked only whether it was on the old method; the multiple a note names is the stored one. */
    assert.match(page, /const billStoredShape = baseline\?\.kittyBillLoaded === true \? kittyBillShape\(savedBill\) : null;/);
    assert.match(page, /billStoredShape === 'upsell_multiple' \? billMultipleNote\(plainNumber\(savedBill\.min_multiple, null\)\) : null;/);
    assert.match(page, /const savedBill = baseline\?\.kittyBill;/);
    /* The rule on screen is read by its shape in one place, and every shape name the page uses is one the model knows. */
    assert.match(page, /const billShape = kittyBillShape\(bill\);/);
    for (const name of new Set(page.match(/'(?:discount_share|upsell_multiple|upsell_pct)'/g))) assert.ok(KITTY_BILL_SHAPES.includes(name.slice(1, -1)), name);
    for (const shape of KITTY_BILL_SHAPES) assert.ok(page.includes(`${shape}:`) && page.includes(`'${shape}'`), `${shape} has its sentence, its caption and its branch`);
    /* The tag bonus compares the numeric TAG ID with ≤: no wording as a ₹ value is left. */
    assert.match(page, /'Tag number up to'/);
    assert.doesNotMatch(page, /Tag value below|tag value is below|Tag-value|tag &lt; ₹/);
    assert.doesNotMatch(page, /window\.(confirm|alert|prompt)\(/);
});

test('review: a negative threshold is named the way its card names it, and a tag bonus threshold is a tag number', () => {
    const config = seedRsoIncentive(reply({
        slabBasis: { diamond: 'showroom_share', antique: 'own_target' },
        slabs: { diamond: [{ threshold_pct: -1, rate: 1, rate_type: 'pct' }], antique: [{ threshold_pct: -2, rate: 1, rate_type: 'pct' }] },
        tagBonuses: [{ head_slug: 'diamond', main_category: '', tag_threshold: -70000, bonus_pct: 0.5, min_tier: 1 }],
    }));
    assert.deepEqual(reviewRsoIncentive(config).warnings, [
        { id: 'inc-slab-diamond-0-threshold', message: 'Diamond slab 1 showroom share threshold is negative (-1).' },
        { id: 'inc-slab-antique-0-threshold', message: 'Antique / PJWS slab 1 achievement threshold is negative (-2).' },
        { id: 'inc-bonus-0-threshold', message: 'Bonus 1 tag number threshold is negative (-70000).' },
    ]);
});

/* ─── The screen by role (spec section 6) ──────────────────────────────────
   Set RSO Incentive is bundled in memory with the repo's esbuild and rendered
   on the server, like payout-row-face.test.mjs: nothing is written to disk
   and no browser or Vite server starts. The network, the session, the month
   filter, the history panel and the confirm dialog are stand-ins. A server
   render keeps no state and runs no effect, so for the page's own module
   only, useState is a store that survives between renders and useEffect runs
   when the probe says so. That is enough for the page to load its config the
   way it does in a browser (read mode); edit mode starts from a kept draft,
   the way the page restores one, or from the page's own Edit button, pressed
   through its onClick. The bundle is built on first use, so a page that
   cannot be bundled fails these tests and leaves the model tests above
   running. */
const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_PATH = '/src/pages/targets/SetRsoIncentive.jsx';
const STAND_INS = {
    '/src/hooks/useApiQuery.js': 'export const useApiQuery = () => ({ data: globalThis.__rsoIncentiveScreen.reply, loading: false, error: null, backgroundError: null, isFetching: false, refetch() {} });',
    '/src/context/AuthContext.jsx': 'export const useAuth = () => ({ user: globalThis.__rsoIncentiveScreen.user });',
    '/src/pages/targets/TargetMonthFilter.jsx': 'export const TargetMonthFilter = () => null;',
    '/src/pages/org/EntityHistoryPanel.jsx': 'export const EntityHistoryPanel = () => null;',
    '/src/api/targets.js': 'export const targetsApi = {}; export const downloadBlob = () => {};',
    /* The real fields, with one note taken on the way: a closed select draws only the option it holds and a
       server render cannot be clicked, so what the page offered in each select, and the page's own onChange
       for it, are kept for a test to read and to call. Nothing drawn changes. A text or number field is
       noted the same way (its id and the page's onChange), so a test can type into one. */
    '/src/anvatrix/Fields.jsx': `
        import { createElement } from 'react';
        import * as fields from './src/anvatrix/Fields.jsx';
        export * from './src/anvatrix/Fields.jsx';
        export const SelectField = (props) => {
            globalThis.__rsoIncentiveScreen?.selects?.push({ name: props.ariaLabel || props.label, value: props.value, options: props.options, onChange: props.onChange });
            return createElement(fields.SelectField, props);
        };
        export const TextField = (props) => {
            globalThis.__rsoIncentiveScreen?.inputs?.push({ id: props.id, value: props.value, onChange: props.onChange });
            return createElement(fields.TextField, props);
        };`,
    /* The real button, noted the same way, so a test can press Edit or Cancel: the page's own onClick is called
       and the page drawn again. Nothing drawn changes. */
    '/src/anvatrix/Button.jsx': `
        import { createElement, forwardRef } from 'react';
        import * as buttons from './src/anvatrix/Button.jsx';
        export * from './src/anvatrix/Button.jsx';
        export const Button = forwardRef((props, ref) => {
            globalThis.__rsoIncentiveScreen?.buttons?.push({ label: props.label, disabled: Boolean(props.disabled), onClick: props.onClick });
            return createElement(buttons.Button, { ...props, ref });
        });`,
    /* The confirm dialog draws through a portal into document.body, which a server render has not. Closed it
       draws nothing, as the real one does; open, what the page asked is kept for a test to read and to answer. */
    '/src/components/ui/ConfirmDialog.jsx': `
        export const ConfirmDialog = (props) => {
            if (props.open && globalThis.__rsoIncentiveScreen) globalThis.__rsoIncentiveScreen.confirm = { title: props.title, message: props.message, confirmLabel: props.confirmLabel, onConfirm: props.onConfirm, onCancel: props.onCancel };
            return null;
        };
        export default ConfirmDialog;`,
    'react-for-the-page': `
        export * from 'react';
        const cells = []; const effects = []; let at = 0;
        export const pageHooks = {
            newPage() { cells.length = 0; },
            beginRender() { at = 0; effects.length = 0; },
            runEffects() { for (const effect of effects.splice(0)) effect(); },
        };
        export const useState = (initial) => {
            const cell = at++;
            if (!(cell in cells)) cells[cell] = typeof initial === 'function' ? initial() : initial;
            return [cells[cell], (value) => { cells[cell] = typeof value === 'function' ? value(cells[cell]) : value; }];
        };
        export const useEffect = (effect) => { effects.push(effect); };`,
};
const standIns = {
    name: 'rso-incentive-stand-ins',
    setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
            if (!args.importer || args.namespace === 'stand-in') return null;
            const fromPage = args.importer.replace(/\\/g, '/').endsWith(PAGE_PATH);
            if (args.path === 'page-hooks' || (args.path === 'react' && fromPage)) return { path: 'react-for-the-page', namespace: 'stand-in' };
            if (!args.path.startsWith('.')) return null;
            const file = path.resolve(args.resolveDir, args.path).replace(/\\/g, '/');
            const name = Object.keys(STAND_INS).find((key) => file.endsWith(key));
            return name ? { path: name, namespace: 'stand-in' } : null;
        });
        build.onLoad({ filter: /.*/, namespace: 'stand-in' }, (args) => ({ contents: STAND_INS[args.path], loader: 'js', resolveDir: webRoot }));
    },
};
const screenEntry = `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import SetRsoIncentive from './src/pages/targets/SetRsoIncentive.jsx';
import { queryClient } from './src/api/queryClient.js';
export { pageHooks } from 'page-hooks';
export { queryClient };
export const renderPage = (month) => renderToStaticMarkup(
    createElement(QueryClientProvider, { client: queryClient },
        createElement(MemoryRouter, { initialEntries: ['/targets/incentive?month=' + month] },
            createElement(SetRsoIncentive))));
`;
let screenBundle;
const loadScreen = () => (screenBundle ||= (async () => {
    const built = await createRequire(import.meta.url)('esbuild').build({
        stdin: { contents: screenEntry, resolveDir: webRoot, loader: 'jsx' },
        bundle: true,
        format: 'esm',
        platform: 'node',
        write: false,
        jsx: 'automatic',
        loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
        define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
        /* react-dom/server's CommonJS build requires Node built-ins at run time. */
        banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(webRoot, 'package.json')).href)});` },
        plugins: [standIns],
        logLevel: 'silent',
    });
    return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
})());

/* The month the page opens on: its own "current month" (IST). */
const screenMonth = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
/* `settings` overrides the month's Kitty settings (owner 16-Oct-2026: the negative cut basis). */
const screenReply = (kittyBill, settings = {}) => ({
    source: 'saved', scheme: { id: 1, status: 'draft' },
    settings: { kitty_basis: 'net_after_refund', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct', ...settings },
    slabs: { diamond: [{ threshold_pct: 0, rate: 0.25, rate_type: 'pct' }, { threshold_pct: 9, rate: 0.4, rate_type: 'pct' }] },
    tagBonuses: [], gates: [], specialTags: [],
    slabBasis: { diamond: 'showroom_share', antique: 'own_target' }, kittyBill,
});
let screenViewers = 0;
/** Set RSO Incentive as `role` sees a month whose rule from the API is
 *  `kittyBill`: loaded and left in read mode, or (editing) opened on a kept
 *  draft. Returns the page markup, the Kitty on bill section, its two cards
 *  without the help text, the summary tile, and the selects of the page as
 *  drawn (name, value, the options offered and the page's own onChange).
 *  `redraw()` draws the same page again after a select's onChange was
 *  called, the way a browser re-renders it; it must be used before the next
 *  openScreen, which starts a new page.
 *  Since spec section 13 the kept draft of a Super admin is the one the page
 *  holds once Edit was pressed: the rule turned into a new-method one, and
 *  the baseline still the rule as loaded. Anyone else's kept draft is the
 *  rule as loaded, as before. `press(label)` presses a button of the page
 *  (its own onClick) and `type(id, value)` types into one of its fields (its
 *  own onChange); each returns the page drawn again. `confirm` is the confirm
 *  dialog the page has open, if any: its title, and onConfirm to answer it.
 *  `replyLost` opens the page on a kept draft that has outlived its config:
 *  a draft is kept for the whole session, the config query only for five
 *  minutes after the page was left, so the page can open on the draft with
 *  no reply at all, while the config is fetched again or after that fetch
 *  failed. `loaded(rule)` is a fetch coming back with `rule`, that one or a
 *  later one that finds the month changed: the page's own effects then run
 *  on the reply, as they do in a browser after a render. */
const openScreen = async ({ role, kittyBill, editing = false, replyLost = false, settings }) => {
    const { renderPage, queryClient, pageHooks } = await loadScreen();
    /* A new viewer each time: no draft of an earlier one is restored. */
    const user = { id: 990000 + (screenViewers += 1), account_type: 'admin', role };
    const reply = screenReply(kittyBill, settings);
    const selects = [], inputs = [], buttons = [];
    const state = { user, reply, selects, inputs, buttons, confirm: null };
    globalThis.__rsoIncentiveScreen = state;
    if (editing) {
        const billEditable = role === 'super_admin';
        const baseline = seedRsoIncentive(reply, { billEditable });
        const cfg = billEditable ? { ...baseline, kittyBill: kittyBillUpsellDraft(baseline.kittyBill) } : baseline;
        queryClient.setQueryData(['targets', 'incentive-draft', `${user.account_type}:${user.id}:${user.role}`, screenMonth], { cfg, baseline });
    }
    /* The draft above was started from the reply; the page's query no longer holds it. */
    if (replyLost) state.reply = null;
    const draw = () => {
        pageHooks.beginRender(); selects.length = 0; inputs.length = 0; buttons.length = 0; state.confirm = null;
        return renderPage(screenMonth);
    };
    const drawn = (html) => {
        const start = html.indexOf('id="tgx-inc-bill"');
        assert.ok(start > 0, 'the page drew its Kitty on bill section');
        const section = html.slice(start, html.indexOf('id="tgx-inc-special"'));
        /* The section's body up to its help text: the note (if any) and the cards. */
        const cards = section.slice(section.indexOf('class="ax-section-body"'), section.indexOf('<details'));
        const tile = /Kitty on bill<\/div><div class="ax-stat-value( ax-stat-missing)?">([^<]*)<\/div>(?:<div class="ax-stat-foot"><span>([^<]*)<\/span>)?/.exec(html);
        assert.ok(tile, 'the summary strip has a Kitty on bill tile');
        const held = { selects: [...selects], inputs: [...inputs], buttons: [...buttons], confirm: state.confirm };
        const press = (label) => {
            const found = held.buttons.filter((button) => button.label === label);
            assert.equal(found.length, 1, `the page has one "${label}" button`);
            assert.equal(found[0].disabled, false, `"${label}" can be pressed`);
            found[0].onClick();
            return drawn(draw());
        };
        const type = (id, value) => {
            const found = held.inputs.filter((input) => input.id === id);
            assert.equal(found.length, 1, `the page has one field #${id}`);
            found[0].onChange(value);
            return drawn(draw());
        };
        const loaded = (rule) => { state.reply = screenReply(rule, settings); draw(); pageHooks.runEffects(); return drawn(draw()); };
        return { html, section, cards, tile: { value: tile[2], missing: Boolean(tile[1]), caption: tile[3] ?? null },
            editing: /class="tgx-savebar__state">/.test(html), ...held, redraw: () => drawn(draw()), press, type, loaded };
    };
    pageHooks.newPage();
    let html = draw();
    /* Read mode: the page's own load effect seeds the config, as in a browser. */
    if (!editing) { pageHooks.runEffects(); html = draw(); }
    return drawn(html);
};
const BILL_NOTE = 'Only a Super admin can change this section.';
const BILL_NOT_SET_UP = 'Not set up. A Super admin sets this rule.';
const BILL_OFF = 'Off — no per-bill Kitty incentive this month.';
const occurrences = (text, part) => text.split(part).length - 1;

/* Owner 16-Oct-2026: the "Kitty — negative cut & periods" card and the "Negative cut" tile, as drawn. */
const negCutCard = (html) => {
    const start = html.indexOf('id="tgx-inc-negcut"');
    assert.ok(start > 0, 'the page drew its negative cut section');
    return html.slice(start, html.indexOf('<details', start));
};
const negCutTile = (html) => {
    const tile = /Negative cut<\/div><div class="ax-stat-value( ax-stat-missing)?">([^<]*)<\/div>(?:<div class="ax-stat-foot"><span>([^<]*)<\/span>)?/.exec(html);
    assert.ok(tile, 'the summary strip has a Negative cut tile');
    return { value: tile[2], caption: tile[3] ?? null };
};
const NEG_CUT_HELP_TEXT = { fixed_pct: '% of a negative kitty value', prev_period_slab: 'Fallback only, when no earlier window paid', carry_next_period: 'Cut on the last cycle&#x27;s negative Final Value' };
const NEG_BASIS_LABEL = { fixed_pct: 'Fixed % (below)', prev_period_slab: 'Previous period&#x27;s slab %', carry_next_period: 'Carry to next cycle, cut on last' };

test('owner 16-Oct-2026 on screen: "Carry to next cycle, cut on last" is offered, read back as saved, and the Deduct % says it cuts the last cycle', async () => {
    const settings = { kitty_periods_count: 3, kitty_negative_basis: 'carry_next_period' };
    /* Read mode: the saved choice by its label, the Deduct % exactly as saved: under carry it cuts the last cycle
       (owner 16-Oct-2026, 09:05: "yaha jitna likha ho utna samje"). */
    const read = await openScreen({ role: 'admin', kittyBill: null, settings });
    assert.equal(read.editing, false);
    const readCard = negCutCard(read.html);
    assert.ok(readCard.includes('<span class="tgs-read__label">Negative cut basis</span><span class="tgs-read__value">Carry to next cycle, cut on last</span>'), readCard);
    assert.ok(readCard.includes('<span id="inc-negative-cut">10%</span>'), readCard);
    /* The tile shows the % as saved, as the other bases do, over where it is cut. */
    assert.deepEqual(negCutTile(read.html), { value: '10%', caption: 'Last cycle only' });
    /* The help says what the basis does, in the owner's column words: the cycles before the last are not cut and
       carry as Old Cycle Premature; the last cycle is cut at Final Value × Deduct %, the owner's −9,000 → −₹900. */
    assert.match(read.html, /<em>Carry to next cycle, cut on last<\/em> = a cycle <strong>before the last<\/strong> whose\s*<strong> Final Value<\/strong>/);
    assert.match(read.html, /pays ₹0 and is not\s+cut: that negative becomes the next cycle&#x27;s <strong>Old Cycle Premature<\/strong>/);
    assert.match(read.html, /On the <strong>last cycle<\/strong> a negative Final Value is\s+cut at the Deduct % above: Final Value × Deduct %, the carried negative included\./);
    assert.match(read.html, /= ₹−9,000 → cut 10% of ₹9,000 = −₹900\./);
    assert.doesNotMatch(read.html, /No cut, carry|Deduct % is not used|ends with the month/);
    /* The % is used now, so a carry month without one says it is missing, as the other bases do. */
    const blank = await openScreen({ role: 'admin', kittyBill: null, settings: { ...settings, kitty_negative_deduct_pct: null } });
    assert.equal(negCutTile(blank.html).caption, 'Last cycle only');
    assert.notEqual(negCutTile(blank.html).value, 'No cut');
    assert.equal(negCutTile(blank.html).value, negCutTile((await openScreen({ role: 'admin', kittyBill: null, settings: { kitty_periods_count: 3, kitty_negative_basis: 'fixed_pct', kitty_negative_deduct_pct: null } })).html).value);

    /* Edit: three choices, the saved one shown; the Deduct % field stays, its hint says it cuts the last cycle. */
    const edit = await openScreen({ role: 'admin', kittyBill: null, settings, editing: true });
    const basis = edit.selects.find((select) => select.name === 'Negative cut basis');
    assert.deepEqual(basis.options.map((option) => option.value), ['fixed_pct', 'prev_period_slab', 'carry_next_period']);
    assert.deepEqual(basis.options.map((option) => option.label), ['Fixed % (below)', "Previous period's slab %", 'Carry to next cycle, cut on last']);
    assert.equal(basis.value, 'carry_next_period');
    const editCard = negCutCard(edit.html);
    assert.match(editCard, /role="combobox"[^>]*aria-label="Negative cut basis"[^>]*><span class="ax-select-value">Carry to next cycle, cut on last<\/span>/);
    assert.match(editCard, /<input[^>]*id="inc-negative-cut"[^>]*value="10"/);
    assert.ok(editCard.includes(`<div class="ax-field-help" id="inc-negative-cut-help">${NEG_CUT_HELP_TEXT.carry_next_period}</div>`), editCard);

    /* Each basis has its own one-line hint, and the two old ones read exactly as released. Choosing one moves the hint. */
    for (const from of ['fixed_pct', 'prev_period_slab']) {
        const page = await openScreen({ role: 'admin', kittyBill: null, settings: { kitty_periods_count: 3, kitty_negative_basis: from }, editing: true });
        assert.ok(negCutCard(page.html).includes(`<div class="ax-field-help" id="inc-negative-cut-help">${NEG_CUT_HELP_TEXT[from]}</div>`), from);
        assert.ok(negCutCard(page.html).includes(`aria-label="Negative cut basis"><span class="ax-select-value">${NEG_BASIS_LABEL[from]}</span>`), from);
        assert.deepEqual(negCutTile(page.html).caption, { fixed_pct: 'Fixed %', prev_period_slab: 'Previous slab %' }[from]);
        page.selects.find((select) => select.name === 'Negative cut basis').onChange('carry_next_period');
        const chosen = page.redraw();
        assert.match(negCutCard(chosen.html), /aria-label="Negative cut basis"[^>]*><span class="ax-select-value">Carry to next cycle, cut on last<\/span>/);
        assert.ok(negCutCard(chosen.html).includes(`<div class="ax-field-help" id="inc-negative-cut-help">${NEG_CUT_HELP_TEXT.carry_next_period}</div>`), from);
        assert.deepEqual(negCutTile(chosen.html), { value: '10%', caption: 'Last cycle only' });
    }
});

test('section 6 on screen: while an admin edits the page, Kitty on bill stays text under one note; a Super admin gets its fields', async () => {
    const rule = savedRule();   // On: share 60, ₹30 / ₹75 / ₹150, Gold Plain + Diamond paid as Diamond, others counted

    const admin = await openScreen({ role: 'admin', kittyBill: rule, editing: true });
    assert.equal(admin.editing, true, 'the page is in edit mode');
    assert.match(admin.html, /<input[^>]*id="inc-negative-cut"/, 'and the rest of it has its fields');
    assert.match(admin.html, /role="combobox"[^>]*aria-label="Diamond \(% of sale\) slab picked by"/, 'slab basis included');
    assert.equal(occurrences(admin.html, BILL_NOTE), 1);
    assert.ok(admin.section.includes(`<p class="tgs-note">${BILL_NOTE}</p>`));
    assert.doesNotMatch(admin.section, /<input|<button|role="combobox"/, 'nothing in the section can be typed in or opened');
    /* The saved rule, exactly, as text. It has no base, so it is on the final sale price (section 12; &#x27; is the apostrophe as React writes it). */
    assert.ok(admin.cards.includes('<p class="tgs-sentence">A bill earns a flat amount when Kitty (SLS + Draw discount) is 60% or more of the bill&#x27;s final sale price (with tax).</p>'));
    assert.ok(admin.cards.includes('<span id="inc-bill-share">60%</span>'));
    for (const [rate, amount] of [['gold_plain', '₹30'], ['antique', '₹75'], ['diamond', '₹150']]) {
        assert.ok(admin.cards.includes(`<span id="inc-bill-amount-${rate}">${amount}</span>`), rate);
    }
    assert.match(admin.cards, />Others items<\/span><span class="tgs-read__value">Count as Gold Plain<\/span>/);
    assert.ok(admin.cards.includes('<th scope="row" class="tgs-tiers__head">Gold Plain + Diamond</th><td data-label="Paid as" class="tgs-tiers__fig">Diamond · ₹150</td>'));
    assert.equal(occurrences(admin.cards, '<td data-label="Paid as" class="tgs-tiers__fig">'), 7);
    /* The text table keeps its read spacing although the page is not in read mode. */
    assert.ok(admin.cards.includes('<div class="tgs-grid tgs-grid--wide tgs-readonly">'));
    assert.doesNotMatch(admin.cards, /is-edited|Edited/);
    assert.deepEqual(admin.tile, { value: 'On', missing: false, caption: '≥ 60% of final price' });

    const owner = await openScreen({ role: 'super_admin', kittyBill: rule, editing: true });
    assert.equal(owner.editing, true);
    assert.equal(occurrences(owner.html, BILL_NOTE), 0);
    /* Changed by spec section 13: the form is the new method's. The stored rule is on the old one, so the draft
       holds the upsell % 50 (spec section 14; the multiple 2 before it) where the share 60 was, and the share has
       no field. The rest of the rule is the owner's. */
    assert.match(owner.cards, /<input[^>]*id="inc-bill-upsell"[^>]*value="50"/);
    assert.doesNotMatch(owner.cards, /id="inc-bill-share"|id="inc-bill-multiple"/);
    for (const [rate, amount] of [['gold_plain', 30], ['antique', 75], ['diamond', 150]]) {
        assert.match(owner.cards, new RegExp(`<input[^>]*id="inc-bill-amount-${rate}"[^>]*value="${amount}"`));
    }
    assert.match(owner.cards, /role="combobox"[^>]*aria-label="Rule"[^>]*><span class="ax-select-value">On<\/span>/);
    assert.match(owner.cards, /role="combobox"[^>]*aria-label="Others items"[^>]*><span class="ax-select-value">Count as Gold Plain<\/span>/);
    assert.match(owner.cards, /role="combobox"[^>]*aria-label="Gold Plain \+ Diamond paid as"[^>]*><span class="ax-select-value">Diamond · ₹150<\/span>/);
    assert.equal(occurrences(owner.cards, 'paid as"'), 7, 'a select for each of the seven mixes');
    assert.doesNotMatch(owner.cards, /tgs-readonly|tgs-tiers--read/);
});

test('section 6 on screen: a month with no rule reads "Not set up" to an admin, never "Off"; a Super admin gets the pre-fill, as fields only', async () => {
    for (const editing of [false, true]) {
        const admin = await openScreen({ role: 'admin', kittyBill: null, editing });
        assert.equal(admin.editing, editing);
        assert.equal(occurrences(admin.html, BILL_NOT_SET_UP), 1);
        assert.ok(admin.cards.includes(`<p class="tgs-sentence">${BILL_NOT_SET_UP}</p>`));
        assert.equal(occurrences(admin.html, BILL_NOTE), 1);
        assert.ok(admin.cards.includes('<strong class="tgs-card__headline-value is-missing">Not set</strong>'));
        assert.deepEqual(admin.tile, { value: 'Not set', missing: true, caption: null });
        /* Not "Off": Off is a rule that was switched off. And none of the screen's pre-fill, which nobody saved. */
        assert.equal(admin.section.includes(BILL_OFF), false);
        assert.doesNotMatch(admin.cards, /₹|id="inc-bill-|tgs-inc-bill-mix|is-off/);
        assert.doesNotMatch(admin.section, /<input|<button|role="combobox"/);
    }

    /* A Super admin, read mode: the rule is Off, and the pre-fill is not shown as though it were saved. */
    const read = await openScreen({ role: 'super_admin', kittyBill: null });
    assert.equal(read.editing, false);
    assert.ok(read.cards.includes(`<p class="tgs-sentence">${BILL_OFF}</p>`));
    assert.doesNotMatch(read.cards, /₹|id="inc-bill-|tgs-inc-bill-mix/);
    assert.deepEqual(read.tile, { value: 'Off', missing: false, caption: null });
    assert.equal(occurrences(read.html, BILL_NOTE) + occurrences(read.html, BILL_NOT_SET_UP), 0);

    /* A Super admin, editing: the owner's October figures are in the fields, switched off. Changed by spec
       section 13: the pre-fill is on the new method, and by section 14 its first figure is the upsell % 50
       (the multiple 2 before it), not a share of 50. */
    const edit = await openScreen({ role: 'super_admin', kittyBill: null, editing: true });
    assert.match(edit.cards, /role="combobox"[^>]*aria-label="Rule"[^>]*><span class="ax-select-value">Off<\/span>/);
    assert.match(edit.cards, /<input[^>]*id="inc-bill-upsell"[^>]*value="50"/);
    assert.doesNotMatch(edit.cards, /id="inc-bill-share"|id="inc-bill-multiple"/);
    for (const [rate, amount] of [['gold_plain', 25], ['antique', 50], ['diamond', 100]]) {
        assert.match(edit.cards, new RegExp(`<input[^>]*id="inc-bill-amount-${rate}"[^>]*value="${amount}"`));
    }
    assert.ok(edit.cards.includes('id="tgs-inc-bill-mix"'));
    assert.equal(occurrences(edit.html, BILL_NOTE) + occurrences(edit.html, BILL_NOT_SET_UP), 0);
    assert.deepEqual(edit.tile, { value: 'Off', missing: false, caption: null });
});

/* The reviewer's case (9-Oct-2026): a rule saved Off with Diamond ₹150 and
   "Gold Plain + Diamond → Diamond" printed only the Off sentence in read
   mode, so its saved figures could not be read without pressing Edit. */
test('read mode shows the figures and table of a rule the API sent, On or Off; a rule with gaps draws every gap as a word', async () => {
    const savedOff = { ...OCTOBER_RULE, amount_diamond: 150, mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' } };
    for (const role of ['super_admin', 'admin']) {
        const page = await openScreen({ role, kittyBill: savedOff });
        assert.equal(page.editing, false, role);
        assert.ok(page.cards.includes(`<p class="tgs-sentence">${BILL_OFF}</p>`), role);
        assert.match(page.cards, />Rule<\/span><span class="tgs-read__value">Off<\/span>/);
        assert.ok(page.cards.includes('<span id="inc-bill-share">50%</span>'));
        for (const [rate, amount] of [['gold_plain', '₹25'], ['antique', '₹50'], ['diamond', '₹150']]) {
            assert.ok(page.cards.includes(`<span id="inc-bill-amount-${rate}">${amount}</span>`), `${role} ${rate}`);
        }
        assert.ok(page.cards.includes('<table class="tgs-tiers tgs-tiers--read tgs-tiers--keep">'));
        assert.ok(page.cards.includes('<th scope="row" class="tgs-tiers__head">Gold Plain + Diamond</th><td data-label="Paid as" class="tgs-tiers__fig">Diamond · ₹150</td>'));
        assert.deepEqual(page.tile, { value: 'Off', missing: false, caption: null });
        /* In read mode the page itself carries the read marker; the section adds no second one. */
        assert.ok(page.cards.includes('<div class="tgs-grid tgs-grid--wide">'));
        assert.equal(occurrences(page.html, BILL_NOTE), role === 'admin' ? 1 : 0);
    }
    /* The same rule switched on reads On, with the same figures. */
    const on = await openScreen({ role: 'super_admin', kittyBill: { ...savedOff, enabled: true } });
    assert.match(on.cards, />Rule<\/span><span class="tgs-read__value">On<\/span>/);
    assert.ok(on.cards.includes('<span id="inc-bill-amount-diamond">₹150</span>'));
    /* OCTOBER_RULE is on MRP (section 12), and the caption says so. */
    assert.deepEqual(on.tile, { value: 'On', missing: false, caption: '≥ 50% of MRP' });

    /* A stored rule the screen cannot fully read (an older or hand-edited row): an admin's page still draws, with words for the gaps. */
    const gaps = await openScreen({ role: 'admin', kittyBill: { enabled: true, amount_gold_plain: 25, amount_antique: null, mix: { diamond: 'platinum' } }, editing: true });
    assert.ok(gaps.cards.includes('reaches the minimum share of the bill&#x27;s final sale price (with tax); that share is not set.'));
    assert.ok(gaps.cards.includes('<span id="inc-bill-share">Not set</span>'));
    assert.ok(gaps.cards.includes('<span id="inc-bill-amount-gold_plain">₹25</span>'));
    assert.ok(gaps.cards.includes('<span id="inc-bill-amount-antique">Not set</span>') && gaps.cards.includes('<span id="inc-bill-amount-diamond">Not set</span>'));
    assert.ok(gaps.cards.includes('<th scope="row" class="tgs-tiers__head">Gold Plain only</th><td data-label="Paid as" class="tgs-tiers__fig">Not set</td>'));
    assert.ok(gaps.cards.includes('<td data-label="Paid as" class="tgs-tiers__fig">platinum · amount not set</td>'));
    assert.doesNotMatch(gaps.cards, /₹0(?![\d,.])|undefined|null|NaN|\[object/);
    assert.deepEqual(gaps.tile, { value: 'On', missing: false, caption: 'Min share not set' });
    /* Nothing but the switch: every figure and every row of the table is a word. */
    for (const editing of [false, true]) {
        const bare = await openScreen({ role: 'admin', kittyBill: { enabled: false }, editing });
        assert.ok(bare.cards.includes(`<p class="tgs-sentence">${BILL_OFF}</p>`));
        assert.equal(occurrences(bare.cards, '<td data-label="Paid as" class="tgs-tiers__fig">Not set</td>'), 7);
        assert.equal(occurrences(bare.cards, '>Not set</span>'), 5, 'the share, the three amounts and Others items');
        assert.doesNotMatch(bare.cards, /₹\s?\d|undefined|null|NaN|\[object/, 'no ₹ figure is invented');
    }
});

/* The reviewer's gap (9-Oct-2026, round 2): the help under the section is what
   an admin reads before typing ₹25 / ₹50 / ₹100, and no test read it, so the
   first wording ("it goes to the RSO who sold the most") could come back
   unnoticed. Owner 9-Oct-2026: a bill's amount is shared equally between the
   RSOs who sold on it, and a seller who is not an RSO is not counted. */
test('owner 9-Oct-2026: "How Kitty on bill works" says the amount is shared equally between the RSOs on the bill, to whoever reads it', async () => {
    for (const viewer of [{ role: 'super_admin', kittyBill: savedRule(), editing: true }, { role: 'admin', kittyBill: savedRule() }, { role: 'admin', kittyBill: null }]) {
        const page = await openScreen(viewer);
        const help = /<details class="rso-incentive-help"><summary>How Kitty on bill works<\/summary>([\s\S]*?)<\/details>/.exec(page.section)?.[1];
        assert.ok(help, `${viewer.role}: the section has no help text`);
        const text = help.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        assert.match(text, /A qualifying bill earns one amount .* It is shared equally between the RSOs who sold on that bill:/);
        /* The worked example (₹25 between two RSOs is ₹12.50 each), and the owner's Floor Manager answer ("Sirf RSO me"). */
        assert.match(text, /when two RSOs sold on a bill that earns ₹25, each gets ₹12\.50\./);
        assert.match(text, /People on the bill who are not RSOs are not counted\./);
        assert.doesNotMatch(text, /sold the most|credited to|whole amount/);
    }
});

/* ─── Spec section 12 on screen (owner 10-Oct-2026 morning): "Bill value from" ─
   The old method's seventh value in the "Rule and amounts" card, directly
   after "Min Kitty share %": what the share is a share of. The rule sentence
   and the tile caption say it too. A rule with no base reads the final sale
   price.
   Since 10-Oct-2026 midday (spec section 13) it is TEXT ONLY, and only for a
   rule that is still stored on the old method: such a rule reads exactly as
   it did, value for value, as one ordinary cell of the card's grid each. The
   select a Super admin had while editing is gone with the rest of the old
   form, and so are the three tests that drew it and the old help text; the
   form and the help of the new method are drawn further down. The tests
   left in this block are the released read mode, kept as they were. */
const BASE_LABEL = { mrp_with_tax: 'MRP with tax', final_price_with_tax: 'Final price with tax' };
const BASE_OF = { mrp_with_tax: "the bill's MRP (with tax)", final_price_with_tax: "the bill's final sale price (with tax)" };
const BASE_TILE = { mrp_with_tax: 'MRP', final_price_with_tax: 'final price' };
/* The report's two columns the old method's help named. Nothing on the page names them any more. */
const REPORT_COLUMNS = ['MRPWITHTAX', 'FINALSALEPRICEWITHTAX'];
/* A field or a text value that is an ordinary cell of the card's grid carries one of these class lists and
   nothing else: no class that makes it span the row (ax-field-span, layer.css) and no style of its own. */
const SELECT_CELL = 'ax-field ax-select-wrap ax-appbar-select';
const NUMBER_CELL = 'ax-field';
const TEXT_CELL = 'tgs-read';
/* Every cell of the card's one grid, in order, by its opening tag: a field (<div class="ax-field …">) or a
   text value (<div class="tgs-read …">). `classes` is its whole class list and `attributes` whatever else
   the tag carries. A field's own parts (ax-field-label, ax-field-help) are other class names and no cell. */
const gridCells = (card) => {
    const start = card.indexOf('<div class="tgs-fields">');
    return start < 0 ? [] : [...card.slice(start).matchAll(/<div class="((?:ax-field|tgs-read)(?: [^"]*)?)"([^>]*)>/g)]
        .map((match) => ({ classes: match[1], attributes: match[2] }));
};
/* The seven values of an old-method rule as text, in the card's order. */
const RULE_FIELDS = ['Rule', 'Min Kitty share %', 'Bill value from', 'Gold Plain bill ₹', 'Antique bill ₹', 'Diamond bill ₹', 'Others items'];
/* The six of the new method as a multiple (spec 13.4): as text, the values of a rule saved as one. Until
   10-Oct-2026 afternoon they were the form's fields too. */
const UPSELL_FIELDS = ['Rule', 'Min bill ÷ SLS', 'Gold Plain bill ₹', 'Antique bill ₹', 'Diamond bill ₹', 'Others items'];
/* The six of the new method as an upsell % (spec 14.6): the form's fields and, as text, such a rule's values. */
const PCT_FIELDS = ['Rule', 'Min upsell %', 'Gold Plain bill ₹', 'Antique bill ₹', 'Diamond bill ₹', 'Others items'];
/* What a reader sees of a piece of markup: its text, with the escapes React writes undone. Bold and
   italic leave nothing behind (a word in bold still touches the bracket after it); any other tag is a break. */
const shownText = (html) => html.replace(/<\/?(?:strong|em|span)\b[^>]*>/g, '').replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
/* The "Rule and amounts" card of a drawn page (the whole <article>, its classes included), its sentence,
   and the section's help as text. */
const ruleCard = (page) => {
    const from = page.cards.lastIndexOf('<article', page.cards.indexOf('id="tgs-inc-bill-rule"'));
    const mix = page.cards.indexOf('id="tgs-inc-bill-mix"');
    return page.cards.slice(from, mix < 0 ? undefined : page.cards.lastIndexOf('<article', mix));
};
const ruleSentence = (page) => shownText(/<p class="tgs-sentence">([\s\S]*?)<\/p>/.exec(ruleCard(page))?.[1] || '');
const billHelp = (page) => shownText(/<details class="rso-incentive-help"><summary>How Kitty on bill works<\/summary>([\s\S]*?)<\/details>/.exec(page.section)?.[1] || '');
const fieldLabels = (card) => [...card.matchAll(/<label class="ax-field-label"[^>]*>([^<]*)<\/label>/g)].map((match) => match[1]);
const readLabels = (card) => [...card.matchAll(/<span class="tgs-read__label">([^<]*)<\/span>/g)].map((match) => match[1]);

test('section 12 on screen: as text, "Bill value from" reads the rule\'s base, the sentence and the tile name it, and nobody but a Super admin who is editing gets the select', async () => {
    const cases = [
        [storedOn('mrp_with_tax'), 'mrp_with_tax'],
        [storedOn('final_price_with_tax'), 'final_price_with_tax'],
        /* Saved before the choice existed, or holding a value the API does not store: the final sale price, as it is paid. */
        [savedRule(), 'final_price_with_tax'],
        [storedOn('mrp'), 'final_price_with_tax'],
    ];
    for (const [kittyBill, base] of cases) {
        for (const viewer of [{ role: 'super_admin' }, { role: 'admin' }, { role: 'admin', editing: true }]) {
            const at = `${viewer.role}${viewer.editing ? ' while editing' : ''}, stored base ${JSON.stringify(kittyBill.base)}`;
            const page = await openScreen({ ...viewer, kittyBill });
            assert.equal(page.editing, viewer.editing === true, at);
            const card = ruleCard(page);
            /* Seven values in the card's one grid, the new one third, each one ordinary cell like the fields:
               the new value does not span the row. */
            assert.equal(occurrences(card, '<div class="tgs-fields">'), 1, at);
            assert.deepEqual(readLabels(card), RULE_FIELDS, at);
            assert.deepEqual(gridCells(card), RULE_FIELDS.map(() => ({ classes: TEXT_CELL, attributes: '' })), at);
            assert.ok(card.includes(`<div class="tgs-read"><span class="tgs-read__label">Bill value from</span><span class="tgs-read__value">${BASE_LABEL[base]}</span></div>`), at);
            assert.equal(occurrences(card, 'ax-field-span'), 0, at);
            assert.doesNotMatch(card, new RegExp(REPORT_COLUMNS.join('|')), at);
            /* Text only: an admin has no field here even while the rest of the page is being edited. */
            assert.doesNotMatch(page.section, /<input|<button|role="combobox"/, at);
            assert.equal(page.selects.some((select) => select.name === 'Bill value from'), false, at);
            assert.equal(occurrences(page.html, BILL_NOTE), viewer.role === 'admin' ? 1 : 0, at);
            /* savedRule() is On at 60%. */
            assert.equal(ruleSentence(page), `A bill earns a flat amount when Kitty (SLS + Draw discount) is 60% or more of ${BASE_OF[base]}.`, at);
            assert.deepEqual(page.tile, { value: 'On', missing: false, caption: `≥ 60% of ${BASE_TILE[base]}` }, at);
        }
    }
    /* What the owner's screen shows right after this release, before anything is chosen: October's rule,
       still Off, on the final sale price, with the rate table exactly as it was saved. */
    for (const role of ['super_admin', 'admin']) {
        const live = await openScreen({ role, kittyBill: liveOctoberRule() });
        assert.equal(ruleSentence(live), BILL_OFF, role);
        assert.ok(ruleCard(live).includes('<div class="tgs-read"><span class="tgs-read__label">Bill value from</span><span class="tgs-read__value">Final price with tax</span></div>'), role);
        assert.deepEqual(live.tile, { value: 'Off', missing: false, caption: null }, role);
        for (const [items, paidAs] of [['Diamond + Antique', 'Antique · ₹50'], ['Gold Plain + Antique', 'Gold Plain · ₹25'], ['Gold Plain + Diamond + Antique', 'Gold Plain · ₹25'], ['Gold Plain + Diamond', 'Gold Plain · ₹25']]) {
            assert.ok(live.cards.includes(`<th scope="row" class="tgs-tiers__head">${items}</th><td data-label="Paid as" class="tgs-tiers__fig">${paidAs}</td>`), `${role}: ${items}`);
        }
    }
});

test('section 12 on screen: the two rule sentences and the tile caption, word for word on both bases', async () => {
    const sentences = {
        mrp_with_tax: [
            "A bill earns a flat amount when Kitty (SLS + Draw discount) is 50% or more of the bill's MRP (with tax).",
            "A bill earns a flat amount when Kitty (SLS + Draw discount) reaches the minimum share of the bill's MRP (with tax); that share is not set.",
            '≥ 50% of MRP',
        ],
        final_price_with_tax: [
            "A bill earns a flat amount when Kitty (SLS + Draw discount) is 50% or more of the bill's final sale price (with tax).",
            "A bill earns a flat amount when Kitty (SLS + Draw discount) reaches the minimum share of the bill's final sale price (with tax); that share is not set.",
            '≥ 50% of final price',
        ],
    };
    assert.deepEqual(Object.keys(sentences), KITTY_BILL_BASES);
    for (const base of KITTY_BILL_BASES) {
        const [withShare, withoutShare, caption] = sentences[base];
        const rule = { ...OCTOBER_RULE, enabled: true, base };
        for (const role of ['super_admin', 'admin']) {
            const on = await openScreen({ role, kittyBill: rule });
            assert.equal(ruleSentence(on), withShare, `${role} ${base}`);
            assert.deepEqual(on.tile, { value: 'On', missing: false, caption }, `${role} ${base}`);
            /* A share with decimals is shown as saved, on the same words. */
            const decimal = await openScreen({ role, kittyBill: { ...rule, min_share_pct: '62.50' } });
            assert.equal(ruleSentence(decimal), withShare.replace('50%', '62.5%'), `${role} ${base}`);
            assert.deepEqual(decimal.tile, { value: 'On', missing: false, caption: caption.replace('50%', '62.5%') }, `${role} ${base}`);
        }
        /* On, with no share stored (only an older or hand-edited row; an admin's page draws it as it is). */
        const unset = await openScreen({ role: 'admin', kittyBill: { ...rule, min_share_pct: null } });
        assert.equal(ruleSentence(unset), withoutShare, base);
        assert.deepEqual(unset.tile, { value: 'On', missing: false, caption: 'Min share not set' }, base);
        /* Off: the sentence names no price and the tile has no caption; the rule's base is still shown with its other values. */
        const off = await openScreen({ role: 'admin', kittyBill: { ...rule, enabled: false } });
        assert.equal(ruleSentence(off), BILL_OFF, base);
        assert.deepEqual(off.tile, { value: 'Off', missing: false, caption: null }, base);
        assert.ok(ruleCard(off).includes(`<span class="tgs-read__label">Bill value from</span><span class="tgs-read__value">${BASE_LABEL[base]}</span>`), base);
    }
    /* The released words named no price ("of the bill value", "of bill"): neither sentence nor caption says them now. */
    const page = fs.readFileSync(new URL('../src/pages/targets/SetRsoIncentive.jsx', import.meta.url), 'utf8');
    assert.doesNotMatch(page, /or more of the bill value\.|minimum share of the bill value;|% of bill`/);
});

test('section 12 on screen: with no rule there is no "Bill value from" to read, and the pre-fill has none either, not even as a Super admin\'s field', async () => {
    /* Neither option's label, neither report column, and no row-spanning field: nothing of a base. */
    const anyBase = /MRP with tax|Final price with tax|MRPWITHTAX|FINALSALEPRICEWITHTAX|ax-field-span/;
    for (const label of Object.values(BASE_LABEL)) assert.match(label, anyBase);
    /* An admin, reading or editing: "Not set up", and nothing of a rule nobody saved. */
    for (const editing of [false, true]) {
        const admin = await openScreen({ role: 'admin', kittyBill: null, editing });
        assert.ok(ruleCard(admin).includes(`<p class="tgs-sentence">${BILL_NOT_SET_UP}</p>`));
        assert.equal(admin.cards.includes('Bill value from'), false);
        assert.doesNotMatch(admin.cards, anyBase);
        assert.deepEqual(admin.tile, { value: 'Not set', missing: true, caption: null });
    }
    /* A Super admin in read mode: Off, and the pre-fill is not shown as though it were saved. */
    const read = await openScreen({ role: 'super_admin', kittyBill: null });
    assert.equal(ruleSentence(read), BILL_OFF);
    assert.equal(read.cards.includes('Bill value from'), false);
    assert.doesNotMatch(read.cards, anyBase);
    assert.deepEqual(read.tile, { value: 'Off', missing: false, caption: null });
    /* The same Super admin editing (changed by spec section 13: the released form had the select here, holding
       MRP with tax). The pre-fill is on the new method, which has no base: nothing of one, as a field or as text. */
    const edit = await openScreen({ role: 'super_admin', kittyBill: null, editing: true });
    assert.equal(edit.cards.includes('Bill value from'), false);
    assert.doesNotMatch(edit.cards, anyBase);
    assert.equal(edit.selects.some((select) => select.name === 'Bill value from'), false);
    assert.deepEqual(edit.tile, { value: 'Off', missing: false, caption: null });
    /* A stored rule with nothing but its switch: every missing figure is a word, and its bill value is the
       final sale price, never blank: that is what a rule without a base is paid on. */
    const bare = await openScreen({ role: 'admin', kittyBill: { enabled: false } });
    assert.ok(ruleCard(bare).includes(`<span class="tgs-read__label">Bill value from</span><span class="tgs-read__value">${BASE_LABEL.final_price_with_tax}</span>`));
    assert.equal(occurrences(ruleCard(bare), '>Not set</span>'), 5);
});

/* ─── Spec section 13 on screen (owner 10-Oct-2026 midday) ──────────────────
   The form is the new method's: six fields, "Min bill ÷ SLS" where "Min Kitty
   share %" and "Bill value from" were. As text the section shows what is
   STORED: a new-method rule with its sentence and its six values, and an
   old-method rule exactly as it always read (the tests of sections 6 and 12
   above, kept as they were) under one note that says so. Pressing Edit turns
   a Super admin's draft into a new-method rule; on a month stored on the old
   method that is an unsaved change at once, and the note then says what
   saving does.
   Since 10-Oct-2026 afternoon (spec section 14, 14.6) the form's second field
   is "Min upsell %", with the owner's formula as its help line, and Edit turns
   the draft into a rule by upsell %. As text there are three read modes: a
   rule by upsell % (its sentence, "Min upsell %" with a % sign, the caption
   "Upsell ≥ n%"); a rule saved as a multiple, exactly as the release of
   midday showed it, under ONE new note; an old-method rule, exactly as
   released, under its released note. While a Super admin edits a month in
   either older shape, the note says what saving stores. */
const OLD_METHOD_NOTE = "This month's rule is still on the old method (Kitty discount as a share of the bill). A Super admin moves it to the new method by opening Edit and saving.";
/* The ONE note a month saved as a multiple gains (spec 14.6), with the multiple as the screen shows it; a rule
   that holds no multiple reads a word there (the builder's wording: the spec gives the sentence for a number). */
const MULTIPLE_NOTE = (multiple) => `This month's rule is saved as a multiple of the SLS amount (${multiple == null ? 'multiple not set' : `bill ≥ ${multiple} × SLS`}). A Super admin stores it as an upsell % by opening Edit and saving.`;
/* What a Super admin reads while editing a month stored in either older shape (spec 14.6, to the letter). It
   replaces the released "Saving moves this month's rule to the new method: …" of spec 13.4. */
const STORES_NOTE = 'Saving stores this month\'s rule as an upsell %: (Invoice_Amt − SLS) ÷ Invoice_Amt must be at least "Min upsell %".';
/* The help line under "Min upsell %": the owner's own formula with the report's column names, the minus sign
   U+2212 and the division sign U+00F7 (spec 14.6). */
const UPSELL_HELP = '(Invoice_Amt − SLS) ÷ Invoice_Amt';
const UPSELL_SENTENCE = (multiple) => `A bill earns a flat amount when its invoice amount is ${multiple} times the SLS amount paid on it, or more.`;
const PCT_SENTENCE = (pct) => `A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, is ${pct}% or more.`;
const MIX_LABEL = {
    gold_plain: 'Gold Plain only', diamond: 'Diamond only', antique: 'Antique only', 'gold_plain+diamond': 'Gold Plain + Diamond',
    'diamond+antique': 'Diamond + Antique', 'gold_plain+antique': 'Gold Plain + Antique', 'gold_plain+diamond+antique': 'Gold Plain + Diamond + Antique',
};
/* A piece of text as React writes it into markup. */
const asMarkup = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
/* The notes of the section, as read: its paragraphs above the grid of the two cards. Nothing else sits there. */
const notesAbove = (page) => {
    const above = page.cards.slice(0, page.cards.indexOf('<div class="tgs-grid'));
    assert.equal(above.replace(/<p class="tgs-note">[^<]*<\/p>/g, ''), 'class="ax-section-body">', 'above the cards there are notes in the page\'s note style and nothing else');
    return [...above.matchAll(/<p class="tgs-note">([^<]*)<\/p>/g)].map((match) => shownText(match[1]));
};
/* The figures of the form, as the page holds them: the upsell % and the three amounts. */
const billFigures = (page) => page.inputs.filter((input) => String(input.id).startsWith('inc-bill-')).map((input) => [input.id, input.value]);
const paidAs = (page) => page.selects.filter((select) => select.name.endsWith(' paid as')).map((select) => [select.name, select.value]);
const tableOf = (mix) => KITTY_BILL_MIXES.map((key) => [`${MIX_LABEL[key]} paid as`, mix[key]]);

/* Changed by spec section 14 (14.6): the form's second field is "Min upsell %" where the released form had "Min
   bill ÷ SLS". Its place in the grid, its component and its options are the released field's, which is what
   keeps the row of controls as it was; its id, its label, its help line and what it holds are new. The cases
   gain the months saved as a multiple: 50 in the field at exactly 2, a blank field at any other multiple. */
test('section 13 on screen: editing, a Super admin gets six fields in the card\'s one grid, "Min upsell %" second and built like the card\'s other number field; "Min bill ÷ SLS", "Min Kitty share %" and "Bill value from" are gone', async () => {
    const on = ['On', 'on'], off = ['Off', 'off'];
    const counted = ['Count as Gold Plain', 'gold_plain'], ignored = ['Not counted', 'ignore'];
    /* [what the month holds, the stored rule, the % in the field ('' is a blank field), Rule, the three amounts, Others items, the rate table, stored in an older shape] */
    const cases = [
        ['an old-method rule with no base', savedRule(), 50, on, [30, 75, 150], counted, savedRule().mix, true],
        ['an old-method rule on MRP', storedOn('mrp_with_tax'), 50, on, [30, 75, 150], counted, savedRule().mix, true],
        ['an old-method rule on the final sale price', storedOn('final_price_with_tax'), 50, on, [30, 75, 150], counted, savedRule().mix, true],
        ['an old-method rule, Off, with the October figures', structuredClone(OCTOBER_RULE), 50, off, [25, 50, 100], ignored, OCTOBER_RULE.mix, true],
        ['the rule live on 10-Oct-2026 (old method, Off, no base, its own rate table)', liveOctoberRule(), 50, off, [25, 50, 100], ignored, liveOctoberRule().mix, true],
        ['a rule saved as a multiple of 2', structuredClone(SAVED_RULE_CONVERTED), 50, on, [30, 75, 150], counted, SAVED_RULE_CONVERTED.mix, true],
        ['a rule saved as a multiple of 2, Off (the pre-fill of the release of midday)', structuredClone(UPSELL_PREFILL), 50, off, [25, 50, 100], ignored, UPSELL_PREFILL.mix, true],
        ['a rule saved as a multiple of 2.5', upsellRule(), '', on, [30, 75, 150], counted, upsellRule().mix, true],
        ['a rule saved as a multiple of 3, Off', { ...upsellRule(), enabled: false, min_multiple: 3 }, '', off, [30, 75, 150], counted, upsellRule().mix, true],
        ['a rule by upsell %', pctRule(), 60, on, [30, 75, 150], counted, pctRule().mix, false],
        ['a rule by upsell %, Off, at 33.33', { ...pctRule(), enabled: false, min_upsell_pct: 33.33 }, 33.33, off, [30, 75, 150], counted, pctRule().mix, false],
        ['a month with no rule: the pre-fill', null, 50, off, [25, 50, 100], ignored, PCT_PREFILL.mix, false],
    ];
    for (const [name, kittyBill, pct, rule, amounts, others, mix, storedOlder] of cases) {
        const page = await openScreen({ role: 'super_admin', kittyBill, editing: true });
        assert.equal(page.editing, true, name);
        const card = ruleCard(page);
        /* Six fields in the card's one grid, every one with its label, in the order of spec 14.6. */
        assert.equal(occurrences(card, '<div class="tgs-fields">'), 1, name);
        assert.deepEqual(fieldLabels(card), PCT_FIELDS, name);
        assert.deepEqual(fieldLabels(card), ['Rule', 'Min upsell %', 'Gold Plain bill ₹', 'Antique bill ₹', 'Diamond bill ₹', 'Others items'], name);
        assert.equal((card.match(/<div class="ax-field(?: [^"]*)?">/g) || []).length, 6, `${name}: a field without a label`);
        /* Each of the six is one ordinary cell: the two selects carry one class list, the four number fields
           another, and no tag carries anything more. None spans the row, so three columns are two full rows
           of three: [Rule | Min upsell % | Gold Plain bill ₹] [Antique bill ₹ | Diamond bill ₹ | Others items]. */
        assert.deepEqual(gridCells(card), [SELECT_CELL, NUMBER_CELL, NUMBER_CELL, NUMBER_CELL, NUMBER_CELL, SELECT_CELL]
            .map((classes) => ({ classes, attributes: '' })), name);
        assert.equal(occurrences(card, 'ax-field-span'), 0, `${name}: no field of the card spans the row`);
        /* "Min upsell %" as drawn: its label, a number input holding the %, and its one help line under the
           control, which describes it. */
        const field = /<div class="(ax-field[^"]*)"><label class="ax-field-label" for="inc-bill-upsell">([^<]*)<\/label><input id="inc-bill-upsell"([^>]*)\/><div class="ax-field-help" id="inc-bill-upsell-help">([^<]*)<\/div><\/div>/.exec(card);
        assert.ok(field, `${name}: the Min upsell % field is drawn`);
        assert.equal(field[1], NUMBER_CELL, name);
        assert.equal(field[2], 'Min upsell %', name);
        assert.equal(field[4], UPSELL_HELP, name);
        assert.ok(field[3].includes(' type="number"') && field[3].includes(' step="any"'), `${name}: a number field that takes decimals`);
        assert.ok(field[3].includes(' aria-describedby="inc-bill-upsell-help"'), `${name}: the help line describes the field`);
        assert.ok(field[3].includes(` value="${pct}"`), `${name}: ${field[3]}`);
        /* A blank field shows the placeholder's word: never a 0, and never a figure worked out from the multiple. */
        assert.ok(field[3].includes(' placeholder="Not set"'), name);
        assert.equal(field[3].includes(' disabled'), false, `${name}: the field can be typed in`);
        /* Built like the card's other number field that has a help line, "Gold Plain bill ₹": the same markup
           but for the id, the label, the value and the words of the help line. */
        const shapeOf = (id) => {
            const found = new RegExp(`<div class="ax-field"><label class="ax-field-label" for="${id}">[^<]*</label><input id="${id}"[^>]*/><div class="ax-field-help" id="${id}-help">[^<]*</div></div>`).exec(card)?.[0];
            assert.ok(found, `${name}: #${id} with its help line`);
            return found.replaceAll(id, 'ID').replace(/>[^<]*<\/label>/, '>LABEL</label>').replace(/ value="[^"]*"/, ' value="VALUE"').replace(/>[^<]*<\/div><\/div>$/, '>HELP</div></div>');
        };
        assert.equal(shapeOf('inc-bill-upsell'), shapeOf('inc-bill-amount-gold_plain'), name);
        assert.ok(card.includes('<div class="ax-field-help" id="inc-bill-amount-gold_plain-help">Also any other bill</div>'), name);
        assert.equal(occurrences(card, 'class="ax-field-help"'), 2, `${name}: the card's two help lines and no third`);
        /* Gone from the form, as a field, as text and as an id: the old method's two (spec 13.4) and the
           multiple with its help line (spec 14.6). */
        assert.doesNotMatch(card, /Min Kitty share %|Bill value from|inc-bill-share|MRP with tax|Final price with tax/, name);
        assert.doesNotMatch(card, /Min bill ÷ SLS|inc-bill-multiple|Invoice amount ÷ SLS paid/, name);
        assert.equal(page.selects.some((select) => select.name === 'Bill value from'), false, name);
        assert.equal(page.inputs.some((input) => input.id === 'inc-bill-share' || input.id === 'inc-bill-multiple'), false, name);
        /* What the form holds: the %, and the owner's own switch, amounts, Others choice and rate table. */
        assert.deepEqual(billFigures(page).map(([id, value]) => [id, value === '' ? '' : Number(value)]), [['inc-bill-upsell', pct],
            ['inc-bill-amount-gold_plain', amounts[0]], ['inc-bill-amount-antique', amounts[1]], ['inc-bill-amount-diamond', amounts[2]]], name);
        assert.match(card, new RegExp(`role="combobox"[^>]*aria-label="Rule"[^>]*><span class="ax-select-value">${rule[0]}</span>`), name);
        assert.match(card, new RegExp(`role="combobox"[^>]*aria-label="Others items"[^>]*><span class="ax-select-value">${others[0]}</span>`), name);
        const ruleSelect = page.selects.find((select) => select.name === 'Rule');
        const othersSelect = page.selects.find((select) => select.name === 'Others items');
        assert.deepEqual([ruleSelect.value, ruleSelect.options], [rule[1], [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]], name);
        assert.deepEqual([othersSelect.value, othersSelect.options], [others[1], [{ value: 'ignore', label: 'Not counted' }, { value: 'gold_plain', label: 'Count as Gold Plain' }]], name);
        assert.deepEqual(paidAs(page), tableOf(mix), name);
        /* The tile follows the form; a blank % is a word there too. */
        assert.deepEqual(page.tile, { value: rule[0], missing: false, caption: rule[0] !== 'On' ? null : pct === '' ? 'Upsell % not set' : `Upsell ≥ ${pct}%` }, name);
        /* A month stored in an older shape (the old method, or a multiple): the draft is already a different
           rule, so the rule card is marked edited and the page has unsaved changes, under the note that says
           what saving stores. The rate table was not touched. Any other month: nothing is edited and there is
           no note. */
        if (storedOlder) {
            assert.match(card, /^<article class="tgs-card is-edited[ "]/, name);
            assert.ok(card.includes('Edited · not saved'), name);
            assert.equal(occurrences(page.cards, 'is-edited'), 1, name);
            assert.ok(page.html.includes('Unsaved incentive changes'), name);
            assert.deepEqual(notesAbove(page), [STORES_NOTE], name);
        } else {
            assert.doesNotMatch(page.cards, /is-edited|Edited/, name);
            assert.equal(page.html.includes('Unsaved incentive changes'), false, name);
            assert.ok(page.html.includes('Reviewing saved configuration'), name);
            assert.deepEqual(notesAbove(page), [], name);
        }
        assert.doesNotMatch(card, /undefined|NaN|\[object/, name);
    }
});

/* A server render cannot be typed in, so the field's own onChange (the page's handler, kept by the Fields
   stand-in) is called and the page drawn again, as a browser would after the keystroke.
   Changed by spec section 14: the field typed in is "Min upsell %" and the tile reads "Upsell ≥ n%"; the
   released test typed a multiple. Its last part is new: a month saved at another multiple than 2. */
test('section 13 on screen: typing another upsell % is an unsaved change of the rule card and the tile follows it at once; blank, the tile says so in words', async () => {
    const page = await openScreen({ role: 'super_admin', kittyBill: pctRule(), editing: true });   // On, 60%
    const others = (drawn) => [billFigures(drawn).filter(([id]) => id !== 'inc-bill-upsell'), drawn.selects.map((select) => [select.name, select.value])];
    assert.doesNotMatch(page.cards, /is-edited|Edited/);
    assert.equal(page.html.includes('Unsaved incentive changes'), false);
    assert.deepEqual(page.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 60%' });

    const seventy = page.type('inc-bill-upsell', '70');
    assert.match(ruleCard(seventy), /<input id="inc-bill-upsell"[^>]* value="70"\/>/);
    assert.match(ruleCard(seventy), /^<article class="tgs-card is-edited[ "]/);
    assert.ok(ruleCard(seventy).includes('Edited · not saved'));
    assert.equal(occurrences(seventy.cards, 'is-edited'), 1, 'the rate table was not touched');
    assert.ok(seventy.html.includes('Unsaved incentive changes'));
    assert.deepEqual(seventy.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 70%' });
    /* Nothing else of the page moved: the amounts and every select are as they were. */
    assert.deepEqual(others(seventy), others(page));
    /* The month is already stored by upsell %: no note comes with the change. */
    assert.deepEqual(notesAbove(seventy), []);

    /* A % with decimals reads as typed, never rounded. */
    const decimal = seventy.type('inc-bill-upsell', '33.33');
    assert.deepEqual(decimal.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 33.33%' });
    /* Blank: the field shows its placeholder and the tile a word, never 0 (the save then asks for the figure). */
    const blank = decimal.type('inc-bill-upsell', '');
    assert.match(ruleCard(blank), /<input id="inc-bill-upsell"[^>]* placeholder="Not set"[^>]* value=""\/>/);
    assert.deepEqual(blank.tile, { value: 'On', missing: false, caption: 'Upsell % not set' });
    assert.ok(blank.html.includes('Unsaved incentive changes'));

    /* Typing the saved figure again leaves nothing to save. */
    const back = blank.type('inc-bill-upsell', '60.00');
    assert.doesNotMatch(back.cards, /is-edited|Edited/);
    assert.equal(back.html.includes('Unsaved incentive changes'), false);
    assert.deepEqual(back.tile, page.tile);

    /* Switched off, the tile names no %. */
    back.selects.find((select) => select.name === 'Rule').onChange('off');
    const off = back.redraw();
    assert.deepEqual(off.tile, { value: 'Off', missing: false, caption: null });
    assert.match(ruleCard(off), /^<article class="tgs-card is-edited is-off"/);
    assert.match(ruleCard(off), /<input id="inc-bill-upsell"[^>]* value="60.00"\/>/, 'its figures stay in the form');

    /* A month saved at another multiple than 2 opens with the field blank (spec 14.6): nothing is put into it for
       the Super admin. Typed, the tile follows; the note still says what saving stores, and the card is still
       edited, because the stored rule is a multiple whatever is typed. */
    const blankFirst = await openScreen({ role: 'super_admin', kittyBill: upsellRule(), editing: true });   // stored: 2.5 times
    assert.match(ruleCard(blankFirst), /<input id="inc-bill-upsell"[^>]* placeholder="Not set"[^>]* value=""\/>/);
    assert.deepEqual(blankFirst.tile, { value: 'On', missing: false, caption: 'Upsell % not set' });
    assert.deepEqual(notesAbove(blankFirst), [STORES_NOTE]);
    const typed = blankFirst.type('inc-bill-upsell', '55');
    assert.match(ruleCard(typed), /<input id="inc-bill-upsell"[^>]* value="55"\/>/);
    assert.deepEqual(typed.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 55%' });
    assert.deepEqual(notesAbove(typed), [STORES_NOTE]);
    assert.match(ruleCard(typed), /^<article class="tgs-card is-edited[ "]/);
    assert.ok(typed.html.includes('Unsaved incentive changes'));
    assert.deepEqual(others(typed), others(blankFirst));
});

test('section 13 on screen: as text, a new-method rule reads its sentence, its six values and the tile caption "Bill ≥ n × SLS", to whoever reads it', async () => {
    const viewers = [{ role: 'super_admin' }, { role: 'admin' }, { role: 'admin', editing: true }];
    const read = (label, value) => `<div class="tgs-read"><span class="tgs-read__label">${label}</span><span class="tgs-read__value">${value}</span></div>`;
    for (const viewer of viewers) {
        const at = `${viewer.role}${viewer.editing ? ' while editing the page' : ''}`;
        /* upsellRule(): On, the multiple stored as '2.50', ₹30 / ₹75 / ₹150, Gold Plain + Diamond paid as Diamond, others counted. */
        const page = await openScreen({ ...viewer, kittyBill: upsellRule() });
        assert.equal(page.editing, viewer.editing === true, at);
        const card = ruleCard(page);
        assert.equal(ruleSentence(page), UPSELL_SENTENCE('2.5'), at);
        /* Six values in the card's one grid, in the form's order, each one ordinary cell. */
        assert.equal(occurrences(card, '<div class="tgs-fields">'), 1, at);
        assert.deepEqual(readLabels(card), UPSELL_FIELDS, at);
        assert.deepEqual(gridCells(card), UPSELL_FIELDS.map(() => ({ classes: TEXT_CELL, attributes: '' })), at);
        assert.ok(card.includes(read('Rule', 'On')), at);
        /* "Min bill ÷ SLS": the number as saved, with no unit of its own. */
        assert.ok(card.includes(read('Min bill ÷ SLS', '<span id="inc-bill-multiple">2.5</span>')), at);
        for (const [rate, label, amount] of [['gold_plain', 'Gold Plain', '₹30'], ['antique', 'Antique', '₹75'], ['diamond', 'Diamond', '₹150']]) {
            assert.ok(card.includes(read(`${label} bill ₹`, `<span id="inc-bill-amount-${rate}">${amount}</span>`)), `${at}: ${rate}`);
        }
        assert.ok(card.includes(read('Others items', 'Count as Gold Plain')), at);
        /* The rate table as text, as for any rule the API sent. */
        assert.ok(page.cards.includes('<table class="tgs-tiers tgs-tiers--read tgs-tiers--keep">'), at);
        assert.ok(page.cards.includes('<th scope="row" class="tgs-tiers__head">Gold Plain + Diamond</th><td data-label="Paid as" class="tgs-tiers__fig">Diamond · ₹150</td>'), at);
        assert.equal(occurrences(page.cards, '<td data-label="Paid as" class="tgs-tiers__fig">'), 7, at);
        /* Nothing of the old method: no share, no "Bill value from", none of its words. */
        assert.doesNotMatch(page.cards, /Min Kitty share|Bill value from|inc-bill-share|MRP|inal price|final sale price|Draw discount|old method/, at);
        /* Text only. Changed by spec section 14 (14.6): a rule saved as a multiple reads exactly as it did, plus
           ONE note above the cards that says so; an admin reads it after the note they always read. The
           released page had no note for such a month. */
        assert.doesNotMatch(page.section, /<input|<button|role="combobox"/, at);
        assert.deepEqual(notesAbove(page), viewer.role === 'admin' ? [BILL_NOTE, MULTIPLE_NOTE('2.5')] : [MULTIPLE_NOTE('2.5')], at);
        assert.deepEqual(page.tile, { value: 'On', missing: false, caption: 'Bill ≥ 2.5 × SLS' }, at);
        assert.doesNotMatch(page.cards, /is-edited|Edited|undefined|NaN|\[object/, at);
    }

    /* The owner's own value, a whole number: "2 times", "2", "Bill ≥ 2 × SLS". */
    for (const role of ['super_admin', 'admin']) {
        const two = await openScreen({ role, kittyBill: { ...structuredClone(UPSELL_PREFILL), enabled: true } });
        assert.equal(ruleSentence(two), UPSELL_SENTENCE('2'), role);
        assert.equal(ruleSentence(two), 'A bill earns a flat amount when its invoice amount is 2 times the SLS amount paid on it, or more.', role);
        assert.ok(ruleCard(two).includes(read('Min bill ÷ SLS', '<span id="inc-bill-multiple">2</span>')), role);
        assert.deepEqual(two.tile, { value: 'On', missing: false, caption: 'Bill ≥ 2 × SLS' }, role);
        /* Off: the Off sentence, no caption on the tile, the sunken card; its saved values are still shown. */
        const off = await openScreen({ role, kittyBill: structuredClone(UPSELL_PREFILL) });
        assert.equal(ruleSentence(off), BILL_OFF, role);
        assert.deepEqual(readLabels(ruleCard(off)), UPSELL_FIELDS, role);
        assert.ok(ruleCard(off).includes(read('Rule', 'Off')) && ruleCard(off).includes(read('Min bill ÷ SLS', '<span id="inc-bill-multiple">2</span>')), role);
        assert.match(ruleCard(off), /^<article class="tgs-card  is-off"/, role);
        assert.deepEqual(off.tile, { value: 'Off', missing: false, caption: null }, role);
    }

    /* A stored new-method rule the screen cannot fully read (no form of this page saves one): an admin's page
       still draws, every gap a word. On with no multiple says so in the sentence, in the value and on the tile. */
    for (const editing of [false, true]) {
        const gaps = await openScreen({ role: 'admin', kittyBill: { enabled: true, method: 'sls_upsell', amount_gold_plain: 25, mix: { diamond: 'platinum' } }, editing });
        assert.equal(ruleSentence(gaps), 'A bill earns a flat amount when its invoice amount reaches the minimum multiple of the SLS amount paid on it; that multiple is not set.');
        assert.deepEqual(readLabels(ruleCard(gaps)), UPSELL_FIELDS);
        assert.ok(ruleCard(gaps).includes('<span class="tgs-read__value is-missing"><span id="inc-bill-multiple">Not set</span></span>'));
        assert.ok(ruleCard(gaps).includes('<span id="inc-bill-amount-gold_plain">₹25</span>'));
        assert.equal(occurrences(ruleCard(gaps), '>Not set</span>'), 4, 'the multiple, two amounts and Others items');
        assert.deepEqual(gaps.tile, { value: 'On', missing: false, caption: 'Multiple not set' });
        assert.ok(gaps.cards.includes('<td data-label="Paid as" class="tgs-tiers__fig">platinum · amount not set</td>'));
        assert.doesNotMatch(gaps.cards, /₹0(?![\d,.])|undefined|null|NaN|\[object/);
        /* Changed by spec section 14: the one new note, and with no multiple stored it names none. */
        assert.deepEqual(notesAbove(gaps), [BILL_NOTE, MULTIPLE_NOTE(null)]);
        assert.equal(MULTIPLE_NOTE(null), "This month's rule is saved as a multiple of the SLS amount (multiple not set). A Super admin stores it as an upsell % by opening Edit and saving.");
    }
});

/* The third read mode (spec 14.6): what this screen saves. The two older shapes read as released: the test above
   for a rule saved as a multiple, the tests of sections 6 and 12 for an old-method rule. */
test('section 14 on screen: as text, a rule by upsell % reads its sentence, its six values with "Min upsell %" as a %, and the tile caption "Upsell ≥ n%", to whoever reads it', async () => {
    const viewers = [{ role: 'super_admin' }, { role: 'admin' }, { role: 'admin', editing: true }];
    const read = (label, value) => `<div class="tgs-read"><span class="tgs-read__label">${label}</span><span class="tgs-read__value">${value}</span></div>`;
    for (const viewer of viewers) {
        const at = `${viewer.role}${viewer.editing ? ' while editing the page' : ''}`;
        /* pctRule(): On, the % stored as '60.00', ₹30 / ₹75 / ₹150, Gold Plain + Diamond paid as Diamond, others counted. */
        const page = await openScreen({ ...viewer, kittyBill: pctRule() });
        assert.equal(page.editing, viewer.editing === true, at);
        const card = ruleCard(page);
        assert.equal(ruleSentence(page), PCT_SENTENCE('60'), at);
        /* Spec 14.6, to the letter. */
        assert.equal(ruleSentence(page), 'A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, is 60% or more.', at);
        /* Six values in the card's one grid, in the form's order, each one ordinary cell. */
        assert.equal(occurrences(card, '<div class="tgs-fields">'), 1, at);
        assert.deepEqual(readLabels(card), PCT_FIELDS, at);
        assert.deepEqual(gridCells(card), PCT_FIELDS.map(() => ({ classes: TEXT_CELL, attributes: '' })), at);
        assert.ok(card.includes(read('Rule', 'On')), at);
        /* "Min upsell %": the number as saved, with a % sign. */
        assert.ok(card.includes(read('Min upsell %', '<span id="inc-bill-upsell">60%</span>')), at);
        for (const [rate, label, amount] of [['gold_plain', 'Gold Plain', '₹30'], ['antique', 'Antique', '₹75'], ['diamond', 'Diamond', '₹150']]) {
            assert.ok(card.includes(read(`${label} bill ₹`, `<span id="inc-bill-amount-${rate}">${amount}</span>`)), `${at}: ${rate}`);
        }
        assert.ok(card.includes(read('Others items', 'Count as Gold Plain')), at);
        /* The rate table as text, as for any rule the API sent. */
        assert.ok(page.cards.includes('<table class="tgs-tiers tgs-tiers--read tgs-tiers--keep">'), at);
        assert.ok(page.cards.includes('<th scope="row" class="tgs-tiers__head">Gold Plain + Diamond</th><td data-label="Paid as" class="tgs-tiers__fig">Diamond · ₹150</td>'), at);
        assert.equal(occurrences(page.cards, '<td data-label="Paid as" class="tgs-tiers__fig">'), 7, at);
        /* Nothing of the other two shapes: no multiple, no share, no "Bill value from", none of their words. */
        assert.doesNotMatch(page.cards, /Min bill ÷ SLS|inc-bill-multiple|times the SLS amount|× SLS|saved as a multiple/, at);
        assert.doesNotMatch(page.cards, /Min Kitty share|Bill value from|inc-bill-share|MRP|inal price|final sale price|Draw discount|old method/, at);
        /* Text only, and no note about shapes: an admin reads the one note they always read. */
        assert.doesNotMatch(page.section, /<input|<button|role="combobox"/, at);
        assert.deepEqual(notesAbove(page), viewer.role === 'admin' ? [BILL_NOTE] : [], at);
        assert.deepEqual(page.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 60%' }, at);
        assert.doesNotMatch(page.cards, /is-edited|Edited|undefined|NaN|\[object/, at);
    }

    for (const role of ['super_admin', 'admin']) {
        /* The owner's own value: "50% or more", "50%", "Upsell ≥ 50%". */
        const fifty = await openScreen({ role, kittyBill: { ...structuredClone(PCT_PREFILL), enabled: true } });
        assert.equal(ruleSentence(fifty), 'A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, is 50% or more.', role);
        assert.ok(ruleCard(fifty).includes(read('Min upsell %', '<span id="inc-bill-upsell">50%</span>')), role);
        assert.deepEqual(fifty.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 50%' }, role);
        /* A % with decimals is the number as saved, never rounded: 33.33 does not read as 33. */
        const decimal = await openScreen({ role, kittyBill: { ...pctRule(), min_upsell_pct: '33.33' } });
        assert.equal(ruleSentence(decimal), PCT_SENTENCE('33.33'), role);
        assert.ok(ruleCard(decimal).includes('<span id="inc-bill-upsell">33.33%</span>'), role);
        assert.deepEqual(decimal.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 33.33%' }, role);
        /* Off: the Off sentence, no caption on the tile, the sunken card; its saved values are still shown. */
        const off = await openScreen({ role, kittyBill: structuredClone(PCT_PREFILL) });
        assert.equal(ruleSentence(off), BILL_OFF, role);
        assert.deepEqual(readLabels(ruleCard(off)), PCT_FIELDS, role);
        assert.ok(ruleCard(off).includes(read('Rule', 'Off')) && ruleCard(off).includes(read('Min upsell %', '<span id="inc-bill-upsell">50%</span>')), role);
        assert.match(ruleCard(off), /^<article class="tgs-card  is-off"/, role);
        assert.deepEqual(off.tile, { value: 'Off', missing: false, caption: null }, role);
    }

    /* A stored rule by upsell % the screen cannot fully read (no form of this page saves one): an admin's page
       still draws, every gap a word. On with no % says so in the sentence, in the value and on the tile; it is
       never read as a multiple, and no figure is made up for it. */
    for (const editing of [false, true]) {
        const gaps = await openScreen({ role: 'admin', kittyBill: { enabled: true, method: 'sls_upsell', min_upsell_pct: null, amount_gold_plain: 25, mix: { diamond: 'platinum' } }, editing });
        assert.equal(ruleSentence(gaps), 'A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, reaches the minimum upsell %; that % is not set.');
        assert.deepEqual(readLabels(ruleCard(gaps)), PCT_FIELDS);
        assert.ok(ruleCard(gaps).includes('<span class="tgs-read__value is-missing"><span id="inc-bill-upsell">Not set</span></span>'));
        assert.ok(ruleCard(gaps).includes('<span id="inc-bill-amount-gold_plain">₹25</span>'));
        assert.equal(occurrences(ruleCard(gaps), '>Not set</span>'), 4, 'the %, two amounts and Others items');
        assert.deepEqual(gaps.tile, { value: 'On', missing: false, caption: 'Upsell % not set' });
        assert.ok(gaps.cards.includes('<td data-label="Paid as" class="tgs-tiers__fig">platinum · amount not set</td>'));
        assert.doesNotMatch(gaps.cards, /₹0(?![\d,.])|undefined|null|NaN|\[object/);
        assert.deepEqual(notesAbove(gaps), [BILL_NOTE]);
    }

    /* The three read modes side by side: the same switch, amounts and rate table in each stored shape read each
       their own sentence, second value, tile caption and note. A multiple of 2 is never shown as 50%, nor 50% as 2 times. */
    const modes = [
        [savedRule(), "A bill earns a flat amount when Kitty (SLS + Draw discount) is 60% or more of the bill's final sale price (with tax).", RULE_FIELDS, '≥ 60% of final price', [OLD_METHOD_NOTE]],
        [structuredClone(SAVED_RULE_CONVERTED), UPSELL_SENTENCE('2'), UPSELL_FIELDS, 'Bill ≥ 2 × SLS', [MULTIPLE_NOTE('2')]],
        [structuredClone(SAVED_RULE_AS_PCT), PCT_SENTENCE('50'), PCT_FIELDS, 'Upsell ≥ 50%', []],
    ];
    for (const [kittyBill, sentence, labels, caption, notes] of modes) {
        const page = await openScreen({ role: 'super_admin', kittyBill });
        assert.equal(ruleSentence(page), sentence);
        assert.deepEqual(readLabels(ruleCard(page)), labels);
        assert.deepEqual(page.tile, { value: 'On', missing: false, caption });
        assert.deepEqual(notesAbove(page), notes);
    }
});

/* Changed by spec section 14 (14.6): what a Super admin reads while editing such a month is the new sentence
   (STORES_NOTE, where the released page said "Saving moves this month's rule to the new method: …"), and the
   form in front of them has the upsell %'s labels. A month saved as a multiple is no longer a month without a
   note (it has its own: the test after this one), so the months that have neither note are the months by
   upsell % and the months with no rule. What an old-method month reads as text is as released. */
test('section 13 on screen: a month still stored on the old method says so above the cards, and tells a Super admin who is editing what saving does; no other month has either note', async () => {
    const said = (page, note) => occurrences(shownText(page.html), note);
    const olds = [
        ['On, no base', savedRule()], ['On, on MRP', storedOn('mrp_with_tax')], ['Off, the October figures on MRP', structuredClone(OCTOBER_RULE)],
        ['the rule live on 10-Oct-2026', liveOctoberRule()], ['nothing but its switch', { enabled: false }],
    ];
    for (const [name, kittyBill] of olds) {
        /* Whoever reads the section as text: the note, once, in the page's note style, directly above the two
           cards; an admin reads it after the note they always read. The rule itself reads as it always did. */
        for (const viewer of [{ role: 'super_admin' }, { role: 'admin' }, { role: 'admin', editing: true }]) {
            const at = `${name}, ${viewer.role}${viewer.editing ? ' while editing the page' : ''}`;
            const page = await openScreen({ ...viewer, kittyBill });
            assert.deepEqual(notesAbove(page), viewer.role === 'admin' ? [BILL_NOTE, OLD_METHOD_NOTE] : [OLD_METHOD_NOTE], at);
            assert.ok(page.cards.includes(`<p class="tgs-note">${asMarkup(OLD_METHOD_NOTE)}</p><div class="tgs-grid tgs-grid--wide`), at);
            assert.deepEqual([said(page, OLD_METHOD_NOTE), said(page, STORES_NOTE)], [1, 0], at);
            assert.deepEqual(readLabels(ruleCard(page)), RULE_FIELDS, `${at}: its seven values, the old method's`);
            assert.doesNotMatch(page.section, /<input|<button|role="combobox"/, at);
            assert.doesNotMatch(page.cards, /is-edited|Edited/, at);
        }
        /* A Super admin who is editing has the upsell % form in front of them, and the other note. */
        const edit = await openScreen({ role: 'super_admin', kittyBill, editing: true });
        assert.deepEqual(notesAbove(edit), [STORES_NOTE], name);
        assert.ok(edit.cards.includes(`<p class="tgs-note">${asMarkup(STORES_NOTE)}</p><div class="tgs-grid tgs-grid--wide">`), name);
        assert.deepEqual([said(edit, OLD_METHOD_NOTE), said(edit, STORES_NOTE)], [0, 1], name);
        assert.deepEqual(fieldLabels(ruleCard(edit)), PCT_FIELDS, name);
    }
    /* The note names the field by the label the form gives it, and the formula as the field's help line writes it. */
    assert.ok(STORES_NOTE.includes(`"${PCT_FIELDS[1]}"`));
    assert.ok(STORES_NOTE.includes(`${UPSELL_HELP} must be at least`));
    /* A month by upsell %, or with no rule at all: no note about a shape, to anyone, reading or editing. */
    for (const kittyBill of [pctRule(), { ...pctRule(), enabled: false }, structuredClone(PCT_PREFILL), null]) {
        for (const viewer of [{ role: 'super_admin' }, { role: 'super_admin', editing: true }, { role: 'admin' }, { role: 'admin', editing: true }]) {
            const at = `${kittyBill ? 'upsell %' : 'no rule'}, ${viewer.role}${viewer.editing ? ' editing' : ''}`;
            const page = await openScreen({ ...viewer, kittyBill });
            assert.deepEqual(notesAbove(page), viewer.role === 'admin' ? [BILL_NOTE] : [], at);
            assert.deepEqual([said(page, OLD_METHOD_NOTE), said(page, STORES_NOTE), said(page, 'is saved as a multiple of the SLS amount')], [0, 0, 0], at);
        }
    }
});

/* The ONE note a stored shape B gains (spec 14.6). Everything else such a month reads is the released page's:
   the test "as text, a new-method rule reads its sentence, its six values…" above, kept as it was but for this
   note, and the scratch differential against the released page. */
test('section 14 on screen: a month saved as a multiple says so above the cards, naming its multiple, and tells a Super admin who is editing what saving stores', async () => {
    const said = (page, note) => occurrences(shownText(page.html), note);
    /* Spec 14.6, to the letter, at the owner's own multiple. */
    assert.equal(MULTIPLE_NOTE('2'), "This month's rule is saved as a multiple of the SLS amount (bill ≥ 2 × SLS). A Super admin stores it as an upsell % by opening Edit and saving.");
    /* [what the month holds, the stored rule, its multiple as the screen shows it (null: none to name)] */
    const multiples = [
        ['On, 2 times', structuredClone(SAVED_RULE_CONVERTED), '2'],
        ['Off, 2 times (the pre-fill of the release of midday)', structuredClone(UPSELL_PREFILL), '2'],
        ['On, 2.5 times, the multiple as text', upsellRule(), '2.5'],
        ['Off, 3 times', { ...upsellRule(), enabled: false, min_multiple: 3 }, '3'],
        ['On, 12.75 times', { ...upsellRule(), min_multiple: 12.75 }, '12.75'],
        ['On, no multiple stored', { ...upsellRule(), min_multiple: '' }, null],
        ['nothing but its method and its switch', { enabled: false, method: 'sls_upsell' }, null],
    ];
    for (const [name, kittyBill, multiple] of multiples) {
        const note = MULTIPLE_NOTE(multiple);
        /* Whoever reads the section as text: the note, once, in the page's note style, directly above the two
           cards; an admin reads it after the note they always read. */
        for (const viewer of [{ role: 'super_admin' }, { role: 'admin' }, { role: 'admin', editing: true }]) {
            const at = `${name}, ${viewer.role}${viewer.editing ? ' while editing the page' : ''}`;
            const page = await openScreen({ ...viewer, kittyBill });
            assert.deepEqual(notesAbove(page), viewer.role === 'admin' ? [BILL_NOTE, note] : [note], at);
            assert.ok(page.cards.includes(`<p class="tgs-note">${asMarkup(note)}</p><div class="tgs-grid tgs-grid--wide`), at);
            assert.deepEqual([said(page, note), said(page, OLD_METHOD_NOTE), said(page, STORES_NOTE)], [1, 0, 0], at);
            /* The rule itself reads as the release of midday showed it: six values, "Min bill ÷ SLS" among
               them, and the multiple's caption on the tile. Nothing of it is shown as an upsell %. */
            assert.deepEqual(readLabels(ruleCard(page)), UPSELL_FIELDS, at);
            assert.deepEqual(page.tile, { value: kittyBill.enabled ? 'On' : 'Off', missing: false,
                caption: !kittyBill.enabled ? null : multiple == null ? 'Multiple not set' : `Bill ≥ ${multiple} × SLS` }, at);
            assert.doesNotMatch(page.cards, /Min upsell %|inc-bill-upsell|its upsell,|Upsell ≥|50%/, at);
            assert.doesNotMatch(page.section, /<input|<button|role="combobox"/, at);
            assert.doesNotMatch(page.cards, /is-edited|Edited/, at);
        }
        /* A Super admin who is editing has the upsell % form in front of them, under the note that says what
           saving stores. The field holds 50 only where the stored multiple is 2; otherwise it is blank. */
        const edit = await openScreen({ role: 'super_admin', kittyBill, editing: true });
        assert.deepEqual(notesAbove(edit), [STORES_NOTE], name);
        assert.ok(edit.cards.includes(`<p class="tgs-note">${asMarkup(STORES_NOTE)}</p><div class="tgs-grid tgs-grid--wide">`), name);
        assert.deepEqual([said(edit, note), said(edit, OLD_METHOD_NOTE), said(edit, STORES_NOTE)], [0, 0, 1], name);
        assert.deepEqual(fieldLabels(ruleCard(edit)), PCT_FIELDS, name);
        assert.deepEqual(billFigures(edit)[0], ['inc-bill-upsell', multiple === '2' ? 50 : ''], name);
    }
});

/* The page's own Edit and Cancel, pressed through their onClick: what the kept drafts of the tests above stand
   for. The confirm dialog is a stand-in that keeps what the page asked, so the question can be answered. */
test('section 13 on screen: pressing Edit turns a Super admin\'s draft into a new-method rule at once, and Cancel puts the stored rule back; an Admin\'s Edit converts nothing', async () => {
    /* The rule live for October 2026 had the owner switched it on, on MRP: share 50, ₹25 / ₹50 / ₹100, its own rate table. */
    const stored = { ...liveOctoberRule(), enabled: true, base: 'mrp_with_tax' };
    const read = await openScreen({ role: 'super_admin', kittyBill: stored });
    assert.equal(read.editing, false);
    assert.equal(ruleSentence(read), "A bill earns a flat amount when Kitty (SLS + Draw discount) is 50% or more of the bill's MRP (with tax).");
    assert.deepEqual(readLabels(ruleCard(read)), RULE_FIELDS);
    assert.deepEqual(notesAbove(read), [OLD_METHOD_NOTE]);
    assert.deepEqual(read.tile, { value: 'On', missing: false, caption: '≥ 50% of MRP' });
    assert.equal(read.html.includes('Unsaved changes'), false);

    /* Edit. The draft is the owner's rule on the new method: On, the upsell % 50 (changed by spec section 14: the
       released draft held the multiple 2), the amounts and the rate table as saved. */
    const edit = read.press('Edit');
    assert.equal(edit.editing, true);
    assert.deepEqual(fieldLabels(ruleCard(edit)), PCT_FIELDS);
    assert.deepEqual(billFigures(edit), [['inc-bill-upsell', 50], ['inc-bill-amount-gold_plain', 25], ['inc-bill-amount-antique', 50], ['inc-bill-amount-diamond', 100]]);
    assert.equal(edit.selects.find((select) => select.name === 'Rule').value, 'on');
    assert.equal(edit.selects.find((select) => select.name === 'Others items').value, 'ignore');
    assert.deepEqual(paidAs(edit), tableOf(liveOctoberRule().mix));
    assert.notDeepEqual(paidAs(edit), tableOf(PCT_PREFILL.mix), 'the owner\'s own table, not the pre-fill\'s');
    /* It counts as edited from that moment (saving changes the rule): the rule card, the page and the save bar say so. */
    assert.match(ruleCard(edit), /^<article class="tgs-card is-edited[ "]/);
    assert.equal(occurrences(edit.cards, 'is-edited'), 1);
    assert.ok(edit.html.includes('<span class="ax-badge ax-badge-warning">Unsaved changes</span>'));
    assert.ok(edit.html.includes('Unsaved incentive changes'));
    assert.deepEqual(notesAbove(edit), [STORES_NOTE]);
    assert.deepEqual(edit.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 50%' });
    assert.equal(edit.confirm, null);

    /* Cancel: there is an unsaved change, so the page asks first; nothing is discarded before the answer. */
    const asked = edit.press('Cancel');
    assert.equal(asked.confirm?.title, 'Discard unsaved incentive changes?');
    assert.equal(asked.confirm.confirmLabel, 'Discard changes');
    assert.equal(asked.editing, true);
    assert.deepEqual(billFigures(asked), billFigures(edit));
    /* "Discard changes": the stored rule is back exactly as it read before Edit, on the old method. */
    asked.confirm.onConfirm();
    const back = asked.redraw();
    assert.equal(back.editing, false);
    assert.equal(back.confirm, null);
    assert.equal(back.cards, read.cards);
    assert.deepEqual(back.tile, read.tile);
    assert.equal(back.html.includes('Unsaved changes'), false);
    /* Edit again converts again: neither the draft nor the stored rule was left converted. */
    const again = back.press('Edit');
    assert.deepEqual(notesAbove(again), [STORES_NOTE]);
    assert.deepEqual(billFigures(again), billFigures(edit));
    assert.ok(again.html.includes('Unsaved incentive changes'));

    /* An Admin on the same month: Edit opens the rest of the page and converts nothing. The section is the same
       text (its grid only takes the read spacing), nothing is unsaved, and Cancel asks nothing. */
    const admin = await openScreen({ role: 'admin', kittyBill: stored });
    assert.deepEqual(notesAbove(admin), [BILL_NOTE, OLD_METHOD_NOTE]);
    const adminEdit = admin.press('Edit');
    assert.equal(adminEdit.editing, true);
    assert.match(adminEdit.html, /<input[^>]*id="inc-negative-cut"/, 'the rest of the page has its fields');
    assert.equal(adminEdit.cards, admin.cards.replace('<div class="tgs-grid tgs-grid--wide">', '<div class="tgs-grid tgs-grid--wide tgs-readonly">'));
    assert.notEqual(adminEdit.cards, admin.cards);
    assert.deepEqual(billFigures(adminEdit), []);
    assert.equal(adminEdit.html.includes('Unsaved'), false);
    assert.ok(adminEdit.html.includes('Reviewing saved configuration'));
    assert.deepEqual(adminEdit.tile, read.tile);
    const adminBack = adminEdit.press('Cancel');
    assert.equal(adminBack.confirm, null);
    assert.equal(adminBack.editing, false);
    assert.equal(adminBack.cards, admin.cards);

    /* A Super admin on a month already by upsell %, and on a month with no rule: there is nothing to convert, so
       Edit is not an unsaved change and Cancel asks nothing. Changed by spec section 14: the released loop had a
       rule saved as a multiple here, which Edit now converts (below). */
    for (const kittyBill of [pctRule(), null]) {
        const before = await openScreen({ role: 'super_admin', kittyBill });
        const opened = before.press('Edit');
        assert.equal(opened.editing, true);
        assert.deepEqual(fieldLabels(ruleCard(opened)), PCT_FIELDS);
        assert.deepEqual(billFigures(opened)[0], ['inc-bill-upsell', kittyBill ? 60 : 50]);
        assert.equal(opened.html.includes('Unsaved'), false);
        assert.ok(opened.html.includes('Reviewing saved configuration'));
        assert.doesNotMatch(opened.cards, /is-edited|Edited/);
        assert.deepEqual(notesAbove(opened), []);
        const closed = opened.press('Cancel');
        assert.equal(closed.confirm, null);
        assert.equal(closed.editing, false);
        assert.equal(closed.cards, before.cards);
    }

    /* A Super admin on a month saved as a multiple (spec 14.6). Edit turns the draft into a rule by upsell %: 50
       where the stored multiple is exactly 2, a blank field for any other multiple. Either way it is an unsaved
       change at once, under the note that says what saving stores, and Cancel puts the stored rule back as it
       read: a multiple, with its own note. An Admin's Edit converts nothing. */
    for (const [kittyBill, multiple, pct] of [[structuredClone(SAVED_RULE_CONVERTED), '2', 50], [upsellRule(), '2.5', ''], [{ ...upsellRule(), min_multiple: 3 }, '3', '']]) {
        const at = `stored at ${multiple} times`;
        const before = await openScreen({ role: 'super_admin', kittyBill });
        assert.equal(ruleSentence(before), UPSELL_SENTENCE(multiple), at);
        assert.deepEqual(notesAbove(before), [MULTIPLE_NOTE(multiple)], at);
        assert.deepEqual(before.tile, { value: 'On', missing: false, caption: `Bill ≥ ${multiple} × SLS` }, at);
        assert.equal(before.html.includes('Unsaved changes'), false, at);
        const opened = before.press('Edit');
        assert.equal(opened.editing, true, at);
        assert.deepEqual(fieldLabels(ruleCard(opened)), PCT_FIELDS, at);
        assert.deepEqual(billFigures(opened), [['inc-bill-upsell', pct], ['inc-bill-amount-gold_plain', 30], ['inc-bill-amount-antique', 75], ['inc-bill-amount-diamond', 150]], at);
        assert.deepEqual(paidAs(opened), tableOf(upsellRule().mix), at);
        assert.match(ruleCard(opened), /^<article class="tgs-card is-edited[ "]/, at);
        assert.equal(occurrences(opened.cards, 'is-edited'), 1, at);
        assert.ok(opened.html.includes('Unsaved incentive changes'), at);
        assert.deepEqual(notesAbove(opened), [STORES_NOTE], at);
        assert.deepEqual(opened.tile, { value: 'On', missing: false, caption: pct === '' ? 'Upsell % not set' : 'Upsell ≥ 50%' }, at);
        /* No figure worked out from the multiple is anywhere in the form (3 times would be 66.67%, 2.5 times 60%). */
        assert.doesNotMatch(ruleCard(opened), /66\.6|value="60"/, at);
        const asked = opened.press('Cancel');
        assert.equal(asked.confirm?.title, 'Discard unsaved incentive changes?', at);
        asked.confirm.onConfirm();
        const back = asked.redraw();
        assert.equal(back.editing, false, at);
        assert.equal(back.cards, before.cards, at);
        assert.deepEqual(back.tile, before.tile, at);
        assert.equal(back.html.includes('Unsaved changes'), false, at);

        const admin = await openScreen({ role: 'admin', kittyBill });
        assert.deepEqual(notesAbove(admin), [BILL_NOTE, MULTIPLE_NOTE(multiple)], at);
        const adminEdit = admin.press('Edit');
        assert.equal(adminEdit.cards, admin.cards.replace('<div class="tgs-grid tgs-grid--wide">', '<div class="tgs-grid tgs-grid--wide tgs-readonly">'), at);
        assert.deepEqual(billFigures(adminEdit), [], at);
        assert.equal(adminEdit.html.includes('Unsaved'), false, at);
        assert.equal(adminEdit.press('Cancel').cards, admin.cards, at);
    }
});

/* The reviewer's case (10-Oct-2026, round 4): the one state in which read mode showed a draft. A draft is
   kept for the whole session; the config query only for five minutes after the page was left. A Super admin
   presses Edit on a month stored on the old method (an unsaved change from that moment, kept at once), goes
   elsewhere without discarding and comes back later: the page opens on the kept draft while the config is
   fetched again, or after that fetch failed. Cancel and "Discard changes" then had no reply to put back and
   left the converted rule on screen, as text, under the note that says the month is still on the old method.
   The same path was there before round 4 for a figure that had been typed. */
test('section 13 on screen: Discard with no config reply to put back shows the config as it was loaded, never the draft that was discarded', async () => {
    /* The rule live for October 2026 had the owner switched it on, on MRP, as read mode shows it with its reply at hand. */
    const stored = { ...liveOctoberRule(), enabled: true, base: 'mrp_with_tax' };
    const read = await openScreen({ role: 'super_admin', kittyBill: stored });
    assert.deepEqual(readLabels(ruleCard(read)), RULE_FIELDS);
    assert.deepEqual(read.tile, { value: 'On', missing: false, caption: '≥ 50% of MRP' });

    /* Back on the page with the kept draft and no reply: the new-method form, with its unsaved change. Changed by
       spec section 14 in this test: that form is the upsell %'s (its labels, its note, the tile's caption), and
       the months it is compared with further down are saved by upsell %, as a save of this release stores them. */
    const kept = await openScreen({ role: 'super_admin', kittyBill: stored, editing: true, replyLost: true });
    assert.equal(kept.editing, true);
    assert.deepEqual(fieldLabels(ruleCard(kept)), PCT_FIELDS);
    assert.deepEqual(notesAbove(kept), [STORES_NOTE]);
    assert.ok(kept.html.includes('Unsaved incentive changes'));
    assert.deepEqual(kept.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 50%' });
    /* Cancel, then "Discard changes". */
    const discarded = (page, button = 'Cancel') => {
        const asked = page.press(button);
        assert.equal(asked.confirm?.title, 'Discard unsaved incentive changes?');
        asked.confirm.onConfirm();
        return asked.redraw();
    };
    const back = discarded(kept);
    assert.equal(back.editing, false);
    assert.equal(back.confirm, null);
    /* Read mode is the rule as it was loaded, value for value what the month reads with its reply at hand... */
    assert.equal(back.cards, read.cards);
    assert.deepEqual(back.tile, read.tile);
    assert.equal(ruleSentence(back), "A bill earns a flat amount when Kitty (SLS + Draw discount) is 50% or more of the bill's MRP (with tax).");
    assert.deepEqual(notesAbove(back), [OLD_METHOD_NOTE]);
    /* ...and nothing of the draft that was discarded: no upsell %, no multiple, no sentence of the new method, no caption of it. */
    assert.doesNotMatch(back.cards, /Min bill ÷ SLS|inc-bill-multiple|times the SLS amount|is-edited|Edited/);
    assert.doesNotMatch(back.cards, /Min upsell %|inc-bill-upsell|its upsell,/);
    assert.doesNotMatch(String(back.tile.caption), /SLS|Upsell/);
    assert.equal(back.html.includes('Unsaved'), false);
    /* Neither the draft nor the rule put back was left converted: Edit converts again, and Discard undoes it again. */
    const again = back.press('Edit');
    assert.equal(again.editing, true);
    assert.deepEqual(notesAbove(again), [STORES_NOTE]);
    assert.deepEqual(billFigures(again), billFigures(kept));
    assert.ok(again.html.includes('Unsaved incentive changes'));
    const backAgain = discarded(again);
    assert.equal(backAgain.editing, false);
    assert.equal(backAgain.cards, read.cards);
    /* When the config does arrive it is what the page shows, whatever was put back. Here the month had
       meanwhile been saved by upsell %, at 70%, from another screen. */
    const fresh = backAgain.loaded({ ...pctRule(), min_upsell_pct: 70 });
    assert.equal(fresh.editing, false);
    assert.equal(ruleSentence(fresh), PCT_SENTENCE('70'));
    assert.deepEqual(readLabels(ruleCard(fresh)), PCT_FIELDS);
    assert.deepEqual(notesAbove(fresh), []);
    assert.deepEqual(fresh.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 70%' });

    /* The path that was there before round 4, for a figure that was typed. A Super admin on a month already by
       upsell % (60%) types another %; discarded with no reply, the month reads 60% again. */
    const typed = (await openScreen({ role: 'super_admin', kittyBill: pctRule(), editing: true, replyLost: true })).type('inc-bill-upsell', '70');
    assert.deepEqual(typed.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 70%' });
    const typedBack = discarded(typed);
    assert.equal(typedBack.editing, false);
    assert.equal(ruleSentence(typedBack), PCT_SENTENCE('60'));
    assert.ok(ruleCard(typedBack).includes('<span id="inc-bill-upsell">60%</span>'));
    assert.deepEqual(typedBack.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 60%' });
    assert.equal(typedBack.cards, (await openScreen({ role: 'super_admin', kittyBill: pctRule() })).cards);
    /* An Admin types another negative cut (10% is loaded) on the old-method month; discarded with no reply it
       reads 10% again. The Admin's Kitty on bill section was text all along, and is still the stored rule. */
    const admin = (await openScreen({ role: 'admin', kittyBill: stored, editing: true, replyLost: true })).type('inc-negative-cut', '7');
    assert.ok(admin.html.includes('Unsaved incentive changes'));
    const adminBack = discarded(admin);
    assert.equal(adminBack.editing, false);
    assert.ok(adminBack.html.includes('<span id="inc-negative-cut">10%</span>'));
    assert.equal(adminBack.html.includes('<span id="inc-negative-cut">7%</span>'), false);
    assert.deepEqual(notesAbove(adminBack), [BILL_NOTE, OLD_METHOD_NOTE]);
    assert.deepEqual(readLabels(ruleCard(adminBack)), RULE_FIELDS);

    /* With nothing unsaved Cancel asks nothing, and read mode is the config as it was loaded, as it always was. */
    const untouched = await openScreen({ role: 'super_admin', kittyBill: pctRule(), editing: true, replyLost: true });
    assert.equal(untouched.html.includes('Unsaved'), false);
    const closed = untouched.press('Cancel');
    assert.equal(closed.confirm, null);
    assert.equal(closed.editing, false);
    assert.equal(closed.cards, typedBack.cards);

    /* The same state on a month saved as a multiple (spec section 14): Edit left a draft by upsell % whose field
       is blank (2.5 times is not 2), kept at once. Discarded with no reply, the month reads as it is stored: a
       multiple of 2.5 under its own note, never a rule by upsell % with no % set. */
    const multipleRead = await openScreen({ role: 'super_admin', kittyBill: upsellRule() });
    const multipleKept = await openScreen({ role: 'super_admin', kittyBill: upsellRule(), editing: true, replyLost: true });
    assert.deepEqual(fieldLabels(ruleCard(multipleKept)), PCT_FIELDS);
    assert.deepEqual(billFigures(multipleKept)[0], ['inc-bill-upsell', '']);
    assert.deepEqual(notesAbove(multipleKept), [STORES_NOTE]);
    assert.deepEqual(multipleKept.tile, { value: 'On', missing: false, caption: 'Upsell % not set' });
    const multipleBack = discarded(multipleKept);
    assert.equal(multipleBack.editing, false);
    assert.equal(multipleBack.cards, multipleRead.cards);
    assert.equal(ruleSentence(multipleBack), UPSELL_SENTENCE('2.5'));
    assert.deepEqual(notesAbove(multipleBack), [MULTIPLE_NOTE('2.5')]);
    assert.deepEqual(multipleBack.tile, { value: 'On', missing: false, caption: 'Bill ≥ 2.5 × SLS' });
    assert.doesNotMatch(multipleBack.cards, /Min upsell %|inc-bill-upsell|its upsell,|is-edited|Edited/);

    /* The baseline goes back only when there is no reply. With one at hand a discard puts back the reply, the
       latest one: a Super admin has the old-method month open in edit mode when it is saved by upsell %, at
       70%, from another screen. The page says so, and "Load latest configuration" reads the month as it is
       stored now, not as it was loaded. */
    const stale = await openScreen({ role: 'super_admin', kittyBill: stored, editing: true });
    assert.deepEqual(notesAbove(stale), [STORES_NOTE]);
    const changed = stale.loaded({ ...pctRule(), min_upsell_pct: 70 });
    assert.equal(changed.editing, true);
    assert.ok(changed.html.includes('The saved configuration changed while you were editing.'));
    const latest = discarded(changed, 'Load latest configuration');
    assert.equal(latest.editing, false);
    assert.equal(ruleSentence(latest), PCT_SENTENCE('70'));
    assert.deepEqual(readLabels(ruleCard(latest)), PCT_FIELDS);
    assert.deepEqual(notesAbove(latest), []);
    assert.deepEqual(latest.tile, { value: 'On', missing: false, caption: 'Upsell ≥ 70%' });
});

/* Rewritten for spec section 14 (14.6): the released test read the block that explained the multiple ("at least
   Min bill ÷ SLS times the SLS amount", "At 2: … (2.12 times) … (1 time)"). The block now explains the upsell %,
   in the owner's formula, and says that a bill is one showroom + bill number. What it says about the rate, the
   RSOs and the split is as released, and the tests of 9-Oct-2026 above still read it untouched. */
test('section 14 on screen: "How Kitty on bill works" explains the upsell % with two of the owner\'s rows, to whoever reads it and whatever the month holds', async () => {
    /* Two of the ten rows the owner sent on 10-Oct-2026 (Payment-Wise Collection, showroom CHK, 2-Oct-2026):
       invoices 6851 and 6874. The help's figures are worked out from them here, so a typed figure that does
       not follow from a row fails. */
    const qualifies = { invoiceAmt: 84930, sls: 40000 };
    const doesNot = { invoiceAmt: 54321, sls: 54321 };
    const rs = (value) => `₹${value.toLocaleString('en-IN')}`;
    /* Upsell % = (Invoice_Amt − SLS) ÷ Invoice_Amt, as the payout shows it: cut to two decimals, never rounded
       up (whole hundredths of a % in integers, so no fraction of a double decides a digit). */
    const upsell = ({ invoiceAmt, sls }) => invoiceAmt - sls;
    const hundredths = ({ invoiceAmt, sls }) => Math.floor(((invoiceAmt - sls) * 10000) / invoiceAmt);
    const twoDecimals = (row) => `${Math.floor(hundredths(row) / 100)}.${String(hundredths(row) % 100).padStart(2, '0')}%`;
    assert.deepEqual([upsell(qualifies), hundredths(qualifies), upsell(doesNot), hundredths(doesNot)], [44930, 5290, 0, 0]);
    const example = `SLS ${rs(qualifies.sls)} on a bill of ${rs(qualifies.invoiceAmt)} is an upsell of ${rs(upsell(qualifies))}, ${twoDecimals(qualifies)}, and qualifies; `
        + `SLS ${rs(doesNot.sls)} on a bill of ${rs(doesNot.invoiceAmt)} is ${hundredths(doesNot) / 100}% and does not.`;
    /* Spec section 14.6, to the letter. */
    assert.equal(example, 'SLS ₹40,000 on a bill of ₹84,930 is an upsell of ₹44,930, 52.90%, and qualifies; SLS ₹54,321 on a bill of ₹54,321 is 0% and does not.');
    /* The example is given "at 50", the owner's %: at 50 the first row qualifies and the second does not, as
       the owner's own yes / no column says (and as the multiple of 2 said: the same bills). */
    assert.ok(hundredths(qualifies) >= 5000 && hundredths(doesNot) < 5000);
    assert.ok(qualifies.invoiceAmt >= qualifies.sls * 2 && doesNot.invoiceAmt < doesNot.sls * 2);

    const HELP = 'A bill is one showroom + bill number, so the same number in two showrooms is two bills. '
        + 'Its SLS amount and its invoice amount come from the Payment-Wise Collection report (its columns SLS and Invoice_Amt). '
        + 'Its upsell % is (Invoice_Amt − SLS) ÷ Invoice_Amt, and the bill qualifies when that is Min upsell % or more. '
        + `At 50: ${example} A bill with no SLS amount is not counted. `
        + 'The rate (Gold Plain, Diamond or Antique) comes from the sale lines of the same showroom and bill number and the table “Which rate a bill gets”. '
        /* The reviewer's point (10-Oct-2026, round 4): the report has an Rso_name column of its own (6851 reads
           RENU VERMA-177 on the owner's sheet), and the payout does not read it. The RSOs of a bill are the
           sellers on its sale lines (spec 13.2), so two RSOs on the sale lines share the amount whoever the
           report names. The help says so, or its reader expects the whole amount for the report's name. */
        + "The RSOs who sold on the bill come from those sale lines too, not from the report's Rso_name column. "
        + 'A bill with SLS whose sale lines are not found pays nobody. '
        + 'A qualifying bill earns one amount (see “Which rate a bill gets”). It is shared equally between the RSOs who sold on that bill: '
        + 'when two RSOs sold on a bill that earns ₹25, each gets ₹12.50. People on the bill who are not RSOs are not counted. '
        + 'Like every other head, the amount is scaled by the scorecard payout %.';
    /* The block explains the rule the form offers, and a month whose stored rule is in an older shape is not paid
       that way. While such a month's section reads as text (to anyone reading, and to an Admin who is editing
       the rest of the page) the block says so first, on a line of its own, and points at the note above the
       cards: the released line for a month on the old method, a line of the same kind for a month saved as a
       multiple. A Super admin who is editing that month has the form in front of them, under the note that says
       what saving stores: for them the block describes the form, with no such line. */
    const OLD_METHOD_FIRST = "This explains the new method. This month's rule is still on the old one (see the note above).";
    const MULTIPLE_FIRST = "This explains the rule as an upsell %. This month's rule is still saved as a multiple of the SLS amount (see the note above).";
    /* [who reads which month, the line the block opens with (null: none), the note that line points at] */
    const viewers = [
        /* A month by upsell %: On or Off, whoever reads it. */
        [{ role: 'super_admin', kittyBill: pctRule() }, null], [{ role: 'super_admin', kittyBill: pctRule(), editing: true }, null],
        [{ role: 'admin', kittyBill: pctRule() }, null], [{ role: 'admin', kittyBill: { ...pctRule(), enabled: false, min_upsell_pct: 33.33 }, editing: true }, null],
        /* A month saved as a multiple: at 2 and at another multiple, On or Off, with no multiple at all. */
        [{ role: 'super_admin', kittyBill: upsellRule() }, MULTIPLE_FIRST, MULTIPLE_NOTE('2.5')], [{ role: 'super_admin', kittyBill: upsellRule(), editing: true }, null],
        [{ role: 'admin', kittyBill: structuredClone(SAVED_RULE_CONVERTED) }, MULTIPLE_FIRST, MULTIPLE_NOTE('2')], [{ role: 'admin', kittyBill: structuredClone(UPSELL_PREFILL), editing: true }, MULTIPLE_FIRST, MULTIPLE_NOTE('2')],
        [{ role: 'super_admin', kittyBill: structuredClone(SAVED_RULE_CONVERTED), editing: true }, null], [{ role: 'admin', kittyBill: { enabled: true, method: 'sls_upsell' } }, MULTIPLE_FIRST, MULTIPLE_NOTE(null)],
        /* A month still on the old method: On or Off, on either base or none, the rule live on 10-Oct-2026, a rule with nothing but its switch. */
        [{ role: 'super_admin', kittyBill: savedRule() }, OLD_METHOD_FIRST, OLD_METHOD_NOTE], [{ role: 'super_admin', kittyBill: savedRule(), editing: true }, null],
        [{ role: 'admin', kittyBill: storedOn('mrp_with_tax') }, OLD_METHOD_FIRST, OLD_METHOD_NOTE], [{ role: 'admin', kittyBill: savedRule(), editing: true }, OLD_METHOD_FIRST, OLD_METHOD_NOTE],
        [{ role: 'super_admin', kittyBill: liveOctoberRule() }, OLD_METHOD_FIRST, OLD_METHOD_NOTE], [{ role: 'super_admin', kittyBill: liveOctoberRule(), editing: true }, null],
        [{ role: 'admin', kittyBill: structuredClone(OCTOBER_RULE) }, OLD_METHOD_FIRST, OLD_METHOD_NOTE], [{ role: 'admin', kittyBill: { enabled: false }, editing: true }, OLD_METHOD_FIRST, OLD_METHOD_NOTE],
        /* A month with no rule. */
        [{ role: 'super_admin', kittyBill: null }, null], [{ role: 'super_admin', kittyBill: null, editing: true }, null],
        [{ role: 'admin', kittyBill: null }, null], [{ role: 'admin', kittyBill: null, editing: true }, null],
    ];
    for (const [viewer, first, note] of viewers) {
        const at = `${viewer.role}${viewer.editing ? ' editing' : ''}, ${viewer.kittyBill ? kittyBillShape(viewer.kittyBill) : 'no rule'}`;
        const page = await openScreen(viewer);
        const text = billHelp(page);
        assert.ok(text, `${at}: the section has no help text`);
        /* Each thing spec 14.6 asks the block to say, by name, then the whole text. */
        assert.ok(text.includes('Its SLS amount and its invoice amount come from the Payment-Wise Collection report (its columns SLS and Invoice_Amt).'), `${at}: where the two amounts come from`);
        assert.ok(text.includes('Its upsell % is (Invoice_Amt − SLS) ÷ Invoice_Amt,'), `${at}: the owner's formula`);
        assert.ok(text.includes('the bill qualifies when that is Min upsell % or more.'), `${at}: when a bill qualifies`);
        assert.ok(text.includes(`At 50: ${example}`), `${at}: the owner's rows`);
        assert.ok(text.includes('A bill with no SLS amount is not counted.'), `${at}: a bill with no SLS`);
        assert.ok(text.includes('A bill is one showroom + bill number, so the same number in two showrooms is two bills.'), `${at}: the bill's unique id`);
        assert.ok(text.includes('The rate (Gold Plain, Diamond or Antique) comes from the sale lines of the same showroom and bill number and the table “Which rate a bill gets”.'), `${at}: where the rate comes from`);
        assert.ok(text.includes("The RSOs who sold on the bill come from those sale lines too, not from the report's Rso_name column."), `${at}: where the RSOs come from`);
        assert.match(text, /A qualifying bill earns one amount .* It is shared equally between the RSOs who sold on that bill:/, `${at}: one amount, shared equally`);
        assert.ok(text.includes('A bill with SLS whose sale lines are not found pays nobody.'), `${at}: a bill with no sale lines`);
        assert.equal(text, first ? `${first} ${HELP}` : HELP, at);
        /* The opening line is read once, as the block's first line with a break after it, exactly where the note it
           points at is shown above the cards; everywhere else the block starts with its own first sentence. */
        for (const line of [OLD_METHOD_FIRST, MULTIPLE_FIRST]) assert.equal(occurrences(shownText(page.html), line), line === first ? 1 : 0, `${at}: ${line}`);
        if (first) assert.ok(notesAbove(page).includes(note), `${at}: the note the line points at`);
        else assert.equal(notesAbove(page).some((shown) => shown === OLD_METHOD_NOTE || shown.includes('is saved as a multiple')), false, `${at}: no note about a shape is shown as text`);
        assert.ok(page.section.includes(`<summary>How Kitty on bill works</summary><p class="tgs-note">${first ? `${asMarkup(first)}<br/>` : ''}A <strong>bill</strong> is one showroom + bill number,`), at);
        /* The field is named by its own label, in bold, the way the form shows it. */
        assert.ok(page.section.includes('<strong>Min upsell %</strong> or more.'), at);
        /* Nothing of the multiple is explained any more, and nothing of the old method: its share, its bill value,
           the draw bill, the report's price columns. */
        assert.doesNotMatch(text, /Min bill ÷ SLS|times the SLS amount|2\.12 times|1 time\b|At 2:/, at);
        assert.doesNotMatch(text, /Min Kitty share|Bill value|Kitty amount|discount|MRP|final sale price|₹1,00,000|Returned pieces|sold the most|credited to/, at);
        for (const column of REPORT_COLUMNS) assert.equal(occurrences(page.html, column), 0, `${at}: ${column}`);
        assert.doesNotMatch(text, /undefined|NaN|\[object/, at);
    }
});

/* ─── W6-06: the target-editor model pieces this package added ───────────
   These cover targetEditorModel.js helpers introduced for W6-06. They live
   here because web/test/target-editor-model.test.mjs belongs to W1-09 and is
   not owned by this package; the two files together cover that module. */

const BRANCHES = [{ id: 1, code: 'QA1', name: 'Synthetic One' }, { id: 2, code: 'QA2', name: 'Synthetic Two' }];

test('a showroom emptied since it was loaded is cleared explicitly, and one that was always blank is not', () => {
    const baseline = seedStoreTargets(BRANCHES, { rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: '100000.0000' },
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: '9.0000' },
    ] });
    const draft = structuredClone(baseline);
    draft[1].sale = '';
    draft[1].diamond = [{ method: 'ratio_of_total_sale', param: '' }];

    const cleared = buildStoreRows(BRANCHES, draft, baseline);
    assert.deepEqual(cleared.rows, [{ branch_id: 1, clear: true }]);
    assert.deepEqual(cleared.fields, [fieldId('st', 1, 'sale')]);
    assert.deepEqual(clearedStoreBranches(BRANCHES, draft, baseline).map((b) => b.id), [1]);

    /* QA2 never had targets, so emptiness is not a removal. */
    assert.deepEqual(clearedStoreBranches(BRANCHES, draft, baseline).map((b) => b.code), ['QA1']);

    /* Still-filled showrooms send their rows and no clear. */
    const kept = buildStoreRows(BRANCHES, baseline, baseline);
    assert.deepEqual(kept.rows.map((row) => row.head_slug), ['sale', 'diamond']);

    /* Called without a baseline (the old two-argument contract) nothing is cleared. */
    assert.deepEqual(buildStoreRows(BRANCHES, draft).rows, []);
});

test('Kitty cut-offs warn with the value that will be saved and only block on text that is not a number', () => {
    assert.equal(kittyCutoffSaveValue(''), 6);
    assert.equal(kittyCutoffSaveValue(0), 6);
    assert.equal(kittyCutoffSaveValue(-2), 1);
    assert.equal(kittyCutoffSaveValue('7.5'), 7);
    assert.equal(kittyCutoffSaveValue('abc'), null);

    assert.deepEqual(reviewKittyCutoffs({ same: '6', overrides: { BDN: '8', YGS: '' } }), { errors: {}, warnings: [] });

    const review = reviewKittyCutoffs({ same: '', overrides: { BDN: '0', YGS: '1.5', ZZZ: '-3' } });
    assert.deepEqual(review.errors, {});
    assert.deepEqual(review.warnings.map((warning) => warning.id),
        ['kitty-same', fieldId('kitty', 'BDN'), fieldId('kitty', 'YGS'), fieldId('kitty', 'ZZZ')]);
    assert.match(review.warnings[0].message, /“Same for all” is blank and will be saved as 6\./);
    assert.match(review.warnings[1].message, /BDN pre-matured instalment no\. is 0 and will be saved as 6\./);
    assert.match(review.warnings[2].message, /YGS pre-matured instalment no\. is 1\.5 and will be saved as 1\./);
    assert.match(review.warnings[3].message, /ZZZ pre-matured instalment no\. is -3 and will be saved as 1\./);

    const blocked = reviewKittyCutoffs({ same: 'abc', overrides: {} });
    assert.deepEqual(blocked.errors, { 'kitty-same': 'Enter a number.' });
    assert.deepEqual(blocked.warnings, []);
});

test('a save reply lists every row that was not stored, and every value stored differently', () => {
    assert.deepEqual(savedRowNotes({}), []);
    assert.deepEqual(savedRowNotes({ skipped: [], adjusted: [] }), []);
    assert.deepEqual(savedRowNotes({
        skipped: [
            { row: 3, branch_id: 7, head_slug: 'diamond', reason: 'out_of_scope' },
            { row: 4, emp_code: 'QA-101', reason: 'missing_emp_code' },
            { list: 'params', row: 2, param_key: 'custom_1', reason: 'blank_label' },
            { row: 9, reason: 'some_new_reason' },
        ],
        adjusted: [
            { field: 'same', sent: null, saved: 6 },
            { row: 2, scheme_name: 'YGS', field: 'prematured_inst_no', sent: '7.5', saved: 7 },
        ],
    }), [
        'Row 3 (showroom 7 · diamond) was not saved — that showroom is outside your access.',
        'Row 4 (emp code QA-101) was not saved — no employee code was given.',
        'Row 2 (params · custom_1) was not saved — the parameter name was blank.',
        'Row 9 was not saved — some new reason.',
        '“Same for all” was saved as 6 (you entered blank).',
        'Row 2 (YGS) was saved as 7 (you entered 7.5).',
    ]);
});

test('a new scoring parameter takes the lowest unused custom key, matching the server numbering', () => {
    assert.equal(nextCustomParamKey({ params: [], manual: {} }), 'custom_1');
    assert.equal(nextCustomParamKey({ params: [{ param_key: 'custom_1' }, { param_key: 'sale_ach' }] }), 'custom_2');
    /* A manual bucket still holds values under its key, so that key is taken. */
    assert.equal(nextCustomParamKey({ params: [{ param_key: 'custom_1' }], manual: { custom_2: { 1: '8' } } }), 'custom_3');
    assert.equal(nextCustomParamKey({ params: [{ param_key: '  ' }, { param_key: null }] }), 'custom_1');
});

test('times are shown in IST and a missing or unparseable instant is never invented', () => {
    const at = '2026-09-16T04:18:00.000Z';               // 09:48 IST
    assert.equal(istDateTime(at), '16 Sep 2026, 09:48 IST');
    assert.equal(istTime(at), '09:48 IST');
    assert.equal(istDateTime(new Date(at)), '16 Sep 2026, 09:48 IST');
    for (const value of [null, undefined, '', 'not a date', Number.NaN]) {
        assert.equal(istDateTime(value), null);
        assert.equal(istTime(value), null);
    }
});

test('a ?month parameter is used only when it is a real month no later than the current one', () => {
    assert.equal(validMonthParam('2026-07', '2026-09'), '2026-07');
    assert.equal(validMonthParam('2026-09', '2026-09'), '2026-09');
    assert.equal(validMonthParam('2026-10', '2026-09'), null);
    assert.equal(validMonthParam('2026-13', '2026-09'), null);
    assert.equal(validMonthParam('2026-07-15', '2026-09'), null);
    assert.equal(validMonthParam(null, '2026-09'), null);
    assert.equal(validMonthParam('', '2026-09'), null);
});
