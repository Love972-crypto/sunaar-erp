import { toCsv, toReportCsv } from '../../utils/csv.js';

const SLAB_KEYS = ['kitty', 'diamond', 'antique', 'collection'];
/* The fingerprint turns the value under any of these keys into a number
   wherever the key appears in the config, so a name listed here must never
   also name an array or object. That is why the Kitty-on-bill amounts are the
   flat keys amount_gold_plain / amount_antique / amount_diamond: "diamond"
   and "antique" also name a slab ladder and a slab basis. */
const NUMBER_FIELDS = new Set(['threshold_pct', 'rate', 'tag_threshold', 'bonus_pct', 'min_tier', 'slabs_down', 'kitty_negative_deduct_pct', 'kitty_periods_count',
    'min_share_pct', 'min_multiple', 'min_upsell_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond']);

/* Owner rules, 9-Oct-2026 (both saved per month, never a code constant):
   a Diamond or Antique slab is picked either by the RSO's own achievement
   (own_target, as always) or by the showroom's share of its total sale
   (showroom_share); and "Kitty on bill" pays a flat ₹ per qualifying sale
   bill, at one of three rates chosen by the items on the bill. */
export const SLAB_BASIS_HEADS = ['diamond', 'antique'];
/* How a negative Kitty cycle is treated, saved per month as
   kitty_negative_basis: cut at the fixed %, cut at the previous paid
   window's slab (31-Jul-2026), or carried to the next cycle with the last
   cycle's negative cut at the Deduct % (owner 16-Oct-2026). */
export const KITTY_NEGATIVE_BASES = ['fixed_pct', 'prev_period_slab', 'carry_next_period'];
/* The three rates, and the seven item mixes, in the order the screen lists them. */
export const KITTY_BILL_CLASSES = ['gold_plain', 'antique', 'diamond'];
export const KITTY_BILL_MIXES = ['gold_plain', 'diamond', 'antique', 'gold_plain+diamond', 'diamond+antique', 'gold_plain+antique', 'gold_plain+diamond+antique'];
const KITTY_BILL_AMOUNTS = KITTY_BILL_CLASSES.map((rate) => `amount_${rate}`);

/* Owner 10-Oct-2026 midday (spec section 13): which bill qualifies is
   redefined. It was the Kitty DISCOUNT of the bill's sale lines (SLS + Draw
   discount) at a set share of the bill or more. It is now the bill's INVOICE
   AMOUNT at a set multiple of the SLS amount PAID on it or more, both from
   the Payment-Wise Collection data ("50000 ka sls h to 100000 ya usse jyada
   ka bill amount hona chaiye"). A rule on the new method says so in `method`
   and carries `min_multiple`; a rule saved before that has no `method` and is
   on the old method, with its `min_share_pct` and `base`. Nothing moves a
   saved month by itself: an old-method rule is read, shown and returned as it
   is until a Super admin saves it again.
   Owner 10-Oct-2026 afternoon (spec section 14): the new method is entered,
   stored and shown in the owner's own formula, "(Invoice_Amt-SLS)/Invoice_Amt:
   if Value Get >=50% usko dena h". Upsell % = (invoice amount − SLS amount) ÷
   invoice amount, and a bill qualifies at the month's `min_upsell_pct` or
   more. At the owner's 50 that is the very bills a multiple of 2 picks; the
   owner did not recognise the rule in "Min bill ÷ SLS = 2". A rule saved as a
   multiple by the release of midday stays one, read, shown and returned as it
   is, until a Super admin saves it again, and this screen saves only the
   upsell %. So a stored rule has one of three shapes (kittyBillShape). */
export const KITTY_BILL_UPSELL = 'sls_upsell';

/** Whether a rule is on the new method, by upsell. Anything else a rule holds
 *  there (nothing at all, for every rule saved before 10-Oct-2026 midday) is
 *  the old method: the API stores no other value. */
export const isKittyBillUpsell = (rule) => rule?.method === KITTY_BILL_UPSELL;

