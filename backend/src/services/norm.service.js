/* ───────────────────────────────────────────────────────────────────────
   Stock Norm service — manages the (product × weight-slab × branch)
   matrix of target piece counts.
   Hierarchy: stock_norm_products → stock_norm_slabs → stock_norm_values
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import * as XLSX from 'xlsx';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';

const MAIN_CATEGORY_ALIASES = {
    'gold plain': 'gold-plain',
    'gold-plain': 'gold-plain',
    goldplain: 'gold-plain',
    diamond: 'diamond-jewellery',
    'diamond jewellery': 'diamond-jewellery',
    'diamond jewelry': 'diamond-jewellery',
    'diamond-jewellery': 'diamond-jewellery',
    'diamond-jewelry': 'diamond-jewellery',
    pjws: 'pjws',
    other: 'others',
    others: 'others',
};

const normalizeMainCategory = (value = 'gold-plain') => {
    const raw = String(value || 'gold-plain').trim().toLowerCase();
    const spaced = raw.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    return MAIN_CATEGORY_ALIASES[raw] || MAIN_CATEGORY_ALIASES[spaced] || raw;
};

/** norm_type discriminator: 'product' (default) or 'mfg_type'.
 *  MFG-Type rows are children of a Product row (parent_product_id). */
const normalizeNormType = (t) => (t === 'mfg_type' ? 'mfg_type' : 'product');

const NORM_VARIANCE_CATEGORIES = new Set(['gold-plain', 'diamond', 'pjws']);
const NORM_VARIANCE_PAGE_SIZE = PAGINATION_PAGE_SIZE;
const NORM_VARIANCE_CONFIG = Object.freeze({
    below: Object.freeze({
        eligiblePredicate: 'v.norm_pcs > 0',
        comparisonPredicate: 'actual_pcs < norm_pcs',
        metricExpression: 'norm_pcs - actual_pcs',
        metricKey: 'shortagePcs',
        metricLabel: 'Shortage PCS',
        detailSheet: 'Below Norm',
        filenamePrefix: 'below-norm',
        categoryError: 'Unknown norm-shortage category.',
    }),
    above: Object.freeze({
        /* Start from an explicit value row, including zero. A missing
           stock_norm_values row is intentionally not an implicit zero. */
        eligiblePredicate: 'v.norm_pcs >= 0',
        comparisonPredicate: 'actual_pcs > norm_pcs',
        metricExpression: 'actual_pcs - norm_pcs',
        metricKey: 'excessPcs',
        metricLabel: 'Excess PCS',
        detailSheet: 'Above Norm',
        filenamePrefix: 'above-norm',
        categoryError: 'Unknown norm-overage category.',
    }),
});

const normVarianceError = (status, message, code) =>
    Object.assign(new Error(message), { status, code });

const todayYMD = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

const validateSnapshotDate = (value) => {
    const raw = String(value || todayYMD()).trim();
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(raw)
        ? new Date(`${raw}T00:00:00.000Z`)
        : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
        throw normVarianceError(400, 'date must be a valid YYYY-MM-DD value.', 'INVALID_DATE');
    }
    return raw;
};

const scopedBranchIds = (user) => {
    const ids = Array.isArray(user?.branch_ids)
        ? user.branch_ids.map(Number).filter((id) => Number.isInteger(id) && id > 0)
        : [];
    const fallback = Number(user?.branch_id);
    if (!ids.length && Number.isInteger(fallback) && fallback > 0) ids.push(fallback);
    return [...new Set(ids)];
};

/* Norm edits and order admissions must observe one committed sequence.
 * Import lazily because the capacity reader reuses this module's column
 * detection helpers; neither module runs migrations just by importing. */
const lockNormMutation = async (client) => {
    const { lockNormOrderCapacity } = await import('./normOrderCapacity.service.js');
    await lockNormOrderCapacity(client, []);
};

const queryNormMutation = async (sql, params) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockNormMutation(client);
        const result = await client.query(sql, params);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally { client.release(); }
};

/** Idempotent: ensures parent_product_id column + mfg_values table exist
 *  and migrates MFG types to GLOBAL (category-level, no parent). Each MFG
 *  type name exists ONCE per main_category — usable by all products.
 *
 *  Also makes sure `avg_weight` column exists on stock_norm_slabs — when
 *  NULL the dashboard falls back to the boundary formula (max × 0.80 for
 *  non-top, min × 1.20 for top). When set, the stored value wins so a
 *  slab can be tuned independently from its boundaries. */
let mfgSchemaPromise = null;
export const ensureMfgSchema = () => {
    if (!mfgSchemaPromise) {
        mfgSchemaPromise = initializeMfgSchema().catch((error) => {
            mfgSchemaPromise = null;
            throw error;
        });
    }
    return mfgSchemaPromise;
};

