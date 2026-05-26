/* ───────────────────────────────────────────────────────────────────────
   Master product names service — single source of truth for the catalog
   of sub-category / product names available under each main category.

   Data source (unioned):
     - sales.transactions.cat            — every product name we've ever sold
     - inventory.stock_snapshots."Categary"
       (typo preserved by the SP)        — every product name currently in stock,
                                           from the most recent snapshot only

   Both tables are already classified into the four canonical main-category
   slugs via _main_category. Names are normalised to UPPER(TRIM(...)) so
   "Finger Ring Ladies", "FINGER RING LADIES " and "finger ring ladies" all
   collapse to one entry.

   Vendor product creation + bulk upload validate against this list to
   prevent free-text typos and keep names consistent across catalog and
   sales / stock analytics. (Phase B will wire the validation in.)

   Cache: in-memory Map<slug, { data, expires }> with 5-minute TTL — the
   master list barely changes (new product names appear only when the
   business genuinely adds an SKU type), so a short cache + manual
   invalidation is plenty. Process-local; restart clears it.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';

/* ─── Canonical main categories ───────────────────────────────────────── */
export const MAIN_CATEGORIES = [
    { slug: 'gold-plain',        label: 'Gold Plain'        },
    { slug: 'diamond-jewellery', label: 'Diamond Jewellery' },
    { slug: 'pjws',              label: 'PJWS Jewellery'    },
    { slug: 'others',            label: 'Others'            },
];

const MAIN_CATEGORY_SLUGS = new Set(MAIN_CATEGORIES.map((c) => c.slug));

/* ─── In-memory cache (5-min TTL) ─────────────────────────────────────── */
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map(); // slug -> { data: string[], expires: number }

const cacheGet = (slug) => {
    const entry = cache.get(slug);
    if (!entry) return null;
    if (Date.now() > entry.expires) {
        cache.delete(slug);
        return null;
    }
    return entry.data;
};

const cacheSet = (slug, data) => {
    cache.set(slug, { data, expires: Date.now() + CACHE_TTL_MS });
};

/** Drop the cache (entire or per-slug). Exposed for admin-triggered refresh. */
export const invalidateCache = (slug = null) => {
    if (slug) cache.delete(slug);
    else cache.clear();
};

/* ─── Public API ──────────────────────────────────────────────────────── */

/** List the four canonical main categories with display labels. */
export const listMainCategories = () => MAIN_CATEGORIES.slice();

/** Validate a main-category slug; throws 400-style error if unknown. */
const ensureValidSlug = (slug) => {
    const s = String(slug || '').trim();
    if (!MAIN_CATEGORY_SLUGS.has(s)) {
        throw Object.assign(
            new Error(`Unknown main_category "${slug}". Expected one of: ${[...MAIN_CATEGORY_SLUGS].join(', ')}`),
            { status: 400 },
        );
    }
    return s;
};

/**
 * Return a sorted unique array of UPPERCASE product names for the given
 * main category, sourced from sales + latest-stock snapshot.
 */
export const listProductNames = async (mainCategorySlug) => {
    const slug = ensureValidSlug(mainCategorySlug);
    const cached = cacheGet(slug);
    if (cached) return cached;

    const { rows } = await pool.query(
        `WITH sales_names AS (
             SELECT DISTINCT UPPER(TRIM(cat)) AS name
               FROM sales.transactions
              WHERE _main_category = $1
                AND cat IS NOT NULL
                AND TRIM(cat) <> ''
         ),
         stock_names AS (
             SELECT DISTINCT UPPER(TRIM("Categary")) AS name
               FROM inventory.stock_snapshots
              WHERE snapshot_date = (SELECT MAX(snapshot_date) FROM inventory.stock_snapshots)
                AND _main_category = $1
                AND "Categary" IS NOT NULL
                AND TRIM("Categary") <> ''
         )
         SELECT name FROM (
             SELECT name FROM sales_names
             UNION
             SELECT name FROM stock_names
         ) u
         WHERE name <> ''
         ORDER BY name`,
        [slug],
    );

    const names = rows.map((r) => r.name);
    cacheSet(slug, names);
    return names;
};

/**
 * Whether `name` is one of the canonical product names for the slug.
 * Normalised to UPPER(TRIM(...)) before compare.
 */
export const isValidProductName = async (mainCategorySlug, name) => {
    const slug = ensureValidSlug(mainCategorySlug);
    const norm = String(name || '').trim().toUpperCase();
    if (!norm) return false;
    const list = await listProductNames(slug);
    return list.includes(norm);
};

/**
 * Bulk validate. Returns `{ valid, invalid }`, each containing the
 * normalised UPPERCASE names — handy for bulk-upload row reporting.
 */
export const validateBulkNames = async (mainCategorySlug, names) => {
    const slug = ensureValidSlug(mainCategorySlug);
    const list = await listProductNames(slug);
    const set = new Set(list);
    const valid = [];
    const invalid = [];
    for (const raw of names || []) {
        const norm = String(raw || '').trim().toUpperCase();
        if (!norm) { invalid.push(raw); continue; }
        (set.has(norm) ? valid : invalid).push(norm);
    }
    return { valid, invalid };
};

/** Convenience: return all-categories map (for prefetching). */
export const listAllProductNames = async () => {
    const out = {};
    /* Serial to keep the connection pool quiet — these are short queries. */
    for (const { slug } of MAIN_CATEGORIES) {
        // eslint-disable-next-line no-await-in-loop
        out[slug] = await listProductNames(slug);
    }
    return out;
};
