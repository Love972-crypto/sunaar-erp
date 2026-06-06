-- ============================================================
-- Vendor Buy Index — Phase 1 Discovery Probes
-- ============================================================
-- Read-only. Schema-qualified. Production-safe (date-filtered, LIMITs where needed).
-- Sir: run each block, paste results back to chat or save to a CSV.
-- Authors: Bhavya (SQL) + Lavanya (Perf)
-- Date: 2026-05-27
-- ============================================================

-- =====================================================================
-- Q1 — Margin column truth
-- =====================================================================
-- Locks whether sales.transactions.margin is a %-margin (0–100), an absolute ₹ amount,
-- or unreliable. Look at margin_p50/p90 vs ratio_p50/p90:
--   margin_p50 in 5–40 + ratio_p50 in 0.05–0.40 → likely %-margin
--   margin_p50 in 100–5000+ + ratio_p50 < 0.50    → likely ₹-margin
--   stddev huge, p50 ≈ 0                          → unreliable, use proxy
WITH margin_data AS (
    SELECT
        st.margin,
        st.finalsalepricewithtax,
        CASE WHEN st.finalsalepricewithtax > 0
             THEN st.margin / st.finalsalepricewithtax
             ELSE NULL
        END AS margin_ratio
      FROM sales.transactions st
     WHERE st.sale_date >= CURRENT_DATE - INTERVAL '90 days'
       AND st.margin IS NOT NULL
       AND st.finalsalepricewithtax > 0
       AND st.qty > 0
     LIMIT 100000
)
SELECT
    COUNT(*)                                                          AS total_rows,
    MIN(margin)                                                       AS margin_min,
    MAX(margin)                                                       AS margin_max,
    ROUND(AVG(margin)::numeric, 2)                                    AS margin_avg,
    ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY margin)::numeric, 2)  AS margin_p50,
    ROUND(PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY margin)::numeric, 2)  AS margin_p90,
    COUNT(margin_ratio)                                               AS ratio_non_null,
    ROUND(MIN(margin_ratio)::numeric, 4)                              AS ratio_min,
    ROUND(MAX(margin_ratio)::numeric, 4)                              AS ratio_max,
    ROUND(AVG(margin_ratio)::numeric, 4)                              AS ratio_avg,
    ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY margin_ratio)::numeric, 4)  AS ratio_p50,
    ROUND(PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY margin_ratio)::numeric, 4)  AS ratio_p90,
    ROUND(STDDEV(margin_ratio)::numeric, 4)                           AS ratio_stddev
  FROM margin_data;


-- =====================================================================
-- Q2 — Vendor-name fragmentation
-- =====================================================================
-- Returns canonicalised forms that have ≥ 2 raw spellings.
-- Tells us how much merging vendor_canonical_mv will do, and lets ops review the top 50.
WITH raw_vendor_names AS (
    SELECT DISTINCT UPPER(TRIM(st.vendorname)) AS raw_vendor
      FROM sales.transactions st
     WHERE st.vendorname IS NOT NULL
       AND TRIM(st.vendorname) <> ''
       AND st.sale_date >= CURRENT_DATE - INTERVAL '365 days'
),
normalized AS (
    SELECT
        raw_vendor,
        LOWER(
            REGEXP_REPLACE(
                REGEXP_REPLACE(
                    REGEXP_REPLACE(raw_vendor, '^(M/S\.?|M/S|MS\.?)\s+', '', 'i'),
                    '[^A-Za-z0-9 &]', ' ', 'g'
                ),
                '\s+', ' ', 'g'
            )
        ) AS canonical_form
      FROM raw_vendor_names
),
grouped AS (
    SELECT
        canonical_form,
        ARRAY_AGG(DISTINCT raw_vendor ORDER BY raw_vendor) AS aka_spellings,
        COUNT(DISTINCT raw_vendor)                          AS spelling_count
      FROM normalized
     GROUP BY canonical_form
    HAVING COUNT(DISTINCT raw_vendor) >= 2
)
SELECT canonical_form, aka_spellings, spelling_count
  FROM grouped
 ORDER BY spelling_count DESC
 LIMIT 50;