const initializeMfgSchema = async () => {
    /* One-shot migration tracker for stock-norm schema changes.
       Lets us run heavy one-time updates exactly once across deploys
       without re-running them on every boot. */
    await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory.stock_norm_migrations (
            flag        TEXT PRIMARY KEY,
            applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            note        TEXT
        )
    `);
    await pool.query(`
        ALTER TABLE inventory.stock_norm_slabs
            ADD COLUMN IF NOT EXISTS avg_weight NUMERIC(14,3);
        ALTER TABLE inventory.stock_norm_products
            ADD COLUMN IF NOT EXISTS norm_type VARCHAR(20) NOT NULL DEFAULT 'product';
        ALTER TABLE inventory.stock_norm_products
            ADD COLUMN IF NOT EXISTS parent_product_id INTEGER
            REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE;
        ALTER TABLE inventory.stock_norm_products
            DROP CONSTRAINT IF EXISTS stock_norm_products_main_category_name_key;

        CREATE TABLE IF NOT EXISTS inventory.stock_norm_mfg_values (
            id          SERIAL        PRIMARY KEY,
            slab_id     INTEGER       NOT NULL REFERENCES inventory.stock_norm_slabs(id)    ON DELETE CASCADE,
            branch_id   INTEGER       NOT NULL REFERENCES core.branches(id)                 ON DELETE CASCADE,
            mfg_type_id INTEGER       NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
            norm_pcs    INTEGER       NOT NULL DEFAULT 0,
            updated_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
            UNIQUE (slab_id, branch_id, mfg_type_id)
        );
        CREATE INDEX IF NOT EXISTS idx_mfg_values_slab   ON inventory.stock_norm_mfg_values (slab_id);
        CREATE INDEX IF NOT EXISTS idx_mfg_values_branch ON inventory.stock_norm_mfg_values (branch_id);
        CREATE INDEX IF NOT EXISTS idx_mfg_values_mfg    ON inventory.stock_norm_mfg_values (mfg_type_id);
    `);

    /* Migrate older nested MFG types to GLOBAL: clear parent_product_id.
       For duplicates (same name × category), keep the oldest and remap
       any norm-values to it. Idempotent. */
    await pool.query(`
        UPDATE stock_norm_products
           SET parent_product_id = NULL
         WHERE COALESCE(norm_type, 'product') = 'mfg_type'
           AND parent_product_id IS NOT NULL;
    `);
    await pool.query(`
        WITH dups AS (
            SELECT id, main_category, UPPER(name) AS uname,
                   FIRST_VALUE(id) OVER (
                       PARTITION BY main_category, UPPER(name)
                       ORDER BY id
                   ) AS keep_id
              FROM stock_norm_products
             WHERE COALESCE(norm_type,'product') = 'mfg_type'
        )
        UPDATE stock_norm_mfg_values v
           SET mfg_type_id = d.keep_id
          FROM dups d
         WHERE v.mfg_type_id = d.id
           AND d.id <> d.keep_id;
    `);
    await pool.query(`
        DELETE FROM stock_norm_products p
         WHERE COALESCE(p.norm_type,'product') = 'mfg_type'
           AND EXISTS (
               SELECT 1 FROM stock_norm_products p2
                WHERE COALESCE(p2.norm_type,'product') = 'mfg_type'
                  AND p2.main_category = p.main_category
                  AND UPPER(p2.name)   = UPPER(p.name)
                  AND p2.id < p.id
           );
    `);

    /* Now (main_category, norm_type, name) is unique for MFG types. */
    await pool.query(`
        DROP INDEX IF EXISTS inventory.uq_norm_products_scope_name;
        CREATE UNIQUE INDEX IF NOT EXISTS uq_norm_products_scope_name
            ON inventory.stock_norm_products (main_category, norm_type, name);
    `);

    /* ─── One-shot backfill: avg_weight for existing slabs ────────────
       The runtime now uses user-stored avg_weight exclusively (no auto
       formula). Older slabs that pre-date this change carry NULL
       avg_weight; backfill them ONCE using the original boundary
       formula so the dashboard keeps showing the same Norm Weight
       values it always did. After this runs, the user can edit any
       slab to change its avg — and that value stays. Future slabs
       added without an avg are an explicit user action; we do NOT
       auto-fill them again. The migration flag prevents re-running on
       subsequent boots. */
    try {
        const flag = await pool.query(
            `SELECT 1 FROM stock_norm_migrations WHERE flag = 'backfill_avg_weight_v1' LIMIT 1`,
        );
        if (flag.rowCount === 0) {
            const r = await pool.query(`
                WITH ranked AS (
                    SELECT id, product_id, min_weight, max_weight,
                           ROW_NUMBER() OVER (
                               PARTITION BY product_id
                               ORDER BY max_weight DESC, id DESC
                           ) AS rn
                      FROM stock_norm_slabs
                     WHERE avg_weight IS NULL
                )
                UPDATE stock_norm_slabs s
                   SET avg_weight = CASE
                           WHEN r.rn = 1 THEN r.min_weight * 1.20
                           ELSE                 r.max_weight * 0.80
                       END,
                       updated_at = NOW()
                  FROM ranked r
                 WHERE s.id = r.id
                   AND s.avg_weight IS NULL
            `);
            await pool.query(
                `INSERT INTO stock_norm_migrations (flag, note)
                 VALUES ('backfill_avg_weight_v1', $1)`,
                [`Filled ${r.rowCount} slabs with boundary avg (max × 0.80 / min × 1.20 for top).`],
            );
            console.log(`[norm-schema] backfilled avg_weight on ${r.rowCount} existing slabs (one-time).`);
        }
    } catch (e) {
        console.warn('[norm-schema] avg_weight backfill skipped:', e.message);
        throw e;
    }
};

// ─── Products ──────────────────────────────────────────────────────────
export const listProducts = async ({ main_category = 'gold-plain', norm_type } = {}) => {
    const main = normalizeMainCategory(main_category);
    const type = normalizeNormType(norm_type);

    await ensureMfgSchema();
    /* Auto-discover so newly arriving Products / MFG-Types in stock show
       up in the sidebar without manual setup. */
    await autoDiscoverNames(main, type);

    /* Detect stock columns so we can also compute actual_total
       (live pieces per product/mfg-type within this main_category). */
    const [productCol, weightCol] = await Promise.all([
        detectNameColumn(type),
        detectWeightColumn(main),
    ]);
    const hasActuals = !!(productCol && weightCol);

    /* Half-open slab semantics here too — see getProductGrid comment. */
    const actualsJoin = hasActuals ? `
      LEFT JOIN (
            SELECT p2.id AS product_id, COUNT(*)::int AS actual_total
              FROM stock_norm_products p2
              JOIN (
                    SELECT id, product_id, min_weight, max_weight,
                           ROW_NUMBER() OVER (
                               PARTITION BY product_id
                               ORDER BY max_weight DESC, id DESC
                           ) AS is_top
                      FROM stock_norm_slabs
                  ) sl ON sl.product_id = p2.id
              JOIN stock_snapshots    ss
                ON UPPER(COALESCE(NULLIF(TRIM(ss."${productCol}"::text), ''), '(BLANK)'))
                 = UPPER(TRIM(p2.name))
               AND ss._branch_id IS NOT NULL
               AND ss."${weightCol}" IS NOT NULL
               AND NULLIF(ss."${weightCol}"::text, '') IS NOT NULL
               AND (ss."${weightCol}"::text)::numeric >= sl.min_weight
               AND (
                     (ss."${weightCol}"::text)::numeric < sl.max_weight
                     OR (sl.is_top = 1 AND (ss."${weightCol}"::text)::numeric = sl.max_weight)
                   )
               AND ss.snapshot_date = (SELECT MAX(snapshot_date) FROM stock_snapshots)
         LEFT JOIN categories cc
                ON UPPER(cc.category_name) = UPPER(ss._category)
             WHERE p2.main_category = $1
               AND COALESCE(p2.norm_type, 'product') = $2
               AND (
                     UPPER(REGEXP_REPLACE(COALESCE(ss._main_category, ''), '[-_ ]+', ' ', 'g'))
                   = UPPER(REGEXP_REPLACE($1::text,                        '[-_ ]+', ' ', 'g'))
                  OR UPPER(REGEXP_REPLACE(COALESCE(cc.main_category,    ''), '[-_ ]+', ' ', 'g'))
                   = UPPER(REGEXP_REPLACE($1::text,                        '[-_ ]+', ' ', 'g'))
                   )
          GROUP BY p2.id
          ) a ON a.product_id = p.id` : '';

    const actualSelect = hasActuals
        ? `COALESCE(a.actual_total, 0)::int AS actual_total`
        : `0::int AS actual_total`;

    const sql = `
        SELECT p.id, p.main_category, p.name, p.is_active, p.sort_order,
               COALESCE(p.is_hidden, FALSE) AS is_hidden,
               p.stock_turn_divisor,
               p.created_at, p.updated_at,
               COALESCE(s.slab_count, 0)::int  AS slab_count,
               COALESCE(s.norm_total, 0)::int  AS norm_total,
               ${actualSelect}
          FROM stock_norm_products p
     LEFT JOIN (
            SELECT s.product_id,
                   COUNT(DISTINCT s.id) AS slab_count,
                   COALESCE(SUM(v.norm_pcs), 0) AS norm_total
              FROM stock_norm_slabs s
         LEFT JOIN stock_norm_values v ON v.slab_id = s.id
             GROUP BY s.product_id
          ) s ON s.product_id = p.id
         ${actualsJoin}
         WHERE p.main_category = $1
           AND COALESCE(p.norm_type, 'product') = $2
           AND p.parent_product_id IS NULL
      ORDER BY p.sort_order, p.name`;

    const { rows } = await pool.query(sql, [main, type]);
    return rows;
};

export const createProduct = async ({ main_category, name, norm_type }) => {
    await ensureMfgSchema();
    const main = normalizeMainCategory(main_category);
    const type = normalizeNormType(norm_type);
    const cleanName = String(name || '').trim().toUpperCase();
    if (!cleanName) throw Object.assign(new Error('Name is required.'), { status: 422 });
    /* Both products and MFG types are top-level (no parent). MFG types are
       category-level — same name reused across products via norm-values.
       Names stored UPPER(TRIM) so manual + auto-discovered entries match. */
    const { rows } = await queryNormMutation(
        `INSERT INTO stock_norm_products (main_category, name, norm_type, parent_product_id)
         VALUES ($1, $2, $3, NULL)
         ON CONFLICT (main_category, norm_type, name) DO UPDATE
            SET updated_at = NOW()
         RETURNING id, main_category, name, norm_type, parent_product_id,
                   is_active, sort_order, created_at, updated_at`,
        [main, cleanName, type],
    );
    return rows[0];
};

/** Bulk-create products / MFG types. Skips duplicates silently. */
export const bulkCreateProducts = async ({ main_category, names = [], norm_type } = {}) => {
    await ensureMfgSchema();
    const main = normalizeMainCategory(main_category);
    const type = normalizeNormType(norm_type);
    const clean = (Array.isArray(names) ? names : [])
        .map((n) => String(n || '').trim().toUpperCase())
        .filter(Boolean);
    if (!clean.length) return { added: 0, skipped: 0, total: 0 };

    const { rows } = await queryNormMutation(
        `INSERT INTO stock_norm_products (main_category, name, norm_type, parent_product_id)
         SELECT $1, x, $3, NULL FROM unnest($2::text[]) AS t(x)
         ON CONFLICT (main_category, norm_type, name) DO NOTHING
         RETURNING id, name`,
        [main, clean, type],
    );
    return {
        added:   rows.length,
        skipped: clean.length - rows.length,
        total:   clean.length,
        items:   rows,
    };
};

/** Find the right "Weight" column in stock_snapshots for bucketing.
 *
 *  For Diamond Jewellery — first try CARAT-like columns. If none exist
 *  (some shops just track gold weight even for diamond items), fall
 *  back to NET weight so the page still shows useful actuals.
 *
 *  For everything else — bucket by NET weight in grams.
 */
const detectWeightColumn = async (mainCategory = 'gold-plain') => {
    const isDiamond = String(mainCategory).toLowerCase().includes('diamond');

    // Try diamond-specific (carat) first if applicable
    if (isDiamond) {
        const carat = await pool.query(`
            SELECT column_name FROM information_schema.columns
             WHERE table_schema = 'inventory'
               AND table_name   = 'stock_snapshots'
               AND column_name ~* '^(carat|cts|cts\\.?|ct|cwt|c_?wt|dia_?wt|diamond_?wt|diamond_?weight)$'
             ORDER BY
                CASE
                  WHEN column_name ~* '^(carat|cts|cts\\.?)$'                THEN 1
                  WHEN column_name ~* '^(dia_?wt|diamond_?wt|diamond_?weight)$' THEN 2
                  WHEN column_name ~* '^(cwt|c_?wt|ct)$'                     THEN 3
                  ELSE 4
                END,
                length(column_name)
             LIMIT 1
        `);
        if (carat.rows[0]) return carat.rows[0].column_name;
        // fall through to net-weight detection if no carat column
    }

    /* Generic net-weight detection. Deliberately the SAME strict set as
       detectNetWeightColumn — a GROSS column must never stand in for net.
       Bucketing Gold/PJWS on gross grams silently moves pieces between
       slabs and invents shortages, and the vendor catalogue link built
       from that slab filters vendors.products.net_weight, which really is
       net — so the two sides would disagree with no error and no banner.
       When no net column resolves we return null; callers already degrade
       the page to "No data" (see actualsAvailable), which is the honest
       outcome. */
    const { rows } = await pool.query(`
        SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'inventory'
           AND table_name   = 'stock_snapshots'
           AND column_name ~* '^(nw|n_?wt|net_?wt|net_?weight|netwt|wt|weight)$'
         ORDER BY
            CASE
              WHEN column_name ~* '^(nw|n_?wt|net_?wt|net_?weight|netwt)$' THEN 1
              ELSE 2
            END,
            length(column_name)
         LIMIT 1
    `);
    return rows[0]?.column_name || null;
};

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

const numericStockExpr = (alias, column) => {
    if (!column) return '0::numeric';
    const q = `${alias}.${quoteIdent(column)}`;
    return `CASE
              WHEN ${q} IS NULL THEN 0::numeric
              WHEN TRIM(${q}::text) ~ '^-?[0-9]+(\\.[0-9]+)?$'
              THEN TRIM(${q}::text)::numeric
              ELSE 0::numeric
            END`;
};

export const detectNetWeightColumn = async (queryable = pool) => {
    const { rows } = await queryable.query(`
        SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'inventory'
           AND table_name   = 'stock_snapshots'
           AND column_name ~* '^(nw|n_?wt|net_?wt|net_?weight|netwt|wt|weight)$'
         ORDER BY
            CASE
              WHEN column_name ~* '^(nw|n_?wt|net_?wt|net_?weight|netwt)$' THEN 1
              ELSE 2
            END,
            length(column_name)
         LIMIT 1
    `);
    return rows[0]?.column_name || null;
};

export const detectCaratColumn = async (queryable = pool) => {
    const { rows } = await queryable.query(`
        SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'inventory'
           AND table_name   = 'stock_snapshots'
           AND column_name ~* '^(carat|cts|cts\\.?|ct|cwt|c_?wt|dia_?wt|dmd_?wt|diamond_?wt|diamond_?weight)$'
         ORDER BY
            CASE
              WHEN column_name ~* '^(carat|cts\\.?)$' THEN 1
              WHEN column_name ~* '^(dia_?wt|dmd_?wt|diamond_?wt|diamond_?weight)$' THEN 2
              ELSE 3
            END,
            length(column_name)
         LIMIT 1
    `);
    return rows[0]?.column_name || null;
};

const metricZero = () => ({ pcs: 0, netWeight: 0, carat: 0 });
const salesZero = () => ({ count: 0, qty: 0, netWeight: 0, carat: 0 });

const addMetric = (target, key, metric) => {
    const current = target[key] || metricZero();
    target[key] = {
        pcs: current.pcs + (Number(metric.pcs) || 0),
        netWeight: current.netWeight + (Number(metric.netWeight) || 0),
        carat: current.carat + (Number(metric.carat) || 0),
    };
};

const addSalesMetric = (target, key, metric) => {
    const current = target[key] || salesZero();
    target[key] = {
        count: current.count + (Number(metric.count) || 0),
        qty: current.qty + (Number(metric.qty) || 0),
        netWeight: current.netWeight + (Number(metric.netWeight) || 0),
        carat: current.carat + (Number(metric.carat) || 0),
    };
};

/** Find the "Product"-like column in stock_snapshots — created
 *  dynamically from the SP recordset.  Tries strict patterns first,
 *  then falls back to anything containing "product" / "item" / "article".
 *  Returns null if no plausible candidate exists. */
export const detectProductColumn = async (queryable = pool) => {
    // 1) strict — column whose name IS product / item / article (with optional suffix)
    const strict = await queryable.query(`
        SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'inventory'
           AND table_name   = 'stock_snapshots'
           AND column_name ~* '^(item|product|article)(_?(name|type|desc|description|category))?$'
         ORDER BY length(column_name)
         LIMIT 1
    `);
    if (strict.rows[0]) return strict.rows[0].column_name;

    // 2) fuzzy — column name contains product/item/article anywhere
    const fuzzy = await queryable.query(`
        SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'inventory'
           AND table_name   = 'stock_snapshots'
           AND column_name ~* '(item|product|article)'
           AND column_name NOT IN ('_tag_id','_category','_main_category','_branch_id','_branch_code')
         ORDER BY length(column_name)
         LIMIT 1
    `);
    return fuzzy.rows[0]?.column_name || null;
};

/** Find the "MFG Type" / Manufacturer column in stock_snapshots.
 *  Tries strict names first, then fuzzy match.
 *  Returns null if no plausible candidate. */
const detectMfgTypeColumn = async () => {
    // 1) strict
    const strict = await pool.query(`
        SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'inventory'
           AND table_name   = 'stock_snapshots'
           AND column_name ~* '^(mfg|mfg_?type|manufacturer|maker|brand|vendor|supplier|stamp|mark)(_?(name|type|code))?$'
         ORDER BY length(column_name)
         LIMIT 1
    `);
    if (strict.rows[0]) return strict.rows[0].column_name;

    // 2) fuzzy — contains mfg/maker/manufacturer
    const fuzzy = await pool.query(`
        SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'inventory'
           AND table_name   = 'stock_snapshots'
           AND column_name ~* '(mfg|maker|manufact|brand)'
           AND column_name NOT IN ('_tag_id','_category','_main_category','_branch_id','_branch_code')
         ORDER BY length(column_name)
         LIMIT 1
    `);
    return fuzzy.rows[0]?.column_name || null;
};

/** Pick the right "name" column for a given norm_type. */
const detectNameColumn = async (norm_type) => {
    const type = normalizeNormType(norm_type);
    if (type === 'mfg_type') return await detectMfgTypeColumn();
    return await detectProductColumn();
};

/** Distinct product names from stock_snapshots for the given main_category,
 *  excluding products already added under this main_category.
 *
 *  Match (OR): stock_snapshots._main_category = slug, OR categories
 *  table JOIN (ss._category → c.category_name → c.main_category) = slug.
 *  Slug ("gold-plain") vs. value ("Gold Plain") normalized on both sides.
 */
export const listProductSuggestions = async (main_category, norm_type) => {
    const main = normalizeMainCategory(main_category);
    const type = normalizeNormType(norm_type);
    const col  = await detectNameColumn(type);
    if (!col) return { column: null, main_category: main, norm_type: type, suggestions: [] };

    const norm = (expr) => `UPPER(REGEXP_REPLACE(COALESCE(${expr}, ''), '[-_ ]+', ' ', 'g'))`;

    const { rows } = await pool.query(
        `SELECT DISTINCT TRIM(ss."${col}"::text) AS product
           FROM stock_snapshots ss
      LEFT JOIN categories c
             ON UPPER(c.category_name) = UPPER(ss._category)
          WHERE (
                  ${norm('ss._main_category')} = ${norm('$1::text')}
               OR ${norm('c.main_category')}   = ${norm('$1::text')}
                )
            AND ss."${col}" IS NOT NULL
            AND TRIM(ss."${col}"::text) <> ''
          ORDER BY product`,
        [main],
    );
    return { column: col, main_category: main, norm_type: type, suggestions: rows.map((r) => r.product) };
};

export const updateProduct = async (id, { name, is_active, sort_order, is_hidden, stock_turn_divisor }) => {
    /* stock_turn_divisor semantics:
       - undefined (key not in body)        -> keep existing value
       - explicit null / 0 / empty / NaN    -> store NULL (= no division)
       - positive integer                   -> store that value */
    const divisorProvided = stock_turn_divisor !== undefined;
    const divisorNumeric  = Number(stock_turn_divisor);
    const divisorParam    = (divisorProvided && Number.isFinite(divisorNumeric) && divisorNumeric > 0)
        ? Math.floor(divisorNumeric)
        : null;
    const { rows } = await queryNormMutation(
        `UPDATE stock_norm_products
            SET name       = COALESCE($1, name),
                is_active  = COALESCE($2, is_active),
                sort_order = COALESCE($3, sort_order),
                is_hidden  = COALESCE($5, is_hidden),
                stock_turn_divisor = CASE WHEN $6::boolean THEN $7::integer ELSE stock_turn_divisor END,
                updated_at = NOW()
          WHERE id = $4
       RETURNING id, main_category, name, is_active, sort_order, is_hidden, stock_turn_divisor, created_at, updated_at`,
        [name ?? null, is_active ?? null, sort_order ?? null, id, is_hidden ?? null, divisorProvided, divisorParam],
    );
    return rows[0] || null;
};

export const deleteProduct = async (id) => {
    const r = await queryNormMutation('DELETE FROM stock_norm_products WHERE id = $1', [id]);
    return r.rowCount > 0;
};

// ─── Slabs ────────────────────────────────────────────────────────────
const validateSlab = ({ min_weight, max_weight }) => {
    const lo = Number(min_weight);
    const hi = Number(max_weight);
    if (!Number.isFinite(lo) || lo < 0) throw Object.assign(new Error('Invalid min_weight.'), { status: 422 });
    if (!Number.isFinite(hi) || hi < lo) throw Object.assign(new Error('max_weight must be >= min_weight.'), { status: 422 });
    return { lo, hi };
};

/** Sanitise avg_weight — accepts a positive finite number, or null.
 *  Empty string / undefined → null (no override, use boundary formula). */
const sanitiseAvgWeight = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) {
        throw Object.assign(new Error('Invalid avg_weight.'), { status: 422 });
    }
    return n;
};

export const createSlab = async ({ product_id, min_weight, max_weight, sort_order, avg_weight }) => {
    const { lo, hi } = validateSlab({ min_weight, max_weight });
    const avg = sanitiseAvgWeight(avg_weight);
    /* Make sure the column exists before insert — covers older DBs that
       haven't run ensureMfgSchema (best-effort, idempotent). */
    await pool.query(`ALTER TABLE inventory.stock_norm_slabs
                          ADD COLUMN IF NOT EXISTS avg_weight NUMERIC(14,3)`);
    const { rows } = await queryNormMutation(
        `INSERT INTO stock_norm_slabs (product_id, min_weight, max_weight, sort_order, avg_weight)
         VALUES ($1, $2, $3, COALESCE($4, 0), $5)
         RETURNING id, product_id, min_weight, max_weight, sort_order, avg_weight, created_at, updated_at`,
        [product_id, lo, hi, sort_order ?? null, avg],
    );
    return rows[0];
};

export const updateSlab = async (id, { min_weight, max_weight, sort_order, avg_weight }) => {
    const lo = min_weight !== undefined ? Number(min_weight) : null;
    const hi = max_weight !== undefined ? Number(max_weight) : null;
    if (lo !== null && (!Number.isFinite(lo) || lo < 0))
        throw Object.assign(new Error('Invalid min_weight.'), { status: 422 });
    if (hi !== null && lo !== null && hi < lo)
        throw Object.assign(new Error('max_weight must be >= min_weight.'), { status: 422 });
    /* avg_weight is fully optional. `undefined` keeps the existing value;
       explicit null clears the override; a number stores it. */
    const avgProvided = avg_weight !== undefined;
    const avg = avgProvided ? sanitiseAvgWeight(avg_weight) : null;
    await pool.query(`ALTER TABLE inventory.stock_norm_slabs
                          ADD COLUMN IF NOT EXISTS avg_weight NUMERIC(14,3)`);

    const { rows } = await queryNormMutation(
        `UPDATE stock_norm_slabs
            SET min_weight = COALESCE($1, min_weight),
                max_weight = COALESCE($2, max_weight),
                sort_order = COALESCE($3, sort_order),
                avg_weight = CASE WHEN $5::boolean THEN $4 ELSE avg_weight END,
                updated_at = NOW()
          WHERE id = $6
       RETURNING id, product_id, min_weight, max_weight, sort_order, avg_weight, created_at, updated_at`,
        [lo, hi, sort_order ?? null, avg, avgProvided, id],
    );
    return rows[0] || null;
};

export const deleteSlab = async (id) => {
    const r = await queryNormMutation('DELETE FROM stock_norm_slabs WHERE id = $1', [id]);
    return r.rowCount > 0;
};

// ─── Grid (slabs × branches → norm_pcs) ───────────────────────────────
/**
 * Returns everything the UI needs to render one product's norm grid:
 *   - the product row
 *   - all branches (so column set is stable across products)
 *   - all slabs for the product
 *   - all norm values keyed by (slab_id, branch_id)
 */
/** Resolve which snapshot_date to use for actuals.
 *  - If caller passed a YYYY-MM-DD, use it verbatim.
 *  - Else prefer TODAY (CURRENT_DATE) so the page is "today by default".
 *  - If today has no snapshot yet, fall back to MAX(snapshot_date).
 *  Returns ISO date string (YYYY-MM-DD) or null if no data at all.
 */
const resolveSnapshotDate = async (requested) => {
    if (requested) {
        // accept Date objects or ISO strings
        const d = new Date(requested);
        if (!isNaN(d.getTime())) {
            return d.toISOString().slice(0, 10);
        }
    }
    const { rows } = await pool.query(
        `SELECT
           (SELECT MAX(snapshot_date)::text FROM stock_snapshots
             WHERE snapshot_date = CURRENT_DATE) AS today,
           (SELECT MAX(snapshot_date)::text FROM stock_snapshots)        AS latest`,
    );
    return rows[0]?.today || rows[0]?.latest || null;
};

/** Coverage is measured against the selected snapshot, independently of
 * the product filter. A covered showroom with no matching tags is a real
 * zero; a missing/pre-opening snapshot is unknown. Fetch stock ids alone
 * so the roster view's opening-date calculation is not repeated per tag. */
export const getNormSnapshotCoverage = async (branches, snapshotDate, actualsAvailable = true) => {
    const coverage = Object.fromEntries(branches.map((branch) => [branch.id, false]));
    if (!snapshotDate || !actualsAvailable) return coverage;
    const eligibleIds = branches.filter((branch) => {
        if (!branch.active_since) return false;
        const since = branch.active_since instanceof Date
            ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(branch.active_since)
            : String(branch.active_since).slice(0, 10);
        return since <= snapshotDate;
    }).map((branch) => Number(branch.id));
    if (!eligibleIds.length) return coverage;
    const { rows } = await pool.query(
        `SELECT DISTINCT ss._branch_id AS branch_id
           FROM inventory.stock_snapshots ss
          WHERE ss.snapshot_date = $1::date
            AND ss._branch_id = ANY($2::int[])`,
        [snapshotDate, eligibleIds],
    );
    const coveredIds = new Set(rows.map((row) => Number(row.branch_id)));
    for (const id of eligibleIds) coverage[id] = coveredIds.has(id);
    return coverage;
};

const minusMonthsYMD = (ymd, months) => {
    const [y, m, d] = String(ymd || '').split('-').map(Number);
    if (!y || !m || !d) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCMonth(dt.getUTCMonth() - months);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

/* Indian fiscal year runs Apr 1 → Mar 31. For norm reference sales we
   show the FY immediately PRECEDING the FY containing the given date.
   E.g. asOfDate 2026-05-19 → current FY 2026-27 → previous FY 2025-26
   (range 2025-04-01 to 2026-03-31). */
const prevFiscalYearRange = (ymd) => {
    const [y, m] = String(ymd || '').split('-').map(Number);
    if (!y || !m) return { start: null, end: null, label: null };
    const currentFyStartYear = m >= 4 ? y : y - 1;
    const prevFyStartYear    = currentFyStartYear - 1;
    const start = `${prevFyStartYear}-04-01`;
    const end   = `${currentFyStartYear}-03-31`;
    const label = `FY ${String(prevFyStartYear).slice(-2)}-${String(currentFyStartYear).slice(-2)}`;
    return { start, end, label };
};

export const getProductGrid = async (productId, requestedDate) => {
    const [{ rows: productRows }, { rows: branches }, { rows: slabs }, { rows: values }] = await Promise.all([
        pool.query(
            `SELECT id, main_category, name, is_active, sort_order,
                    stock_turn_divisor,
                    COALESCE(norm_type, 'product') AS norm_type
               FROM stock_norm_products WHERE id = $1`,
            [productId],
        ),
        pool.query(
            /* Canonical roster — active_since rides along so the grid can
               refuse to judge a showroom against a sales window that
               predates it. See the Branch Roster Contract in AGENTS.md. */
            `SELECT id, code, name, city, active_since
               FROM core.v_active_branches
              WHERE is_active = TRUE
           ORDER BY code`,
        ),
        pool.query(
            `SELECT id, product_id, min_weight, max_weight, sort_order, avg_weight
               FROM stock_norm_slabs
              WHERE product_id = $1
           ORDER BY sort_order, min_weight, id`,
            [productId],
        ),
        pool.query(
            `SELECT v.slab_id, v.branch_id, v.norm_pcs
               FROM stock_norm_values v
               JOIN stock_norm_slabs  s ON s.id = v.slab_id
              WHERE s.product_id = $1`,
            [productId],
        ),
    ]);

    if (!productRows.length) return null;

    // Pivot norm values into a quick { slab_id: { branch_id: pcs } } lookup
    const valuesBySlabBranch = {};
    for (const v of values) {
        (valuesBySlabBranch[v.slab_id] ??= {})[v.branch_id] = v.norm_pcs;
    }

    /* ─── ACTUALS from stock_snapshots ───────────────────────────
       For each slab × branch, count distinct tag rows whose product
       name matches and whose net-weight falls inside the slab range.
       We use only the LATEST snapshot per tag so live stock is shown.
    */
    const actualsBySlabBranch = {};
    const actualMetricsBySlabBranch = {};
    let actualsTotal      = 0;
    const actualsByBranch  = {};
    const actualsBySlab    = {};
    const actualMetricsByBranch = {};
    const actualMetricsBySlab = {};
    const actualMetricsGrand = metricZero();
    let productColumn = null;
    let weightColumn  = null;
    let netWeightColumn = null;
    let caratColumn = null;
    const snapshotDate = await resolveSnapshotDate(requestedDate);
    let actualsAvailable = false;

    try {
        // For 'mfg_type' norms, match actuals by the MFG-Type column in
        // stock_snapshots; for product-wise, match by the Product column.
        [productColumn, weightColumn, netWeightColumn, caratColumn] = await Promise.all([
            detectNameColumn(productRows[0].norm_type),
            detectWeightColumn(productRows[0].main_category),
            detectNetWeightColumn(),
            detectCaratColumn(),
        ]);
        actualsAvailable = !!(productColumn && weightColumn);

        if (productColumn && weightColumn && slabs.length) {
            // Resolve target date: prefer caller's date, else today, else latest.
            const isDiamondMain = String(productRows[0].main_category).toLowerCase().includes('diamond');
            const productQ = quoteIdent(productColumn);
            const bucketExpr = numericStockExpr('ss', weightColumn);
            const netExpr = isDiamondMain ? '0::numeric' : bucketExpr;
            const caratExpr = isDiamondMain ? bucketExpr : '0::numeric';

            /* Slab bucketing: half-open [min, max) so a value at the
               boundary (e.g. 5g) lands in exactly one slab — the one
               whose min equals that value. The topmost slab keeps an
               inclusive upper bound so items at the absolute max weight
               are not silently dropped. */
            const sql = `
                WITH slabs AS (
                    SELECT id, product_id, min_weight, max_weight,
                           ROW_NUMBER() OVER (
                               PARTITION BY product_id
                               ORDER BY max_weight DESC, id DESC
                           ) AS is_top
                      FROM stock_norm_slabs
                )
                SELECT s.id AS slab_id,
                       ss._branch_id AS branch_id,
                       COUNT(*)::int AS actual_pcs,
                       COALESCE(SUM(${netExpr}), 0)::float AS net_weight,
                       COALESCE(SUM(${caratExpr}), 0)::float AS carat
                  FROM slabs s
                  JOIN stock_snapshots  ss
                    ON UPPER(COALESCE(NULLIF(TRIM(ss.${productQ}::text), ''), '(BLANK)'))
                     = UPPER(TRIM($1::text))
             LEFT JOIN categories c
                    ON UPPER(c.category_name) = UPPER(ss._category)
                 WHERE s.product_id = $2
                   AND (
                         UPPER(REGEXP_REPLACE(COALESCE(ss._main_category, ''), '[-_ ]+', ' ', 'g'))
                       = UPPER(REGEXP_REPLACE($4::text,                       '[-_ ]+', ' ', 'g'))
                      OR UPPER(REGEXP_REPLACE(COALESCE(c.main_category,      ''), '[-_ ]+', ' ', 'g'))
                       = UPPER(REGEXP_REPLACE($4::text,                       '[-_ ]+', ' ', 'g'))
                       )
                   AND ss._branch_id IS NOT NULL
                   AND ${bucketExpr} >= s.min_weight
                   AND (
                         ${bucketExpr} < s.max_weight
                         OR (s.is_top = 1 AND ${bucketExpr} = s.max_weight)
                         OR (s.min_weight = s.max_weight AND ${bucketExpr} = s.max_weight)
                       )
                   AND ($3::date IS NULL OR ss.snapshot_date = $3::date)
              GROUP BY s.id, ss._branch_id
            `;
            const params = [
                productRows[0].name,
                productId,
                snapshotDate,
                productRows[0].main_category,
            ];

            const { rows: aRows } = await pool.query(sql, params);
            for (const r of aRows) {
                const metric = {
                    pcs: Number(r.actual_pcs) || 0,
                    netWeight: Number(r.net_weight) || 0,
                    carat: Number(r.carat) || 0,
                };
                (actualsBySlabBranch[r.slab_id] ??= {})[r.branch_id] = metric.pcs;
                (actualMetricsBySlabBranch[r.slab_id] ??= {})[r.branch_id] = metric;
                actualsByBranch[r.branch_id] = (actualsByBranch[r.branch_id] || 0) + metric.pcs;
                actualsBySlab[r.slab_id]     = (actualsBySlab[r.slab_id]     || 0) + metric.pcs;
                addMetric(actualMetricsByBranch, r.branch_id, metric);
                addMetric(actualMetricsBySlab, r.slab_id, metric);
                actualMetricsGrand.pcs += metric.pcs;
                actualMetricsGrand.netWeight += metric.netWeight;
                actualMetricsGrand.carat += metric.carat;
                actualsTotal += metric.pcs;
            }
        }
    } catch (err) {
        console.warn('[norm.service] actuals computation failed:', err.message);
        throw err;
    }

    const sales3mBySlabBranch = {};
    const sales3mByBranch = {};
    const sales3mBySlab = {};
    const sales3mGrand = salesZero();
    /* The reference sales window used to be a rolling 3 months from
       asOfDate. Now we lock it to the previous fiscal year (Apr-Mar)
       relative to asOfDate — e.g. asOfDate in FY 2026-27 shows FY 2025-26
       data. The frontend label needs to reflect this; the response carries
       salesFyLabel for that. */
    const salesReferenceDate = requestedDate
        ? new Date(requestedDate).toISOString().slice(0, 10)
        : (snapshotDate || await resolveSnapshotDate(null));
    const prevFy = prevFiscalYearRange(salesReferenceDate);
    const salesStartDate = prevFy.start;
    const salesEndDate   = prevFy.end;
    const salesFyLabel   = prevFy.label;

    try {
        if (salesStartDate && salesEndDate && slabs.length) {
            const salesBucketExpr = String(productRows[0].main_category).toLowerCase().includes('diamond')
                ? 'COALESCE(t.dmdwt, 0)::numeric'
                : 'COALESCE(t.nw, 0)::numeric';
            /* For slab bucketing we use ABS(weight) so RETURN rows (negative
               nw / negative dmdwt) land in the same slab as the original
               sale. The SUM aggregates keep their original signs, so returns
               correctly subtract from the net totals. Without ABS, returns
               were silently dropped by the slab WHERE clause. */
            const salesBucketAbs = `ABS(${salesBucketExpr})`;
            /* Same half-open slab semantics as actuals — see comment above. */
            const salesSql = `
                WITH slabs AS (
                    SELECT id, product_id, min_weight, max_weight,
                           ROW_NUMBER() OVER (
                               PARTITION BY product_id
                               ORDER BY max_weight DESC, id DESC
                           ) AS is_top
                      FROM stock_norm_slabs
                )
                SELECT s.id AS slab_id,
                       t._branch_id AS branch_id,
                       /* All three are signed nets — a return row carries
                          qty/nw/dmdwt as negative, so SUM naturally subtracts
                          it from the forward sale. e.g. +1 +1 -1 -1 = 0 net.
                          sales_count = raw row count (returns visible in
                          drill-down). */
                       COUNT(*)::int AS sales_count,
                       COALESCE(SUM(t.qty), 0)::int AS qty,
                       COALESCE(SUM(t.nw), 0)::float AS net_weight,
                       COALESCE(SUM(t.dmdwt), 0)::float AS carat
                  FROM slabs s
                  JOIN sales.transactions t
                    ON t._branch_id IS NOT NULL
                   AND (
                         UPPER(COALESCE(NULLIF(TRIM(t.cat), ''), '(BLANK)')) = UPPER(TRIM($1::text))
                      OR UPPER(COALESCE(NULLIF(TRIM(t.productcat), ''), '(BLANK)')) = UPPER(TRIM($1::text))
                       )
                   AND t.sale_date >= $3::date
                   AND t.sale_date <= $4::date
                   AND t._main_category = $5
                   AND ${salesBucketAbs} >= s.min_weight
                   AND (
                         ${salesBucketAbs} < s.max_weight
                         OR (s.is_top = 1 AND ${salesBucketAbs} = s.max_weight)
                         OR (s.min_weight = s.max_weight AND ${salesBucketAbs} = s.max_weight)
                       )
                 WHERE s.product_id = $2
              GROUP BY s.id, t._branch_id
            `;
            const { rows: salesRows } = await pool.query(salesSql, [
                productRows[0].name,
                productId,
                salesStartDate,
                salesEndDate,
                productRows[0].main_category,
            ]);
            for (const r of salesRows) {
                const metric = {
                    count: Number(r.sales_count) || 0,
                    qty: Number(r.qty) || 0,
                    netWeight: Number(r.net_weight) || 0,
                    carat: Number(r.carat) || 0,
                };
                (sales3mBySlabBranch[r.slab_id] ??= {})[r.branch_id] = metric;
                addSalesMetric(sales3mByBranch, r.branch_id, metric);
                addSalesMetric(sales3mBySlab, r.slab_id, metric);
                sales3mGrand.count += metric.count;
                sales3mGrand.qty += metric.qty;
                sales3mGrand.netWeight += metric.netWeight;
                sales3mGrand.carat += metric.carat;
            }
        }
    } catch (err) {
        console.warn('[norm.service] 3m sales computation skipped:', err.message);
    }

    /* ─── Computed avg_weight per (slab, branch) ────────────────────────
       Boundary-based formula (user spec, replaces earlier 4-tier hybrid).
       The avg weight is purely a function of slab boundaries:

         • Top slab (highest max_weight)   →  min_weight × 1.20
           (because the top slab's max is usually a sentinel like 1000g,
            so we add 20% to the MIN to get a realistic centre)
         • All other slabs                 →  max_weight × 0.80
           (subtract 20% of the max — the realistic centre below the cap)

       Worked example:
         slab 0-5  g   → 5 × 0.80 = 4    g  (max-minus-20%)
         slab 5-10 g   → 10 × 0.80 = 8   g
         slab 10-15g   → 15 × 0.80 = 12  g
         slab 15-20g   → 20 × 0.80 = 16  g
         slab 20-1000g → 20 × 1.20 = 24  g  (top → min-plus-20%)

       The value is the SAME for every branch within a slab — branches
       structure is preserved here only for response-shape compatibility
       with the dashboard which expects avgWeight[slabId][branchId]. */
    const isDiamondGrid = String(productRows[0].main_category).toLowerCase().includes('diamond');
    const avgWeightBySlabBranch = {};
    const slabsSorted = [...slabs].sort((a, b) => Number(a.max_weight) - Number(b.max_weight) || Number(a.id) - Number(b.id));
    const topSlabId   = slabsSorted.length ? slabsSorted[slabsSorted.length - 1].id : null;

    /* Each slab's avg_weight is ENTIRELY user-driven — no auto formula
       fallback. If the slab hasn't been edited to carry a stored
       avg_weight, every cell shows 0 norm weight until the user fills
       it in. Same value is returned for every branch — branches
       structure is preserved only for the dashboard's existing shape. */
    for (const s of slabs) {
        const storedAv = s.avg_weight === null || s.avg_weight === undefined
            ? null
            : Number(s.avg_weight);
        const hasStored = storedAv !== null && Number.isFinite(storedAv);
        const value     = hasStored ? storedAv : 0;
        for (const b of branches) {
            ((avgWeightBySlabBranch[s.id] ??= {})[b.id]) = {
                value,
                tier:       hasStored ? 'stored' : 'unset',
                confidence: hasStored ? 'stored' : 'unset',
            };
        }
    }

    /* ── Snapshot coverage per branch ────────────────────────────────
       WITHOUT this the grid cannot tell "this showroom holds 0 pieces in
       this slab" apart from "this showroom has no stock snapshot at all",
       and the frontend's `?? 0` turns the second into the first. That is
       what made N18 render a norm of 4,421 against an actual of 0 and a
       shortage of -4,421 for 16-18 Aug 2026 — a number with no measurement
       behind it, on a screen used to decide purchasing. KHO, which has no
       norms set, showed the mirror image: a fabricated +971 excess.

       covered[branchId] = the branch HAS rows in the resolved snapshot,
       so a 0 there is measured. Anything else must render as "no data".
       Same contract as coverage_stats further down this file (:2063). */
    const coverage = await getNormSnapshotCoverage(branches, snapshotDate, actualsAvailable);

    return {
        product: productRows[0],
        branches,
        /* branchId -> bool. false = no stock snapshot for this branch on
           snapshotDate; its actuals are UNKNOWN, not zero. */
        coverage,
        coverageComplete: Object.values(coverage).every(Boolean),
        actualsAvailable,
        snapshotDate,
        slabs,
        values: valuesBySlabBranch,
        actuals: actualsBySlabBranch,
        actualMetrics: actualMetricsBySlabBranch,
        actualsTotals: {
            byBranch: actualsByBranch,
            bySlab:   actualsBySlab,
            grand:    actualsTotal,
        },
        actualMetricTotals: {
            byBranch: actualMetricsByBranch,
            bySlab:   actualMetricsBySlab,
            grand:    actualMetricsGrand,
        },
        sales3m: sales3mBySlabBranch,
        sales3mTotals: {
            byBranch: sales3mByBranch,
            bySlab:   sales3mBySlab,
            grand:    sales3mGrand,
        },
        avgWeight: avgWeightBySlabBranch,
        meta: {
            productColumn,
            weightColumn,
            netWeightColumn,
            caratColumn,
            snapshotDate,
            salesRange: { from: salesStartDate, to: salesEndDate },
            salesFyLabel,
            topSlabId,
            unit: String(productRows[0].main_category).toLowerCase().includes('diamond') ? 'ct' : 'g',
        },
    };
};

/** Bulk-upsert norm values.  `items` = [{ slab_id, branch_id, norm_pcs }, ...] */
export const upsertValues = async (items = []) => {
    if (!Array.isArray(items) || items.length === 0) return { saved: 0 };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockNormMutation(client);
        let saved = 0;
        for (const it of items) {
            const slabId   = Number(it.slab_id);
            const branchId = Number(it.branch_id);
            const pcs      = Number.isFinite(Number(it.norm_pcs)) ? Number(it.norm_pcs) : 0;
            if (!slabId || !branchId) continue;
            await client.query(
                `INSERT INTO stock_norm_values (slab_id, branch_id, norm_pcs)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (slab_id, branch_id) DO UPDATE
                    SET norm_pcs   = EXCLUDED.norm_pcs,
                        updated_at = NOW()`,
                [slabId, branchId, pcs],
            );
            saved += 1;
        }
        await client.query('COMMIT');
        return { saved };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
};

/** Per-(category × type) TTL cache so we don't rescan stock_snapshots on
 *  every page load. 5-minute freshness is plenty — new stock arrives via
 *  the SP-sync, not minute-by-minute. */
const DISCOVERY_TTL_MS = 5 * 60 * 1000;
const discoveryCache = new Map();   // key: `${main}|${type}`, val: timestamp
const discoveryInFlight = new Map();

/** Force-clear the cache for a category — call after any sync that
 *  refreshes stock_snapshots so the next grid load runs discovery. */
export const invalidateDiscoveryCache = (main_category) => {
    if (!main_category) return discoveryCache.clear();
    for (const k of discoveryCache.keys()) {
        if (k.startsWith(`${main_category}|`)) discoveryCache.delete(k);
    }
};

/** Auto-discover distinct Product / MFG-Type values from stock_snapshots
 *  for a main_category and upsert them into stock_norm_products so the
 *  matrix surfaces every value present in live stock — no manual setup.
 *
 *  - Non-blank names are stored as UPPER(TRIM(name)) for stable matching.
 *  - If any stock rows have NULL/blank in that column, a single '(BLANK)'
 *    pseudo-row is created so those pieces still contribute to the total.
 *
 *  Idempotent: re-runs hit ON CONFLICT DO NOTHING. Cached for 5 min per
 *  (main, type) so tab-switches are instant. */
export const autoDiscoverNames = async (main_category, norm_type) => {
    const type = normalizeNormType(norm_type);
    const cacheKey = `${main_category}|${type}`;
    const last = discoveryCache.get(cacheKey);
    if (last && (Date.now() - last) < DISCOVERY_TTL_MS) return;
    if (discoveryInFlight.has(cacheKey)) return discoveryInFlight.get(cacheKey);
    const pending = discoverCurrentNames(main_category, type).then(() => {
        discoveryCache.set(cacheKey, Date.now());
    }).finally(() => {
        discoveryInFlight.delete(cacheKey);
    });
    discoveryInFlight.set(cacheKey, pending);
    return pending;
};

const discoverCurrentNames = async (main_category, type) => {
    const col  = await detectNameColumn(type);
    if (!col) return;
    /* Discovery adds current names; configured historical products remain.
       Never rescan every stored snapshot just to populate a picker. */
    const snapshotDate = await resolveSnapshotDate(null);
    if (!snapshotDate) return;

    const norm = (expr) => `UPPER(REGEXP_REPLACE(COALESCE(${expr}, ''), '[-_ ]+', ' ', 'g'))`;
    const catMatch = `(
              ${norm('ss._main_category')} = ${norm('$1::text')}
           OR ${norm('c.main_category')}   = ${norm('$1::text')}
         )`;

    await pool.query(
        `INSERT INTO stock_norm_products
                (main_category, name, norm_type, is_active, is_hidden, parent_product_id)
         SELECT DISTINCT $1::text,
                COALESCE(NULLIF(UPPER(TRIM(ss."${col}"::text)), ''), '(BLANK)'),
                $2::text,
                TRUE, FALSE, NULL::integer
           FROM stock_snapshots ss
      LEFT JOIN categories c ON UPPER(c.category_name) = UPPER(ss._category)
          WHERE ${catMatch}
            AND ss.snapshot_date = $3::date
         ON CONFLICT (main_category, norm_type, name) DO NOTHING`,
        [main_category, type, snapshotDate],
    );
};

// ─── Category-level Norms (per product × branch, weight/carat units) ──
/**
 * Returns the entire matrix for a main category:
 *   - products      : every product in this main_category
 *   - branches      : every active branch
 *   - norms         : { product_id: { branch_id: norm_value } }
 *   - actuals       : { product_id: { branch_id: actual_sum } }
 *     where actual_sum = SUM(weight/carat column) from stock_snapshots
 *     for that product × branch on the latest snapshot.
 *   - meta          : { unit, productColumn, weightColumn, snapshotDate }
 */
let categorySchemaPromise = null;
export const ensureCategoryNormSchema = () => {
    if (!categorySchemaPromise) {
        categorySchemaPromise = initializeCategoryNormSchema().catch((error) => {
            categorySchemaPromise = null;
            throw error;
        });
    }
    return categorySchemaPromise;
};

const initializeCategoryNormSchema = async () => {
    await ensureMfgSchema();
    /* Compatibility setup runs once per process, shared by concurrent
       requests. A failed attempt is retried on the next request. */
    await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory.stock_cat_norm_values (
            id          SERIAL PRIMARY KEY,
            product_id  INTEGER       NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
            branch_id   INTEGER       NOT NULL REFERENCES core.branches(id)                 ON DELETE CASCADE,
            norm_value  NUMERIC(14,3) NOT NULL DEFAULT 0,
            created_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
            UNIQUE (product_id, branch_id)
        );
        CREATE INDEX IF NOT EXISTS idx_cat_norm_values_product ON inventory.stock_cat_norm_values (product_id);
        CREATE INDEX IF NOT EXISTS idx_cat_norm_values_branch  ON inventory.stock_cat_norm_values (branch_id);
        ALTER TABLE inventory.stock_norm_products
            ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE inventory.stock_norm_products
            ADD COLUMN IF NOT EXISTS norm_type VARCHAR(20) NOT NULL DEFAULT 'product';
    `);
};

