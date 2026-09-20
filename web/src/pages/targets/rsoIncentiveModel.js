import { toCsv, toReportCsv } from '../../utils/csv.js';

const SLAB_KEYS = ['kitty', 'diamond', 'antique', 'collection'];
const NUMBER_FIELDS = new Set(['threshold_pct', 'rate', 'tag_threshold', 'bonus_pct', 'min_tier', 'slabs_down', 'kitty_negative_deduct_pct', 'kitty_periods_count']);

export const seedRsoIncentive = (data) => {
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
    };
};

export const incentiveFingerprint = (config) => JSON.stringify(config, (key, value) => (
    NUMBER_FIELDS.has(key) && value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value) : value
));

/** Reject incomplete rows rather than letting the existing API silently skip them.
 * No new percentage/rate ceilings, sorting or payout calculations are introduced. */
export const validateRsoIncentive = (config) => {
    const errors = {};
    const number = (id, value, { integer = false, min, max } = {}) => {
        if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value))) errors[id] = 'Enter a number.';
        else if (integer && !Number.isInteger(Number(value))) errors[id] = 'Enter a whole number.';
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
export const reviewRsoIncentive = (config) => {
    const errors = validateRsoIncentive(config);
    const warnings = [];
    const flag = (id, subject, value) => {
        const number = negativeValue(value);
        if (number !== null && !errors[id]) warnings.push({ id, message: `${subject} is negative (${number}).` });
    };
    for (const head of SLAB_KEYS) (config.slabs[head] || []).forEach((row, index) => {
        const subject = `${SLAB_LABEL[head]} slab ${index + 1}`;
        flag(`inc-slab-${head}-${index}-threshold`, `${subject} achievement threshold`, row.threshold_pct);
        flag(`inc-slab-${head}-${index}-rate`, `${subject} rate`, row.rate);
    });
    config.tagBonuses.forEach((row, index) => {
        flag(`inc-bonus-${index}-threshold`, `Bonus ${index + 1} tag value threshold`, row.tag_threshold);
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
