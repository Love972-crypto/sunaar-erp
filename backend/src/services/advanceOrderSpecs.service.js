import { pool } from '../config/db.js';
import { ensureSchema } from './advanceOrdersStorage.service.js';

const error = (status, message) => Object.assign(new Error(message), { status });

export const ADVANCE_ORDER_CATEGORIES = new Set(['pjws', 'gold_plain', 'diamond']);

const CATEGORY_ALIASES = new Map([
    ['pjws', 'pjws'],
    ['antique', 'pjws'],
    ['antique jewellery', 'pjws'],
    ['pjws jewellery', 'pjws'],
    ['gold_plain', 'gold_plain'],
    ['gold-plain', 'gold_plain'],
    ['gold plain', 'gold_plain'],
    ['diamond', 'diamond'],
    ['diamond-jewellery', 'diamond'],
    ['diamond_jewellery', 'diamond'],
    ['diamond jewellery', 'diamond'],
]);

const OPTION_TYPES = {
    goldcarat:       { db: 'gold_carat', key: 'goldCarat' },
    diamondcolor:    { db: 'diamond_color', key: 'diamondColor' },
    clarity:         { db: 'diamond_clarity', key: 'clarity' },
    diamondclarity:  { db: 'diamond_clarity', key: 'clarity' },
    goldcolor:       { db: 'gold_color', key: 'goldColor' },
};