export const getCategoryGrid = async (main_category, requestedDate, norm_type) => {
    const main = normalizeMainCategory(main_category);
    const type = normalizeNormType(norm_type);
    const isDiamond = main.toLowerCase().includes('diamond');
    const unit = isDiamond ? 'ct' : 'g';
    await ensureCategoryNormSchema();

    /* Auto-discover all distinct values from live stock for this category.
       Ensures the matrix shows every product / MFG type that has actual
       stock — no manual setup needed. Includes a '(BLANK)' bucket so any
       null/empty values still contribute to the total. */
    await autoDiscoverNames(main, type);

    const [{ rows: products }, { rows: branches }, { rows: normRows }] = await Promise.all([
        pool.query(
            `SELECT p.id,
                    p.name,
                    p.stock_turn_divisor,
                    COALESCE(p.is_hidden, FALSE) AS is_hidden
               FROM stock_norm_products p
              WHERE p.main_category = $1 AND p.is_active = TRUE
                AND COALESCE(p.norm_type, 'product') = $2
                AND p.parent_product_id IS NULL
           ORDER BY p.sort_order, p.name`,
            [main, type],
        ),
        pool.query(
            `SELECT id, code, name, city, active_since FROM core.v_active_branches
              WHERE is_active = TRUE ORDER BY code`,
        ),
        pool.query(
            `SELECT v.product_id, v.branch_id, v.norm_value::float AS norm_value
               FROM stock_cat_norm_values v
               JOIN stock_norm_products p ON p.id = v.product_id
              WHERE p.main_category = $1`,
            [main],
        ),
    ]);

    // Pivot norms → { product_id: { branch_id: norm_value } }
    const norms = {};
    for (const r of normRows) {
        (norms[r.product_id] ??= {})[r.branch_id] = Number(r.norm_value) || 0;
    }

    // Compute actuals
    const actuals = {};
    let productColumn = null;
    let weightColumn  = null;
    const snapshotDate = await resolveSnapshotDate(requestedDate);
    let actualsAvailable = false;

    try {
        // For products → match Product col; for MFG types → match MFG col.
        // Both scope by category. MFG types aggregate across all products.
        [productColumn, weightColumn] = await Promise.all([
            detectNameColumn(type),
            detectWeightColumn(main),
        ]);
        actualsAvailable = !!(productColumn && weightColumn);

        if (productColumn && weightColumn && products.length) {

            const sql = `
                SELECT p.id AS product_id,
                       ss._branch_id AS branch_id,
                       SUM(TRIM(ss."${weightColumn}"::text)::numeric)::float AS actual_value
                  FROM stock_norm_products p
                  JOIN stock_snapshots ss
                    ON UPPER(COALESCE(NULLIF(TRIM(ss."${productColumn}"::text), ''), '(BLANK)'))
                     = UPPER(TRIM(p.name))
                   AND ss._branch_id IS NOT NULL
                   AND ss."${weightColumn}" IS NOT NULL
                   AND TRIM(ss."${weightColumn}"::text) <> ''
                   AND TRIM(ss."${weightColumn}"::text) ~ '^-?[0-9]+(\\.[0-9]+)?$'
             LEFT JOIN categories c ON UPPER(c.category_name) = UPPER(ss._category)
                 WHERE p.main_category = $1
                   AND COALESCE(p.norm_type, 'product') = $3
                   AND p.parent_product_id IS NULL
                   AND (
                         UPPER(REGEXP_REPLACE(COALESCE(ss._main_category, ''), '[-_ ]+', ' ', 'g'))
                       = UPPER(REGEXP_REPLACE($1::text,                      '[-_ ]+', ' ', 'g'))
                      OR UPPER(REGEXP_REPLACE(COALESCE(c.main_category,    ''), '[-_ ]+', ' ', 'g'))
                       = UPPER(REGEXP_REPLACE($1::text,                      '[-_ ]+', ' ', 'g'))
                       )
                   AND ($2::date IS NULL OR ss.snapshot_date = $2::date)
              GROUP BY p.id, ss._branch_id
            `;
            const { rows: aRows } = await pool.query(sql, [main, snapshotDate, type]);
            console.log(`[cat-norms] main=${main} type=${type} col=${productColumn} weight=${weightColumn} snap=${snapshotDate} aRows=${aRows.length}`);
            for (const r of aRows) {
                (actuals[r.product_id] ??= {})[r.branch_id] = Number(r.actual_value) || 0;
            }
        } else {
            console.log(`[cat-norms] skipped: type=${type} col=${productColumn} weight=${weightColumn} products=${products.length}`);
        }
    } catch (err) {
        console.warn('[cat-norms] actuals computation FAILED:', err.message);
        throw err;
    }

    /* ─── FY sales per (product, branch) ───────────────────────────────
       Aggregate previous-FY sales weight (for non-diamond) or carat
       (for diamond) per product × branch. No slab bucketing — the
       matrix is per-product, not per-slab. */
    const sales = {};
    let salesFyLabel = null;
    try {
        const salesReferenceDate = requestedDate
            ? new Date(requestedDate).toISOString().slice(0, 10)
            : (snapshotDate || await resolveSnapshotDate(null));
        const prevFy = prevFiscalYearRange(salesReferenceDate);
        salesFyLabel = prevFy.label;
        if (prevFy.start && prevFy.end && products.length) {
            /* For norm_type='product' we match by cat/productcat = product
               name. For norm_type='mfg_type' we match by t.mfg_type =
               product name (the matrix row IS the mfg type in that mode). */
            const matchClause = (type === 'mfg_type')
                ? `UPPER(COALESCE(NULLIF(TRIM(t.mfg_type::text), ''), '(BLANK)')) = UPPER(TRIM(p.name))`
                : `(
                       UPPER(COALESCE(NULLIF(TRIM(t.cat), ''), '(BLANK)')) = UPPER(TRIM(p.name))
                    OR UPPER(COALESCE(NULLIF(TRIM(t.productcat), ''), '(BLANK)')) = UPPER(TRIM(p.name))
                   )`;
            const salesSql = `
                SELECT p.id AS product_id,
                       t._branch_id AS branch_id,
                       COUNT(*)::int AS sales_count,
                       COALESCE(SUM(t.qty), 0)::int AS qty,
                       COALESCE(SUM(t.nw), 0)::float AS net_weight,
                       COALESCE(SUM(t.dmdwt), 0)::float AS carat
                  FROM stock_norm_products p
                  JOIN sales.transactions t
                    ON ${matchClause}
                   AND t._branch_id IS NOT NULL
                   AND t.sale_date >= $2::date
                   AND t.sale_date <= $3::date
                   AND t._main_category = $1
                 WHERE p.main_category = $1
                   AND COALESCE(p.norm_type, 'product') = $4
                   AND p.parent_product_id IS NULL
              GROUP BY p.id, t._branch_id
            `;
            const { rows: sRows } = await pool.query(salesSql, [
                main, prevFy.start, prevFy.end, type,
            ]);
            for (const r of sRows) {
                (sales[r.product_id] ??= {})[r.branch_id] = {
                    count:     Number(r.sales_count) || 0,
                    qty:       Number(r.qty)         || 0,
                    netWeight: Number(r.net_weight)  || 0,
                    carat:     Number(r.carat)       || 0,
                };
            }
        }
    } catch (err) {
        console.warn('[cat-norms] sales computation FAILED:', err.message);
    }

    /* ─── autoNorms per (product, branch) ──────────────────────────────
       For each product, sum across its slabs of (norm_pcs × avg_weight).

       avg_weight is the USER-DRIVEN stored value on stock_norm_slabs.
       This mirrors getProductGrid (Product Norms page line 944) which
       reads only the stored slab.avg_weight — no auto formula, no
       sales/stock lookup, no 4-tier hybrid. Prior to 2026-05-23 this
       function diverged: Product Norms used stored avg, Category Matrix
       computed its own 4-tier value, so the two pages showed different
       AUTO NORM totals. Fixed by aligning to the single source of truth
       (stock_norm_slabs.avg_weight). When a slab has no stored avg the
       cell contributes 0 — same as Product Norms shows "—" / 0.

       Net effect: edit a norm_pcs in Product Norms → Save → reload
       Category Matrix → AUTO NORM updates with the same formula. */
    const autoNorms = {};
    try {
        if (type === 'product' && products.length) {
            const { rows: nvRows } = await pool.query(`
                SELECT s.product_id, v.branch_id, v.norm_pcs,
                       s.avg_weight
                  FROM stock_norm_values v
                  JOIN stock_norm_slabs   s ON s.id = v.slab_id
                  JOIN stock_norm_products p ON p.id = s.product_id
                 WHERE p.main_category = $1
                   AND COALESCE(p.norm_type, 'product') = 'product'
            `, [main]);

            for (const r of nvRows) {
                const avg = r.avg_weight === null || r.avg_weight === undefined
                    ? 0 : Number(r.avg_weight);
                const pcs = Number(r.norm_pcs) || 0;
                if (!avg || !pcs) continue;
                ((autoNorms[r.product_id] ??= {})[r.branch_id] =
                    (autoNorms[r.product_id][r.branch_id] || 0) + (pcs * avg));
            }
        }

        /* === MFG TYPE MATRIX =============================================
           Same alignment as the product branch above (post 2026-05-23):
           autoNorm = SUM(mfg_norm_pcs × stored slab.avg_weight). Mirrors
           getMfgTypeGrid line 2051 — single source of truth, no
           hybrid/sales/stock computation. */
        if (type === 'mfg_type' && products.length) {
            const { rows: mfgVals } = await pool.query(`
                SELECT v.mfg_type_id, v.branch_id, v.norm_pcs,
                       s.avg_weight
                  FROM stock_norm_mfg_values v
                  JOIN stock_norm_slabs   s     ON s.id = v.slab_id
                  JOIN stock_norm_products parent ON parent.id = s.product_id
                  JOIN stock_norm_products m      ON m.id = v.mfg_type_id
                 WHERE parent.main_category = $1
                   AND COALESCE(m.norm_type, 'product') = 'mfg_type'
            `, [main]);

            for (const r of mfgVals) {
                const avg = r.avg_weight === null || r.avg_weight === undefined
                    ? 0 : Number(r.avg_weight);
                const pcs = Number(r.norm_pcs) || 0;
                if (!avg || !pcs) continue;
                ((autoNorms[r.mfg_type_id] ??= {})[r.branch_id] =
                    (autoNorms[r.mfg_type_id][r.branch_id] || 0) + (pcs * avg));
            }
        }
    } catch (err) {
        console.warn('[cat-norms] autoNorms computation FAILED:', err.message);
    }

    const coverage = await getNormSnapshotCoverage(branches, snapshotDate, actualsAvailable);
    return {
        products,
        branches,
        coverage,
        coverageComplete: Object.values(coverage).every(Boolean),
        snapshotDate,
        actualsAvailable,
        norms,
        actuals,
        sales,
        autoNorms,
        meta: {
            unit, productColumn, weightColumn, snapshotDate,
            main_category: main,
            salesFyLabel,
        },
    };
};