-- =====================================================================
-- Q3 — Vendor name sales↔stock mismatch
-- =====================================================================
-- How aligned are sales-side and stock-side vendor names after UPPER(TRIM())?
-- High "in sales only" → vendors with pure returns/exchanges
-- High "in stock only" → vendors not selling
WITH sales_vendors AS (
    SELECT DISTINCT UPPER(TRIM(vendorname)) AS vendor_name
      FROM sales.transactions
     WHERE vendorname IS NOT NULL AND TRIM(vendorname) <> ''
       AND sale_date >= CURRENT_DATE - INTERVAL '90 days'
),
stock_vendors AS (
    SELECT DISTINCT UPPER(TRIM("VENDERNAME")) AS vendor_name
      FROM inventory.stock_snapshots
     WHERE "VENDERNAME" IS NOT NULL AND TRIM("VENDERNAME") <> ''
       AND snapshot_date = (SELECT MAX(snapshot_date) FROM inventory.stock_snapshots)
)
SELECT 'in sales only (no current stock)' AS bucket, COUNT(*) AS vendor_count
  FROM sales_vendors s
 WHERE NOT EXISTS (SELECT 1 FROM stock_vendors k WHERE k.vendor_name = s.vendor_name)
UNION ALL
SELECT 'in stock only (no recent sales)', COUNT(*)
  FROM stock_vendors k
 WHERE NOT EXISTS (SELECT 1 FROM sales_vendors s WHERE s.vendor_name = k.vendor_name)
UNION ALL
SELECT 'in both (aligned)', COUNT(*)
  FROM sales_vendors s
 WHERE EXISTS (SELECT 1 FROM stock_vendors k WHERE k.vendor_name = s.vendor_name);


-- =====================================================================
-- Q4 — Gold-Plain weight slab histogram
-- =====================================================================
-- Validate (0–2, 2–5, 5–10, 10–20, 20–50, 50+) g slabs for gold-plain.
-- If 80% in one bucket, refine.
WITH gold AS (
    SELECT net_weight, qty, finalsalepricewithtax
      FROM sales.transactions
     WHERE _main_category = 'gold-plain'
       AND sale_date >= CURRENT_DATE - INTERVAL '365 days'
       AND qty > 0
       AND net_weight IS NOT NULL
),
bucketed AS (
    SELECT
        CASE
            WHEN net_weight <  2  THEN '0–2g'
            WHEN net_weight <  5  THEN '2–5g'
            WHEN net_weight < 10  THEN '5–10g'
            WHEN net_weight < 20  THEN '10–20g'
            WHEN net_weight < 50  THEN '20–50g'
            ELSE                       '50+g'
        END AS weight_slab,
        net_weight, qty, finalsalepricewithtax
      FROM gold
)
SELECT
    weight_slab,
    COUNT(*)                                                AS piece_count,
    SUM(qty)                                                AS qty_sum,
    ROUND(SUM(net_weight)::numeric, 2)                      AS total_nw_g,
    ROUND(AVG(net_weight)::numeric, 3)                      AS avg_nw_g,
    ROUND(SUM(finalsalepricewithtax)::numeric, 2)           AS total_value_inr,
    ROUND(AVG(finalsalepricewithtax)::numeric, 2)           AS avg_value_inr,
    ROUND((COUNT(*) * 100.0 / SUM(COUNT(*)) OVER ())::numeric, 1) AS pct_of_total
  FROM bucketed
 GROUP BY weight_slab
 ORDER BY CASE weight_slab
            WHEN '0–2g'  THEN 1 WHEN '2–5g'   THEN 2
            WHEN '5–10g' THEN 3 WHEN '10–20g' THEN 4
            WHEN '20–50g' THEN 5 WHEN '50+g'  THEN 6
          END;


