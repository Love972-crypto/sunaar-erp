-- ===========================================================================
-- Migration: Vendor Buy Index (VBI) — analytics schema
-- Date:       2026-05-27
-- Status:     READY TO RUN (do NOT execute on prod until Phase 7 gate cleared)
-- Phase 6 patches: P-1 through P-8 + F-13 applied below.
-- All objects in `analytics` schema. No `public` use. Idempotent (IF NOT EXISTS).
--
-- Run order on a fresh DB:
--   1) psql -f 2026_05_27_vendor_buy_index.sql
--   2) SELECT * FROM analytics.refresh_vbi_pipeline();   -- first build
--   3) SELECT * FROM analytics.vbi_health_v;             -- verify OK
--
-- Manual canon review (Phase 7 gate F-6):
--   SELECT canonical_vendor_name, aka_spellings, spelling_count
--     FROM analytics.vendor_canonical_mv
--    WHERE spelling_count >= 2
--    ORDER BY spelling_count DESC
--    LIMIT 50;
-- Eyeball, override false merges via analytics.vendor_canonical_overrides (see §11 below).
-- ===========================================================================

BEGIN;

-- ===========================================================================
-- 1. Config tables
-- ===========================================================================

CREATE TABLE IF NOT EXISTS analytics.vbi_weights (
    component   TEXT        PRIMARY KEY,
    weight      NUMERIC(4,3) NOT NULL CHECK (weight >= 0 AND weight <= 1),
    description TEXT,
    updated_by  TEXT,
    updated_at  TIMESTAMP   NOT NULL DEFAULT now(),
    CONSTRAINT chk_vbi_weights_components
        CHECK (component IN ('velocity','sellthrough','margin','ageing','consistency','returns'))
);

INSERT INTO analytics.vbi_weights (component, weight, description) VALUES
    ('velocity',    0.30, 'Peer-percentile turnover ratio'),
    ('sellthrough', 0.20, 'Cohort-based sell-through post grace'),
    ('margin',      0.20, 'Peer z-score of price/gm or real margin'),
    ('ageing',      0.15, 'Weighted avg stock age / category dead threshold'),
    ('consistency', 0.10, 'Months active + branch breadth + variance'),
    ('returns',     0.05, '1 - return rate against category ceiling')
ON CONFLICT (component) DO NOTHING;


CREATE TABLE IF NOT EXISTS analytics.category_thresholds (
    main_category    TEXT PRIMARY KEY
        CHECK (main_category IN ('gold-plain','diamond-jewellery','pjws','others')),
    t_grace_days     INTEGER     NOT NULL,
    t_dead_days      INTEGER     NOT NULL,
    return_ceiling   NUMERIC(4,3) NOT NULL,
    p50_days_to_sell INTEGER,
    p75_days_to_sell INTEGER,
    p85_days_to_sell INTEGER,
    p95_days_to_sell INTEGER,
    sample_size      INTEGER,
    refreshed_at     TIMESTAMP NOT NULL DEFAULT now()
);

INSERT INTO analytics.category_thresholds
    (main_category, t_grace_days, t_dead_days, return_ceiling) VALUES
    ('gold-plain',          90, 180, 0.050),
    ('diamond-jewellery',  180, 365, 0.100),
    ('pjws',               240, 540, 0.070),
    ('others',             180, 365, 0.070)
ON CONFLICT (main_category) DO NOTHING;


CREATE TABLE IF NOT EXISTS analytics.weight_slab_lookup (
    main_category TEXT NOT NULL
        CHECK (main_category IN ('gold-plain','diamond-jewellery','pjws','others')),
    slab_code     TEXT NOT NULL,
    slab_min      NUMERIC(10,3) NOT NULL,
    slab_max      NUMERIC(10,3) NOT NULL CHECK (slab_max > slab_min),
    is_carat      BOOLEAN NOT NULL DEFAULT FALSE,
    display_label TEXT NOT NULL,
    sort_order    INTEGER NOT NULL,
    PRIMARY KEY (main_category, slab_code)
);

INSERT INTO analytics.weight_slab_lookup
    (main_category, slab_code, slab_min, slab_max, is_carat, display_label, sort_order) VALUES
    ('gold-plain',         'gp_0_2',      0,    2,    FALSE, '0-2g',         1),
    ('gold-plain',         'gp_2_5',      2,    5,    FALSE, '2-5g',         2),
    ('gold-plain',         'gp_5_10',     5,   10,    FALSE, '5-10g',        3),
    ('gold-plain',         'gp_10_20',   10,   20,    FALSE, '10-20g',       4),
    ('gold-plain',         'gp_20_50',   20,   50,    FALSE, '20-50g',       5),
    ('gold-plain',         'gp_50_plus', 50, 9999,    FALSE, '50+g',         6),
    ('diamond-jewellery',  'dj_0_010',    0,    0.10, TRUE,  '0-0.10ct',     1),
    ('diamond-jewellery',  'dj_010_025', 0.10, 0.25,  TRUE,  '0.10-0.25ct',  2),
    ('diamond-jewellery',  'dj_025_050', 0.25, 0.50,  TRUE,  '0.25-0.50ct',  3),
    ('diamond-jewellery',  'dj_050_100', 0.50, 1.00,  TRUE,  '0.50-1.00ct',  4),
    ('diamond-jewellery',  'dj_100_200', 1.00, 2.00,  TRUE,  '1.00-2.00ct',  5),
    ('diamond-jewellery',  'dj_200_plus',2.00, 9999,  TRUE,  '2.00+ct',      6),
    ('pjws',               'pj_0_5',      0,    5,    FALSE, '0-5g',         1),
    ('pjws',               'pj_5_15',     5,   15,    FALSE, '5-15g',        2),
    ('pjws',               'pj_15_30',   15,   30,    FALSE, '15-30g',       3),
    ('pjws',               'pj_30_60',   30,   60,    FALSE, '30-60g',       4),
    ('pjws',               'pj_60_plus', 60, 9999,    FALSE, '60+g',         5),
    ('others',             'ot_0_5',      0,    5,    FALSE, '0-5g',         1),
    ('others',             'ot_5_15',     5,   15,    FALSE, '5-15g',        2),
    ('others',             'ot_15_30',   15,   30,    FALSE, '15-30g',       3),
    ('others',             'ot_30_60',   30,   60,    FALSE, '30-60g',       4),
    ('others',             'ot_60_plus', 60, 9999,    FALSE, '60+g',         5)
ON CONFLICT (main_category, slab_code) DO NOTHING;


-- ===========================================================================
-- 2. Manual canonical override table (Phase 6 F-6 mitigation)
-- ===========================================================================
-- When the regex-based canon merges wrongly, ops adds an explicit override.

CREATE TABLE IF NOT EXISTS analytics.vendor_canonical_overrides (
    raw_vendor_name      TEXT PRIMARY KEY,
    canonical_vendor_id  TEXT NOT NULL,
    canonical_vendor_name TEXT NOT NULL,
    note                 TEXT,
    set_by               TEXT,
    set_at               TIMESTAMP NOT NULL DEFAULT now()
);


-- ===========================================================================
-- 3. Helper function: raw vendor name -> canonical id
-- ===========================================================================

