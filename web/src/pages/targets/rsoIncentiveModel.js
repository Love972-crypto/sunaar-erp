import { toCsv, toReportCsv } from '../../utils/csv.js';

const SLAB_KEYS = ['kitty', 'diamond', 'antique', 'collection'];
/* The fingerprint turns the value under any of these keys into a number
   wherever the key appears in the config, so a name listed here must never
   also name an array or object. That is why the Kitty-on-bill amounts are the
   flat keys amount_gold_plain / amount_antique / amount_diamond: "diamond"
   and "antique" also name a slab ladder and a slab basis. */
const NUMBER_FIELDS = new Set(['threshold_pct', 'rate', 'tag_threshold', 'bonus_pct', 'min_tier', 'slabs_down', 'kitty_negative_deduct_pct', 'kitty_periods_count',
    'min_share_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond']);

/* Owner rules, 9-Oct-2026 (both saved per month, never a code constant):
   a Diamond or Antique slab is picked either by the RSO's own achievement
   (own_target, as always) or by the showroom's share of its total sale
   (showroom_share); and "Kitty on bill" pays a flat ₹ per qualifying sale
   bill, at one of three rates chosen by the items on the bill. */
export const SLAB_BASIS_HEADS = ['diamond', 'antique'];
/* The three rates, and the seven item mixes, in the order the screen lists them. */
export const KITTY_BILL_CLASSES = ['gold_plain', 'antique', 'diamond'];
export const KITTY_BILL_MIXES = ['gold_plain', 'diamond', 'antique', 'gold_plain+diamond', 'diamond+antique', 'gold_plain+antique', 'gold_plain+diamond+antique'];
const KITTY_BILL_NUMBERS = ['min_share_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond'];
/* Owner 10-Oct-2026 ("Bill value from", saved with the rule): what the rule's
   minimum share is a share of. The bill's MRP with tax is its price before
   discounts; its final sale price with tax is what is left after them, so a
   draw bill of ₹70,000 off an MRP of ₹80,336 reads 87% of the MRP and 677%
   of the final price. The two values the API stores, in the order the screen
   lists them. */
export const KITTY_BILL_BASES = ['mrp_with_tax', 'final_price_with_tax'];

/** The base a rule is on. A rule saved before the choice existed has no
 *  `base`, and every one of those was paid on the final sale price: reading
 *  it any other way would move a saved month. A value that is neither of the
 *  two (the API stores no such value) reads the same way. */
export const kittyBillBase = (rule) => (rule?.base === 'mrp_with_tax' ? 'mrp_with_tax' : 'final_price_with_tax');

/** What a Super admin's screen shows while a month has no "Kitty on bill" rule
 *  saved (the API sends null): the owner's October 2026 values with the rule
 *  OFF, so the Super admin only switches it on. It is on the MRP with tax,
 *  the owner's choice of 10-Oct-2026 for a rule that is yet to be made; a
 *  rule that is already saved keeps the base it has (kittyBillBase). A screen
 *  pre-fill only: the payout engine reads the saved rule and never sees
 *  these. */
export const defaultKittyBill = () => ({
    enabled: false,
    min_share_pct: 50,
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
    base: 'mrp_with_tax',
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

/* The complete rule in one key order (the fingerprint compares text). A saved
   amount that is missing stays blank rather than taking the pre-fill, and a
   saved rule without a base is on the final sale price, never on the
   pre-fill's MRP (kittyBillBase). */
const seedKittyBill = (value) => {
    const preset = defaultKittyBill();
    if (!isPlainObject(value)) return preset;
    return {
        enabled: value.enabled === true,
        ...Object.fromEntries(KITTY_BILL_NUMBERS.map((key) => [key, numberOrAsTyped(value[key])])),
        mix: Object.fromEntries(KITTY_BILL_MIXES
            .map((key) => [key, KITTY_BILL_CLASSES.includes(value.mix?.[key]) ? value.mix[key] : preset.mix[key]])),
        others_as: value.others_as === 'gold_plain' ? 'gold_plain' : 'ignore',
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
   base (10-Oct-2026) is part of the rule: no `base` is added to a rule that
   was stored without one, and the screen reads it with kittyBillBase. */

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
    settings.kitty_negative_basis = settings.kitty_negative_basis === 'prev_period_slab' ? 'prev_period_slab' : 'fixed_pct';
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
 *  goes with its four figures as numbers and always with its base (owner
 *  10-Oct-2026): the API takes a rule sent without `base` for one on the
 *  final sale price, and refuses it where that would move a month off MRP.
 *  While the month had no rule, a draft that is Off and still holds only the
 *  screen's pre-fill goes as null, so saving any other change leaves a month
 *  that never had the rule exactly as it was ("never configured") instead of
 *  writing the pre-fill into it. A month that did have a rule always gets
 *  the complete rule back: switching it Off stores it Off, it does not clear
 *  it. From any other viewer the rule goes back exactly as the API sent it
 *  (spec section 6): a rule stored without `base` returns without it, so the
 *  API finds the rule it holds. A draft that never held one of the two keys
 *  does not send it: the API reads a missing key as "unchanged" and refuses
 *  the save where that would drop a saved choice, which a default sent from
 *  here would silently overwrite. */
export const rsoIncentivePayload = (config, { billEditable = false } = {}) => {
    const { kittyBillLoaded, ...payload } = config;
    if (config.slabBasis !== undefined) payload.slabBasis = seedSlabBasis(config.slabBasis);
    if (billEditable && config.kittyBill !== undefined) {
        const bill = seedKittyBill(config.kittyBill);
        const untouched = !kittyBillLoaded && !bill.enabled && JSON.stringify(bill) === JSON.stringify(seedKittyBill(defaultKittyBill()));
        payload.kittyBill = untouched ? null : bill;
    }
    return payload;
};

/** Reject incomplete rows rather than letting the existing API silently skip them.
 * No new percentage/rate ceilings, sorting or payout calculations are introduced. */
export const validateRsoIncentive = (config, { billEditable = false } = {}) => {
    const errors = {};
    const number = (id, value, { integer = false, min, max, above } = {}) => {
        if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value))) errors[id] = 'Enter a number.';
        else if (integer && !Number.isInteger(Number(value))) errors[id] = 'Enter a whole number.';
        else if (above != null && !(Number(value) > above)) errors[id] = `Enter more than ${above}.`;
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
       figure either way, and a share of 0 would pay every bill with any Kitty.
       Only for a viewer who may change the rule: anyone else has no field to
       correct, so a figure of theirs must never stop the rest of their save. */
    if (billEditable && config.kittyBill) {
        number('inc-bill-share', config.kittyBill.min_share_pct, { above: 0 });
        for (const rate of KITTY_BILL_CLASSES) number(`inc-bill-amount-${rate}`, config.kittyBill[`amount_${rate}`], { min: 0 });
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
