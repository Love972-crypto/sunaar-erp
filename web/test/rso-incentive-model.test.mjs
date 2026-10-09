import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import {
    KITTY_BILL_CLASSES, KITTY_BILL_MIXES, SLAB_BASIS_HEADS, defaultKittyBill, seedRsoIncentive, incentiveFingerprint, reviewRsoIncentive,
    rsoIncentivePayload, validateRsoIncentive, specialTagCsv,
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
   that viewer; a call without it is anyone else, covered further down. */

const SUPER = { billEditable: true };
/* The config keys PUT /targets/incentive knows. */
const API_KEYS = ['gates', 'kittyBill', 'settings', 'slabBasis', 'slabs', 'specialTags', 'tagBonuses'];
const OCTOBER_RULE = {
    enabled: false, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: {
        gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique',
        'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond',
        'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique',
    },
    others_as: 'ignore',
};
/* A rule as the API returns it once saved: a NUMERIC may arrive as text. */
const savedRule = () => ({
    enabled: true, min_share_pct: '60.00', amount_gold_plain: '30', amount_antique: 75, amount_diamond: 150,
    mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' }, others_as: 'gold_plain',
});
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
    assert.deepEqual(defaultKittyBill(), OCTOBER_RULE);
    /* Every mix key is its rates in the fixed order gold_plain, diamond, antique, joined by "+". */
    for (const key of KITTY_BILL_MIXES) {
        const parts = key.split('+');
        assert.deepEqual(parts, ['gold_plain', 'diamond', 'antique'].filter((rate) => parts.includes(rate)), key);
    }
});

test('seed (Super admin): a month with no rule saved gets the October pre-fill switched off, and both heads on own target', () => {
    for (const data of [reply(), reply({ kittyBill: null, slabBasis: null }), reply({ kittyBill: undefined, slabBasis: undefined })]) {
        const config = seedRsoIncentive(data, SUPER);
        assert.deepEqual(config.kittyBill, OCTOBER_RULE);
        assert.deepEqual(config.slabBasis, { diamond: 'own_target', antique: 'own_target' });
    }
    /* Each seed owns its copy: editing one draft never changes the next month's pre-fill. */
    const first = seedRsoIncentive(reply(), SUPER);
    first.kittyBill.mix.diamond = 'antique'; first.kittyBill.amount_diamond = 1; first.slabBasis.diamond = 'showroom_share';
    const second = seedRsoIncentive(reply(), SUPER);
    assert.deepEqual(second.kittyBill, OCTOBER_RULE);
    assert.deepEqual(second.slabBasis, { diamond: 'own_target', antique: 'own_target' });
});