/** Bulk-upsert category-level norm values. Items = [{ product_id, branch_id, norm_value }] */
export const saveCategoryValues = async (items = []) => {
    if (!Array.isArray(items) || items.length === 0) return { saved: 0 };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockNormMutation(client);
        let saved = 0;
        for (const it of items) {
            const productId = Number(it.product_id);
            const branchId  = Number(it.branch_id);
            const val       = Number.isFinite(Number(it.norm_value)) ? Number(it.norm_value) : 0;
            if (!productId || !branchId) continue;
            await client.query(
                `INSERT INTO stock_cat_norm_values (product_id, branch_id, norm_value)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (product_id, branch_id) DO UPDATE
                    SET norm_value = EXCLUDED.norm_value,
                        updated_at = NOW()`,
                [productId, branchId, val],
            );
            saved += 1;
        }
        await client.query('COMMIT');
        return { saved };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
};

// ─── MFG-Type norms nested under a product ──────────────────────────────
/** Grid for the MFG-Type tab inside a single product. Returns:
 *   product, slabs (parent's), branches, mfgTypes (children), values
 *   { mfg_type_id: { slab_id: { branch_id: pcs }}}, productVals (parent's),
 *   actuals (per mfg × slab × branch from stock_snapshots). */
export const getMfgTypeGrid = async (productId, requestedDate) => {
    await ensureMfgSchema();
    const id = Number(productId);
    if (!id) throw Object.assign(new Error('Invalid product id.'), { status: 422 });

    /* Look up parent's main_category first so we can auto-discover all
       category-level MFG types from live stock before fetching them. */
    const { rows: parentRows } = await pool.query(
        `SELECT main_category FROM stock_norm_products WHERE id = $1`,
        [id],
    );
    if (parentRows.length) {
        await autoDiscoverNames(parentRows[0].main_category, 'mfg_type');
    }

    const [{ rows: productRows }, { rows: branches }, { rows: slabs },
           { rows: mfgTypes }, { rows: mfgVals }, { rows: prodVals }] = await Promise.all([
        pool.query(
            `SELECT id, main_category, name, COALESCE(norm_type, 'product') AS norm_type
               FROM stock_norm_products WHERE id = $1`,
            [id],
        ),
        pool.query(
            `SELECT id, code, name, city, active_since FROM core.v_active_branches
              WHERE is_active = TRUE ORDER BY code`,
        ),
        pool.query(
            `SELECT id, product_id, min_weight, max_weight, sort_order, avg_weight
               FROM stock_norm_slabs
              WHERE product_id = $1
           ORDER BY sort_order, min_weight, id`,
            [id],
        ),
        // MFG types are category-level (global). Show ALL of the parent
        // product's main_category MFG types here.
        pool.query(
            `SELECT m.id, m.name,
                    COALESCE(m.is_active, TRUE) AS is_active,
                    m.sort_order
               FROM stock_norm_products m
               JOIN stock_norm_products p ON p.id = $1
              WHERE COALESCE(m.norm_type,'product') = 'mfg_type'
                AND m.parent_product_id IS NULL
                AND m.main_category = p.main_category
           ORDER BY m.sort_order, m.name`,
            [id],
        ),
        pool.query(
            `SELECT v.slab_id, v.branch_id, v.mfg_type_id, v.norm_pcs
               FROM stock_norm_mfg_values v
               JOIN stock_norm_slabs s ON s.id = v.slab_id
              WHERE s.product_id = $1`,
            [id],
        ),
        pool.query(
            `SELECT v.slab_id, v.branch_id, v.norm_pcs
               FROM stock_norm_values v
               JOIN stock_norm_slabs s ON s.id = v.slab_id
              WHERE s.product_id = $1`,
            [id],
        ),
    ]);

    if (!productRows.length) return null;

    const valuesByMfg = {};
    for (const v of mfgVals) {
        ((valuesByMfg[v.mfg_type_id] ??= {})[v.slab_id] ??= {})[v.branch_id] = v.norm_pcs;
    }
    const productVals = {};
    for (const v of prodVals) {
        (productVals[v.slab_id] ??= {})[v.branch_id] = v.norm_pcs;
    }

    /* Actuals: count stock rows where Product matches this product's name
       AND MFG_Type matches each mfg-type's name, bucketed by weight slab.
       `actuals` keeps the pcs count (backward compat). `actualsWeight`
       is the parallel SUM(weight) so the UI can show ACTUAL WEIGHT /
       CARAT in each MFG cell. */
    const actuals = {};
    const actualsWeight = {};
    let productColumn = null;
    let mfgColumn     = null;
    let weightColumn  = null;
    const snapshotDate = await resolveSnapshotDate(requestedDate);
    let actualsAvailable = false;

    try {
        [productColumn, mfgColumn, weightColumn] = await Promise.all([
            detectProductColumn(),
            detectMfgTypeColumn(),
            detectWeightColumn(productRows[0].main_category),
        ]);
        actualsAvailable = !!(productColumn && mfgColumn && weightColumn);
        if (productColumn && mfgColumn && weightColumn && slabs.length && mfgTypes.length) {
            // For each (slab, branch, mfg_type) — count stock rows where
            // Product col matches THIS product's name AND MFG col matches
            // each category-level MFG type's name. MFG types are global.
            /* Half-open slab semantics — same as getProductGrid. */
            const sql = `
                WITH slabs AS (
                    SELECT id, product_id, min_weight, max_weight,
                           ROW_NUMBER() OVER (
                               PARTITION BY product_id
                               ORDER BY max_weight DESC, id DESC
                           ) AS is_top
                      FROM stock_norm_slabs
                )
                SELECT s.id AS slab_id,
                       ss._branch_id AS branch_id,
                       m.id AS mfg_type_id,
                       COUNT(*)::int AS actual_pcs,
                       COALESCE(SUM((ss."${weightColumn}"::text)::numeric), 0)::float
                                                       AS actual_weight
                  FROM slabs s
                  JOIN stock_norm_products parent ON parent.id = $1
                  JOIN stock_norm_products m
                    ON m.main_category = parent.main_category
                   AND COALESCE(m.norm_type,'product') = 'mfg_type'
                   AND m.parent_product_id IS NULL
                  JOIN stock_snapshots ss
                    ON UPPER(TRIM(ss."${productColumn}"::text)) = UPPER(TRIM($2::text))
                   AND UPPER(COALESCE(NULLIF(TRIM(ss."${mfgColumn}"::text), ''), '(BLANK)'))
                     = UPPER(TRIM(m.name))
                   AND ss._branch_id IS NOT NULL
                   AND ss."${weightColumn}" IS NOT NULL
                   AND TRIM(ss."${weightColumn}"::text) <> ''
                   AND TRIM(ss."${weightColumn}"::text) ~ '^-?[0-9]+(\\.[0-9]+)?$'
                   AND (ss."${weightColumn}"::text)::numeric >= s.min_weight
                   AND (
                         (ss."${weightColumn}"::text)::numeric < s.max_weight
                         OR (s.is_top = 1 AND (ss."${weightColumn}"::text)::numeric = s.max_weight)
                         OR (s.min_weight = s.max_weight AND (ss."${weightColumn}"::text)::numeric = s.max_weight)
                       )
                   AND ($3::date IS NULL OR ss.snapshot_date = $3::date)
                 WHERE s.product_id = $1
              GROUP BY s.id, ss._branch_id, m.id`;
            const { rows: aRows } = await pool.query(sql, [id, productRows[0].name, snapshotDate]);
            for (const r of aRows) {
                ((actuals[r.mfg_type_id] ??= {})[r.slab_id] ??= {})[r.branch_id] = r.actual_pcs;
                /* Parallel weight structure — same key shape as `actuals`
                   but the leaf carries the SUM of the category's primary
                   weight column (NW for non-diamond, Carat for diamond).
                   Frontend uses this to display ACTUAL WEIGHT / CARAT
                   instead of ACTUAL PCS in each MFG-type cell. */
                ((actualsWeight[r.mfg_type_id] ??= {})[r.slab_id] ??= {})[r.branch_id]
                    = Number(r.actual_weight) || 0;
            }
        }
    } catch (err) {
        console.warn('[mfg-grid] actuals skipped:', err.message);
        throw err;
    }

    /* ─── FY sales per (mfg_type, slab, branch) ────────────────────────
       Same semantics as getProductGrid sales:
       • Previous fiscal year window (Apr-Mar of prior FY).
       • Slab bucketing on ABS(weight) so returns land in the same slab
         as the original sale (half-open [min, max) + topmost slab
         inclusive at max).
       • Signed SUMs so returns subtract from net qty/weight/carat. */
    const salesByMsb = {};   // mfg_id → slab_id → branch_id → metric
    const salesByMfg = {};   // mfg_id → metric
    const salesByMfgSlab = {};   // mfg_id → slab_id → metric
    const salesByMfgBranch = {}; // mfg_id → branch_id → metric
    const salesGrand = salesZero();
    const salesReferenceDate = requestedDate
        ? new Date(requestedDate).toISOString().slice(0, 10)
        : (snapshotDate || await resolveSnapshotDate(null));
    const prevFy = prevFiscalYearRange(salesReferenceDate);
    const salesStartDate = prevFy.start;
    const salesEndDate   = prevFy.end;
    const salesFyLabel   = prevFy.label;

    try {
        if (salesStartDate && salesEndDate && slabs.length && mfgTypes.length) {
            const isDiamond = String(productRows[0].main_category).toLowerCase().includes('diamond');
            const salesBucketExpr = isDiamond
                ? 'COALESCE(t.dmdwt, 0)::numeric'
                : 'COALESCE(t.nw, 0)::numeric';
            const salesBucketAbs = `ABS(${salesBucketExpr})`;
            /* Match transactions by product (cat OR productcat = product
               name) AND by mfg type column. Bucket by ABS(weight) using
               half-open slabs with topmost inclusive. */
            const salesSql = `
                WITH slabs AS (
                    SELECT id, product_id, min_weight, max_weight,
                           ROW_NUMBER() OVER (
                               PARTITION BY product_id
                               ORDER BY max_weight DESC, id DESC
                           ) AS is_top
                      FROM stock_norm_slabs
                )
                SELECT s.id AS slab_id,
                       m.id AS mfg_type_id,
                       t._branch_id AS branch_id,
                       COUNT(*)::int AS sales_count,
                       COALESCE(SUM(t.qty), 0)::int AS qty,
                       COALESCE(SUM(t.nw), 0)::float AS net_weight,
                       COALESCE(SUM(t.dmdwt), 0)::float AS carat
                  FROM slabs s
                  JOIN stock_norm_products parent ON parent.id = $1
                  JOIN stock_norm_products m
                    ON m.main_category = parent.main_category
                   AND COALESCE(m.norm_type,'product') = 'mfg_type'
                   AND m.parent_product_id IS NULL
                  JOIN sales.transactions t
                    ON t._branch_id IS NOT NULL
                   AND (
                         UPPER(COALESCE(NULLIF(TRIM(t.cat), ''), '(BLANK)')) = UPPER(TRIM($2::text))
                      OR UPPER(COALESCE(NULLIF(TRIM(t.productcat), ''), '(BLANK)')) = UPPER(TRIM($2::text))
                       )
                   AND UPPER(COALESCE(NULLIF(TRIM(t.mfg_type::text), ''), '(BLANK)'))
                     = UPPER(TRIM(m.name))
                   AND t.sale_date >= $3::date
                   AND t.sale_date <= $4::date
                   AND t._main_category = $5
                   AND ${salesBucketAbs} >= s.min_weight
                   AND (
                         ${salesBucketAbs} < s.max_weight
                         OR (s.is_top = 1 AND ${salesBucketAbs} = s.max_weight)
                         OR (s.min_weight = s.max_weight AND ${salesBucketAbs} = s.max_weight)
                       )
                 WHERE s.product_id = $1
              GROUP BY s.id, m.id, t._branch_id
            `;
            const { rows: sRows } = await pool.query(salesSql, [
                id,
                productRows[0].name,
                salesStartDate,
                salesEndDate,
                productRows[0].main_category,
            ]);
            for (const r of sRows) {
                const metric = {
                    count: Number(r.sales_count) || 0,
                    qty: Number(r.qty) || 0,
                    netWeight: Number(r.net_weight) || 0,
                    carat: Number(r.carat) || 0,
                };
                (((salesByMsb[r.mfg_type_id] ??= {})[r.slab_id] ??= {})[r.branch_id]) = metric;
                addSalesMetric(salesByMfg, r.mfg_type_id, metric);
                /* Nested keys for per-mfg × per-branch and per-mfg × per-slab totals. */
                const _mb = (salesByMfgBranch[r.mfg_type_id] ??= {});
                addSalesMetric(_mb, r.branch_id, metric);
                const _ms = (salesByMfgSlab[r.mfg_type_id] ??= {});
                addSalesMetric(_ms, r.slab_id, metric);
                salesGrand.count     += metric.count;
                salesGrand.qty       += metric.qty;
                salesGrand.netWeight += metric.netWeight;
                salesGrand.carat     += metric.carat;
            }
        }
    } catch (err) {
        console.warn('[mfg-grid] sales skipped:', err.message);
    }

    /* ─── Avg_weight per (mfg_type, slab, branch) ───────────────────────
       Mirrors getProductGrid: user-driven only. Each MFG cell shares
       the slab's stored avg_weight; if the slab hasn't been edited the
       value is 0 (no auto formula). */
    const mfgAvgWeight = {};  // mfg_id → slab_id → branch_id → { value, tier, confidence }
    for (const s of slabs) {
        const storedAv = s.avg_weight === null || s.avg_weight === undefined
            ? null : Number(s.avg_weight);
        const hasStored = storedAv !== null && Number.isFinite(storedAv);
        const value     = hasStored ? storedAv : 0;
        for (const m of mfgTypes) {
            for (const b of branches) {
                (((mfgAvgWeight[m.id] ??= {})[s.id] ??= {})[b.id]) = {
                    value,
                    tier:       hasStored ? 'stored' : 'unset',
                    confidence: hasStored ? 'stored' : 'unset',
                };
            }
        }
    }

    /* Top slab — same semantics as getProductGrid: highest max_weight,
       inclusive at its upper bound. The UI uses meta.topSlabId to label
       the open-ended slab. */
    const slabsSortedMfg = [...slabs].sort((a, b) => Number(a.max_weight) - Number(b.max_weight) || Number(a.id) - Number(b.id));
    const topSlabIdMfg   = slabsSortedMfg.length ? slabsSortedMfg[slabsSortedMfg.length - 1].id : null;

    const coverage = await getNormSnapshotCoverage(branches, snapshotDate, actualsAvailable);
    return {
        product: productRows[0],
        slabs, branches, mfgTypes,
        coverage,
        coverageComplete: Object.values(coverage).every(Boolean),
        snapshotDate,
        actualsAvailable,
        values: valuesByMfg,
        productVals,
        actuals,
        actualsWeight,
        avgWeight: mfgAvgWeight,
        sales: salesByMsb,
        salesTotals: {
            byMfg:       salesByMfg,
            byMfgSlab:   salesByMfgSlab,
            byMfgBranch: salesByMfgBranch,
            grand:       salesGrand,
        },
        meta: {
            productColumn, mfgColumn, weightColumn, snapshotDate,
            salesRange: { from: salesStartDate, to: salesEndDate },
            salesFyLabel,
            topSlabId: topSlabIdMfg,
            unit: String(productRows[0].main_category).toLowerCase().includes('diamond') ? 'ct' : 'g',
        },
    };
};