/* The three shapes a stored rule can have (spec 14.1), in the order they came:
   discount_share   no `method`: the old method, saved before 10-Oct-2026 midday;
   upsell_multiple  `method` and no `min_upsell_pct`: saved by the release of
                    midday, it holds `min_multiple`;
   upsell_pct       `method` and `min_upsell_pct`: what this screen saves. */
export const KITTY_BILL_SHAPES = ['discount_share', 'upsell_multiple', 'upsell_pct'];

/** The shape a rule is in, told the way the API tells it. `min_upsell_pct`
 *  counts as soon as the key is there, whatever it holds (blank and null too:
 *  the API then refuses the figure, it does not read the rule as a multiple),
 *  so a rule that holds both figures, which no release stores, is by %. */
export const kittyBillShape = (rule) => {
    if (!isKittyBillUpsell(rule)) return 'discount_share';
    return rule.min_upsell_pct !== undefined ? 'upsell_pct' : 'upsell_multiple';
};

/* The old method's "Bill value from" (owner 10-Oct-2026 morning, saved with
   the rule): what its minimum share is a share of. The bill's MRP with tax is
   its price before discounts; its final sale price with tax is what is left
   after them, so a draw bill of ₹70,000 off an MRP of ₹80,336 reads 87% of
   the MRP and 677% of the final price. The two values the API stores for an
   old-method rule. */
export const KITTY_BILL_BASES = ['mrp_with_tax', 'final_price_with_tax'];

/** The base an old-method rule is on. A rule saved before the choice existed
 *  has no `base`, and every one of those was paid on the final sale price:
 *  reading it any other way would move a saved month. A value that is neither
 *  of the two (the API stores no such value) reads the same way. */
export const kittyBillBase = (rule) => (rule?.base === 'mrp_with_tax' ? 'mrp_with_tax' : 'final_price_with_tax');

/** What a Super admin's screen shows while a month has no "Kitty on bill" rule
 *  saved (the API sends null): the owner's October 2026 values with the rule
 *  OFF, so the Super admin only switches it on. It is by upsell %, the bill
 *  at an upsell of 50% or more (owner 10-Oct-2026 afternoon, spec 14.1), in
 *  the key order the API stores such a rule in. A screen pre-fill only: the
 *  payout engine reads the saved rule and never sees these. */