-- =====================================================================
-- Q5 — Diamond carat slab histogram
-- =====================================================================
WITH dia AS (
    SELECT COALESCE(dmdwt, 0)::numeric AS carat, qty, finalsalepricewithtax
      FROM sales.transactions
     WHERE _main_category = 'diamond-jewellery'
       AND sale_date >= CURRENT_DATE - INTERVAL '365 days'
       AND qty > 0
),
bucketed AS (
    SELECT
        CASE
            WHEN carat < 0.10 THEN '0–0.10ct'
            WHEN carat < 0.25 THEN '0.10–0.25ct'
            WHEN carat < 0.50 THEN '0.25–0.50ct'
            WHEN carat < 1.00 THEN '0.50–1.00ct'
            WHEN carat < 2.00 THEN '1.00–2.00ct'
            ELSE                   '2.00+ct'
        END AS carat_slab,
        carat, qty, finalsalepricewithtax
      FROM dia
)
SELECT
    carat_slab,
    COUNT(*)                                                AS piece_count,
    SUM(qty)                                                AS qty_sum,
    ROUND(SUM(carat)::numeric, 2)                           AS total_carat,
    ROUND(AVG(carat)::numeric, 3)                           AS avg_carat,
    ROUND(SUM(finalsalepricewithtax)::numeric, 2)           AS total_value_inr,
    ROUND(AVG(finalsalepricewithtax)::numeric, 2)           AS avg_value_inr,
    ROUND((COUNT(*) * 100.0 / SUM(COUNT(*)) OVER ())::numeric, 1) AS pct_of_total
  FROM bucketed
 GROUP BY carat_slab
 ORDER BY CASE carat_slab
            WHEN '0–0.10ct'    THEN 1 WHEN '0.10–0.25ct' THEN 2
            WHEN '0.25–0.50ct' THEN 3 WHEN '0.50–1.00ct' THEN 4
            WHEN '1.00–2.00ct' THEN 5 WHEN '2.00+ct'     THEN 6
          END;


-- =====================================================================
-- Q6 — P50 / P75 / P85 / P95 days-to-sell per main_category
-- =====================================================================
-- LOCKS category_thresholds.cat_grace_days (P75) and cat_dead_threshold (P85).
SELECT
    _main_category,
    COUNT(*)                                                              AS sample_size,
    ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY age_in_ho)::numeric, 0) AS p50_days,
    ROUND(PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY age_in_ho)::numeric, 0) AS p75_days,
    ROUND(PERCENTILE_CONT(0.85) WITHIN GROUP (ORDER BY age_in_ho)::numeric, 0) AS p85_days,
    ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY age_in_ho)::numeric, 0) AS p95_days,
    MIN(age_in_ho) AS min_days,
    MAX(age_in_ho) AS max_days
  FROM sales.transactions
 WHERE qty > 0
   AND COALESCE(age_in_ho, -1) >= 0
   AND sale_date >= CURRENT_DATE - INTERVAL '730 days'
 GROUP BY _main_category
 ORDER BY _main_category;


-- =====================================================================
-- Q7 — Orphan sale rate by category
-- =====================================================================
-- Orphan = age_in_ho = 0 (sold same day as arrival, never in any snapshot).
-- >5% → DQ penalty triggers; >10% → inventory pipeline gap.
SELECT
    _main_category,
    COUNT(*)                                                 AS total_pieces_sold,
    SUM(CASE WHEN COALESCE(age_in_ho, -1) = 0 THEN 1 ELSE 0 END) AS orphan_pieces,
    ROUND(SUM(CASE WHEN COALESCE(age_in_ho, -1) = 0 THEN 1 ELSE 0 END)::numeric
          / NULLIF(COUNT(*), 0) * 100, 2)                    AS orphan_pct
  FROM sales.transactions
 WHERE sale_date >= CURRENT_DATE - INTERVAL '90 days'
   AND qty > 0
 GROUP BY _main_category
 ORDER BY orphan_pct DESC;


-- =====================================================================
-- Q8 — Snapshot coverage month-by-month, last 24 months
-- =====================================================================
-- Months with < 25 snapshot days → average-inventory unreliable for that month.
SELECT
    TO_CHAR(snapshot_date, 'YYYY-MM')          AS month_key,
    COUNT(DISTINCT snapshot_date)              AS distinct_snapshot_days,
    CASE WHEN COUNT(DISTINCT snapshot_date) >= 25 THEN 'OK' ELSE 'GAP' END AS coverage_status,
    MIN(snapshot_date)                         AS first_snapshot,
    MAX(snapshot_date)                         AS last_snapshot
  FROM inventory.stock_snapshots
 WHERE snapshot_date >= CURRENT_DATE - INTERVAL '24 months'
 GROUP BY 1
 ORDER BY month_key DESC;