/** Bulk-upsert MFG-Type norm values. items = [{ mfg_type_id, slab_id, branch_id, norm_pcs }] */
export const saveMfgValues = async (items = []) => {
    await ensureMfgSchema();
    if (!Array.isArray(items) || items.length === 0) return { saved: 0 };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockNormMutation(client);
        let saved = 0;
        for (const it of items) {
            const slabId   = Number(it.slab_id);
            const branchId = Number(it.branch_id);
            const mfgId    = Number(it.mfg_type_id);
            const pcs      = Number.isFinite(Number(it.norm_pcs)) ? Number(it.norm_pcs) : 0;
            if (!slabId || !branchId || !mfgId) continue;
            await client.query(
                `INSERT INTO stock_norm_mfg_values (slab_id, branch_id, mfg_type_id, norm_pcs)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (slab_id, branch_id, mfg_type_id) DO UPDATE
                    SET norm_pcs   = EXCLUDED.norm_pcs,
                        updated_at = NOW()`,
                [slabId, branchId, mfgId, pcs],
            );
            saved += 1;
        }
        await client.query('COMMIT');
        return { saved };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
};

/** MFG-Type suggestions from stock_snapshots, scoped to a product. */
export const listMfgTypeSuggestions = async (productId) => {
    await ensureMfgSchema();
    const id = Number(productId);
    if (!id) return { column: null, suggestions: [] };
    const { rows: pr } = await pool.query(
        `SELECT id, name, main_category FROM stock_norm_products WHERE id = $1`,
        [id],
    );
    if (!pr.length) return { column: null, suggestions: [] };
    const mfgColumn = await detectMfgTypeColumn();
    if (!mfgColumn) return { column: null, suggestions: [] };

    /* Suggestions are category-wide. We exclude MFG types already added
       at the category level (parent_product_id IS NULL). */
    const norm = (expr) => `UPPER(REGEXP_REPLACE(COALESCE(${expr}, ''), '[-_ ]+', ' ', 'g'))`;
    const { rows } = await pool.query(
        `SELECT DISTINCT TRIM(ss."${mfgColumn}"::text) AS mfg_type
           FROM stock_snapshots ss
      LEFT JOIN categories c ON UPPER(c.category_name) = UPPER(ss._category)
          WHERE ss."${mfgColumn}" IS NOT NULL
            AND TRIM(ss."${mfgColumn}"::text) <> ''
            AND (
                  ${norm('ss._main_category')} = ${norm('$1::text')}
               OR ${norm('c.main_category')}   = ${norm('$1::text')}
                )
            AND UPPER(TRIM(ss."${mfgColumn}"::text)) NOT IN (
                SELECT UPPER(name) FROM stock_norm_products
                 WHERE COALESCE(norm_type,'product') = 'mfg_type'
                   AND parent_product_id IS NULL
                   AND main_category = $1
            )
       ORDER BY mfg_type`,
        [pr[0].main_category],
    );
    return { column: mfgColumn, suggestions: rows.map((r) => r.mfg_type) };
};

