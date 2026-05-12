/* ───────────────────────────────────────────────────────────────────────
   Stock Norm service — manages the (product × weight-slab × branch)
   matrix of target piece counts.
   Hierarchy: stock_norm_products → stock_norm_slabs → stock_norm_values
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';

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

// ─── Products ──────────────────────────────────────────────────────────
export const listProducts = async ({ main_category = 'gold-plain' } = {}) => {
    const main = normalizeMainCategory(main_category);

    /* Detect stock columns so we can also compute actual_total
       (live stock pieces per product within this main_category). */
    const [productCol, weightCol] = await Promise.all([
        detectProductColumn(),
        detectWeightColumn(main),
    ]);
    const hasActuals = !!(productCol && weightCol);

    const actualsJoin = hasActuals ? `
      LEFT JOIN (
            SELECT p2.id AS product_id, COUNT(*)::int AS actual_total
              FROM stock_norm_products p2
              JOIN stock_norm_slabs   sl ON sl.product_id = p2.id
              JOIN stock_snapshots    ss
                ON UPPER(TRIM(ss."${productCol}"::text)) = UPPER(TRIM(p2.name))
               AND ss._branch_id IS NOT NULL
               AND ss."${weightCol}" IS NOT NULL
               AND NULLIF(ss."${weightCol}"::text, '') IS NOT NULL
               AND (ss."${weightCol}"::text)::numeric >= sl.min_weight
               AND (ss."${weightCol}"::text)::numeric <= sl.max_weight
               AND ss.snapshot_date = (SELECT MAX(snapshot_date) FROM stock_snapshots)
         LEFT JOIN categories cc
                ON UPPER(cc.category_name) = UPPER(ss._category)
             WHERE p2.main_category = $1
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
      ORDER BY p.sort_order, p.name`;

    const { rows } = await pool.query(sql, [main]);
    return rows;
};

export const createProduct = async ({ main_category, name }) => {
    const main = normalizeMainCategory(main_category);
    const cleanName = String(name || '').trim();
    if (!cleanName) throw Object.assign(new Error('Product name is required.'), { status: 422 });
    const { rows } = await pool.query(
        `INSERT INTO stock_norm_products (main_category, name)
         VALUES ($1, $2)
         RETURNING id, main_category, name, is_active, sort_order, created_at, updated_at`,
        [main, cleanName],
    );
    return rows[0];
};