-- =====================================================================
-- Q9 — Return rate by main_category, last 180 days
-- =====================================================================
SELECT
    _main_category,
    SUM(CASE WHEN qty < 0 THEN ABS(qty) ELSE 0 END)                          AS returned_pcs,
    SUM(CASE WHEN qty > 0 THEN qty       ELSE 0 END)                          AS sold_pcs,
    ROUND(SUM(CASE WHEN qty < 0 THEN ABS(qty) ELSE 0 END)::numeric
          / NULLIF(SUM(CASE WHEN qty > 0 THEN qty ELSE 0 END), 0) * 100, 2)   AS return_pct
  FROM sales.transactions
 WHERE sale_date >= CURRENT_DATE - INTERVAL '180 days'
 GROUP BY _main_category
 ORDER BY return_pct DESC;


-- =====================================================================
-- Q10 — Active vendor count by recency window
-- =====================================================================
SELECT
    (SELECT COUNT(DISTINCT UPPER(TRIM(vendorname)))
       FROM sales.transactions
      WHERE vendorname IS NOT NULL AND TRIM(vendorname) <> ''
        AND sale_date >= CURRENT_DATE - INTERVAL '90 days')  AS vendors_90d,
    (SELECT COUNT(DISTINCT UPPER(TRIM(vendorname)))
       FROM sales.transactions
      WHERE vendorname IS NOT NULL AND TRIM(vendorname) <> ''
        AND sale_date >= CURRENT_DATE - INTERVAL '180 days') AS vendors_180d,
    (SELECT COUNT(DISTINCT UPPER(TRIM(vendorname)))
       FROM sales.transactions
      WHERE vendorname IS NOT NULL AND TRIM(vendorname) <> ''
        AND sale_date >= CURRENT_DATE - INTERVAL '365 days') AS vendors_365d,
    (SELECT COUNT(DISTINCT UPPER(TRIM("VENDERNAME")))
       FROM inventory.stock_snapshots
      WHERE "VENDERNAME" IS NOT NULL AND TRIM("VENDERNAME") <> ''
        AND snapshot_date = (SELECT MAX(snapshot_date) FROM inventory.stock_snapshots)) AS vendors_in_current_stock;


-- =====================================================================
-- Q11 — Branch × category sales density matrix, last 90 days
-- =====================================================================
-- Sparse cells (< 3 vendors per branch×cat×slab) will fall back to broader peer partition.
SELECT
    st._branch_id,
    COALESCE(br.code, 'UNKNOWN')                            AS branch_code,
    st._main_category,
    COUNT(*)                                                AS line_items,
    SUM(st.qty)                                             AS total_pieces,
    ROUND(SUM(st.net_weight)::numeric, 2)                   AS total_nw_g,
    ROUND(SUM(st.finalsalepricewithtax)::numeric, 2)        AS total_value_inr
  FROM sales.transactions st
  LEFT JOIN core.branches br ON br.id = st._branch_id
 WHERE st.sale_date >= CURRENT_DATE - INTERVAL '90 days'
   AND st.qty > 0
 GROUP BY st._branch_id, br.code, st._main_category
 ORDER BY total_value_inr DESC;


-- =====================================================================
-- Q12 — daily_stock_ledger recon_status distribution, last 90 days
-- =====================================================================
-- >10% FAIL/WARN (excluding SKIP_STALE) → snapshot pipeline issue.
SELECT
    recon_status,
    COUNT(*)                                                     AS row_count,
    ROUND((COUNT(*) * 100.0 / SUM(COUNT(*)) OVER ())::numeric, 1) AS pct
  FROM analytics.daily_stock_ledger
 WHERE ledger_date >= CURRENT_DATE - INTERVAL '90 days'
 GROUP BY recon_status
 ORDER BY recon_status;