/* ─── PRODUCT NORM VARIANCE REPORTS ─────────────────────────────────
   One set-based statement powers both below- and above-norm reports.
   A branch participates only when it has an eligible explicit norm cell
   and at least one snapshot row on the selected date. This is deliberate:
   a missing showroom snapshot must never look like zero stock. */
const getProductNormVariance = async ({
    user,
    cat,
    date,
    page = 1,
    q = '',
    allRows = false,
    variance = 'below',
} = {}) => {
    const config = NORM_VARIANCE_CONFIG[variance];
    if (!config) {
        throw normVarianceError(500, 'Unknown norm variance mode.', 'INVALID_VARIANCE_MODE');
    }
    const bucket = String(cat || '').trim().toLowerCase();
    if (!NORM_VARIANCE_CATEGORIES.has(bucket)) {
        throw normVarianceError(400, config.categoryError, 'INVALID_CATEGORY');
    }

    const mainCategory = normalizeMainCategory(bucket);
    const snapshotDate = validateSnapshotDate(date);
    const unit = mainCategory.includes('diamond') ? 'ct' : 'g';
    const unrestricted = ['super_admin', 'admin'].includes(user?.role);
    const branchIds = scopedBranchIds(user);
    if (!unrestricted && !branchIds.length) {
        throw normVarianceError(
            403,
            'No showroom is assigned to this account.',
            'NO_SHOWROOM_SCOPE',
        );
    }

    const requestedPage = Number(page);
    const safePage = Number.isFinite(requestedPage)
        ? Math.min(1_000_000, Math.max(1, Math.trunc(requestedPage)))
        : 1;
    const safePerPage = NORM_VARIANCE_PAGE_SIZE;
    const search = String(q || '').trim().slice(0, 200);

    const [productColumn, weightColumn] = await Promise.all([
        detectNameColumn('product'),
        detectWeightColumn(mainCategory),
    ]);
    if (!productColumn || !weightColumn) {
        throw normVarianceError(
            503,
            'Stock product or weight columns are not available yet. Run a stock snapshot first.',
            'STOCK_COLUMNS_UNAVAILABLE',
        );
    }

    const productQ = quoteIdent(productColumn);
    const weightExpr = numericStockExpr('ss', weightColumn);
    const categoryNorm = (expr) =>
        `UPPER(REGEXP_REPLACE(COALESCE(${expr}, ''), '[-_ ]+', ' ', 'g'))`;
    const paginationSql = allRows ? '' : 'LIMIT $6::int OFFSET $7::int';
    const params = [mainCategory, snapshotDate, unrestricted, branchIds, search];
    if (!allRows) params.push(safePerPage, (safePage - 1) * safePerPage);

    const sql = `
        WITH scoped_branches AS (
            SELECT b.id, b.code, b.name
              FROM core.branches b
             WHERE b.is_active = TRUE
               AND ($3::boolean OR b.id = ANY($4::int[]))
        ),
        slabs AS (
            SELECT s.id,
                   s.product_id,
                   s.min_weight,
                   s.max_weight,
                   COALESCE(s.avg_weight, 0)::numeric AS avg_weight,
                   ROW_NUMBER() OVER (
                       PARTITION BY s.product_id
                       ORDER BY s.max_weight DESC, s.id DESC
                   ) AS top_rank
              FROM inventory.stock_norm_slabs s
        ),
        eligible_cells AS (
            SELECT sb.id AS branch_id,
                   COALESCE(sb.code, '—')::text AS branch_code,
                   COALESCE(sb.name, '')::text AS branch_name,
                   p.id AS product_id,
                   p.name::text AS product,
                   s.id AS slab_id,
                   s.min_weight,
                   s.max_weight,
                   s.avg_weight,
                   s.top_rank,
                   v.norm_pcs::int AS norm_pcs
              FROM inventory.stock_norm_values v
              JOIN slabs s
                ON s.id = v.slab_id
              JOIN inventory.stock_norm_products p
                ON p.id = s.product_id
              JOIN scoped_branches sb
                ON sb.id = v.branch_id
             WHERE p.main_category = $1
               AND COALESCE(p.norm_type, 'product') = 'product'
               AND p.parent_product_id IS NULL
               AND p.is_active = TRUE
               AND ${config.eligiblePredicate}
        ),
        eligible_branches AS (
            SELECT DISTINCT branch_id, branch_code, branch_name
              FROM eligible_cells
        ),
        covered_branches AS (
            SELECT DISTINCT ec.branch_id
              FROM eligible_cells ec
             WHERE EXISTS (
                 SELECT 1
                   FROM inventory.stock_snapshots ss
                  WHERE ss.snapshot_date = $2::date
                    AND ss._branch_id = ec.branch_id
             )
        ),
        stock_scope AS MATERIALIZED (
            SELECT ss.id,
                   ss._branch_id AS branch_id,
                   ss.${productQ} AS product_name,
                   ${weightExpr} AS item_weight
              FROM inventory.stock_snapshots ss
              JOIN covered_branches cb
                ON cb.branch_id = ss._branch_id
             WHERE ss.snapshot_date = $2::date
               AND (
                    ${categoryNorm('ss._main_category')} = ${categoryNorm('$1::text')}
                    OR EXISTS (
                        SELECT 1
                          FROM core.categories c
                         WHERE UPPER(c.category_name) = UPPER(ss._category)
                           AND ${categoryNorm('c.main_category')} = ${categoryNorm('$1::text')}
                    )
               )
        ),
        cell_actuals AS (
            SELECT ec.branch_id,
                   ec.branch_code,
                   ec.branch_name,
                   ec.product_id,
                   ec.product,
                   ec.slab_id,
                   ec.min_weight,
                   ec.max_weight,
                   ec.avg_weight,
                   ec.norm_pcs,
                   COUNT(stock.id)::int AS actual_pcs,
                   COALESCE(SUM(stock.item_weight), 0)::float8 AS actual_weight
              FROM eligible_cells ec
              JOIN covered_branches cb
                ON cb.branch_id = ec.branch_id
         LEFT JOIN stock_scope stock
                ON stock.branch_id = ec.branch_id
               AND UPPER(COALESCE(NULLIF(TRIM(stock.product_name::text), ''), '(BLANK)'))
                 = UPPER(TRIM(ec.product))
               AND stock.item_weight >= ec.min_weight
               AND (
                    stock.item_weight < ec.max_weight
                    OR (ec.top_rank = 1 AND stock.item_weight = ec.max_weight)
                    OR (ec.min_weight = ec.max_weight AND stock.item_weight = ec.max_weight)
               )
          GROUP BY ec.branch_id, ec.branch_code, ec.branch_name,
                   ec.product_id, ec.product, ec.slab_id, ec.min_weight,
                   ec.max_weight, ec.avg_weight, ec.norm_pcs
        ),
        variances AS (
            SELECT CONCAT(branch_id, ':', product_id, ':', slab_id) AS "_key",
                   branch_id AS "branchId",
                   branch_code AS "branchCode",
                   branch_name AS "branchName",
                   product_id AS "productId",
                   product,
                   slab_id AS "slabId",
                   min_weight::float8 AS "minWeight",
                   max_weight::float8 AS "maxWeight",
                   RTRIM(TO_CHAR(min_weight, 'FM999999990.999'), '.') || '–' ||
                       RTRIM(TO_CHAR(max_weight, 'FM999999990.999'), '.') || ' ${unit}' AS "slabLabel",
                   norm_pcs AS "normPcs",
                   actual_pcs AS "actualPcs",
                   (${config.metricExpression})::int AS "${config.metricKey}",
                   (actual_pcs - norm_pcs)::int AS "differencePcs",
                   actual_weight::float8 AS "actualWeight",
                   avg_weight::float8 AS "avgWeight",
                   (norm_pcs * avg_weight)::float8 AS "normWeight",
                   '${unit}'::text AS unit
              FROM cell_actuals
             WHERE ${config.comparisonPredicate}
        ),
        filtered_variances AS (
            SELECT *
              FROM variances s
             WHERE NULLIF($5::text, '') IS NULL
                OR s."branchCode" ILIKE '%' || $5 || '%'
                OR s."branchName" ILIKE '%' || $5 || '%'
                OR s.product ILIKE '%' || $5 || '%'
                OR s."slabLabel" ILIKE '%' || $5 || '%'
        ),
        summary_stats AS (
            SELECT COUNT(*)::int AS affected_cells,
                   COUNT(DISTINCT "branchId")::int AS affected_showrooms,
                   COUNT(DISTINCT "productId")::int AS affected_products,
                   COALESCE(SUM("${config.metricKey}"), 0)::int AS variance_pcs,
                   COALESCE(SUM("normPcs"), 0)::int AS norm_pcs,
                   COALESCE(SUM("actualPcs"), 0)::int AS actual_pcs,
                   COALESCE(SUM("normWeight"), 0)::float8 AS norm_weight,
                   COALESCE(SUM("actualWeight"), 0)::float8 AS actual_weight
              FROM filtered_variances
        ),
        coverage_stats AS (
            SELECT (SELECT COUNT(*)::int FROM eligible_branches) AS eligible_showrooms,
                   (SELECT COUNT(*)::int FROM covered_branches) AS covered_showrooms,
                   COALESCE((
                       SELECT JSONB_AGG(
                           JSONB_BUILD_OBJECT(
                               'branchId', eb.branch_id,
                               'branchCode', eb.branch_code,
                               'branchName', eb.branch_name
                           )
                           ORDER BY eb.branch_code, eb.branch_name, eb.branch_id
                       )
                         FROM eligible_branches eb
                    LEFT JOIN covered_branches cb ON cb.branch_id = eb.branch_id
                        WHERE cb.branch_id IS NULL
                   ), '[]'::jsonb) AS missing_showrooms
        ),
        page_rows AS (
            SELECT *
              FROM filtered_variances
          ORDER BY "${config.metricKey}" DESC, "branchCode", product, "minWeight", "slabId"
              ${paginationSql}
        )
        SELECT JSONB_BUILD_OBJECT(
                   'eligibleShowrooms', coverage.eligible_showrooms,
                   'coveredShowrooms', coverage.covered_showrooms,
                   'missingShowrooms', coverage.missing_showrooms,
                   'complete', coverage.eligible_showrooms = coverage.covered_showrooms
               ) AS coverage,
               JSONB_BUILD_OBJECT(
                   'affectedCells', summary.affected_cells,
                   'affectedShowrooms', summary.affected_showrooms,
                   'affectedProducts', summary.affected_products,
                   '${config.metricKey}', summary.variance_pcs,
                   'normPcs', summary.norm_pcs,
                   'actualPcs', summary.actual_pcs,
                   'normWeight', summary.norm_weight,
                   'actualWeight', summary.actual_weight
               ) AS summary,
               summary.affected_cells AS total,
               COALESCE((
                   SELECT JSONB_AGG(TO_JSONB(pr) ORDER BY pr."${config.metricKey}" DESC,
                       pr."branchCode", pr.product, pr."minWeight", pr."slabId")
                     FROM page_rows pr
               ), '[]'::jsonb) AS rows
          FROM summary_stats summary
         CROSS JOIN coverage_stats coverage
    `;

    const { rows: queryRows } = await pool.query(sql, params);
    const result = queryRows[0];

    const total = Number(result.total) || 0;
    return {
        date: snapshotDate,
        category: bucket,
        unit,
        page: allRows ? 1 : safePage,
        perPage: allRows ? total : safePerPage,
        total,
        pages: allRows ? (total ? 1 : 0) : (total ? Math.ceil(total / safePerPage) : 0),
        summary: result.summary,
        coverage: result.coverage,
        rows: result.rows,
    };
};