test('seed (Super admin): a saved rule and basis are carried as saved, numeric text as its number', () => {
    const config = seedRsoIncentive(reply({ slabBasis: { diamond: 'showroom_share', antique: 'own_target' }, kittyBill: savedRule() }), SUPER);
    assert.deepEqual(config.slabBasis, { diamond: 'showroom_share', antique: 'own_target' });
    assert.deepEqual(config.kittyBill, {
        enabled: true, min_share_pct: 60, amount_gold_plain: 30, amount_antique: 75, amount_diamond: 150,
        mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' }, others_as: 'gold_plain',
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
    for (const value of ['on', 5, true, []]) assert.deepEqual(seedRsoIncentive(reply({ kittyBill: value }), SUPER).kittyBill, OCTOBER_RULE);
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

test('validation (Super admin): Kitty on bill needs a share above 0 and amounts of 0 or more, whether the rule is on or off', () => {
    assert.deepEqual(validateRsoIncentive(seedRsoIncentive(reply(), SUPER), SUPER), {}, 'the pre-fill is a valid rule');
    const config = seedRsoIncentive(reply({ kittyBill: savedRule() }), SUPER);
    assert.deepEqual(validateRsoIncentive(config, SUPER), {});

    const shareError = (value) => { const draft = structuredClone(config); draft.kittyBill.min_share_pct = value; return validateRsoIncentive(draft, SUPER)['inc-bill-share']; };
    assert.equal(shareError(''), 'Enter a number.');
    assert.equal(shareError(null), 'Enter a number.');
    assert.equal(shareError('abc'), 'Enter a number.');
    assert.equal(shareError(0), 'Enter more than 0.');
    assert.equal(shareError('0'), 'Enter more than 0.');
    assert.equal(shareError(-5), 'Enter more than 0.');
    /* No ceiling is invented: Kitty can be more than the whole bill value. */
    for (const value of [0.5, '28.5', 50, 100, 150]) assert.equal(shareError(value), undefined, String(value));

    for (const rate of KITTY_BILL_CLASSES) {
        const amountError = (value) => { const draft = structuredClone(config); draft.kittyBill[`amount_${rate}`] = value; return validateRsoIncentive(draft, SUPER); };
        assert.deepEqual(amountError(''), { [`inc-bill-amount-${rate}`]: 'Enter a number.' });
        assert.deepEqual(amountError('abc'), { [`inc-bill-amount-${rate}`]: 'Enter a number.' });
        assert.deepEqual(amountError(-1), { [`inc-bill-amount-${rate}`]: 'Enter 0 or more.' });
        for (const value of [0, '0', '25', 100.5]) assert.deepEqual(amountError(value), {}, `${rate} ${value}`);
    }

    /* The API stores the whole rule and refuses a blank figure even while the rule is off. */
    const off = structuredClone(config); off.kittyBill.enabled = false; off.kittyBill.min_share_pct = '';
    assert.deepEqual(Object.keys(validateRsoIncentive(off, SUPER)), ['inc-bill-share']);

    /* Errors come in the page's order, so the first one focused is the first on screen:
       … Gates, Kitty on bill (share, Gold Plain, Antique, Diamond), Special tags. */
    const all = seedRsoIncentive(reply({
        gates: [{ head_slug: 'kitty', gate_metric: 'collection', threshold_pct: '', slabs_down: 1 }],
        kittyBill: { ...savedRule(), min_share_pct: 0, amount_gold_plain: '', amount_antique: -1, amount_diamond: 'x' },
        specialTags: [{ tag_id: ' ', rate: 2, rate_type: 'pct' }],
    }), SUPER);
    assert.deepEqual(Object.keys(validateRsoIncentive(all, SUPER)), ['inc-gate-0-threshold', 'inc-bill-share',
        'inc-bill-amount-gold_plain', 'inc-bill-amount-antique', 'inc-bill-amount-diamond', 'inc-special-0-tag']);
    /* They block the save; none of them is a review-and-save-anyway warning. */
    const review = reviewRsoIncentive(all, SUPER);
    assert.deepEqual(Object.keys(review.errors), Object.keys(validateRsoIncentive(all, SUPER)));
    assert.deepEqual(review.warnings, []);
});

test('saved payload (Super admin): both slab heads, the rule with its figures as numbers, and an untouched Off pre-fill as null', () => {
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
    assert.deepEqual(Object.keys(fresh).sort(), [...API_KEYS, 'kittyBillLoaded'].sort());

    /* Retyping the same figures is still untouched. */
    const retyped = structuredClone(fresh);
    retyped.kittyBill.min_share_pct = '50'; retyped.kittyBill.amount_gold_plain = '25.0';
    assert.equal(rsoIncentivePayload(retyped, SUPER).kittyBill, null);

    /* Switched on: the complete rule, every figure a number. */
    const on = structuredClone(fresh);
    on.kittyBill.enabled = true; on.kittyBill.min_share_pct = '50'; on.kittyBill.amount_diamond = '100.50';
    assert.deepEqual(rsoIncentivePayload(on, SUPER).kittyBill, { ...OCTOBER_RULE, enabled: true, amount_diamond: 100.5 });
    assert.equal(on.kittyBill.amount_diamond, '100.50', 'the draft keeps what was typed');
    assert.equal(JSON.stringify(rsoIncentivePayload(on, SUPER).kittyBill).includes('"100.50"'), false);

    /* Off, but something was changed: the rule is saved so the change is not lost. */
    const offAmount = structuredClone(fresh); offAmount.kittyBill.amount_antique = '60';
    assert.deepEqual(rsoIncentivePayload(offAmount, SUPER).kittyBill, { ...OCTOBER_RULE, amount_antique: 60 });
    const offMix = structuredClone(fresh); offMix.kittyBill.mix['gold_plain+diamond'] = 'diamond';
    assert.deepEqual(rsoIncentivePayload(offMix, SUPER).kittyBill, { ...OCTOBER_RULE, mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' } });
    const offOthers = structuredClone(fresh); offOthers.kittyBill.others_as = 'gold_plain';
    assert.deepEqual(rsoIncentivePayload(offOthers, SUPER).kittyBill, { ...OCTOBER_RULE, others_as: 'gold_plain' });

    /* A saved rule goes back as it came; switching it off keeps its figures. */
    const saved = seedRsoIncentive(reply({ slabBasis: { diamond: 'showroom_share', antique: 'showroom_share' }, kittyBill: savedRule() }), SUPER);
    assert.deepEqual(rsoIncentivePayload(saved, SUPER).slabBasis, { diamond: 'showroom_share', antique: 'showroom_share' });
    assert.deepEqual(rsoIncentivePayload(saved, SUPER).kittyBill, saved.kittyBill);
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
    const october = seedRsoIncentive(reply({ kittyBill: { ...OCTOBER_RULE, enabled: true } }), SUPER);
    assert.equal(october.kittyBillLoaded, true);
    const switchedOff = structuredClone(october); switchedOff.kittyBill.enabled = false;
    assert.deepEqual(rsoIncentivePayload(switchedOff, SUPER).kittyBill, OCTOBER_RULE);

    /* A rule already saved Off with exactly those figures survives a save of something else. */
    const savedOff = seedRsoIncentive(reply({ kittyBill: structuredClone(OCTOBER_RULE) }), SUPER);
    assert.equal(savedOff.kittyBillLoaded, true);
    savedOff.settings.kitty_negative_deduct_pct = '7';
    assert.deepEqual(rsoIncentivePayload(savedOff, SUPER).kittyBill, OCTOBER_RULE);

    /* A month with no rule: a draft with the very same rule is the unsaved pre-fill, and goes as null. */
    const fresh = seedRsoIncentive(reply(), SUPER);
    assert.equal(fresh.kittyBillLoaded, false);
    assert.deepEqual(fresh.kittyBill, savedOff.kittyBill);
    assert.equal(rsoIncentivePayload(fresh, SUPER).kittyBill, null);
    /* Last month's rule carried into a month with no config of its own is a rule the API sent. */
    assert.equal(seedRsoIncentive({ ...reply({ kittyBill: structuredClone(OCTOBER_RULE) }), source: 'last_month' }, SUPER).kittyBillLoaded, true);
    /* What the API sent decides, not what the screen makes of it: these are not rules. */
    for (const value of [undefined, null, 'on', 5, true, []]) assert.equal(seedRsoIncentive(reply({ kittyBill: value }), SUPER).kittyBillLoaded, false, String(value));
    /* The note is the draft's own: no payload carries it, and it is part of the dirty check like the rest. */
    for (const draft of [october, switchedOff, savedOff, fresh]) assert.equal(Object.hasOwn(rsoIncentivePayload(draft, SUPER), 'kittyBillLoaded'), false);
    assert.notEqual(incentiveFingerprint(fresh), incentiveFingerprint(seedRsoIncentive(reply({ kittyBill: structuredClone(OCTOBER_RULE) }), SUPER)),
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
    /* The same loaded rule in a Super admin's hands is their draft: complete, figures as numbers. */
    assert.deepEqual(rsoIncentivePayload(seedRsoIncentive(reply({ kittyBill: rules['an On rule whose figures came as text'] }), SUPER), SUPER).kittyBill,
        { enabled: true, min_share_pct: 60, amount_gold_plain: 30, amount_antique: 75, amount_diamond: 150, mix: { ...OCTOBER_RULE.mix, 'gold_plain+diamond': 'diamond' }, others_as: 'gold_plain' });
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
    /* The option alone decides: the same draft is checked in full for a Super admin. */
    assert.deepEqual(Object.keys(validateRsoIncentive(config, SUPER)), ['inc-slab-diamond-0-rate', 'inc-bill-share',
        'inc-bill-amount-gold_plain', 'inc-bill-amount-antique', 'inc-bill-amount-diamond']);
    assert.deepEqual(Object.keys(reviewRsoIncentive(config, SUPER).errors), Object.keys(validateRsoIncentive(config, SUPER)));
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
    /* The two sentences a viewer who is not a Super admin reads, each written once (drawn by role further down). */
    for (const sentence of ['Only a Super admin can change this section.', 'Not set up. A Super admin sets this rule.']) {
        assert.equal(page.split(sentence).length - 1, 1, sentence);
    }
    assert.match(page, /<Section id="tgx-inc-bill" title="Kitty on bill"/);
    assert.match(page, /id\.startsWith\('inc-bill-'\)\s*\?\s*'tgx-inc-bill'/);
    const broken = seedRsoIncentive(reply({ kittyBill: { ...savedRule(), min_share_pct: '', amount_gold_plain: '', amount_antique: '', amount_diamond: '' } }), SUPER);
    const ids = Object.keys(validateRsoIncentive(broken, SUPER));
    assert.equal(ids.length, 4);
    for (const id of ids) {
        assert.ok(id.startsWith('inc-bill-'), id);
        assert.ok(page.includes(`numberField('${id}',`), `${id} has an input`);
    }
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
   filter and the history panel are stand-ins. A server render keeps no state
   and runs no effect, so for the page's own module only, useState is a store
   that survives between renders and useEffect runs when the probe says so.
   That is enough for the page to load its config the way it does in a browser
   (read mode); edit mode starts from a kept draft, the way the page restores
   one. The bundle is built on first use, so a page that cannot be bundled
   fails these tests and leaves the model tests above running. */
const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_PATH = '/src/pages/targets/SetRsoIncentive.jsx';
const STAND_INS = {
    '/src/hooks/useApiQuery.js': 'export const useApiQuery = () => ({ data: globalThis.__rsoIncentiveScreen.reply, loading: false, error: null, backgroundError: null, isFetching: false, refetch() {} });',
    '/src/context/AuthContext.jsx': 'export const useAuth = () => ({ user: globalThis.__rsoIncentiveScreen.user });',
    '/src/pages/targets/TargetMonthFilter.jsx': 'export const TargetMonthFilter = () => null;',
    '/src/pages/org/EntityHistoryPanel.jsx': 'export const EntityHistoryPanel = () => null;',
    '/src/api/targets.js': 'export const targetsApi = {}; export const downloadBlob = () => {};',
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
const screenReply = (kittyBill) => ({
    source: 'saved', scheme: { id: 1, status: 'draft' },
    settings: { kitty_basis: 'net_after_refund', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
    slabs: { diamond: [{ threshold_pct: 0, rate: 0.25, rate_type: 'pct' }, { threshold_pct: 9, rate: 0.4, rate_type: 'pct' }] },
    tagBonuses: [], gates: [], specialTags: [],
    slabBasis: { diamond: 'showroom_share', antique: 'own_target' }, kittyBill,
});
let screenViewers = 0;
/** Set RSO Incentive as `role` sees a month whose rule from the API is
 *  `kittyBill`: loaded and left in read mode, or (editing) opened on a kept
 *  draft. Returns the page markup, the Kitty on bill section, its two cards
 *  without the help text, and the summary tile. */
const openScreen = async ({ role, kittyBill, editing = false }) => {
    const { renderPage, queryClient, pageHooks } = await loadScreen();
    /* A new viewer each time: no draft of an earlier one is restored. */
    const user = { id: 990000 + (screenViewers += 1), account_type: 'admin', role };
    const reply = screenReply(kittyBill);
    globalThis.__rsoIncentiveScreen = { user, reply };
    if (editing) {
        const cfg = seedRsoIncentive(reply, { billEditable: role === 'super_admin' });
        queryClient.setQueryData(['targets', 'incentive-draft', `${user.account_type}:${user.id}:${user.role}`, screenMonth], { cfg, baseline: cfg });
    }
    const draw = () => { pageHooks.beginRender(); return renderPage(screenMonth); };
    pageHooks.newPage();
    let html = draw();
    /* Read mode: the page's own load effect seeds the config, as in a browser. */
    if (!editing) { pageHooks.runEffects(); html = draw(); }
    const start = html.indexOf('id="tgx-inc-bill"');
    assert.ok(start > 0, 'the page drew its Kitty on bill section');
    const section = html.slice(start, html.indexOf('id="tgx-inc-special"'));
    /* The section's body up to its help text: the note (if any) and the cards. */
    const cards = section.slice(section.indexOf('class="ax-section-body"'), section.indexOf('<details'));
    const tile = /Kitty on bill<\/div><div class="ax-stat-value( ax-stat-missing)?">([^<]*)<\/div>(?:<div class="ax-stat-foot"><span>([^<]*)<\/span>)?/.exec(html);
    assert.ok(tile, 'the summary strip has a Kitty on bill tile');
    return { html, section, cards, tile: { value: tile[2], missing: Boolean(tile[1]), caption: tile[3] ?? null },
        editing: /class="tgx-savebar__state">/.test(html) };
};
const BILL_NOTE = 'Only a Super admin can change this section.';
const BILL_NOT_SET_UP = 'Not set up. A Super admin sets this rule.';
const BILL_OFF = 'Off — no per-bill Kitty incentive this month.';
const occurrences = (text, part) => text.split(part).length - 1;

test('section 6 on screen: while an admin edits the page, Kitty on bill stays text under one note; a Super admin gets its fields', async () => {
    const rule = savedRule();   // On: share 60, ₹30 / ₹75 / ₹150, Gold Plain + Diamond paid as Diamond, others counted

    const admin = await openScreen({ role: 'admin', kittyBill: rule, editing: true });
    assert.equal(admin.editing, true, 'the page is in edit mode');
    assert.match(admin.html, /<input[^>]*id="inc-negative-cut"/, 'and the rest of it has its fields');
    assert.match(admin.html, /role="combobox"[^>]*aria-label="Diamond \(% of sale\) slab picked by"/, 'slab basis included');
    assert.equal(occurrences(admin.html, BILL_NOTE), 1);
    assert.ok(admin.section.includes(`<p class="tgs-note">${BILL_NOTE}</p>`));
    assert.doesNotMatch(admin.section, /<input|<button|role="combobox"/, 'nothing in the section can be typed in or opened');
    /* The saved rule, exactly, as text. */
    assert.ok(admin.cards.includes('<p class="tgs-sentence">A bill earns a flat amount when Kitty (SLS + Draw discount) is 60% or more of the bill value.</p>'));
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
    assert.deepEqual(admin.tile, { value: 'On', missing: false, caption: '≥ 60% of bill' });

    const owner = await openScreen({ role: 'super_admin', kittyBill: rule, editing: true });
    assert.equal(owner.editing, true);
    assert.equal(occurrences(owner.html, BILL_NOTE), 0);
    assert.match(owner.cards, /<input[^>]*id="inc-bill-share"[^>]*value="60"/);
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

    /* A Super admin, editing: the owner's October figures are in the fields, switched off. */
    const edit = await openScreen({ role: 'super_admin', kittyBill: null, editing: true });
    assert.match(edit.cards, /role="combobox"[^>]*aria-label="Rule"[^>]*><span class="ax-select-value">Off<\/span>/);
    assert.match(edit.cards, /<input[^>]*id="inc-bill-share"[^>]*value="50"/);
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
    assert.deepEqual(on.tile, { value: 'On', missing: false, caption: '≥ 50% of bill' });

    /* A stored rule the screen cannot fully read (an older or hand-edited row): an admin's page still draws, with words for the gaps. */
    const gaps = await openScreen({ role: 'admin', kittyBill: { enabled: true, amount_gold_plain: 25, amount_antique: null, mix: { diamond: 'platinum' } }, editing: true });
    assert.ok(gaps.cards.includes('reaches the minimum share of the bill value; that share is not set.'));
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