CREATE OR REPLACE FUNCTION analytics.fn_canonical_vendor_id(p_raw TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(
        (SELECT canonical_vendor_id FROM analytics.vendor_canonical_overrides
          WHERE raw_vendor_name = UPPER(TRIM(p_raw))),
        MD5(
            LOWER(
                REGEXP_REPLACE(
                    REGEXP_REPLACE(
                        REGEXP_REPLACE(UPPER(TRIM(p_raw)), '^(M/S\.?|M/S|MS\.?)\s+', '', 'i'),
                        '[^A-Za-z0-9 &]', ' ', 'g'
                    ),
                    '\s+', ' ', 'g'
                )
            )
        )
    );
$$;


-- ===========================================================================
-- 4. vendor_canonical_mv — one row per canonical vendor
-- ===========================================================================

DROP MATERIALIZED VIEW IF EXISTS analytics.vendor_canonical_mv CASCADE;

CREATE MATERIALIZED VIEW analytics.vendor_canonical_mv AS
WITH raw_names AS (
    SELECT UPPER(TRIM(vendorname)) AS raw_name
      FROM sales.transactions
     WHERE vendorname IS NOT NULL AND TRIM(vendorname) <> ''
     UNION
    SELECT UPPER(TRIM("VENDERNAME")) AS raw_name
      FROM inventory.stock_snapshots
     WHERE "VENDERNAME" IS NOT NULL AND TRIM("VENDERNAME") <> ''
),
cleaned AS (
    SELECT
        raw_name,
        analytics.fn_canonical_vendor_id(raw_name) AS canonical_vendor_id
      FROM raw_names
)
SELECT
    canonical_vendor_id,
    (ARRAY_AGG(raw_name ORDER BY LENGTH(raw_name) DESC, raw_name))[1] AS canonical_vendor_name,
    ARRAY_AGG(DISTINCT raw_name ORDER BY raw_name)                    AS aka_spellings,
    COUNT(DISTINCT raw_name)::int                                     AS spelling_count
  FROM cleaned
 GROUP BY canonical_vendor_id
WITH NO DATA;

CREATE UNIQUE INDEX uq_vendor_canonical_id
    ON analytics.vendor_canonical_mv (canonical_vendor_id);
CREATE INDEX idx_vendor_canonical_name
    ON analytics.vendor_canonical_mv (canonical_vendor_name);
CREATE INDEX idx_vendor_canonical_aka_gin
    ON analytics.vendor_canonical_mv USING GIN (aka_spellings);


-- ===========================================================================
-- 5. tag_lifecycle_mv — one row per (tag, branch)
-- ===========================================================================
-- Phase 6 P-1 + P-6: fixed is_backfill_horizon CTE; refined definition.

DROP MATERIALIZED VIEW IF EXISTS analytics.tag_lifecycle_mv CASCADE;

CREATE MATERIALIZED VIEW analytics.tag_lifecycle_mv AS
WITH latest_snap AS (
    SELECT MAX(snapshot_date) AS d FROM inventory.stock_snapshots
),
per_tag AS (
    SELECT
        ss._tag_id,
        ss._branch_id,
        ss._branch_code,
        ss._main_category,
        MIN(ss.snapshot_date) AS first_seen_date,
        MAX(ss.snapshot_date) AS last_seen_date,
        (ARRAY_AGG(NULLIF(ss."NW", '')::numeric
                   ORDER BY ss.snapshot_date DESC))[1] AS last_nw,
        (ARRAY_AGG(NULLIF(ss."GWt", '')::numeric
                   ORDER BY ss.snapshot_date DESC))[1] AS last_gw,
        (ARRAY_AGG(NULLIF(ss."AGE_HO", '')::int
                   ORDER BY ss.snapshot_date DESC) FILTER (WHERE ss."AGE_HO" ~ '^[0-9]+$'))[1] AS last_age_ho,
        (ARRAY_AGG(NULLIF(ss."Stock_Value", '')::numeric
                   ORDER BY ss.snapshot_date DESC))[1] AS last_stock_value,
        (ARRAY_AGG(UPPER(TRIM(ss."VENDERNAME"))
                   ORDER BY ss.snapshot_date DESC))[1] AS last_vendor_raw
      FROM inventory.stock_snapshots ss
     WHERE ss._tag_id IS NOT NULL
     GROUP BY ss._tag_id, ss._branch_id, ss._branch_code, ss._main_category
)
SELECT
    pt._tag_id,
    pt._branch_id,
    pt._branch_code,
    pt._main_category,
    pt.first_seen_date,
    pt.last_seen_date,
    pt.last_nw,
    pt.last_gw,
    pt.last_age_ho,
    pt.last_stock_value,
    pt.last_vendor_raw,
    analytics.fn_canonical_vendor_id(pt.last_vendor_raw) AS canonical_vendor_id,
    (pt.last_seen_date = (SELECT d FROM latest_snap)) AS is_in_stock_today,
    (CURRENT_DATE - pt.first_seen_date)               AS age_days_since_first_seen,
    -- P-6 refined: only flag if first_seen is at/near backfill horizon AND
    -- last_age_ho is implausibly large (suggests true acquisition pre-2022).
    (pt.first_seen_date <= DATE '2022-01-02'
       AND COALESCE(pt.last_age_ho, 0) > 1500)         AS is_backfill_horizon
  FROM per_tag pt
WITH NO DATA;

CREATE UNIQUE INDEX uq_tag_lifecycle
    ON analytics.tag_lifecycle_mv (_tag_id, _branch_id);
CREATE INDEX idx_tag_lifecycle_vendor
    ON analytics.tag_lifecycle_mv (canonical_vendor_id);
CREATE INDEX idx_tag_lifecycle_branch_cat
    ON analytics.tag_lifecycle_mv (_branch_id, _main_category);
CREATE INDEX idx_tag_lifecycle_first_seen
    ON analytics.tag_lifecycle_mv (first_seen_date);


-- ===========================================================================
-- 6. Pre-aggregate vendor breadth + monthly consistency
-- ===========================================================================
-- Phase 6 P-5: replaces lateral subqueries with single GROUP BY pass.
-- v1.0 gap #1 closed: real monthly_consistency_term computed from L12
--   coefficient of variation in monthly piece counts (lower CV = more
--   consistent = higher term). Replaces the 0.5 placeholder in scored CTE.

DROP MATERIALIZED VIEW IF EXISTS analytics.vendor_breadth_mv CASCADE;

CREATE MATERIALIZED VIEW analytics.vendor_breadth_mv AS
WITH per_vendor_branch AS (
    SELECT
        analytics.fn_canonical_vendor_id(t.vendorname) AS canonical_vendor_id,
        t._branch_id
      FROM sales.transactions t
     WHERE t.vendorname IS NOT NULL AND TRIM(t.vendorname) <> ''
       AND t.qty > 0
       AND t.sale_date >= CURRENT_DATE - INTERVAL '365 days'
     GROUP BY 1, 2
),
per_vendor_month AS (
    SELECT
        analytics.fn_canonical_vendor_id(t.vendorname) AS canonical_vendor_id,
        DATE_TRUNC('month', t.sale_date)               AS m,
        SUM(t.qty)::numeric                            AS pcs
      FROM sales.transactions t
     WHERE t.vendorname IS NOT NULL AND TRIM(t.vendorname) <> ''
       AND t.qty > 0
       AND t.sale_date >= CURRENT_DATE - INTERVAL '12 months'
     GROUP BY 1, 2
),
monthly_stats AS (
    SELECT
        canonical_vendor_id,
        COUNT(*)::int                                  AS months_with_sales,
        STDDEV(pcs)                                    AS pcs_stddev,
        AVG(pcs)                                       AS pcs_avg
      FROM per_vendor_month
     GROUP BY 1
),
branch_breadth AS (
    SELECT canonical_vendor_id, COUNT(*)::int AS branches_active_l12
      FROM per_vendor_branch
     GROUP BY 1
)
SELECT
    COALESCE(b.canonical_vendor_id, s.canonical_vendor_id) AS canonical_vendor_id,
    COALESCE(b.branches_active_l12, 0)                     AS branches_active_l12,
    COALESCE(s.months_with_sales, 0)                       AS months_with_sales,
    /* coefficient of variation; lower CV = more consistent.
       monthly_consistency_term ∈ [0, 1], closer to 1 = better. */
    CASE
        WHEN s.months_with_sales IS NULL OR s.months_with_sales < 2 THEN 0.5
        WHEN COALESCE(s.pcs_avg, 0) <= 0                            THEN 0.5
        ELSE GREATEST(0, 1 - LEAST(1, s.pcs_stddev / s.pcs_avg))
    END::numeric                                           AS monthly_consistency_term
  FROM branch_breadth b
  FULL JOIN monthly_stats s USING (canonical_vendor_id)
WITH NO DATA;

CREATE UNIQUE INDEX uq_vendor_breadth
    ON analytics.vendor_breadth_mv (canonical_vendor_id);


-- ===========================================================================
-- 7. vendor_cell_metrics_mv — heavy aggregation per cell
-- ===========================================================================

DROP MATERIALIZED VIEW IF EXISTS analytics.vendor_cell_metrics_mv CASCADE;

CREATE MATERIALIZED VIEW analytics.vendor_cell_metrics_mv AS
WITH params AS (
    SELECT
        CURRENT_DATE                       AS asof,
        CURRENT_DATE - INTERVAL '90 days'  AS p90_start,
        CURRENT_DATE - INTERVAL '180 days' AS p180_start,
        CURRENT_DATE - INTERVAL '365 days' AS p365_start
),
sales_resolved AS (
    /* v1.1: is_exchange_pair = qty<0 row that shares a bill (sale_date,
     * code, invno) with at least one qty>0 row of a different tagid
     * → customer swap / size change, NOT a true rejection. Counted
     * separately in sold_per_cell so the ReturnQuality_Score only
     * penalises GENUINE returns. Window fn keeps it single-scan. */
    SELECT
        analytics.fn_canonical_vendor_id(t.vendorname) AS canonical_vendor_id,
        t._branch_id,
        t._main_category,
        wsl.slab_code AS weight_slab,
        t.sale_date,
        t.qty,
        SIGN(t.qty)::int AS sgn,
        t.nw,
        t.finalsalepricewithtax AS value,
        t.margin                AS margin_raw,
        t.age_in_ho,
        (t.qty < 0 AND SUM(CASE WHEN t.qty > 0 THEN 1 ELSE 0 END)
                          OVER (PARTITION BY t.sale_date, t.code, t.invno) > 0)
                                                       AS is_exchange_pair
      FROM sales.transactions t
      JOIN analytics.weight_slab_lookup wsl
        ON wsl.main_category = t._main_category
       AND CASE
             WHEN wsl.is_carat
                 THEN COALESCE(t.dmdwt, 0)     >= wsl.slab_min
                  AND COALESCE(t.dmdwt, 0)     <  wsl.slab_max
             ELSE COALESCE(t.nw, 0)    >= wsl.slab_min
                  AND COALESCE(t.nw, 0) <  wsl.slab_max
           END
     WHERE t.vendorname IS NOT NULL
       AND TRIM(t.vendorname) <> ''
       AND t.sale_date >= (SELECT p365_start FROM params)
),
sold_per_cell AS (
    SELECT
        s.canonical_vendor_id, s._branch_id, s._main_category, s.weight_slab,
        SUM(s.qty)::int                                                  AS sold_pcs_365d,
        SUM(s.nw * s.sgn)::numeric                               AS sold_nw_365d,
        SUM(s.value)::numeric                                            AS sold_value_365d,
        SUM(s.qty) FILTER (WHERE s.sale_date >= (SELECT p90_start  FROM params))::int     AS sold_pcs_90d,
        SUM(s.nw * s.sgn) FILTER (WHERE s.sale_date >= (SELECT p90_start  FROM params))::numeric AS sold_nw_90d,
        SUM(s.value)              FILTER (WHERE s.sale_date >= (SELECT p90_start  FROM params))::numeric AS sold_value_90d,
        SUM(s.qty) FILTER (WHERE s.sale_date >= (SELECT p180_start FROM params))::int     AS sold_pcs_180d,
        SUM(s.nw * s.sgn) FILTER (WHERE s.sale_date >= (SELECT p180_start FROM params))::numeric AS sold_nw_180d,
        SUM(s.value)              FILTER (WHERE s.sale_date >= (SELECT p180_start FROM params))::numeric AS sold_value_180d,
        SUM(CASE WHEN s.sgn < 0 THEN ABS(s.qty)   ELSE 0 END)::int       AS returned_pcs_365d,
        SUM(CASE WHEN s.sgn < 0 THEN ABS(s.value) ELSE 0 END)::numeric   AS returned_value_365d,
        /* v1.1 split: true returns (rejections) vs exchanges (swaps) */
        SUM(CASE WHEN s.sgn < 0 AND NOT s.is_exchange_pair THEN ABS(s.qty) ELSE 0 END)::int
                                                                          AS true_returned_pcs_365d,
        SUM(CASE WHEN s.sgn < 0 AND s.is_exchange_pair     THEN ABS(s.qty) ELSE 0 END)::int
                                                                          AS exchange_pcs_365d,
        CASE
            WHEN SUM(s.nw * s.sgn) FILTER (WHERE s.sgn > 0) > 0
            THEN SUM(s.value) FILTER (WHERE s.sgn > 0)
                 / SUM(s.nw * s.sgn) FILTER (WHERE s.sgn > 0)
            ELSE NULL
        END::numeric                                                     AS price_per_gm_90d,
        AVG(s.margin_raw) FILTER (WHERE s.sgn > 0)::numeric              AS margin_raw_avg_90d,
        SUM(CASE WHEN s.sgn > 0 AND COALESCE(s.age_in_ho, -1) = 0 THEN 1 ELSE 0 END)::int AS orphan_pcs_90d,
        COUNT(DISTINCT DATE_TRUNC('month', s.sale_date)) FILTER (WHERE s.sgn > 0)::int AS months_active_l12
      FROM sales_resolved s
     GROUP BY 1, 2, 3, 4
),
inventory_daily AS (
    SELECT
        analytics.fn_canonical_vendor_id(ss."VENDERNAME") AS canonical_vendor_id,
        ss._branch_id,
        ss._main_category,
        wsl.slab_code AS weight_slab,
        ss.snapshot_date,
        SUM(NULLIF(ss."Stock_Value", '')::numeric) AS daily_value,
        SUM(NULLIF(ss."NW", '')::numeric)          AS daily_nw,
        COUNT(*) AS daily_pcs
      FROM inventory.stock_snapshots ss
      JOIN analytics.weight_slab_lookup wsl
        ON wsl.main_category = ss._main_category
       AND CASE
             WHEN wsl.is_carat THEN FALSE   -- diamond carat slabs only resolve via sales side
             ELSE COALESCE(NULLIF(ss."NW", '')::numeric, 0) >= wsl.slab_min
              AND COALESCE(NULLIF(ss."NW", '')::numeric, 0) <  wsl.slab_max
           END
     WHERE ss."VENDERNAME" IS NOT NULL AND TRIM(ss."VENDERNAME") <> ''
       AND ss.snapshot_date >= (SELECT p365_start FROM params)
       AND (ss."AGE_HO" IS NULL OR ss."AGE_HO" ~ '^[0-9]+$')
       AND (ss."QTY" IS NULL OR ss."QTY" ~ '^[0-9]+(\.[0-9]+)?$')
     GROUP BY 1, 2, 3, 4, 5
),
avg_inventory AS (
    SELECT
        canonical_vendor_id, _branch_id, _main_category, weight_slab,
        AVG(daily_value) FILTER (WHERE snapshot_date >= (SELECT p90_start  FROM params))::numeric AS avg_inv_value_90d,
        AVG(daily_nw)    FILTER (WHERE snapshot_date >= (SELECT p90_start  FROM params))::numeric AS avg_inv_nw_90d,
        AVG(daily_value) FILTER (WHERE snapshot_date >= (SELECT p180_start FROM params))::numeric AS avg_inv_value_180d,
        AVG(daily_nw)    FILTER (WHERE snapshot_date >= (SELECT p180_start FROM params))::numeric AS avg_inv_nw_180d,
        AVG(daily_value)::numeric AS avg_inv_value_365d,
        AVG(daily_nw)::numeric    AS avg_inv_nw_365d,
        COUNT(DISTINCT snapshot_date)::int AS snapshot_days_observed
      FROM inventory_daily
     GROUP BY 1, 2, 3, 4
),
ageing_per_cell AS (
    SELECT
        tl.canonical_vendor_id,
        tl._branch_id,
        tl._main_category,
        wsl.slab_code AS weight_slab,
        SUM(tl.last_stock_value)              AS current_stock_value,
        SUM(tl.last_nw)                       AS current_stock_nw,
        COUNT(*)                              AS current_stock_pcs,
        SUM(tl.last_stock_value
            * COALESCE(tl.last_age_ho, tl.age_days_since_first_seen, 0))
            / NULLIF(SUM(tl.last_stock_value), 0) AS weighted_avg_age_days,
        SUM(tl.last_stock_value) FILTER (
            WHERE COALESCE(tl.last_age_ho, tl.age_days_since_first_seen, 0) >= ct.t_dead_days
        )                                     AS dead_stock_value,
        SUM(CASE WHEN tl.is_backfill_horizon THEN 1 ELSE 0 END) AS backfill_horizon_pcs
      FROM analytics.tag_lifecycle_mv tl
      JOIN analytics.weight_slab_lookup wsl
        ON wsl.main_category = tl._main_category
       AND CASE WHEN wsl.is_carat THEN FALSE
                ELSE COALESCE(tl.last_nw, 0) >= wsl.slab_min
                 AND COALESCE(tl.last_nw, 0) <  wsl.slab_max
           END
      JOIN analytics.category_thresholds ct
        ON ct.main_category = tl._main_category
     WHERE tl.is_in_stock_today
       AND tl.canonical_vendor_id IS NOT NULL
     GROUP BY 1, 2, 3, 4
),
cohort_sell_through AS (
    SELECT
        tl.canonical_vendor_id,
        tl._branch_id,
        tl._main_category,
        wsl.slab_code AS weight_slab,
        ct.t_grace_days,
        COUNT(*) FILTER (
            WHERE tl.first_seen_date <= CURRENT_DATE - ct.t_grace_days
              AND tl.first_seen_date >= CURRENT_DATE - INTERVAL '365 days' - (ct.t_grace_days || ' days')::interval
        ) AS cohort_received,
        COUNT(*) FILTER (
            WHERE tl.first_seen_date <= CURRENT_DATE - ct.t_grace_days
              AND tl.first_seen_date >= CURRENT_DATE - INTERVAL '365 days' - (ct.t_grace_days || ' days')::interval
              AND NOT tl.is_in_stock_today
        ) AS cohort_sold
      FROM analytics.tag_lifecycle_mv tl
      JOIN analytics.weight_slab_lookup wsl
        ON wsl.main_category = tl._main_category
       AND CASE WHEN wsl.is_carat THEN FALSE
                ELSE COALESCE(tl.last_nw, 0) >= wsl.slab_min
                 AND COALESCE(tl.last_nw, 0) <  wsl.slab_max
           END
      JOIN analytics.category_thresholds ct
        ON ct.main_category = tl._main_category
     WHERE tl.canonical_vendor_id IS NOT NULL
     GROUP BY 1, 2, 3, 4, 5
)
SELECT
    COALESCE(s.canonical_vendor_id, a.canonical_vendor_id, g.canonical_vendor_id, c.canonical_vendor_id) AS canonical_vendor_id,
    COALESCE(s._branch_id,           a._branch_id,           g._branch_id,           c._branch_id)        AS _branch_id,
    COALESCE(s._main_category,       a._main_category,       g._main_category,       c._main_category)    AS _main_category,
    COALESCE(s.weight_slab,          a.weight_slab,          g.weight_slab,          c.weight_slab)       AS weight_slab,
    COALESCE(s.sold_pcs_90d, 0)        AS sold_pcs_90d,
    COALESCE(s.sold_nw_90d, 0)         AS sold_nw_90d,
    COALESCE(s.sold_value_90d, 0)      AS sold_value_90d,
    COALESCE(s.sold_pcs_180d, 0)       AS sold_pcs_180d,
    COALESCE(s.sold_nw_180d, 0)        AS sold_nw_180d,
    COALESCE(s.sold_value_180d, 0)     AS sold_value_180d,
    COALESCE(s.sold_pcs_365d, 0)       AS sold_pcs_365d,
    COALESCE(s.sold_nw_365d, 0)        AS sold_nw_365d,
    COALESCE(s.sold_value_365d, 0)     AS sold_value_365d,
    COALESCE(s.returned_pcs_365d, 0)        AS returned_pcs_365d,
    COALESCE(s.returned_value_365d, 0)      AS returned_value_365d,
    COALESCE(s.true_returned_pcs_365d, 0)   AS true_returned_pcs_365d,
    COALESCE(s.exchange_pcs_365d, 0)        AS exchange_pcs_365d,
    s.price_per_gm_90d,
    s.margin_raw_avg_90d,
    COALESCE(s.orphan_pcs_90d, 0)      AS orphan_pcs_90d,
    COALESCE(s.months_active_l12, 0)   AS months_active_l12,
    COALESCE(a.avg_inv_value_90d, 0)   AS avg_inv_value_90d,
    COALESCE(a.avg_inv_nw_90d, 0)      AS avg_inv_nw_90d,
    COALESCE(a.avg_inv_value_180d, 0)  AS avg_inv_value_180d,
    COALESCE(a.avg_inv_nw_180d, 0)     AS avg_inv_nw_180d,
    COALESCE(a.avg_inv_value_365d, 0)  AS avg_inv_value_365d,
    COALESCE(a.avg_inv_nw_365d, 0)     AS avg_inv_nw_365d,
    COALESCE(a.snapshot_days_observed, 0) AS snapshot_days_observed,
    COALESCE(g.current_stock_value, 0) AS current_stock_value,
    COALESCE(g.current_stock_nw, 0)    AS current_stock_nw,
    COALESCE(g.current_stock_pcs, 0)   AS current_stock_pcs,
    g.weighted_avg_age_days,
    COALESCE(g.dead_stock_value, 0)    AS dead_stock_value,
    COALESCE(g.backfill_horizon_pcs, 0) AS backfill_horizon_pcs,
    COALESCE(c.cohort_received, 0)     AS cohort_received,
    COALESCE(c.cohort_sold, 0)         AS cohort_sold,
    c.t_grace_days,
    CURRENT_DATE                       AS asof_date,
    now()                              AS built_at
  FROM sold_per_cell      s
  FULL JOIN avg_inventory       a USING (canonical_vendor_id, _branch_id, _main_category, weight_slab)
  FULL JOIN ageing_per_cell     g USING (canonical_vendor_id, _branch_id, _main_category, weight_slab)
  FULL JOIN cohort_sell_through c USING (canonical_vendor_id, _branch_id, _main_category, weight_slab)
 WHERE COALESCE(s.canonical_vendor_id, a.canonical_vendor_id, g.canonical_vendor_id, c.canonical_vendor_id) IS NOT NULL
WITH NO DATA;

CREATE UNIQUE INDEX uq_vendor_cell_metrics
    ON analytics.vendor_cell_metrics_mv (canonical_vendor_id, _branch_id, _main_category, weight_slab);
CREATE INDEX idx_vendor_cell_metrics_vendor
    ON analytics.vendor_cell_metrics_mv (canonical_vendor_id);
CREATE INDEX idx_vendor_cell_metrics_partition
    ON analytics.vendor_cell_metrics_mv (_branch_id, _main_category, weight_slab);


-- ===========================================================================
-- 8. vendor_buy_index_mv — per-cell scoring (Phase 6 P-2, P-3, P-4 applied)
-- ===========================================================================

DROP MATERIALIZED VIEW IF EXISTS analytics.vendor_buy_index_mv CASCADE;

CREATE MATERIALIZED VIEW analytics.vendor_buy_index_mv AS
WITH weights AS (
    SELECT
        MAX(CASE WHEN component='velocity'    THEN weight END) AS w_vel,
        MAX(CASE WHEN component='sellthrough' THEN weight END) AS w_st,
        MAX(CASE WHEN component='margin'      THEN weight END) AS w_mg,
        MAX(CASE WHEN component='ageing'      THEN weight END) AS w_ag,
        MAX(CASE WHEN component='consistency' THEN weight END) AS w_cn,
        MAX(CASE WHEN component='returns'     THEN weight END) AS w_rq
      FROM analytics.vbi_weights
),
raw_metrics AS (
    SELECT
        m.*,
        ct.t_dead_days,
        ct.return_ceiling,
        /* Velocity raw, per window, with P-2 sentinel.
         * Gold uses weight basis; others use value basis. */
        CASE
            WHEN m._main_category = 'gold-plain' THEN
                CASE WHEN m.avg_inv_nw_90d = 0 AND m.sold_nw_90d > 0 THEN 999
                     WHEN m.avg_inv_nw_90d = 0 THEN NULL
                     ELSE m.sold_nw_90d / m.avg_inv_nw_90d END
            ELSE CASE WHEN m.avg_inv_value_90d = 0 AND m.sold_value_90d > 0 THEN 999
                      WHEN m.avg_inv_value_90d = 0 THEN NULL
                      ELSE m.sold_value_90d / m.avg_inv_value_90d END
        END                                                            AS velocity_raw_90d,
        CASE
            WHEN m._main_category = 'gold-plain' THEN
                CASE WHEN m.avg_inv_nw_180d = 0 AND m.sold_nw_180d > 0 THEN 999
                     WHEN m.avg_inv_nw_180d = 0 THEN NULL
                     ELSE m.sold_nw_180d / m.avg_inv_nw_180d END
            ELSE CASE WHEN m.avg_inv_value_180d = 0 AND m.sold_value_180d > 0 THEN 999
                      WHEN m.avg_inv_value_180d = 0 THEN NULL
                      ELSE m.sold_value_180d / m.avg_inv_value_180d END
        END                                                            AS velocity_raw_180d,
        CASE
            WHEN m._main_category = 'gold-plain' THEN
                CASE WHEN m.avg_inv_nw_365d = 0 AND m.sold_nw_365d > 0 THEN 999
                     WHEN m.avg_inv_nw_365d = 0 THEN NULL
                     ELSE m.sold_nw_365d / m.avg_inv_nw_365d END
            ELSE CASE WHEN m.avg_inv_value_365d = 0 AND m.sold_value_365d > 0 THEN 999
                      WHEN m.avg_inv_value_365d = 0 THEN NULL
                      ELSE m.sold_value_365d / m.avg_inv_value_365d END
        END                                                            AS velocity_raw_365d,
        m.cohort_sold::numeric / NULLIF(m.cohort_received, 0)          AS sellthrough_raw,
        COALESCE(m.margin_raw_avg_90d, m.price_per_gm_90d)             AS margin_signal,
        GREATEST(0, 1 - LEAST(1,
            COALESCE(m.weighted_avg_age_days, 0)::numeric / NULLIF(ct.t_dead_days, 0)::numeric
        ))                                                             AS ageing_score,
        /* v1.1: use true_returned_pcs (exchanges excluded) for the rate calc */
        LEAST(1,
            (COALESCE(m.true_returned_pcs_365d, m.returned_pcs_365d)::numeric
                 / NULLIF(m.sold_pcs_365d, 0))
            / NULLIF(ct.return_ceiling, 0)::numeric
        )                                                              AS return_rate_normalized,
        m.dead_stock_value::numeric / NULLIF(m.current_stock_value, 0) AS dead_value_share
      FROM analytics.vendor_cell_metrics_mv m
      JOIN analytics.category_thresholds   ct
        ON ct.main_category = m._main_category
),
peer_stats AS (
    SELECT
        rm.*,
        COUNT(*) OVER (PARTITION BY rm._branch_id, rm._main_category, rm.weight_slab) AS peer_count,
        /* v1.1: separate percentile rank per window */
        PERCENT_RANK() OVER (PARTITION BY rm._branch_id, rm._main_category, rm.weight_slab
                              ORDER BY rm.velocity_raw_90d  NULLS FIRST) AS velocity_pctile_90d,
        PERCENT_RANK() OVER (PARTITION BY rm._branch_id, rm._main_category, rm.weight_slab
                              ORDER BY rm.velocity_raw_180d NULLS FIRST) AS velocity_pctile_180d,
        PERCENT_RANK() OVER (PARTITION BY rm._branch_id, rm._main_category, rm.weight_slab
                              ORDER BY rm.velocity_raw_365d NULLS FIRST) AS velocity_pctile_365d,
        PERCENT_RANK() OVER (PARTITION BY rm._branch_id, rm._main_category, rm.weight_slab
                              ORDER BY rm.sellthrough_raw   NULLS FIRST) AS sellthrough_pctile_raw,
        AVG(rm.margin_signal)    OVER (PARTITION BY rm._branch_id, rm._main_category, rm.weight_slab) AS peer_avg_margin,
        STDDEV(rm.margin_signal) OVER (PARTITION BY rm._branch_id, rm._main_category, rm.weight_slab) AS peer_std_margin
      FROM raw_metrics rm
),
scored AS (
    SELECT
        ps.*,
        -- P-3: singleton peer => neutral 0.5; v1.1: separate score per window
        CASE WHEN ps.peer_count <= 1 THEN 0.5 ELSE ps.velocity_pctile_90d   END AS velocity_score_90d,
        CASE WHEN ps.peer_count <= 1 THEN 0.5 ELSE ps.velocity_pctile_180d  END AS velocity_score_180d,
        CASE WHEN ps.peer_count <= 1 THEN 0.5 ELSE ps.velocity_pctile_365d  END AS velocity_score_365d,
        /* For UI back-compat: surface 90d as 'velocity_score' alias */
        CASE WHEN ps.peer_count <= 1 THEN 0.5 ELSE ps.velocity_pctile_90d   END AS velocity_score,
        CASE WHEN ps.peer_count <= 1 THEN 0.5 ELSE ps.sellthrough_pctile_raw END AS sellthrough_score,
        -- P-4: tiny std => neutral; else sigmoid of z-score capped at |10|
        CASE
            WHEN COALESCE(ps.peer_std_margin, 0) < 0.01 THEN 0.5
            ELSE 1.0 / (1.0 + EXP(- LEAST(10, GREATEST(-10,
                (ps.margin_signal - ps.peer_avg_margin) / ps.peer_std_margin
            ))))
        END AS margin_score,
        /* ageing_score already projected via ps.* (from raw_metrics) */
        GREATEST(0, 1 - ps.return_rate_normalized) AS return_quality_score,
        ps.sold_pcs_365d + ps.current_stock_pcs    AS received_proxy,
        LEAST(40, 100 * COALESCE(ps.dead_value_share, 0) * 1.5) AS dead_stock_penalty,
        (
              CASE WHEN ps.snapshot_days_observed < 0.80 * 365 THEN 3 ELSE 0 END
            + CASE WHEN ps.sold_pcs_90d > 0
                    AND ps.orphan_pcs_90d::numeric / ps.sold_pcs_90d > 0.05 THEN 5 ELSE 0 END
            + CASE WHEN ps.margin_raw_avg_90d IS NULL THEN 2 ELSE 0 END
            + CASE WHEN ps.peer_count <= 3 THEN 5 ELSE 0 END
        )                                                        AS dq_penalty_partial
      FROM peer_stats ps
),
with_breadth AS (
    SELECT
        sc.*,
        COALESCE(vb.branches_active_l12, 0)         AS branches_active_l12,
        COALESCE(vb.monthly_consistency_term, 0.5)  AS monthly_consistency_term
      FROM scored sc
      LEFT JOIN analytics.vendor_breadth_mv vb USING (canonical_vendor_id)
),
final_scored AS (
    SELECT
        wb.*,
        /* v1.0 fix: real monthly_consistency_term (was 0.5 placeholder) */
            0.40 * LEAST(1.0, wb.months_active_l12 / 9.0)
          + 0.30 * LEAST(1.0, wb.branches_active_l12 / 2.0)
          + 0.30 * wb.monthly_consistency_term                    AS consistency_score,
        GREATEST(0.30,
              (1.0 / (1.0 + EXP(- (wb.received_proxy - 30)::numeric / 10.0)))
            * (1.0 / (1.0 + EXP(- (wb.months_active_l12 - 6)::numeric / 2.0)))
            * LEAST(1.0, wb.branches_active_l12::numeric / 2.0)
        )                                                         AS confidence
      FROM with_breadth wb
)
SELECT
    fs.canonical_vendor_id,
    fs._branch_id,
    fs._main_category,
    fs.weight_slab,
    fs.sold_pcs_90d, fs.sold_pcs_180d, fs.sold_pcs_365d, fs.sold_value_90d,
    fs.current_stock_value, fs.current_stock_pcs, fs.dead_stock_value,
    fs.weighted_avg_age_days, fs.cohort_received, fs.cohort_sold,
    fs.returned_pcs_365d, fs.true_returned_pcs_365d, fs.exchange_pcs_365d,
    fs.peer_count, fs.snapshot_days_observed,
    fs.velocity_score, fs.velocity_score_180d, fs.velocity_score_365d,
    fs.sellthrough_score, fs.margin_score, fs.ageing_score,
    fs.consistency_score, fs.return_quality_score, fs.confidence,
    fs.dead_stock_penalty,
    LEAST(15, fs.dq_penalty_partial) AS data_quality_penalty,
    /* v1.1: three windowed VBI scores. Velocity component swaps by window;
     * other components (sellthrough cohort, margin, ageing, consistency,
     * returns) are time-stable so reused across windows. */
    GREATEST(0, LEAST(100,
        fs.confidence * 100 * (
              (SELECT w_vel FROM weights) * COALESCE(fs.velocity_score_90d, 0)
            + (SELECT w_st  FROM weights) * COALESCE(fs.sellthrough_score,  0)
            + (SELECT w_mg  FROM weights) * COALESCE(fs.margin_score,       0)
            + (SELECT w_ag  FROM weights) * COALESCE(fs.ageing_score,       0)
            + (SELECT w_cn  FROM weights) * COALESCE(fs.consistency_score,  0)
            + (SELECT w_rq  FROM weights) * COALESCE(fs.return_quality_score, 0)
        ) - fs.dead_stock_penalty - LEAST(15, fs.dq_penalty_partial)
    ))                                                AS vbi_cell_90d,
    GREATEST(0, LEAST(100,
        fs.confidence * 100 * (
              (SELECT w_vel FROM weights) * COALESCE(fs.velocity_score_180d, 0)
            + (SELECT w_st  FROM weights) * COALESCE(fs.sellthrough_score,   0)
            + (SELECT w_mg  FROM weights) * COALESCE(fs.margin_score,        0)
            + (SELECT w_ag  FROM weights) * COALESCE(fs.ageing_score,        0)
            + (SELECT w_cn  FROM weights) * COALESCE(fs.consistency_score,   0)
            + (SELECT w_rq  FROM weights) * COALESCE(fs.return_quality_score,0)
        ) - fs.dead_stock_penalty - LEAST(15, fs.dq_penalty_partial)
    ))                                                AS vbi_cell_180d,
    GREATEST(0, LEAST(100,
        fs.confidence * 100 * (
              (SELECT w_vel FROM weights) * COALESCE(fs.velocity_score_365d, 0)
            + (SELECT w_st  FROM weights) * COALESCE(fs.sellthrough_score,   0)
            + (SELECT w_mg  FROM weights) * COALESCE(fs.margin_score,        0)
            + (SELECT w_ag  FROM weights) * COALESCE(fs.ageing_score,        0)
            + (SELECT w_cn  FROM weights) * COALESCE(fs.consistency_score,   0)
            + (SELECT w_rq  FROM weights) * COALESCE(fs.return_quality_score,0)
        ) - fs.dead_stock_penalty - LEAST(15, fs.dq_penalty_partial)
    ))                                                AS vbi_cell_365d,
    now()                                             AS scored_at
  FROM final_scored fs
WITH NO DATA;

CREATE UNIQUE INDEX uq_vbi_cell
    ON analytics.vendor_buy_index_mv (canonical_vendor_id, _branch_id, _main_category, weight_slab);
CREATE INDEX idx_vbi_cell_vendor
    ON analytics.vendor_buy_index_mv (canonical_vendor_id);
CREATE INDEX idx_vbi_cell_action_inputs
    ON analytics.vendor_buy_index_mv (vbi_cell_90d, dead_stock_penalty);


-- ===========================================================================
-- 9. Vendor-level rollup view (Phase 6 P-8: ghost vendor filter)
-- ===========================================================================

CREATE OR REPLACE VIEW analytics.vendor_buy_index_vendor_v AS
WITH rolled AS (
    SELECT
        m.canonical_vendor_id,
        SUM(m.sold_pcs_365d)             AS sold_pcs_365d,
        SUM(m.current_stock_pcs)         AS current_stock_pcs,
        SUM(m.current_stock_value)       AS current_stock_value,
        SUM(m.dead_stock_value)          AS dead_stock_value,
        SUM(m.returned_pcs_365d)         AS returned_pcs_365d,
        SUM(COALESCE(m.true_returned_pcs_365d, m.returned_pcs_365d)) AS true_returned_pcs_365d,
        SUM(m.exchange_pcs_365d)         AS exchange_pcs_365d,
        /* Stock-weighted VBI per window */
        SUM(m.vbi_cell_90d  * GREATEST(m.current_stock_value, 1))
          / NULLIF(SUM(GREATEST(m.current_stock_value, 1)), 0) AS vbi_90d,
        SUM(m.vbi_cell_180d * GREATEST(m.current_stock_value, 1))
          / NULLIF(SUM(GREATEST(m.current_stock_value, 1)), 0) AS vbi_180d,
        SUM(m.vbi_cell_365d * GREATEST(m.current_stock_value, 1))
          / NULLIF(SUM(GREATEST(m.current_stock_value, 1)), 0) AS vbi_365d,
        MIN(m.confidence)                AS confidence_min,
        AVG(m.confidence)                AS confidence_avg,
        MAX(m.dead_stock_penalty)        AS dead_penalty_max,
        AVG(m.return_quality_score)      AS return_quality_avg,
        MAX(m.vbi_cell_90d)              AS vbi_best_cell_90d,
        MAX(GREATEST(m.vbi_cell_90d, m.vbi_cell_180d, m.vbi_cell_365d)) AS vbi_best_cell,
        MIN(m.snapshot_days_observed)    AS snapshot_days_min,
        ROUND((MIN(m.snapshot_days_observed) * 100.0 / 365)::numeric, 1) AS snapshot_coverage_pct
      FROM analytics.vendor_buy_index_mv m
     GROUP BY m.canonical_vendor_id
),
blended AS (
    /* Final_VBI per Phase 2 §3.2 recency blend. Mature vendors get the
     * full 0.50/0.30/0.20 split; young vendors (90-180d) drop the 365d
     * weight and re-normalize. <90d young vendors are flagged
     * TEST_ORDER_ONLY downstream regardless of score.
     * v1.2 fix: vendor_age uses MIN of snapshot first-seen AND sales
     * first-seen, so vendors with rich sales history but short snapshot
     * horizon are correctly classified as mature. */
    SELECT r.*,
        CASE
            WHEN COALESCE(va.vendor_age_days, 0) >= 180
                THEN 0.50 * COALESCE(r.vbi_90d, 0)
                   + 0.30 * COALESCE(r.vbi_180d, 0)
                   + 0.20 * COALESCE(r.vbi_365d, 0)
            ELSE  0.70 * COALESCE(r.vbi_90d, 0)
                + 0.30 * COALESCE(r.vbi_180d, 0)
        END                              AS final_vbi
      FROM rolled r
      LEFT JOIN (
          SELECT canonical_vendor_id,
                 (CURRENT_DATE - MIN(first_seen))::int AS vendor_age_days
            FROM (
                SELECT canonical_vendor_id, MIN(first_seen_date) AS first_seen
                  FROM analytics.tag_lifecycle_mv GROUP BY 1
                 UNION ALL
                SELECT analytics.fn_canonical_vendor_id(vendorname),
                       MIN(sale_date)
                  FROM sales.transactions
                 WHERE vendorname IS NOT NULL AND TRIM(vendorname) <> ''
                 GROUP BY 1
            ) u
            GROUP BY canonical_vendor_id
      ) va USING (canonical_vendor_id)
),
best_cells AS (
    SELECT DISTINCT ON (m.canonical_vendor_id)
        m.canonical_vendor_id,
        m._main_category || ' ' ||
            COALESCE((SELECT display_label FROM analytics.weight_slab_lookup
                       WHERE main_category = m._main_category AND slab_code = m.weight_slab), m.weight_slab)
            || ' @ ' || COALESCE(br.code, m._branch_id::text) AS best_cell_label,
        m.vbi_cell_90d AS best_cell_vbi
      FROM analytics.vendor_buy_index_mv m
      LEFT JOIN core.branches br ON br.id = m._branch_id
     ORDER BY m.canonical_vendor_id, m.vbi_cell_90d DESC NULLS LAST
),
worst_cells AS (
    SELECT DISTINCT ON (m.canonical_vendor_id)
        m.canonical_vendor_id,
        m._main_category || ' ' ||
            COALESCE((SELECT display_label FROM analytics.weight_slab_lookup
                       WHERE main_category = m._main_category AND slab_code = m.weight_slab), m.weight_slab)
            || ' @ ' || COALESCE(br.code, m._branch_id::text) AS worst_cell_label,
        m.vbi_cell_90d AS worst_cell_vbi
      FROM analytics.vendor_buy_index_mv m
      LEFT JOIN core.branches br ON br.id = m._branch_id
     ORDER BY m.canonical_vendor_id, m.vbi_cell_90d ASC NULLS FIRST
),
vendor_age AS (
    /* v1.2: use MIN of (snapshot first_seen, sales first_seen) so
     * vendors selling for years but only recently snapshotted are
     * not falsely labelled TEST_ORDER_ONLY. */
    SELECT canonical_vendor_id,
           (CURRENT_DATE - MIN(first_seen))::int AS vendor_age_days
      FROM (
          SELECT canonical_vendor_id, MIN(first_seen_date) AS first_seen
            FROM analytics.tag_lifecycle_mv GROUP BY 1
           UNION ALL
          SELECT analytics.fn_canonical_vendor_id(vendorname),
                 MIN(sale_date)
            FROM sales.transactions
           WHERE vendorname IS NOT NULL AND TRIM(vendorname) <> ''
           GROUP BY 1
      ) u
     GROUP BY canonical_vendor_id
),
labelled AS (
    /* v1.1: action_label now uses final_vbi (recency-blended), not vbi_90d. */
    SELECT
        r.canonical_vendor_id,
        vc.canonical_vendor_name,
        vc.aka_spellings,
        vc.spelling_count,
        r.sold_pcs_365d, r.current_stock_pcs, r.current_stock_value,
        r.dead_stock_value,
        r.returned_pcs_365d,
        r.true_returned_pcs_365d,
        r.exchange_pcs_365d,
        ROUND(r.vbi_90d::numeric,    1)         AS vbi_90d,
        ROUND(r.vbi_180d::numeric,   1)         AS vbi_180d,
        ROUND(r.vbi_365d::numeric,   1)         AS vbi_365d,
        ROUND(r.final_vbi::numeric,  1)         AS final_vbi,
        ROUND(r.confidence_min::numeric, 3)     AS confidence_min,
        ROUND(r.confidence_avg::numeric, 3)     AS confidence_avg,
        ROUND(r.dead_penalty_max::numeric, 1)   AS dead_penalty_max,
        ROUND(r.return_quality_avg::numeric, 3) AS return_quality_avg,
        ROUND(r.vbi_best_cell::numeric, 1)      AS vbi_best_cell,
        bc.best_cell_label,
        wc.worst_cell_label,
        COALESCE(va.vendor_age_days, 0)         AS vendor_age_days,
        r.snapshot_days_min,
        r.snapshot_coverage_pct,
        CASE
            /* v1.2: use confidence_avg (vendor-level signal) not min
             * (which floors at 0.30 from any one weak cell). */
            WHEN r.confidence_avg < 0.45 OR COALESCE(va.vendor_age_days, 0) < 90
                THEN 'TEST_ORDER_ONLY'
            WHEN r.final_vbi < 35
                 AND r.dead_penalty_max >= 25
                 AND COALESCE(va.vendor_age_days, 0) >= 180
                THEN 'STOP_BUYING'
            WHEN r.final_vbi >= 35 AND r.final_vbi < 55
                 AND r.dead_penalty_max >= 15
                 AND r.vbi_best_cell >= 60
                THEN 'ROTATE_OR_RETURN'
            WHEN r.final_vbi >= 75
                 AND r.confidence_avg >= 0.70
                 AND r.dead_penalty_max < 8
                 AND r.return_quality_avg >= 0.70
                THEN 'BUY_MORE'
            WHEN r.final_vbi >= 60 AND r.final_vbi < 75
                 AND r.vbi_best_cell >= 75
                THEN 'SELECTIVE_BUY'
            WHEN r.final_vbi >= 45 AND r.final_vbi < 60
                THEN 'HOLD'
            WHEN r.final_vbi >= 60 AND r.dead_penalty_max >= 10
                THEN 'HOLD'
            ELSE 'HOLD'
        END AS action_label
      FROM blended r
      JOIN analytics.vendor_canonical_mv vc ON vc.canonical_vendor_id = r.canonical_vendor_id
      LEFT JOIN best_cells  bc ON bc.canonical_vendor_id = r.canonical_vendor_id
      LEFT JOIN worst_cells wc ON wc.canonical_vendor_id = r.canonical_vendor_id
      LEFT JOIN vendor_age  va ON va.canonical_vendor_id = r.canonical_vendor_id
     -- P-8: skip ghost vendors (0 sold + 0 stock)
     WHERE NOT (COALESCE(r.sold_pcs_365d, 0) = 0 AND COALESCE(r.current_stock_pcs, 0) = 0)
)
SELECT
    canonical_vendor_id,
    canonical_vendor_name,
    aka_spellings,
    spelling_count,
    sold_pcs_365d,
    current_stock_pcs,
    current_stock_value,
    dead_stock_value,
    returned_pcs_365d,
    true_returned_pcs_365d,
    exchange_pcs_365d,
    vbi_90d,
    vbi_180d,
    vbi_365d,
    final_vbi,
    confidence_min,
    confidence_avg,
    dead_penalty_max,
    return_quality_avg,
    vbi_best_cell,
    best_cell_label,
    worst_cell_label,
    vendor_age_days,
    snapshot_days_min,
    snapshot_coverage_pct,
    action_label,
    action_label
      || COALESCE(' — best ' || best_cell_label || ' (VBI ' || ROUND(vbi_best_cell::numeric, 0) || ')', '')
      || CASE WHEN vbi_best_cell IS NOT NULL AND final_vbi IS NOT NULL
                   AND vbi_best_cell > final_vbi + 10
              THEN '; weaker in ' || worst_cell_label
              ELSE '' END                                          AS reason_text
  FROM labelled;


-- ===========================================================================
-- 10. Refresh orchestration (Phase 6 P-7: statement_timeout)
-- ===========================================================================

CREATE OR REPLACE FUNCTION analytics.refresh_vbi_pipeline()
RETURNS TABLE (mv TEXT, refreshed_at TIMESTAMP, duration_ms INTEGER)
LANGUAGE plpgsql AS $$
DECLARE
    t0 TIMESTAMP;
    t1 TIMESTAMP;
BEGIN
    SET LOCAL statement_timeout = '180s';

    t0 := clock_timestamp();
    REFRESH MATERIALIZED VIEW analytics.vendor_canonical_mv;
    t1 := clock_timestamp();
    RETURN QUERY SELECT 'vendor_canonical_mv'::text, t1, EXTRACT(MILLISECONDS FROM (t1 - t0))::int;

    t0 := clock_timestamp();
    REFRESH MATERIALIZED VIEW analytics.tag_lifecycle_mv;
    t1 := clock_timestamp();
    RETURN QUERY SELECT 'tag_lifecycle_mv'::text, t1, EXTRACT(MILLISECONDS FROM (t1 - t0))::int;

    t0 := clock_timestamp();
    REFRESH MATERIALIZED VIEW analytics.vendor_breadth_mv;
    t1 := clock_timestamp();
    RETURN QUERY SELECT 'vendor_breadth_mv'::text, t1, EXTRACT(MILLISECONDS FROM (t1 - t0))::int;

    t0 := clock_timestamp();
    REFRESH MATERIALIZED VIEW analytics.vendor_cell_metrics_mv;
    t1 := clock_timestamp();
    RETURN QUERY SELECT 'vendor_cell_metrics_mv'::text, t1, EXTRACT(MILLISECONDS FROM (t1 - t0))::int;

    t0 := clock_timestamp();
    REFRESH MATERIALIZED VIEW analytics.vendor_buy_index_mv;
    t1 := clock_timestamp();
    RETURN QUERY SELECT 'vendor_buy_index_mv'::text, t1, EXTRACT(MILLISECONDS FROM (t1 - t0))::int;
END;
$$;


-- ===========================================================================
-- 11. Health view
-- ===========================================================================

CREATE OR REPLACE VIEW analytics.vbi_health_v AS
WITH last_refresh AS (
    SELECT MAX(scored_at) AS ts FROM analytics.vendor_buy_index_mv
)
SELECT
    'weights_sum' AS metric,
    (SELECT ROUND(SUM(weight)::numeric, 3) FROM analytics.vbi_weights)::text AS value,
    CASE WHEN ROUND((SELECT SUM(weight) FROM analytics.vbi_weights)::numeric, 3) = 1.000
         THEN 'OK' ELSE 'FAIL' END AS status
UNION ALL
SELECT 'categories_configured',
       (SELECT COUNT(*) FROM analytics.category_thresholds)::text,
       CASE WHEN (SELECT COUNT(*) FROM analytics.category_thresholds) = 4 THEN 'OK' ELSE 'FAIL' END
UNION ALL
SELECT 'last_refresh',
       COALESCE((SELECT ts::text FROM last_refresh), 'never'),
       CASE WHEN (SELECT ts FROM last_refresh) > now() - INTERVAL '36 hours' THEN 'OK'
            WHEN (SELECT ts FROM last_refresh) IS NULL THEN 'WARN'
            ELSE 'WARN' END
UNION ALL
SELECT 'vendor_count',
       (SELECT COUNT(*)::text FROM analytics.vendor_canonical_mv),
       'INFO';

COMMIT;

-- After commit, run (NOT inside transaction):
--   SELECT * FROM analytics.refresh_vbi_pipeline();
--   SELECT * FROM analytics.vbi_health_v;