export const getProductNormShortages = (options = {}) =>
    getProductNormVariance({ ...options, variance: 'below' });

export const getProductNormOverages = (options = {}) =>
    getProductNormVariance({ ...options, variance: 'above' });

const safeExcelText = (value) => {
    const text = String(value ?? '').replace(/\u0000/g, '');
    return /^[\t\r\n ]*[=+\-@]/.test(text) ? `'${text}` : text;
};

const applyWorksheetLayout = (sheet, widths, rowCount, columnCount) => {
    sheet['!cols'] = widths.map((wch) => ({ wch }));
    sheet['!autofilter'] = {
        ref: XLSX.utils.encode_range({
            s: { r: 0, c: 0 },
            e: { r: Math.max(0, rowCount - 1), c: Math.max(0, columnCount - 1) },
        }),
    };
};

const buildProductNormVarianceXlsx = async ({
    user,
    cat,
    date,
    q = '',
    variance = 'below',
} = {}) => {
    const config = NORM_VARIANCE_CONFIG[variance];
    if (!config) {
        throw normVarianceError(500, 'Unknown norm variance mode.', 'INVALID_VARIANCE_MODE');
    }
    const data = await getProductNormVariance({ user, cat, date, q, allRows: true, variance });
    const workbook = XLSX.utils.book_new();

    const summaryRows = [
        ['Metric', 'Value'],
        ['Date', safeExcelText(data.date)],
        ['Category', safeExcelText(data.category)],
        ['Unit', safeExcelText(data.unit)],
        ['Eligible Showrooms', Number(data.coverage.eligibleShowrooms) || 0],
        ['Covered Showrooms', Number(data.coverage.coveredShowrooms) || 0],
        ['Missing Showrooms', Array.isArray(data.coverage.missingShowrooms)
            ? data.coverage.missingShowrooms.length
            : 0],
        ['Missing Showroom List', safeExcelText(
            (data.coverage.missingShowrooms || [])
                .map((branch) => `${branch.branchCode} — ${branch.branchName}`)
                .join(', ') || 'None',
        )],
        ['Coverage Complete', data.coverage.complete ? 'Yes' : 'No'],
        ['Affected Cells', Number(data.summary.affectedCells) || 0],
        ['Affected Showrooms', Number(data.summary.affectedShowrooms) || 0],
        ['Affected Products', Number(data.summary.affectedProducts) || 0],
        [config.metricLabel, Number(data.summary[config.metricKey]) || 0],
        ['Norm PCS', Number(data.summary.normPcs) || 0],
        ['Actual PCS', Number(data.summary.actualPcs) || 0],
        [`Norm Weight (${data.unit})`, Number(data.summary.normWeight) || 0],
        [`Actual Weight (${data.unit})`, Number(data.summary.actualWeight) || 0],
    ];
    const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
    applyWorksheetLayout(summarySheet, [28, 24], summaryRows.length, 2);
    XLSX.utils.book_append_sheet(workbook, summarySheet, 'Summary');

    const detailHeaders = [
        'Branch ID', 'Showroom Code', 'Showroom', 'Product ID', 'Product',
        'Slab ID', 'Min Weight', 'Max Weight', 'Weight Slab', 'Norm PCS',
        'Actual PCS', config.metricLabel, 'Difference PCS', `Actual Weight (${data.unit})`,
        `Average Weight (${data.unit})`, `Norm Weight (${data.unit})`,
    ];
    const detailRows = data.rows.map((row) => [
        Number(row.branchId) || 0,
        safeExcelText(row.branchCode),
        safeExcelText(row.branchName),
        Number(row.productId) || 0,
        safeExcelText(row.product),
        Number(row.slabId) || 0,
        Number(row.minWeight) || 0,
        Number(row.maxWeight) || 0,
        safeExcelText(row.slabLabel),
        Number(row.normPcs) || 0,
        Number(row.actualPcs) || 0,
        Number(row[config.metricKey]) || 0,
        Number(row.differencePcs) || 0,
        Number(row.actualWeight) || 0,
        Number(row.avgWeight) || 0,
        Number(row.normWeight) || 0,
    ]);
    const detailAoa = [detailHeaders, ...detailRows];
    const detailSheet = XLSX.utils.aoa_to_sheet(detailAoa);
    applyWorksheetLayout(
        detailSheet,
        [12, 16, 24, 12, 28, 10, 14, 14, 20, 12, 12, 14, 15, 19, 20, 18],
        detailAoa.length,
        detailHeaders.length,
    );
    XLSX.utils.book_append_sheet(workbook, detailSheet, config.detailSheet);

    const showroomMap = new Map();
    for (const row of data.rows) {
        const key = Number(row.branchId) || 0;
        const current = showroomMap.get(key) || {
            branchId: key,
            branchCode: row.branchCode,
            branchName: row.branchName,
            affectedCells: 0,
            productIds: new Set(),
            normPcs: 0,
            actualPcs: 0,
            variancePcs: 0,
            actualWeight: 0,
            normWeight: 0,
        };
        current.affectedCells += 1;
        current.productIds.add(Number(row.productId) || 0);
        current.normPcs += Number(row.normPcs) || 0;
        current.actualPcs += Number(row.actualPcs) || 0;
        current.variancePcs += Number(row[config.metricKey]) || 0;
        current.actualWeight += Number(row.actualWeight) || 0;
        current.normWeight += Number(row.normWeight) || 0;
        showroomMap.set(key, current);
    }
    const showroomHeaders = [
        'Branch ID', 'Showroom Code', 'Showroom', 'Affected Cells',
        'Affected Products', 'Norm PCS', 'Actual PCS', config.metricLabel,
        `Actual Weight (${data.unit})`, `Norm Weight (${data.unit})`,
    ];
    const showroomRows = [...showroomMap.values()]
        .sort((a, b) => b.variancePcs - a.variancePcs
            || String(a.branchCode || '').localeCompare(String(b.branchCode || '')))
        .map((row) => [
            row.branchId,
            safeExcelText(row.branchCode),
            safeExcelText(row.branchName),
            row.affectedCells,
            row.productIds.size,
            row.normPcs,
            row.actualPcs,
            row.variancePcs,
            row.actualWeight,
            row.normWeight,
        ]);
    const showroomAoa = [showroomHeaders, ...showroomRows];
    const showroomSheet = XLSX.utils.aoa_to_sheet(showroomAoa);
    applyWorksheetLayout(
        showroomSheet,
        [12, 16, 24, 16, 18, 12, 12, 14, 20, 18],
        showroomAoa.length,
        showroomHeaders.length,
    );
    XLSX.utils.book_append_sheet(workbook, showroomSheet, 'By Showroom');

    return {
        buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
        filename: `${config.filenamePrefix}-${data.category}-${data.date}.xlsx`,
        data,
    };
};

export const buildProductNormShortagesXlsx = (options = {}) =>
    buildProductNormVarianceXlsx({ ...options, variance: 'below' });

export const buildProductNormOveragesXlsx = (options = {}) =>
    buildProductNormVarianceXlsx({ ...options, variance: 'above' });
