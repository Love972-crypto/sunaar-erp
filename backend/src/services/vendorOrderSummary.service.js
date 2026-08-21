/* ───────────────────────────────────────────────────────────────────────
   Vendor order summary — "what did we actually order?" in one glance.

   A live order can run to 250 line items (VO-202608-0008), so the flat
   item list answers "which designs" but never "how much gold" or "how
   many rings". This rolls the same snapshot fields the Excel export
   already uses up into category → product-name totals.

   Measure per category:
     gold-plain / pjws / others  → net + gross weight in grams
     diamond-jewellery           → carat (weight still carried, because a
                                   diamond piece has gold in it too)

   Pure function over the item rows — no DB, no I/O — so the API response,
   the Excel export and the PDF builder can all share one answer.
   ─────────────────────────────────────────────────────────────────── */

export const CATEGORY_DISPLAY = {
    'gold-plain':        'Gold Plain',
    'diamond-jewellery': 'Diamond Jewellery',
    pjws:                'PJWS Jewellery',
    others:              'Others',
    /* Backward-compatible labels for historical category values. */
    gold_plain:          'Gold Plain',
    diamond:             'Diamond Jewellery',
    antique:             'PJWS Jewellery',
};

/* Legacy slugs are folded onto the canonical one so an order placed before
   the rename doesn't split into two summary rows. */
const CANONICAL_CATEGORY = {
    gold_plain: 'gold-plain',
    diamond:    'diamond-jewellery',
    antique:    'pjws',
};

/** Display order — matches the catalog's CATEGORY_SLUGS. */
const CATEGORY_ORDER = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];

const CARAT_CATEGORIES = new Set(['diamond-jewellery']);

const quantityOf = (value) => {
    const quantity = Number(value);
    return Number.isInteger(quantity) && quantity > 0 ? quantity : 1;
};

const numberOrZero = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
};

/* Weights are summed as floats, so 0.1 + 0.2 style drift is real once you
   add 250 lines. Round only at the very end, and only for display. */
const round3 = (value) => Math.round((value + Number.EPSILON) * 1000) / 1000;

const canonicalCategory = (raw) => {
    const key = String(raw ?? '').trim().toLowerCase();
    if (!key) return 'others';
    return CANONICAL_CATEGORY[key] || key;
};

const blankTotals = () => ({ lines: 0, pieces: 0, netWeight: 0, grossWeight: 0, diamondCarat: 0 });

const addItem = (bucket, { quantity, netWeight, grossWeight, diamondCarat }) => {
    bucket.lines += 1;
    bucket.pieces += quantity;
    bucket.netWeight += netWeight * quantity;
    bucket.grossWeight += grossWeight * quantity;
    bucket.diamondCarat += diamondCarat * quantity;
};

const finalise = (bucket) => ({
    ...bucket,
    netWeight: round3(bucket.netWeight),
    grossWeight: round3(bucket.grossWeight),
    diamondCarat: round3(bucket.diamondCarat),
});

/**
 * Roll order items up into category → product-name totals.
 *
 * @param {Array} items  order_items rows (snapshot_* fields)
 * @returns {{ totals: object, categories: Array }}
 */
export const buildOrderSummary = (items = []) => {
    const rows = Array.isArray(items) ? items : [];
    const byCategory = new Map();
    const totals = blankTotals();

    for (const item of rows) {
        const categoryKey = canonicalCategory(item?.snapshot_master_category);
        const name = String(item?.snapshot_name ?? '').trim() || 'Unnamed';

        const measured = {
            quantity:     quantityOf(item?.quantity),
            netWeight:    numberOrZero(item?.snapshot_net_weight),
            grossWeight:  numberOrZero(item?.snapshot_gross_weight),
            diamondCarat: numberOrZero(item?.snapshot_diamond_carat),
        };

        if (!byCategory.has(categoryKey)) {
            byCategory.set(categoryKey, { ...blankTotals(), products: new Map() });
        }
        const category = byCategory.get(categoryKey);

        if (!category.products.has(name)) {
            category.products.set(name, { name, ...blankTotals() });
        }

        addItem(category, measured);
        addItem(category.products.get(name), measured);
        addItem(totals, measured);
    }

    const categories = [...byCategory.entries()]
        .map(([key, value]) => {
            const { products, ...bucket } = value;
            const isCarat = CARAT_CATEGORIES.has(key);
            return {
                key,
                label: CATEGORY_DISPLAY[key] || key,
                /* The UI leads with one number per category; `measure` says
                   which one carries the meaning for this product line. */
                measure: isCarat ? 'carat' : 'weight',
                unit:    isCarat ? 'ct' : 'g',
                ...finalise(bucket),
                products: [...products.values()]
                    .map(finalise)
                    /* Biggest commitment first; ties alphabetical so the order
                       is stable between renders and between PDF regenerations. */
                    .sort((a, b) => b.pieces - a.pieces || a.name.localeCompare(b.name)),
            };
        })
        .sort((a, b) => {
            const ai = CATEGORY_ORDER.indexOf(a.key);
            const bi = CATEGORY_ORDER.indexOf(b.key);
            /* Unknown categories sort after the four canonical ones. */
            return (ai === -1 ? CATEGORY_ORDER.length : ai) - (bi === -1 ? CATEGORY_ORDER.length : bi)
                || a.label.localeCompare(b.label);
        });

    return { totals: finalise(totals), categories };
};