/** Bulk-create products from a list of names.  Skips duplicates silently. */
export const bulkCreateProducts = async ({ main_category, names = [] } = {}) => {
    const main = normalizeMainCategory(main_category);
    const clean = (Array.isArray(names) ? names : [])
        .map((n) => String(n || '').trim())
        .filter(Boolean);
    if (!clean.length) return { added: 0, skipped: 0, total: 0 };

    const { rows } = await pool.query(
        `INSERT INTO stock_norm_products (main_category, name)
         SELECT $1, x FROM unnest($2::text[]) AS t(x)
         ON CONFLICT (main_category, name) DO NOTHING
         RETURNING id, name`,
        [main, clean],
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
             WHERE table_schema = current_schema()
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

    // Generic net-weight / weight detection
    const { rows } = await pool.query(`
        SELECT column_name FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name   = 'stock_snapshots'
           AND column_name ~* '^(nw|n_?wt|net_?wt|net_?weight|netwt|wt|weight|gw|g_?wt|gross_?wt|gross_?weight)$'
         ORDER BY
            CASE
              WHEN column_name ~* '^(nw|n_?wt|net_?wt|net_?weight|netwt)$' THEN 1
              WHEN column_name ~* '^(wt|weight)$'                          THEN 2
              ELSE 3
            END,
            length(column_name)
         LIMIT 1
    `);
    return rows[0]?.column_name || null;
};

/** Find the "Product"-like column in stock_snapshots — created
 *  dynamically from the SP recordset.  Tries strict patterns first,
 *  then falls back to anything containing "product" / "item" / "article".
 *  Returns null if no plausible candidate exists. */
const detectProductColumn = async () => {
    // 1) strict — column whose name IS product / item / article (with optional suffix)
    const strict = await pool.query(`
        SELECT column_name FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name   = 'stock_snapshots'
           AND column_name ~* '^(item|product|article)(_?(name|type|desc|description|category))?$'
         ORDER BY length(column_name)
         LIMIT 1
    `);
    if (strict.rows[0]) return strict.rows[0].column_name;

    // 2) fuzzy — column name contains product/item/article anywhere
    const fuzzy = await pool.query(`
        SELECT column_name FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name   = 'stock_snapshots'
           AND column_name ~* '(item|product|article)'
           AND column_name NOT IN ('_tag_id','_category','_main_category','_branch_id','_branch_code')
         ORDER BY length(column_name)
         LIMIT 1
    `);
    return fuzzy.rows[0]?.column_name || null;
};

/** Distinct product names from stock_snapshots for the given main_category,
 *  excluding products already added under this main_category.
 *
 *  Match (OR): stock_snapshots._main_category = slug, OR categories
 *  table JOIN (ss._category → c.category_name → c.main_category) = slug.
 *  Slug ("gold-plain") vs. value ("Gold Plain") normalized on both sides.
 */
export const listProductSuggestions = async (main_category) => {
    const main = normalizeMainCategory(main_category);
    const col = await detectProductColumn();
    if (!col) return { column: null, main_category: main, suggestions: [] };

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
    return { column: col, main_category: main, suggestions: rows.map((r) => r.product) };
};

export const updateProduct = async (id, { name, is_active, sort_order }) => {
    const { rows } = await pool.query(
        `UPDATE stock_norm_products
            SET name       = COALESCE($1, name),
                is_active  = COALESCE($2, is_active),
                sort_order = COALESCE($3, sort_order),
                updated_at = NOW()
          WHERE id = $4
       RETURNING id, main_category, name, is_active, sort_order, created_at, updated_at`,
        [name ?? null, is_active ?? null, sort_order ?? null, id],
    );
    return rows[0] || null;
};

export const deleteProduct = async (id) => {
    const r = await pool.query('DELETE FROM stock_norm_products WHERE id = $1', [id]);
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

export const createSlab = async ({ product_id, min_weight, max_weight, sort_order }) => {
    const { lo, hi } = validateSlab({ min_weight, max_weight });
    const { rows } = await pool.query(
        `INSERT INTO stock_norm_slabs (product_id, min_weight, max_weight, sort_order)
         VALUES ($1, $2, $3, COALESCE($4, 0))
         RETURNING id, product_id, min_weight, max_weight, sort_order, created_at, updated_at`,
        [product_id, lo, hi, sort_order ?? null],
    );
    return rows[0];
};

export const updateSlab = async (id, { min_weight, max_weight, sort_order }) => {
    const lo = min_weight !== undefined ? Number(min_weight) : null;
    const hi = max_weight !== undefined ? Number(max_weight) : null;
    if (lo !== null && (!Number.isFinite(lo) || lo < 0))
        throw Object.assign(new Error('Invalid min_weight.'), { status: 422 });
    if (hi !== null && lo !== null && hi < lo)
        throw Object.assign(new Error('max_weight must be >= min_weight.'), { status: 422 });

    const { rows } = await pool.query(
        `UPDATE stock_norm_slabs
            SET min_weight = COALESCE($1, min_weight),
                max_weight = COALESCE($2, max_weight),
                sort_order = COALESCE($3, sort_order),
                updated_at = NOW()
          WHERE id = $4
       RETURNING id, product_id, min_weight, max_weight, sort_order, created_at, updated_at`,
        [lo, hi, sort_order ?? null, id],
    );
    return rows[0] || null;
};

export const deleteSlab = async (id) => {
    const r = await pool.query('DELETE FROM stock_norm_slabs WHERE id = $1', [id]);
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

export const getProductGrid = async (productId, requestedDate) => {
    const [{ rows: productRows }, { rows: branches }, { rows: slabs }, { rows: values }] = await Promise.all([
        pool.query(
            `SELECT id, main_category, name, is_active, sort_order
               FROM stock_norm_products WHERE id = $1`,
            [productId],
        ),
        pool.query(
            `SELECT id, code, name, city
               FROM branches
              WHERE is_active = TRUE
           ORDER BY code`,
        ),
        pool.query(
            `SELECT id, product_id, min_weight, max_weight, sort_order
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
    let actualsTotal      = 0;
    const actualsByBranch  = {};
    const actualsBySlab    = {};
    let productColumn = null;
    let weightColumn  = null;
    let snapshotDate  = null;

    try {
        [productColumn, weightColumn] = await Promise.all([
            detectProductColumn(),
            detectWeightColumn(productRows[0].main_category),
        ]);

        if (productColumn && weightColumn && slabs.length) {
            // Resolve target date: prefer caller's date, else today, else latest.
            snapshotDate = await resolveSnapshotDate(requestedDate);

            const sql = `
                SELECT s.id AS slab_id,
                       ss._branch_id AS branch_id,
                       COUNT(*)::int AS actual_pcs
                  FROM stock_norm_slabs s
                  JOIN stock_snapshots  ss
                    ON UPPER(TRIM(ss."${productColumn}"::text))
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
                   AND ss."${weightColumn}" IS NOT NULL
                   AND NULLIF(ss."${weightColumn}"::text, '') IS NOT NULL
                   AND (ss."${weightColumn}"::text)::numeric >= s.min_weight
                   AND (ss."${weightColumn}"::text)::numeric <= s.max_weight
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
                (actualsBySlabBranch[r.slab_id] ??= {})[r.branch_id] = r.actual_pcs;
                actualsByBranch[r.branch_id] = (actualsByBranch[r.branch_id] || 0) + r.actual_pcs;
                actualsBySlab[r.slab_id]     = (actualsBySlab[r.slab_id]     || 0) + r.actual_pcs;
                actualsTotal += r.actual_pcs;
            }
        }
    } catch (err) {
        // Stock columns may not exist yet (first run, no SP data).  Skip
        // actuals silently — UI degrades gracefully to "norm only".
        console.warn('[norm.service] actuals computation skipped:', err.message);
    }

    return {
        product: productRows[0],
        branches,
        slabs,
        values: valuesBySlabBranch,
        actuals: actualsBySlabBranch,
        actualsTotals: {
            byBranch: actualsByBranch,
            bySlab:   actualsBySlab,
            grand:    actualsTotal,
        },
        meta: {
            productColumn,
            weightColumn,
            snapshotDate,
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
export const getCategoryGrid = async (main_category, requestedDate) => {
    const main = normalizeMainCategory(main_category);
    const isDiamond = main.toLowerCase().includes('diamond');
    const unit = isDiamond ? 'ct' : 'g';

    /* Auto-create the category norm table if a previous migrate wasn't
       run. Idempotent (IF NOT EXISTS) - safe on every call. */
    await pool.query(`
        CREATE TABLE IF NOT EXISTS stock_cat_norm_values (
            id          SERIAL PRIMARY KEY,
            product_id  INTEGER       NOT NULL REFERENCES stock_norm_products(id) ON DELETE CASCADE,
            branch_id   INTEGER       NOT NULL REFERENCES branches(id)            ON DELETE CASCADE,
            norm_value  NUMERIC(14,3) NOT NULL DEFAULT 0,
            created_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
            updated_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
            UNIQUE (product_id, branch_id)
        );
        CREATE INDEX IF NOT EXISTS idx_cat_norm_values_product ON stock_cat_norm_values (product_id);
        CREATE INDEX IF NOT EXISTS idx_cat_norm_values_branch  ON stock_cat_norm_values (branch_id);
    `);

    const [{ rows: products }, { rows: branches }, { rows: normRows }] = await Promise.all([
        pool.query(
            `SELECT id, name FROM stock_norm_products
              WHERE main_category = $1 AND is_active = TRUE
           ORDER BY sort_order, name`,
            [main],
        ),
        pool.query(
            `SELECT id, code, name, city FROM branches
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
    let snapshotDate  = null;

    try {
        [productColumn, weightColumn] = await Promise.all([
            detectProductColumn(),
            detectWeightColumn(main),
        ]);

        if (productColumn && weightColumn && products.length) {
            // Prefer caller's date, else today, else latest snapshot.
            snapshotDate = await resolveSnapshotDate(requestedDate);

            const sql = `
                SELECT p.id AS product_id,
                       ss._branch_id AS branch_id,
                       SUM(TRIM(ss."${weightColumn}"::text)::numeric)::float AS actual_value
                  FROM stock_norm_products p
                  JOIN stock_snapshots ss
                    ON UPPER(TRIM(ss."${productColumn}"::text)) = UPPER(TRIM(p.name))
                   AND ss._branch_id IS NOT NULL
                   AND ss."${weightColumn}" IS NOT NULL
                   AND TRIM(ss."${weightColumn}"::text) <> ''
                   AND TRIM(ss."${weightColumn}"::text) ~ '^-?[0-9]+(\\.[0-9]+)?$'
             LEFT JOIN categories c ON UPPER(c.category_name) = UPPER(ss._category)
                 WHERE p.main_category = $1
                   AND (
                         UPPER(REGEXP_REPLACE(COALESCE(ss._main_category, ''), '[-_ ]+', ' ', 'g'))
                       = UPPER(REGEXP_REPLACE($1::text,                      '[-_ ]+', ' ', 'g'))
                      OR UPPER(REGEXP_REPLACE(COALESCE(c.main_category,    ''), '[-_ ]+', ' ', 'g'))
                       = UPPER(REGEXP_REPLACE($1::text,                      '[-_ ]+', ' ', 'g'))
                       )
                   AND ($2::date IS NULL OR ss.snapshot_date = $2::date)
              GROUP BY p.id, ss._branch_id
            `;
            const { rows: aRows } = await pool.query(sql, [main, snapshotDate]);
            console.log(`[cat-norms] main=${main} productCol=${productColumn} weightCol=${weightColumn} snap=${snapshotDate} aRows=${aRows.length}`);
            for (const r of aRows) {
                (actuals[r.product_id] ??= {})[r.branch_id] = Number(r.actual_value) || 0;
            }
        } else {
            console.log(`[cat-norms] skipped actuals: productCol=${productColumn} weightCol=${weightColumn} products=${products.length}`);
        }
    } catch (err) {
        console.warn('[cat-norms] actuals computation FAILED:', err.message);
    }

    return {
        products,
        branches,
        norms,
        actuals,
        meta: { unit, productColumn, weightColumn, snapshotDate, main_category: main },
    };
};

/** Bulk-upsert category-level norm values. Items = [{ product_id, branch_id, norm_value }] */
export const saveCategoryValues = async (items = []) => {
    if (!Array.isArray(items) || items.length === 0) return { saved: 0 };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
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