const normalizeToken = (value) => String(value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');

export const normalizeCategory = (value) => {
    const normalized = CATEGORY_ALIASES.get(String(value ?? '').trim().toLowerCase());
    if (!normalized) throw error(400, 'Select a valid category.');
    return normalized;
};

const requiredText = (value, label, max = 50) => {
    const text = String(value ?? '').trim().replace(/\s+/g, ' ');
    if (!text) throw error(400, `${label} is required.`);
    if (text.length > max) throw error(400, `${label} must be ${max} characters or fewer.`);
    return text;
};

const positiveDecimal = (value, label) => {
    const raw = String(value ?? '').trim();
    if (!/^(?:\d+|\d*\.\d{1,3})$/.test(raw)) {
        throw error(400, `${label} must be a positive number with up to 3 decimal places.`);
    }
    const number = Number(raw);
    if (!Number.isFinite(number) || number <= 0 || number > 999999999.999) {
        throw error(400, `${label} must be a positive number.`);
    }
    return number;
};

const range = (input, minKey, maxKey, label) => {
    const min = positiveDecimal(input[minKey], `${label} minimum`);
    const max = positiveDecimal(input[maxKey], `${label} maximum`);
    if (min > max) throw error(400, `${label} minimum cannot exceed maximum.`);
    return [min, max];
};

/**
 * Validate and canonicalize the editable vendor brief. Hidden category fields
 * are deliberately returned as null so stale form values can never leak into
 * a later category snapshot.
 */
export const normalizeAdvanceOrderBrief = (input = {}) => {
    const category = normalizeCategory(input.category);
    const productName = requiredText(input.productName, 'Product name', 180);
    const brief = {
        category,
        productName,
        grossWeightMin: null,
        grossWeightMax: null,
        netWeightMin: null,
        netWeightMax: null,
        goldCarat: null,
        diamondColor: null,
        clarity: null,
        goldColor: null,
        diamondCaratMin: null,
        diamondCaratMax: null,
    };

    if (category === 'pjws') {
        [brief.grossWeightMin, brief.grossWeightMax] = range(input, 'grossWeightMin', 'grossWeightMax', 'Gross weight');
        [brief.netWeightMin, brief.netWeightMax] = range(input, 'netWeightMin', 'netWeightMax', 'Net weight');
    } else if (category === 'gold_plain') {
        [brief.netWeightMin, brief.netWeightMax] = range(input, 'netWeightMin', 'netWeightMax', 'Net weight');
    } else {
        brief.goldCarat = requiredText(input.goldCarat, 'Gold carat');
        brief.diamondColor = requiredText(input.diamondColor, 'Diamond color');
        brief.clarity = requiredText(input.clarity ?? input.diamondClarity, 'Clarity');
        brief.goldColor = requiredText(input.goldColor, 'Gold color');
        [brief.diamondCaratMin, brief.diamondCaratMax] = range(input, 'diamondCaratMin', 'diamondCaratMax', 'Diamond carat');
    }
    return brief;
};

const numberOrNull = (value) => value == null || value === '' ? null : Number(value);

/** Convert stored snake_case columns to the public camelCase spec contract. */
export const specificationsFromRow = (row) => {
    if (!row?.requested_category) return null;
    return {
        category: row.requested_category,
        grossWeightMin: numberOrNull(row.gross_weight_min),
        grossWeightMax: numberOrNull(row.gross_weight_max),
        netWeightMin: numberOrNull(row.net_weight_min),
        netWeightMax: numberOrNull(row.net_weight_max),
        goldCarat: row.gold_carat ?? null,
        diamondColor: row.diamond_color ?? null,
        clarity: row.diamond_clarity ?? null,
        goldColor: row.gold_color ?? null,
        diamondCaratMin: numberOrNull(row.diamond_carat_min),
        diamondCaratMax: numberOrNull(row.diamond_carat_max),
    };
};

export const briefSqlValues = (brief) => [
    brief.category,
    brief.productName,
    brief.grossWeightMin,
    brief.grossWeightMax,
    brief.netWeightMin,
    brief.netWeightMax,
    brief.goldCarat,
    brief.diamondColor,
    brief.clarity,
    brief.goldColor,
    brief.diamondCaratMin,
    brief.diamondCaratMax,
];

/** Diamond selections must come from the persistent searchable masters. */
export const assertBriefOptionsExist = async (client, brief) => {
    if (brief?.category !== 'diamond') return;
    const expected = [
        ['gold_carat', brief.goldCarat, 'Gold carat'],
        ['diamond_color', brief.diamondColor, 'Diamond color'],
        ['diamond_clarity', brief.clarity, 'Clarity'],
        ['gold_color', brief.goldColor, 'Gold color'],
    ];
    const params = [];
    const predicates = expected.map(([type, value], index) => {
        params.push(type, value);
        const start = index * 2 + 1;
        return `(option_type=$${start} AND LOWER(BTRIM(value))=LOWER(BTRIM($${start + 1})))`;
    });
    const { rows } = await client.query(
        `SELECT option_type, LOWER(BTRIM(value)) AS normalized_value
           FROM orders.advance_order_spec_options
          WHERE is_active=TRUE AND (${predicates.join(' OR ')})`,
        params);
    const found = new Set(rows.map((row) => `${row.option_type}|${row.normalized_value}`));
    for (const [type, value, label] of expected) {
        if (!found.has(`${type}|${String(value).trim().toLowerCase()}`)) {
            throw error(400, `${label} is not an active saved option.`);
        }
    }
};

const publicOption = (row) => ({ id: Number(row.id), value: row.value });

/** Persistent option masters, grouped exactly as the frontend fields. */
export const listSpecOptions = async () => {
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT id, option_type, value
           FROM orders.advance_order_spec_options
          WHERE is_active = TRUE
          ORDER BY option_type, sort_order, LOWER(value), id`);
    const grouped = { goldCarat: [], diamondColor: [], clarity: [], goldColor: [] };
    const keyByDb = { gold_carat: 'goldCarat', diamond_color: 'diamondColor', diamond_clarity: 'clarity', gold_color: 'goldColor' };
    for (const row of rows) grouped[keyByDb[row.option_type]]?.push(publicOption(row));
    return grouped;
};

/** Create-once option. Duplicate casing/spacing returns the existing row. */
export const createSpecOption = async ({ actor, optionType, value }) => {
    await ensureSchema();
    if (!['super_admin', 'admin', 'inventory'].includes(actor?.role)) {
        throw error(403, 'Only the inventory team can add specification options.');
    }
    const type = OPTION_TYPES[normalizeToken(optionType)];
    if (!type) throw error(400, 'Select a valid option type.');
    const cleanValue = requiredText(value, 'Option value');

    const inserted = await pool.query(
        `INSERT INTO orders.advance_order_spec_options
            (option_type, value, created_by_type, created_by_id, created_by_name)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT DO NOTHING
         RETURNING id, option_type, value`,
        [type.db, cleanValue, actor?.account_type || 'system', actor?.sub ?? null, actor?.full_name ?? null]);
    let row = inserted.rows[0];
    if (!row) {
        const existing = await pool.query(
            `SELECT id, option_type, value
               FROM orders.advance_order_spec_options
              WHERE option_type=$1 AND LOWER(BTRIM(value))=LOWER(BTRIM($2))
              LIMIT 1`,
            [type.db, cleanValue]);
        row = existing.rows[0];
    }
    return { optionType: type.key, option: publicOption(row), created: !!inserted.rows[0] };
};