export const defaultKittyBill = () => ({
    enabled: false,
    method: KITTY_BILL_UPSELL,
    min_upsell_pct: 50,
    amount_gold_plain: 25,
    amount_antique: 50,
    amount_diamond: 100,
    mix: {
        gold_plain: 'gold_plain',
        diamond: 'diamond',
        antique: 'antique',
        'gold_plain+diamond': 'gold_plain',
        'diamond+antique': 'diamond',
        'gold_plain+antique': 'antique',
        'gold_plain+diamond+antique': 'antique',
    },
    others_as: 'ignore',
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/* A number, or numeric text, as its number; other text stays as typed so the
   save can name it; anything else is blank (never an invented 0). */
const numberOrAsTyped = (value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : '';
    if (typeof value !== 'string') return '';
    return value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
};

/* Both heads, always: a month saved before the choice existed has no
   slabBasis and means own_target. */
const seedSlabBasis = (value) => Object.fromEntries(SLAB_BASIS_HEADS
    .map((head) => [head, value?.[head] === 'showroom_share' ? 'showroom_share' : 'own_target']));

/* The parts of a rule every shape shares, read the same way for each: the
   three amounts (a saved amount that is missing stays blank rather than
   taking the pre-fill), the seven mixes (a rate the screen does not know
   falls back to the pre-fill's) and the Others choice. */
const billAmounts = (value) => Object.fromEntries(KITTY_BILL_AMOUNTS.map((key) => [key, numberOrAsTyped(value[key])]));
const billMix = (value, preset) => Object.fromEntries(KITTY_BILL_MIXES
    .map((key) => [key, KITTY_BILL_CLASSES.includes(value.mix?.[key]) ? value.mix[key] : preset.mix[key]]));
const billOthers = (value) => (value.others_as === 'gold_plain' ? 'gold_plain' : 'ignore');

/* "Min upsell %" of the draft a rule becomes when Edit is pressed (owner
   10-Oct-2026 afternoon, spec 14.6). A rule that is by % keeps its own, as
   typed. A rule on the old discount share takes the pre-fill's 50, the
   owner's value. A rule saved as a multiple takes that 50 only when its
   multiple is exactly 2, the owner's own multiple and the very same test as
   50%; for any other multiple it is BLANK and the Super admin types it. A
   multiple is never turned into a % by arithmetic: that would put a figure
   nobody chose into a pay rule. */
const draftUpsellPct = (rule, preset) => {
    const shape = kittyBillShape(rule);
    if (shape === 'upsell_pct') return numberOrAsTyped(rule.min_upsell_pct);
    if (shape === 'upsell_multiple') return numberOrAsTyped(rule.min_multiple) === 2 ? preset.min_upsell_pct : '';
    return preset.min_upsell_pct;
};

/** A rule as the complete rule this screen saves: by upsell %, in the key
 *  order the API stores one in (the fingerprint compares text), and with
 *  nothing of the other two shapes left in it: no `min_multiple`, no
 *  `min_share_pct`, no `base`.
 *  A rule that is already by % keeps everything it says. Any other rule is
 *  CONVERTED (owner 10-Oct-2026 midday, spec 13.4; afternoon, spec 14.6): On
 *  or Off, its three amounts, its rate table and its Others choice are kept,
 *  what is the owner's own, and its % is draftUpsellPct's. Not a rule at all:
 *  the pre-fill.
 *  This is what a Super admin's draft becomes when Edit is pressed, and the
 *  one reading of a Super admin's rule the payload and the validation share,
 *  so what is checked is what is sent. */
export const kittyBillUpsellDraft = (rule) => {
    const preset = defaultKittyBill();
    if (!isPlainObject(rule)) return preset;
    return {
        enabled: rule.enabled === true,
        method: KITTY_BILL_UPSELL,
        min_upsell_pct: draftUpsellPct(rule, preset),
        ...billAmounts(rule),
        mix: billMix(rule, preset),
        others_as: billOthers(rule),
    };
};

/* The rule a Super admin's page loads, as it is stored: in the shape it was
   saved in, complete and in that shape's one key order. A rule on the old
   method, or saved as a multiple, stays what it is here (read mode shows
   what is stored, and the page's unsaved-change check compares the draft
   with it): an old-method rule's base is the one it names, and none means
   the final sale price (kittyBillBase); a rule saved as a multiple keeps its
   multiple and gains no %. */
const seedKittyBill = (value) => {
    if (!isPlainObject(value)) return kittyBillUpsellDraft(value);
    const shape = kittyBillShape(value);
    if (shape === 'upsell_pct') return kittyBillUpsellDraft(value);
    const preset = defaultKittyBill();
    if (shape === 'upsell_multiple') {
        return {
            enabled: value.enabled === true,
            method: KITTY_BILL_UPSELL,
            min_multiple: numberOrAsTyped(value.min_multiple),
            ...billAmounts(value),
            mix: billMix(value, preset),
            others_as: billOthers(value),
        };
    }
    return {
        enabled: value.enabled === true,
        min_share_pct: numberOrAsTyped(value.min_share_pct),
        ...billAmounts(value),
        mix: billMix(value, preset),
        others_as: billOthers(value),
        base: kittyBillBase(value),
    };
};

/* Owner 9-Oct-2026 (spec section 6): only a Super admin may create, change,
   switch on or off, or clear the Kitty-on-bill rule. The seed, the validation
   and the payload each take `billEditable` for that; left out it is false,
   the safe side. Then the draft holds the rule exactly as the API sent it
   (null stays null: no pre-fill), the save returns it untouched and its
   figures are not checked, because that viewer cannot correct them. The API
   refuses (403) any save of theirs that would alter the rule. The rule's
   shape (10-Oct-2026) is part of the rule: that viewer's rule is never
   converted, no `method`, no `min_upsell_pct` and no `base` is added to a
   rule that was stored without one, and the screen reads them with
   kittyBillShape and kittyBillBase. */

/* The rule for a viewer who may not change it: what the API sent, as a copy,
   so the draft never shares an object with the cached reply. */
const loadedKittyBill = (value) => (value == null ? null : JSON.parse(JSON.stringify(value)));

export const seedRsoIncentive = (data, { billEditable = false } = {}) => {
    const settings = { ...(data.settings || {}) };
    if (settings.kitty_negative_deduct_pct != null && settings.kitty_negative_deduct_pct !== '') {
        const value = Number(settings.kitty_negative_deduct_pct);
        if (Number.isFinite(value)) settings.kitty_negative_deduct_pct = value;
    }
    const periods = Number(settings.kitty_periods_count);
    settings.kitty_periods_count = Number.isFinite(periods) && periods >= 1 ? Math.trunc(periods) : 1;
    /* Three bases the API stores; anything else is the default, fixed %. The
       third, carry_next_period (owner 16-Oct-2026), carries a negative cycle
       to the next one and cuts the last cycle's negative at the Deduct %. */
    settings.kitty_negative_basis = KITTY_NEGATIVE_BASES.includes(settings.kitty_negative_basis) ? settings.kitty_negative_basis : 'fixed_pct';
    return {
        settings,
        slabs: Object.fromEntries(SLAB_KEYS.map((head) => [head, (data.slabs?.[head] || []).map((row) => ({ ...row }))])),
        tagBonuses: (data.tagBonuses || []).map((row) => ({ ...row, main_category: row.main_category || '' })),
        gates: (data.gates || []).map((row) => ({ ...row, gate_category: row.gate_category || '', direction: row.direction === 'up' ? 'up' : 'down' })),
        specialTags: (data.specialTags || []).map((row) => ({ ...row, main_category: row.main_category || '' })),
        slabBasis: seedSlabBasis(data.slabBasis),
        kittyBill: billEditable ? seedKittyBill(data.kittyBill) : loadedKittyBill(data.kittyBill),
        /* Whether the API sent a rule (the month's own, or last month's carried
           forward). A Super admin's draft holds the pre-fill when it sent none,
           and a rule saved with the same figures looks identical: this keeps
           the two apart for read mode and for the save. Never sent to the API. */
        kittyBillLoaded: isPlainObject(data.kittyBill),
    };
};

export const incentiveFingerprint = (config) => JSON.stringify(config, (key, value) => (
    NUMBER_FIELDS.has(key) && value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value) : value
));

/** The config PUT /targets/incentive receives: the draft as typed, with the
 *  two per-month choices in the shape the API stores. slabBasis carries both
 *  heads. The Kitty-on-bill rule of a viewer who may change it (billEditable)
 *  always goes as a rule by upsell % (owner 10-Oct-2026 afternoon, spec
 *  14.5): `method`, `min_upsell_pct` and its three amounts as numbers, the
 *  rate table and the Others choice, and no `min_multiple`, `min_share_pct`
 *  or `base`. The API tells the three shapes apart by those keys, and refuses
 *  a rule sent in an older shape where that would move a month back. A draft
 *  that is still in one is converted on the way (kittyBillUpsellDraft); the
 *  page converts it when Edit is pressed, so the Super admin sees what is
 *  sent. A % left blank by that conversion goes blank, and the API refuses
 *  it: the validation below asks for it first.
 *  While the month had no rule, a draft that is Off and still holds only the
 *  screen's pre-fill goes as null, so saving any other change leaves a month
 *  that never had the rule exactly as it was ("never configured") instead of
 *  writing the pre-fill into it. A month that did have a rule always gets
 *  the complete rule back: switching it Off stores it Off, it does not clear
 *  it. From any other viewer the rule goes back exactly as the API sent it
 *  (spec section 6), in the shape it is stored in: a rule stored without
 *  `method`, without `min_upsell_pct` or without `base` returns without it,
 *  so the API finds the rule it holds. A draft that never held one of the two
 *  choices (slabBasis, kittyBill) does not send it: the API reads a missing
 *  key as "unchanged" and refuses the save where that would drop a saved
 *  choice, which a default sent from here would silently overwrite.
 *  kittyNegativeBases tells the API this page knows "Carry to next cycle,
 *  cut on last" (owner 16-Oct-2026): a page without it would show a carry month as
 *  Fixed %, so the API refuses its save on such a month. */
export const rsoIncentivePayload = (config, { billEditable = false } = {}) => {
    const { kittyBillLoaded, ...payload } = config;
    payload.kittyNegativeBases = KITTY_NEGATIVE_BASES;
    if (config.slabBasis !== undefined) payload.slabBasis = seedSlabBasis(config.slabBasis);
    if (billEditable && config.kittyBill !== undefined) {
        const bill = kittyBillUpsellDraft(config.kittyBill);
        const untouched = !kittyBillLoaded && !bill.enabled && JSON.stringify(bill) === JSON.stringify(kittyBillUpsellDraft(defaultKittyBill()));
        payload.kittyBill = untouched ? null : bill;
    }
    return payload;
};

/** Reject incomplete rows rather than letting the existing API silently skip them.
 * No new percentage/rate ceilings, sorting or payout calculations are introduced. */
export const validateRsoIncentive = (config, { billEditable = false } = {}) => {
    const errors = {};
    const number = (id, value, { integer = false, min, max, above, below } = {}) => {
        if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value))) errors[id] = 'Enter a number.';
        else if (integer && !Number.isInteger(Number(value))) errors[id] = 'Enter a whole number.';
        else if (above != null && !(Number(value) > above)) errors[id] = `Enter more than ${above}.`;
        else if (below != null && !(Number(value) < below)) errors[id] = `Enter less than ${below}.`;
        else if (min != null && Number(value) < min) errors[id] = `Enter ${min} or more.`;
        else if (max != null && Number(value) > max) errors[id] = `Enter ${max} or less.`;
    };
    number('inc-negative-cut', config.settings.kitty_negative_deduct_pct, { min: 0 });
    number('inc-periods', config.settings.kitty_periods_count, { integer: true, min: 1, max: 10 });
    for (const head of SLAB_KEYS) (config.slabs[head] || []).forEach((row, index) => {
        number(`inc-slab-${head}-${index}-threshold`, row.threshold_pct);
        number(`inc-slab-${head}-${index}-rate`, row.rate);
    });
    config.tagBonuses.forEach((row, index) => {
        number(`inc-bonus-${index}-threshold`, row.tag_threshold);
        number(`inc-bonus-${index}-rate`, row.bonus_pct);
        number(`inc-bonus-${index}-tier`, row.min_tier, { integer: true, min: 1 });
    });
    config.gates.forEach((row, index) => {
        number(`inc-gate-${index}-threshold`, row.threshold_pct);
        number(`inc-gate-${index}-slabs`, row.slabs_down, { integer: true, min: 1 });
    });
    /* Kitty on bill, in the page's order (after Gates). Checked whether the
       rule is On or Off: the API stores the whole rule and refuses a blank
       figure either way. "Min upsell %" must be more than 0 and less than 100
       (owner 10-Oct-2026 afternoon, spec 14.6): at 0 a bill with no upsell at
       all would be paid, and an upsell of 100% cannot happen on a bill that
       has an SLS amount. Blank is refused too, which is what the % of a
       month saved at another multiple than 2 is until the Super admin types
       it. What is checked is the rule the save sends, the one by upsell %
       (kittyBillUpsellDraft): the multiple or the share of a rule in an older
       shape is not sent and has no field any more, so it can stop nothing.
       Only for a viewer who may change the rule: anyone else has no field to
       correct, so a figure of theirs must never stop the rest of their save. */
    if (billEditable && config.kittyBill) {
        const bill = kittyBillUpsellDraft(config.kittyBill);
        number('inc-bill-upsell', bill.min_upsell_pct, { above: 0, below: 100 });
        for (const rate of KITTY_BILL_CLASSES) number(`inc-bill-amount-${rate}`, bill[`amount_${rate}`], { min: 0 });
    }
    config.specialTags.forEach((row, index) => {
        if (!String(row.tag_id ?? '').trim()) errors[`inc-special-${index}-tag`] = 'Enter a tag ID.';
        number(`inc-special-${index}-rate`, row.rate);
    });
    return errors;
};

/* Owner decision OQ-16 (14-Sep-2026, warn-only): a negative slab threshold
   or rate, tag-bonus threshold or bonus %, gate threshold or special-tag rate
   still SAVES, exactly as the API stores it and the payout engine reads it
   today — the admin sees each one in a single review before the save, then
   saves or goes back. Nothing here changes payout math, and nothing that
   validateRsoIncentive allows becomes an error. Blank rows stay errors
   (validateRsoIncentive), because the API would silently skip them. */
const SLAB_LABEL = { kitty: 'Kitty', diamond: 'Diamond', antique: 'Antique / PJWS', collection: 'Kitty Collection' };

const negativeValue = (value) => {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const number = Number(value);
    return Number.isFinite(number) && number < 0 ? number : null;
};

/** { errors, warnings }: errors are validateRsoIncentive's (they block the
 *  save and take focus); warnings list every negative value, each with the
 *  id of its input, for the pre-save review. */
export const reviewRsoIncentive = (config, { billEditable = false } = {}) => {
    const errors = validateRsoIncentive(config, { billEditable });
    const warnings = [];
    const flag = (id, subject, value) => {
        const number = negativeValue(value);
        if (number !== null && !errors[id]) warnings.push({ id, message: `${subject} is negative (${number}).` });
    };
    for (const head of SLAB_KEYS) {
        /* The threshold is named the way the head's card names it (9-Oct-2026). */
        const threshold = config.slabBasis?.[head] === 'showroom_share' ? 'showroom share threshold' : 'achievement threshold';
        (config.slabs[head] || []).forEach((row, index) => {
            const subject = `${SLAB_LABEL[head]} slab ${index + 1}`;
            flag(`inc-slab-${head}-${index}-threshold`, `${subject} ${threshold}`, row.threshold_pct);
            flag(`inc-slab-${head}-${index}-rate`, `${subject} rate`, row.rate);
        });
    }
    config.tagBonuses.forEach((row, index) => {
        /* "Tag number": the engine compares the numeric TAG ID, not a ₹ value. */
        flag(`inc-bonus-${index}-threshold`, `Bonus ${index + 1} tag number threshold`, row.tag_threshold);
        flag(`inc-bonus-${index}-rate`, `Bonus ${index + 1} bonus %`, row.bonus_pct);
    });
    config.gates.forEach((row, index) => flag(`inc-gate-${index}-threshold`, `Gate ${index + 1} % threshold`, row.threshold_pct));
    config.specialTags.forEach((row, index) => {
        const tag = String(row.tag_id ?? '').trim();
        flag(`inc-special-${index}-rate`, `Special tag ${index + 1}${tag ? ` (${tag})` : ''} rate`, row.rate);
    });
    return { errors, warnings };
};

const SPECIAL_TAG_COLUMNS = [
    { key: 'main_category', label: 'Main Category' }, { key: 'tag_id', label: 'Tag ID' },
    { key: 'rate', label: 'Rate', format: (value) => value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value) : value },
    { key: 'rate_type', label: 'Type', format: (value) => value === 'flat' ? '₹' : '%' },
];

export const specialTagCsv = (rows) => toCsv(rows, SPECIAL_TAG_COLUMNS);

/** "Download current" (SEC-19): the report block, then the same four columns
 *  Upload CSV reads. Tag ID is a text column, so 00099 keeps its zeros in a
 *  spreadsheet; the import finds the table under the report block. */
export const specialTagReportCsv = (rows, meta = {}) => toReportCsv(meta, rows,
    SPECIAL_TAG_COLUMNS.map((column) => (column.key === 'tag_id' ? { ...column, text: true } : column)));
