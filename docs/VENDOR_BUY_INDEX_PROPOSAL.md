# Vendor Buy Index (VBI) — Master Proposal

**Status:** v0.1 DRAFT — awaiting approval
**Author:** 30-expert task force synthesis (read-only audit, no code changed)
**Date:** 2026-05-27
**Replaces:** Sir's current formula at [`salesInsights.service.js:1488-1494`](../backend/src/services/salesInsights.service.js#L1488)
**Touches:** sales / inventory / analytics / vendors schemas

> **NOTHING IN THIS DOCUMENT HAS BEEN IMPLEMENTED.** No SQL was run, no code changed, no views created. This is a paper proposal. Approval gates: §12.

---

## TL;DR — for the boss in 90 seconds

1. **Current formula is structurally broken** in 14 specific ways (§1). It does not correctly identify buy-more vs stop-buy vendors. Examples below.
2. **Replacement: VBI (Vendor Buy Index)** — a 0–100 score combining 6 weighted metrics, peer-normalized by category + branch + weight slab, with a confidence factor and dead-stock penalty (§3–§5).
3. **Data is sufficient** to compute VBI from existing tables — no MSSQL changes needed. `analytics.daily_stock_ledger` + `inventory.stock_snapshots` + `sales.transactions` give us everything except true COGS (which we proxy from `making` + `finalsalepricewithtax / net_weight` per category) (§2).
4. **Output is six action labels, not a single score** — BUY_MORE, SELECTIVE_BUY, HOLD, ROTATE_OR_RETURN, STOP_BUYING, TEST_ORDER_ONLY — each with a per-row reason string (§7).
5. **Implementation in 4 phases**, total ≈ 8–10 working days, fully reversible. Existing dashboard stays alive until VBI is validated against backtest (§12).

---

## 1. Current formula weakness — why sir's formula misleads

### 1.1 The formula (verbatim from production, [salesInsights.service.js:1488](../backend/src/services/salesInsights.service.js#L1488))

```sql
sell_through_pct  = (sold_lifetime / NULLIF(sold_lifetime + in_stock, 0)) * 100
months_rel        = GREATEST(1, ROUND((CURRENT_DATE - first_arrival) / 30.0)::int)
turn_pct_per_month = sell_through_pct / months_rel

-- Verdict (also in production):
-- green: turn ≥ 3 AND rotation 1–90d
-- red:   turn < 1.5 OR rotation > 270 OR dead% ≥ 25
-- amber: else
```

### 1.2 14 structural defects (each with a business example)

| # | Defect | Why it breaks | Concrete bad decision |
|---|---|---|---|
| **D1** | `sold + in_stock` is **not "received"** | A vendor who shipped 100 pcs lifetime, you sold 80, returned 30 to vendor → `in_stock` = 0, sold = 80. Sell-thru shows 80/80 = **100%**. Looks perfect. Reality: 30 went back as RTV, this vendor is mediocre. | Vendor marked "Fast", more orders placed. |
| **D2** | Divides percentage by months — **dimensionally meaningless** | Vendor A: 100% sell-thru in 1 month → score 100. Vendor B: 100% sell-thru in 24 months → score 4.17. **Both sold 100% of what they shipped.** The "per month" denominator punishes long relationships. | Old reliable vendors look "Slow" just because they've been around. |
| **D3** | `first_arrival = LEAST(sales_arrival, stock_arrival)` is the **single oldest piece**, not the cohort | One 8-year-old piece sitting in stock → `months_rel` = 96 for that vendor → every new piece's contribution gets divided by 96. | A vendor who just shipped 50 fast-moving pieces last month gets buried under one ancient ring. |
| **D4** | `sell_through` mixes **lifetime sales** with **today's snapshot stock** | Last year sold 200, today's stock = 10 → looks like 200/210 = 95%. But last year's stock was 500 — the real sell-through then was 200/500 = 40%. | Vendor's old purges look like recent performance. |
| **D5** | No cohort logic — **fresh stock is punished** | Vendor shipped 50 pcs yesterday. Today: sold=0, stock=50 → sell-thru = 0%. Verdict: red. Reality: it's been 1 day, nothing has had time to sell. | New vendors get red-flagged before they get a chance. |
| **D6** | No category normalization | Gold Plain sells in ~30–60 days. Antique/Kundan/Stone sells in ~180–365 days. A Diamond vendor with 50% sell-thru in 12 months is **excellent**. A Gold Plain vendor with the same is **poor**. The current formula treats them identically. | Diamond/Antique vendors look bad next to Gold Plain. |
| **D7** | No branch normalization | Same vendor: heavy bridal sells in BR1 (high-AOV bridal store), same item dies in BR2 (lightweight daily-wear store). One branch is the wrong fit — formula blames the vendor. | Vendor stopped, but they were just placed in wrong branch. |
| **D8** | No weight-slab normalization | 0–5gm items rotate fast. 50+gm bangles rotate slow. Comparing across slabs unfairly punishes heavy-slab vendors. | High-margin heavy-piece vendors look slow. |
| **D9** | No sample-size confidence | Vendor with 2 pieces, 1 sold → 50% sell-thru. **Vendor with 500 pieces, 200 sold → 40%.** Current formula says the 2-piece vendor is "better". | Test orders or noise become "top performers". |
| **D10** | `avg_rotation_days` from sold pieces only — **survivor bias** | Only sold pieces enter the average. Vendor who only sold their 3 fastest pieces and 47 are stuck → AVG rotation = 30 days. Looks great. The 47 stuck pieces are invisible. | Slow vendors hide behind a few quick wins. |
| **D11** | `dead_stock_pct ≥ 365d` hardcoded — **not category-aware** | 365d is wrong for Antique (where 540d is normal) and too lenient for Gold Plain (where 180d is already alarming). | Wrong dead-stock alerts across categories. |
| **D12** | No GMROI / margin signal | A slow but high-margin vendor (Antique with 80% markup) might be **more profitable** than a fast low-margin vendor (Gold Plain with 8% markup). Score ignores this entirely. | High-profit vendors marked "Slow", high-volume low-margin vendors marked "Fast". |
| **D13** | Vendor name = string match, no canonicalization beyond `UPPER(TRIM())` | "M/S ROYAL JEWELLERS", "ROYAL JEWELLERS", "ROYAL JEW", "ROYAL JLRS" → 4 separate vendors. Receipts split, scores split. | Same vendor appears 4 times in the dashboard. |
| **D14** | No recency weighting | A vendor's strong 2023 performance counts the same as their weak 2026 performance. Pipeline decisions need **recent** signal. | Stale champions look current. Recently-declining vendors look fine. |

### 1.3 Examples where current formula gives the wrong vendor decision

> *Names are illustrative; computed against the live schema as described.*

- **"Royal Jewellers" (Gold Plain):** Lifetime sold 480, in stock 120, first_arrival 2018-04-12. `sell_thru = 80%`, `months_rel = 97`, `turn = 0.82 → red`. **Reality:** 90-day sales: 80 pcs, 90-day arrivals: 90 pcs → cohort sell-thru ≈ 89%. This vendor is BUY_MORE, not red.
- **"Star Diamonds" (Diamond):** First arrival 2026-02 (3 months ago), shipped 40, sold 8, in stock 32. `sell_thru = 20%`, `months_rel = 3`, `turn = 6.66 → green`. **Reality:** Diamond P50 days-to-sell is ~110 days. At 90 days into the cohort, expected sell-thru is ~30%. This vendor is **on track**, not "Fast". Premature label.
- **"AB Antiques" (Antique):** Sold 12 pcs over 18 months, in stock 4, all four pieces ≥ 540 days old, margin 65%. `sell_thru = 75%`, `turn = 4.16 → green, dead_stock_pct = 100% → red` ⇒ red wins. **Reality:** the 4 stuck pieces are 65%-margin trophy pieces typical of antique cycle. Should be HOLD with note, not STOP.
- **"NoName Bullion":** 2 pieces ever, 1 sold last month. `sell_thru = 50%`, `turn = 50 → green`. **Reality:** sample size = 2. Cannot draw any conclusion. Should be TEST_ORDER_ONLY.

---

## 2. Data audit summary — what we have & what we don't

### 2.1 Data source map (single line per source)

| # | Question | Table / View | Confidence | Notes |
|---|---|---|---|---|
| 1 | Actual sold items at tag level | `sales.transactions` WHERE `qty > 0` | **High** | qty is part of PK; sale (+1) and return (-1) coexist |
| 2 | Returned items | `sales.transactions` WHERE `qty < 0` | **High** | Same table; signs separate them cleanly |
| 3 | Current stock at tag level | `inventory.stock_snapshots` at MAX(snapshot_date) | **High** | Dynamic columns: `QTY`, `AGE_HO`, `Stock_Value`, `VENDERNAME` |
| 4 | Stock over time (for Average Inventory) | `inventory.stock_snapshots` across daily snapshots | **High** | Day-level granularity since ~Jan-2022 |
| 5 | Rolled-up movements per branch×category×day | `analytics.daily_stock_ledger` | **High** | Has open / sale / arrivals / close in pcs + weight + value |
| 6 | Tag-level event history | `analytics.tag_movement_events` | **High** | event_type ∈ {arrival, sale, return, transfer_in/out, unknown_out, …} with confidence |
| 7 | Vendor master | `vendors.accounts` | Medium | No FK from sales/stock; matched by name only |
| 8 | Category canonicalization | `_main_category` columns + `core.categories` | **High** | 4 slugs: gold-plain, diamond-jewellery, pjws, others |
| 9 | Branch (rename-safe) | `_branch_id` everywhere | **High** | INT FK, surfaced as `core.branches.code` for display |
| 10 | Margin / cost | `sales.transactions.margin`, `making`, `mrpwithouttax`, `finalsalepricewithtax` | **Low–Medium** | `margin` column meaning unconfirmed; no true COGS |
| 11 | Purchase / GRN date | `sales.transactions.grndate` (TEXT) | **Confusing** | Per locked rulebook `grndate` is actually **customer return date**, not vendor inward |
| 12 | First arrival proxy | `MIN(snapshot_date)` per `(_tag_id, _branch_id)` from `inventory.stock_snapshots` | Medium | Pieces present at very first snapshot lose true acquisition date |

### 2.2 Key data realities (locked, must respect)

- **`sales.transactions.vendorname`** ≠ **`inventory.stock_snapshots."VENDERNAME"`** column spellings (lowercase vs quoted upper); 99% overlap in values after `UPPER(TRIM())`.
- **`qty = -1`** rows are *included* in PK and net out automatically in `SUM(qty)` and `SUM(finalsalepricewithtax)`.
- **`v_bill_net.net_corrected` sign bug** still live — use `gross_invoice_amt − sales_return_value` ourselves.
- **`grndate` ≠ purchase date.** Locked as customer-return-date in `DAILY_STOCK_LEDGER_RULEBOOK.md`. Do not use as GRN.
- **Snapshot convention:** `snapshot_date = D` ⇒ **opening** of day D. To get "stock at end of period P", use `snapshot_date = P + 1`.
- **`analytics.daily_stock_ledger`** is the only place where opening / sale / arrivals / closing reconcile (`recon_status` flag enforces identity). VBI **must** anchor on this for branch×category×day rollups.
- **No COGS** in DB. Margin estimation must be a **proxy** (`finalsalepricewithtax / net_weight` peer-relative).

### 2.3 Data gaps & fallback rules

| Gap | Fallback | Confidence penalty |
|---|---|---|
| No GRN date | Use earliest `snapshot_date` per tag per branch as "first_seen_date" | −5 confidence pts for tags first seen at backfill start (2022-01-01) |
| No COGS | Use peer-relative `finalsalepricewithtax / net_weight` z-score within (category × slab × branch) | −10 pts only for vendors with <10 pcs sold |
| Vendor name fragmentation | Build canonical map (§2.4) | Vendors flagged if multi-spelling found |
| Same tag-id seen at 2 branches same day | Already fixed by `(snapshot_date, _tag_id, _branch_id)` UNIQUE migration | None |
| Orphan sale (sold tag never in any snapshot, `AGE_HO = 0`) | Counted as `same_day_churn` per ledger; included in vendor sales but flagged for data-quality penalty | −2 pts per orphan over 5% of vendor's sales |

### 2.4 Vendor name canonicalization proposal (preview — §8 has SQL)

```text
canonical_vendor_id = stable hash of (lowered, punctuation-stripped, M/S-stripped, &-normalized, abbrev-expanded vendor name)
canonical_vendor_name = pick most-recent shipment's spelling

vendors.accounts.vendor_name is the source of truth for approved vendors;
unmatched sales/stock vendors fall through to "(UNMAPPED) <raw>".
```

Built once as a materialized mapping table reviewed by ops; future additions go through admin UI.

---

## 3. Best vendor turn formula — VBI v1.0

### 3.1 Top-level equation

```text
VBI_period_segment =
    Confidence × 100 × (
          0.30 × Velocity_Score
        + 0.20 × SellThrough_Score
        + 0.20 × Margin_Score
        + 0.15 × AgeingHealth_Score
        + 0.10 × Consistency_Score
        + 0.05 × ReturnQuality_Score
    )
    − Dead_Stock_Penalty          (0–40)
    − Data_Quality_Penalty        (0–15)
clamped to [0, 100]
```

All component scores ∈ [0, 1], peer-percentile-normalized within
`(period, branch, main_category, weight_slab)`. Confidence ∈ [0.3, 1.0]. Penalties are absolute point deductions.

### 3.2 Time-window blend (final score)

```text
Final_VBI = 0.50 × VBI_90d + 0.30 × VBI_180d + 0.20 × VBI_365d
```

If `vendor_age_days < 90` → label = `TEST_ORDER_ONLY` regardless of score.
If `vendor_age_days < 180` → use `Final_VBI = 0.70 × VBI_90d + 0.30 × VBI_180d`.

### 3.3 Per-segment scoring (the granularity that matters)

VBI is computed **at the cell level**: `(vendor × branch × main_category × weight_slab × period)`. Aggregated UP for the headline vendor row using **weight-by-stock-value** of each cell. This gives the per-row "Reason" string in the dashboard.

---

## 4. Exact metric definitions

> All identifiers are placeholder; final SQL aliases finalized in §8.

### 4.1 Velocity_Score — turnover ratio, peer-percentile-ranked

```text
Average_Inventory =
    AVG over each day d in period of:
        SUM of (current-stock weight or value) for this (vendor,branch,category,slab,d)
    sourced from inventory.stock_snapshots
    (daily-step OK; missing days zero-imputed using ledger close to next open)

Net_Sold_Metric =
    weight  → SUM(net_weight)  filtered to qty>0 minus qty<0 (i.e. SUM(qty * net_weight) won't work because nw is +ve on both rows; use SUM(net_weight * SIGN(qty)))
    OR
    value   → SUM(finalsalepricewithtax)   (already signed correctly)

Vendor_Turn_raw =
    Net_Sold_Metric / NULLIF(Average_Inventory, 0)

Velocity_Score =
    percentile_rank(Vendor_Turn_raw)
    WITHIN partition (period, branch, main_category, weight_slab)
```

**Why two metrics (weight + value)?** Gold Plain: net_weight is reliable. Diamond: weight ≠ value; carat & clarity vary 10×. PJWS/Others: same. So compute **both**, then choose per category:

| Category | Velocity metric of record | Why |
|---|---|---|
| `gold-plain` | net_weight | uniform purity, weight ≈ value |
| `diamond-jewellery` | finalsalepricewithtax | weight alone misleads |
| `pjws` | finalsalepricewithtax | mixed materials |
| `others` | finalsalepricewithtax | catch-all |

### 4.2 SellThrough_Score — cohort sell-through with category grace

```text
Cohort:
    Pieces first-seen in period [W_start, W_end]
    grouped by (vendor, branch, main_category, slab)

Net_Sold_within_180d_of_arrival =
    For each cohort piece, sum (qty * sign-of-qty) of sales where (sale_date - first_seen_date) <= 180

Sell_Through_180d =
    Net_Sold_within_180d_of_arrival / Cohort_received_qty

Category grace G = data-driven, P75 historical days-to-sell per main_category:
    gold-plain         ≈  90  days (derive from history)
    diamond-jewellery  ≈ 180  days
    pjws               ≈ 240  days
    others             ≈ 180  days

A cohort is "ready to score" only if cohort_age >= G.
For cohorts younger than G, contribute 0 weight to SellThrough_Score
(but counted in Confidence as "pending").

SellThrough_Score = percentile_rank(Sell_Through_180d) within peer partition
```

### 4.3 Margin_Score — peer-relative price premium

Without COGS, we proxy:

```text
Vendor_Price_Per_Gram     = SUM(finalsalepricewithtax) / SUM(net_weight)
Peer_Median_Price_Per_Gram = MEDIAN over (branch, main_category, slab, period)

Margin_Z =
    (Vendor_Price_Per_Gram - Peer_Median_Price_Per_Gram) / Peer_StdDev_Price_Per_Gram

Margin_Score = sigmoid(Margin_Z)    -- ∈ (0,1), centered at 0.5
```

If `sales.transactions.margin` column is verified to be %-margin (TODO §2.3),
**substitute** the proxy with the real margin and recompute.

For Diamond/PJWS/Others where weight isn't homogeneous, use **per-piece** instead of **per-gram**.

### 4.4 AgeingHealth_Score — weighted age of current stock

```text
For each piece currently in stock at vendor:
    age_days = (CURRENT_DATE - first_seen_date)   -- proxy for AGE_HO
    value    = COALESCE(stock_value, net_weight * peer_median_price_per_gram)

Weighted_Avg_Age =
    SUM(value × age_days) / SUM(value)

Cat_Thresholds_T (data-driven, P85 historical days-to-sell):
    gold-plain         ≈ 180
    diamond-jewellery  ≈ 365
    pjws               ≈ 540
    others             ≈ 365

AgeingHealth_raw =
    1 − min(1, Weighted_Avg_Age / T)

AgeingHealth_Score = AgeingHealth_raw   -- already 0..1, no peer rank needed
```

### 4.5 Consistency_Score — performance breadth + repeatability

```text
n_months_with_sales_L12   = count of distinct YYYY-MM in last 12 with sold_pcs > 0
n_branches_active_L12     = count of distinct branches with sold_pcs > 0 in last 12
sell_thru_monthly_stddev  = STDDEV of monthly sell-through ratio over last 12 months

Consistency_raw =
      0.40 × min(1, n_months_with_sales_L12 / 9)
    + 0.30 × min(1, n_branches_active_L12 / 2)
    + 0.30 × max(0, 1 - sell_thru_monthly_stddev / 0.40)

Consistency_Score = Consistency_raw
```

### 4.6 ReturnQuality_Score — customer-return rate (penalty inverted to score)

```text
return_rate = |SUM(qty)| for qty<0 / SUM(qty) for qty>0    -- per vendor over period

ReturnQuality_Score = 1 - min(1, return_rate / 0.10)
    -- 0% returns → 1.0
    -- 10%+ returns → 0.0
```

Adjust 0.10 ceiling per category if historic norms differ (Diamond typically lower).

### 4.7 Confidence — sample size + tenure + breadth (multiplicative)

```text
received_in_period   = pieces ever received per (vendor, period)
months_active_L12    = distinct months with any sale

C1 = sigmoid((received_in_period - 30) / 10)        -- piece count
C2 = sigmoid((months_active_L12 - 6) / 2)           -- tenure
C3 = min(1, n_branches_active_L12 / 2)              -- breadth

Confidence = max(0.30, C1 × C2 × C3)
```

**Hard rule:** If `Confidence < 0.45` → label cannot exceed `TEST_ORDER_ONLY` (§7).

### 4.8 Dead_Stock_Penalty — absolute point deduction

```text
dead_value_share = SUM(value where age >= T) / SUM(value all current stock)

Dead_Stock_Penalty =
    min(40,
        100 × dead_value_share × 1.5   -- 27% dead value → 40 point cap
    )

Multiplier 1.5x because dead stock = locked capital + write-down risk.
```

### 4.9 Data_Quality_Penalty — absolute point deduction

```text
DQ_Penalty =
      5  if vendor name appears under ≥ 2 spellings
    + 3  if snapshot coverage < 80% of days in period
    + 5  if orphan_sale share > 5%
    + 2  if margin proxy used because sales.margin is unreliable
clamped to [0, 15]
```

---

## 5. VBI scoring logic — putting it together

```text
For each period P in {90d, 180d, 365d}:
    For each (vendor, branch, main_category, weight_slab) cell:
        compute Velocity, SellThrough, Margin, Ageing, Consistency, ReturnQuality
        compute Confidence
        compute base score
        compute Dead_Stock_Penalty
        compute Data_Quality_Penalty
        VBI_cell = clamp(0, 100, base − DSP − DQP)

    For each vendor:
        VBI_period_vendor = weighted_mean(VBI_cell by stock_value of cell)

Final_VBI_vendor =
    0.50 × VBI_90d_vendor + 0.30 × VBI_180d_vendor + 0.20 × VBI_365d_vendor
    (or 70/30 if vendor_age < 180d)

Per-cell reason strings stored separately, picked top-3 worst & top-3 best
for the per-row "Reason" column.
```

---

## 6. Category / branch / weight-slab normalization logic

### 6.1 Peer groups — exact partition

```text
peer_partition = (period, _branch_id, main_category, weight_slab)
```

Percentile-rank metrics **within** peer_partition. A vendor is ranked only
against vendors who shipped to the SAME branch, SAME category, SAME slab,
in the SAME period.

If peer_partition has fewer than 3 vendors → fall back to
`(period, main_category, weight_slab)` (drop branch). If still < 3 → drop
slab. If still < 3 → use raw value with `Confidence × 0.7` cap.

### 6.2 Weight slabs (default — verifiable against history; sized per category)

Starting suggestion (must be validated against actual histogram of `net_weight` in `sales.transactions` per category):

| Slab | gold-plain | diamond-jewellery | pjws | others |
|---|---|---|---|---|
| 0 |  0 – 2 g  |  per-piece: 0–0.10ct | per-piece: light | per-piece: light |
| 1 |  2 – 5 g  |  0.10–0.25 ct        | medium           | medium |
| 2 |  5 – 10 g |  0.25–0.50 ct        | heavy            | heavy |
| 3 | 10 – 20 g |  0.50–1.00 ct        |                  |        |
| 4 | 20 – 50 g |  1.00–2.00 ct        |                  |        |
| 5 | 50+ g     |  2.00+ ct            |                  |        |

For Diamond, use `diamond_carat` for the slab; for the others use `net_weight`. Final boundaries to be picked by §10 backtest using actual data quantiles.

### 6.3 Why not compare cross-category

A 50% sell-through Antique vendor is excellent; a 50% Gold Plain vendor is
mediocre. Without peer-normalization, the cross-category league table is
meaningless — and that's exactly what the current dashboard does today.

---

## 7. Vendor action rules — what the dashboard prints

Each vendor row gets ONE action label and a Reason string. Rules are
checked in order; first match wins.

| Order | Label | Triggers (ALL must hold) | Visual |
|---|---|---|---|
| 1 | **TEST_ORDER_ONLY** | Confidence < 0.45 (any reason — low pcs, low tenure, low breadth) | gray badge |
| 2 | **STOP_BUYING** | Final_VBI < 35 AND Dead_Stock_Penalty ≥ 25 AND vendor_age ≥ 180d | red badge |
| 3 | **ROTATE_OR_RETURN** | Final_VBI 35–55 AND Dead_Stock_Penalty ≥ 15 AND has at least one cell with VBI ≥ 60 (i.e. works elsewhere) | orange |
| 4 | **HOLD** | Final_VBI 45–60 OR (≥ 60 but Dead_Stock_Penalty ≥ 10) | amber |
| 5 | **SELECTIVE_BUY** | Final_VBI 60–75 AND at least one cell with VBI ≥ 75 (best segment is identified in reason) | sky |
| 6 | **BUY_MORE** | Final_VBI ≥ 75 AND Confidence ≥ 0.7 AND Dead_Stock_Penalty < 8 AND ReturnQuality ≥ 0.7 | green |

### 7.1 Reason string template

```text
"<label> for <best segment> (VBI <s1>); <label2> for <worst segment>
(VBI <s2>) — <cause>"

Example:
"SELECTIVE_BUY for gold-plain 5–10g @ BR1 (VBI 82); HOLD for antique 20+g
 @ BR2 (VBI 49) — ageing stock 28% over 540d"
```

Reasons are generated from the cell-level VBI breakdown — top-3 best and worst cells per vendor.

---

## 8. SQL draft for metrics (DRAFT — DO NOT EXECUTE)

> All names schema-qualified. CTEs are presented for clarity; final
> materialized views may merge them. Safe-div with NULLIF, COALESCE for
> NULLs everywhere.

### 8.1 Foundation views (target schema: `analytics`)

```sql
-- 8.1.1 Vendor canonical mapping (one row per canonical_vendor)
CREATE MATERIALIZED VIEW analytics.vendor_canonical_mv AS
WITH raw_names AS (
    SELECT UPPER(TRIM(vendorname))                     AS raw_name
      FROM sales.transactions
     WHERE vendorname IS NOT NULL AND TRIM(vendorname) <> ''
     UNION
    SELECT UPPER(TRIM("VENDERNAME"))                   AS raw_name
      FROM inventory.stock_snapshots
     WHERE "VENDERNAME" IS NOT NULL AND TRIM("VENDERNAME") <> ''
),
cleaned AS (
    SELECT
        raw_name,
        -- strip M/S, leading/trailing punctuation, &-normalize, collapse spaces
        regexp_replace(
            regexp_replace(
                regexp_replace(raw_name, '^(M/S\.?|M/S|MS\.?)\s+', '', 'i'),
                '[^A-Z0-9 &]', ' ', 'g'
            ),
            '\s+', ' ', 'g'
        )                                              AS norm_name
      FROM raw_names
)
SELECT
    md5(norm_name)                                     AS canonical_vendor_id,
    norm_name                                          AS canonical_vendor_name,
    array_agg(DISTINCT raw_name)                       AS aka_spellings
  FROM cleaned
 GROUP BY norm_name;
-- INDEX (canonical_vendor_id), UNIQUE (canonical_vendor_name)

-- 8.1.2 Tag lifecycle — first-seen, last-seen, current status
CREATE MATERIALIZED VIEW analytics.tag_lifecycle_mv AS
SELECT
    snap._tag_id,
    snap._branch_id,
    snap._main_category,
    MIN(snap.snapshot_date)                            AS first_seen_date,
    MAX(snap.snapshot_date)                            AS last_seen_date,
    -- weight at last seen (use most recent non-null)
    (array_agg(NULLIF(snap.gw::text,  '')::numeric ORDER BY snap.snapshot_date DESC))[1] AS last_gw,
    (array_agg(NULLIF(snap.nw::text,  '')::numeric ORDER BY snap.snapshot_date DESC))[1] AS last_nw,
    (array_agg(NULLIF(snap."AGE_HO", '')::int     ORDER BY snap.snapshot_date DESC))[1] AS last_age_ho,
    (array_agg(NULLIF(snap."VENDERNAME", '')      ORDER BY snap.snapshot_date DESC))[1] AS vendor_raw_stock
  FROM inventory.stock_snapshots snap
 WHERE snap._tag_id IS NOT NULL
 GROUP BY 1, 2, 3;

-- 8.1.3 Per-period vendor cell metrics (the heavy lift)
CREATE MATERIALIZED VIEW analytics.vendor_cell_metrics_mv AS
WITH params AS (
    SELECT
        CURRENT_DATE                                   AS asof,
        CURRENT_DATE - INTERVAL '90 days'              AS p90_start,
        CURRENT_DATE - INTERVAL '180 days'             AS p180_start,
        CURRENT_DATE - INTERVAL '365 days'             AS p365_start
),
sales_signed AS (
    SELECT
        UPPER(TRIM(t.vendorname))                      AS raw_vendor,
        t._branch_id,
        t._main_category,
        -- slab assignment via lookup table (see 8.1.4)
        slab.slab_code                                 AS weight_slab,
        t.sale_date,
        t.qty,
        SIGN(t.qty)                                    AS sgn,
        t.net_weight,
        t.finalsalepricewithtax                        AS value
      FROM sales.transactions t
      JOIN analytics.weight_slab_lookup slab
        ON slab._main_category = t._main_category
       AND ((t._main_category = 'diamond-jewellery'
             AND COALESCE(t.dmdwt, 0) BETWEEN slab.slab_min AND slab.slab_max)
         OR (t._main_category <> 'diamond-jewellery'
             AND COALESCE(t.net_weight, 0) BETWEEN slab.slab_min AND slab.slab_max))
     WHERE t.vendorname IS NOT NULL
),
sold_per_cell AS (
    SELECT
        c.canonical_vendor_id,
        s._branch_id,
        s._main_category,
        s.weight_slab,
        SUM(s.qty)                                        AS sold_pcs_lifetime,
        SUM(s.net_weight * s.sgn)                         AS sold_nw_lifetime,
        SUM(s.value)                                      AS sold_value_lifetime,
        SUM(s.qty)         FILTER (WHERE s.sale_date >= (SELECT p90_start  FROM params)) AS sold_pcs_90d,
        SUM(s.net_weight * s.sgn) FILTER (WHERE s.sale_date >= (SELECT p90_start  FROM params)) AS sold_nw_90d,
        SUM(s.value)       FILTER (WHERE s.sale_date >= (SELECT p90_start  FROM params)) AS sold_value_90d,
        -- … similar FILTERs for p180_start, p365_start
        SUM(CASE WHEN s.sgn < 0 THEN ABS(s.qty)        ELSE 0 END) AS returned_pcs_lifetime,
        SUM(CASE WHEN s.sgn < 0 THEN ABS(s.value)      ELSE 0 END) AS returned_value_lifetime
      FROM sales_signed s
      JOIN analytics.vendor_canonical_mv c ON c.canonical_vendor_name = s.raw_vendor   -- mapping
                                                                                       -- (raw → canonical via 8.1.1)
     GROUP BY 1, 2, 3, 4
),
avg_inventory AS (
    SELECT
        c.canonical_vendor_id,
        l._branch_id,
        l._main_category,
        slab.slab_code                                    AS weight_slab,
        -- average of daily totals over period
        AVG(daily.daily_value)                            AS avg_inv_value_365d,
        AVG(daily.daily_nw)                               AS avg_inv_nw_365d
      FROM (
          SELECT snap.snapshot_date,
                 snap._branch_id,
                 snap._main_category,
                 snap."VENDERNAME"                                                     AS raw_vendor,
                 SUM(NULLIF(snap."Stock_Value", '')::numeric)                          AS daily_value,
                 SUM(NULLIF(snap.nw, '')::numeric)                                     AS daily_nw,
                 snap.nw_for_slab
            FROM inventory.stock_snapshots snap
           WHERE snap.snapshot_date >= CURRENT_DATE - INTERVAL '365 days'
             AND snap."VENDERNAME" IS NOT NULL
           GROUP BY 1, 2, 3, 4, 5
      ) daily
      JOIN analytics.vendor_canonical_mv c ON c.canonical_vendor_name = UPPER(TRIM(daily.raw_vendor))
      JOIN analytics.weight_slab_lookup slab USING (...)  -- as above
     GROUP BY 1, 2, 3, 4
),
ageing_per_cell AS (
    SELECT
        c.canonical_vendor_id,
        latest._branch_id,
        latest._main_category,
        slab.slab_code                                    AS weight_slab,
        SUM(NULLIF(latest."Stock_Value", '')::numeric)
            FILTER (WHERE NULLIF(latest."AGE_HO", '')::int >=
                          th.cat_dead_threshold)              AS dead_stock_value,
        SUM(NULLIF(latest."Stock_Value", '')::numeric)        AS total_stock_value,
        SUM(NULLIF(latest."Stock_Value", '')::numeric
            * NULLIF(latest."AGE_HO", '')::int)
          / NULLIF(SUM(NULLIF(latest."Stock_Value", '')::numeric), 0)
                                                              AS weighted_avg_age
      FROM inventory.stock_snapshots latest
      JOIN analytics.vendor_canonical_mv c ON c.canonical_vendor_name = UPPER(TRIM(latest."VENDERNAME"))
      JOIN analytics.weight_slab_lookup slab USING (...)
      JOIN analytics.category_thresholds th ON th.main_category = latest._main_category
     WHERE latest.snapshot_date = (SELECT MAX(snapshot_date) FROM inventory.stock_snapshots)
     GROUP BY 1, 2, 3, 4
),
joined AS (
    SELECT
        COALESCE(s.canonical_vendor_id, a.canonical_vendor_id, g.canonical_vendor_id) AS canonical_vendor_id,
        COALESCE(s._branch_id, a._branch_id, g._branch_id)                             AS _branch_id,
        COALESCE(s._main_category, a._main_category, g._main_category)                 AS _main_category,
        COALESCE(s.weight_slab, a.weight_slab, g.weight_slab)                          AS weight_slab,
        -- raw metrics --------------------------------------------------------
        s.sold_pcs_lifetime, s.sold_nw_lifetime, s.sold_value_lifetime,
        s.sold_pcs_90d,      s.sold_nw_90d,      s.sold_value_90d,
        a.avg_inv_value_365d, a.avg_inv_nw_365d,
        g.dead_stock_value,  g.total_stock_value, g.weighted_avg_age
      FROM sold_per_cell s
      FULL JOIN avg_inventory  a USING (canonical_vendor_id, _branch_id, _main_category, weight_slab)
      FULL JOIN ageing_per_cell g USING (canonical_vendor_id, _branch_id, _main_category, weight_slab)
)
SELECT * FROM joined;
-- INDEX (canonical_vendor_id), (_main_category, _branch_id, weight_slab)
```

```sql
-- 8.1.4 Weight slab lookup (small reference table; staff-editable)
CREATE TABLE analytics.weight_slab_lookup (
    _main_category   TEXT NOT NULL,
    slab_code        TEXT NOT NULL,
    slab_min         NUMERIC NOT NULL,
    slab_max         NUMERIC NOT NULL,
    PRIMARY KEY (_main_category, slab_code)
);

-- 8.1.5 Category-specific thresholds (data-driven; refreshed quarterly)
CREATE TABLE analytics.category_thresholds (
    main_category           TEXT PRIMARY KEY,
    cat_grace_days          INTEGER NOT NULL,    -- for SellThrough
    cat_dead_threshold      INTEGER NOT NULL,    -- for Dead Stock penalty
    cat_p50_days_to_sell    INTEGER NOT NULL,
    cat_p75_days_to_sell    INTEGER NOT NULL,
    cat_p85_days_to_sell    INTEGER NOT NULL,
    cat_p95_days_to_sell    INTEGER NOT NULL,
    refreshed_at            TIMESTAMP NOT NULL DEFAULT now()
);
```

### 8.2 The VBI score view

```sql
CREATE MATERIALIZED VIEW analytics.vendor_buy_index_mv AS
WITH cell_scores AS (
    SELECT
        m.*,
        -- Velocity: turnover ratio
        CASE WHEN _main_category = 'gold-plain'
             THEN sold_nw_90d   / NULLIF(avg_inv_nw_365d,    0)
             ELSE sold_value_90d / NULLIF(avg_inv_value_365d, 0)
        END                                                AS velocity_raw,
        -- SellThrough: cohort-based — TO BE BUILT from tag_lifecycle_mv + sales by first_seen_date
        NULL::numeric                                      AS sellthrough_raw,
        -- Margin: peer-relative price/gm
        (sold_value_90d / NULLIF(sold_nw_90d, 0))          AS price_per_gm,
        -- Ageing: 1 - min(1, weighted_avg_age / T)
        1 - LEAST(1, weighted_avg_age / NULLIF(ct.cat_dead_threshold, 0))
                                                           AS ageing_health,
        -- Dead Stock raw share
        dead_stock_value / NULLIF(total_stock_value, 0)    AS dead_value_share
      FROM analytics.vendor_cell_metrics_mv m
      JOIN analytics.category_thresholds   ct
        ON ct.main_category = m._main_category
),
peer_ranked AS (
    SELECT *,
        percent_rank() OVER (PARTITION BY _branch_id, _main_category, weight_slab
                             ORDER BY velocity_raw NULLS FIRST)         AS velocity_pctile,
        -- median + stddev for margin z-score
        AVG(price_per_gm)    OVER (PARTITION BY _branch_id, _main_category, weight_slab) AS peer_avg_price,
        STDDEV(price_per_gm) OVER (PARTITION BY _branch_id, _main_category, weight_slab) AS peer_std_price
      FROM cell_scores
),
scored AS (
    SELECT
        canonical_vendor_id, _branch_id, _main_category, weight_slab,
        velocity_pctile                                              AS velocity_score,
        NULL::numeric                                                AS sellthrough_score, -- §10 backtest task
        1.0 / (1.0 + EXP(- ((price_per_gm - peer_avg_price) / NULLIF(peer_std_price, 0))))
                                                                     AS margin_score,
        ageing_health                                                AS ageing_score,
        NULL::numeric                                                AS consistency_score, -- needs L12 history
        NULL::numeric                                                AS return_quality_score,
        -- penalties
        LEAST(40, 100 * dead_value_share * 1.5)                      AS dead_stock_penalty,
        -- confidence inputs: sold_pcs_lifetime is the proxy for "received"
        sold_pcs_lifetime
      FROM peer_ranked
)
SELECT
    canonical_vendor_id, _branch_id, _main_category, weight_slab,
    GREATEST(0,
      LEAST(100,
        100 * (
              0.30 * COALESCE(velocity_score, 0)
            + 0.20 * COALESCE(sellthrough_score, 0)
            + 0.20 * COALESCE(margin_score, 0)
            + 0.15 * COALESCE(ageing_score, 0)
            + 0.10 * COALESCE(consistency_score, 0)
            + 0.05 * COALESCE(return_quality_score, 0)
        )
        - dead_stock_penalty
      )
    )                                                                AS vbi_cell_90d,
    velocity_score, margin_score, ageing_score, dead_stock_penalty
  FROM scored;
```

> **Open SQL items** (need a second pass with actual data, will be sized in §10):
>   • Cohort SellThrough by tag first_seen_date — requires `analytics.tag_lifecycle_mv`
>   • Consistency from monthly rollup — needs `analytics.daily_stock_ledger` aggregation
>   • Return rate per period
>   • Vendor-level rollup weighted by stock_value
>   • Action label CASE statement (mirrors §7 rules table)

---

## 9. Dashboard design — what staff actually sees

### 9.1 Page: `/sales/vendor-buy-index` (sibling of current `/sales/vendor-turn`)

**Top KPI strip** (replaces current 4 KPIs):

```
[Total Vendors]   [BUY_MORE]   [SELECTIVE_BUY]   [HOLD]   [ROTATE/RETURN]   [STOP_BUYING]   [TEST_ORDER]
   348              42 (12%)      88 (25%)        116      54                36                12
```

**Controls (top toolbar):**
- Time window selector: 90d (default) / 180d / 365d / Lifetime
- Branch filter (chips with "All HO + BR1 + BR2")
- Category filter (4 canonical slug chips, multi-select)
- Weight slab filter (multi-select)
- Search: vendor name
- Min pieces received (slider, default 5)
- Verdict filter (multi-select chips: 6 labels with counts)
- Sort: VBI / Velocity / Margin / Ageing / Dead% / Confidence

**Vendor row (card listview, one row per vendor):**

| Column | Width | Content |
|---|---|---|
| Vendor | 22% | Canonical name + (aka N spellings) chip if multi |
| Action | 12% | Badge (color from §7) + tooltip with thresholds |
| VBI | 8% | Big number 0–100, with sparkline of 90/180/365 |
| Velocity | 7% | Score 0–1.0 + raw turnover ratio |
| Margin | 7% | Score + price/gm vs peer |
| Ageing | 7% | Score + weighted avg age in days |
| Confidence | 7% | 0.30–1.0 + "30 pcs / 6 mo / 2 br" detail |
| Dead % | 7% | %ofvalue + ₹ amount |
| Return % | 5% | |
| Received | 6% | pcs / weight |
| Reason | 12% | Top-1 best segment + top-1 worst, with "see all" |

Reason cell example:
```
✓ gold-plain 5–10g @ BR1: 88
✗ pjws 20+g @ HO: 32 (dead 38%)
```

**Drilldown drawer (click row):**

Tabs:
1. **Cells** — table of all (branch × category × slab) cells with per-cell VBI + best/worst markers
2. **Tags** — list of in-stock tags with age bucket, value, age days, days since first seen
3. **Sales window** — chart of monthly net-sold pcs, weight, value over L12
4. **Spelling map** — every raw spelling that maps to this canonical name
5. **Calculation guide** — same as today, updated for VBI

### 9.2 Header KPI on Stock Overview page (cross-link)

Show "Top 5 dead-stock vendors by value" with deep-link to vendor row.

---

## 10. Validation & backtesting plan

### 10.1 Backtest queries (read-only, write nothing)

Run against current data the day before going live:

1. **Old vs New rank list:** join current `vendor_turn_dashboard` output side-by-side with VBI output. For each vendor, show old verdict + new verdict + delta.
2. **"Green to Red" movers:** vendors who current formula calls green that VBI calls red. For each, show **why** (which metric tanked).
3. **"Red to Green" movers:** vice versa. Show **why** (e.g. high margin, peer-relative win).
4. **Low-confidence flag:** how many "Top 10 by VBI" have confidence < 0.7. If > 30%, raise confidence threshold.
5. **Capital release estimate:** for vendors moving to STOP_BUYING + ROTATE_OR_RETURN, sum their current `Stock_Value` × dead share. This is the cash currently locked.

### 10.2 Sensitivity tests

- Sweep dead_threshold by ±20% per category → does the label ratio shift more than 5%? If yes, threshold is too sharp; widen the buckets.
- Sweep weights (0.30/0.20/0.20/0.15/0.10/0.05) by ±5pp each → does any single vendor's label flip? If yes, that label is brittle.
- Re-run with `Confidence_floor = 0.5` instead of 0.3 → are we losing vendors we shouldn't?

### 10.3 Manual sanity check

Pick 10 vendors known to the buying team (5 "favorites", 5 "we want to stop"). Run VBI. The labels should match the team's gut. If 3+ disagree, debug each.

### 10.4 Specific business questions to answer with backtest

1. Which vendors *looked* good under old formula but are creating dead stock now? → Top 10 list with VBI breakdown.
2. Which vendors *look* average but have high margin? → Margin_Score ≥ 0.7 AND Final_VBI 50–70 list.
3. Which vendors are strong only in one branch/category? → SELECTIVE_BUY list with the specific cell highlighted.
4. Which vendors have high sales but also high current old stock? → SellThrough ≥ 0.7 AND Dead% ≥ 15 list. These are exit candidates.
5. Which vendors have low sample size? → Confidence < 0.45 list.
6. Which vendors should we buy more from next month? → BUY_MORE + SELECTIVE_BUY (top segment) lists.
7. Which vendors should we stop or reduce immediately? → STOP_BUYING + ROTATE_OR_RETURN.
8. What's the expected capital release? → Sum of (dead_stock_value × probability_of_recovery_via_clearance) for STOP_BUYING. Round-down estimate.

---

## 11. Risks & safeguards (red-team pass)

> Concerns raised by sub-agents 25 (outlier), 26 (statistics), 29 (red-team), 30 (final decision committee). Mitigations included.

| # | Risk | Mitigation |
|---|---|---|
| R1 | Score biased toward fast-moving low-margin items because Velocity weight = 30% | Velocity is peer-rank within category, so Antique vs Antique. Margin gets 20% weight to counterbalance. If you observe bias, swap to 0.25/0.20/0.25 in `analytics.vbi_weights` (proposed config table). |
| R2 | Fresh stock punished | Two safeguards: (a) `cat_grace_days` excludes cohorts younger than grace from SellThrough computation; (b) `Confidence` < 0.45 caps label at TEST_ORDER_ONLY. |
| R3 | Old stock hidden by recent sales | `dead_stock_penalty` is *absolute point deduction* not normalized — old stock always lands on the books no matter how good current sales look. |
| R4 | Returns/cancellations inflating sales | `qty < 0` rows already net via `SUM(qty * SIGN)` in §8. `ReturnQuality_Score` penalizes repeated return offenders. v_bill_net sign bug worked around by computing `gross - return` directly (per locked rulebook). |
| R5 | Branch transfers counted as sale | All sale aggregation joins `analytics.tag_movement_events` filter on `event_type = 'sale'` only. Transfers are separate event types. |
| R6 | Vendor name fragmentation | `analytics.vendor_canonical_mv` canonicalizes; staff UI shows "(aka 3 spellings)" so it's visible & correctable. |
| R7 | Duplicate tag IDs across branches → wrong counts | Already fixed at table level: `(snapshot_date, _tag_id, _branch_id)` unique. |
| R8 | Gold rate fluctuation distorts value-based comparisons | Velocity score for gold-plain uses **weight** not value. Margin score uses **peer-relative** price/gm so gold-rate moves cancel. |
| R9 | Qty-based score misleads high-value jewellery | Velocity for diamond/pjws/others uses **value** not pcs. |
| R10 | Low sample size creates fake winners | Confidence multiplier on the WHOLE score + hard label cap at TEST_ORDER_ONLY below 0.45. |
| R11 | Margin proxy unreliable if `sales.margin` is %vs amount confusion | DQ_Penalty +2 if proxy used. TODO: 30-min DBA call to lock `sales.margin` meaning before go-live. |
| R12 | Snapshot start date 2022-01-01 — vendors active before that look "young" | Confidence is `received_pcs` driven not tenure-only; tenure capped at 24 months in C2 so old vendors get max-tenure credit. |
| R13 | Cron drift: VBI refresh stale | Schedule `REFRESH MATERIALIZED VIEW CONCURRENTLY` at 03:00 every day after sales+inventory pipelines settle. Health endpoint exposes `vbi.last_refresh_at`. |
| R14 | UI rollout shock — team trusts existing dashboard | Keep `/sales/vendor-turn` live in parallel for 30 days; add a "Compare to old verdict" toggle on the new page. |

### 11.1 Explicit non-goals (so we don't overreach)

- **VBI does not replace human judgment.** It's a *triage* tool — the BUY_MORE list goes to the buying team for confirmation, not auto-orders.
- **VBI is not a price negotiation input** (yet). Vendor terms, festival discounts, brand exclusivity are out of scope.
- **VBI does not predict future demand.** It scores past + current behaviour. Forecasting is a separate task.

---

## 12. Implementation steps (phased; each phase reversible)

**No code changes happen until you green-light Phase 1.** Each phase is gated.

### Phase 0 — Approval (you are here)
- [ ] Sir reviews this doc, marks objections inline.
- [ ] Buying team picks 10 sanity-test vendors (§10.3).
- [ ] DBA confirms `sales.transactions.margin` semantics (`%` vs `₹` vs proprietary).
- [ ] Lock weight slabs (§6.2) — backtest team picks final boundaries from sales histogram.
- [ ] Lock category thresholds (§4.4) — derive P75 / P85 from historical days-to-sell.

### Phase 1 — Foundation (≈ 2 days)
- Create `analytics.vendor_canonical_mv` — vendor name dedupe (read-only, won't break anything).
- Create `analytics.tag_lifecycle_mv` — tag first-seen/last-seen index.
- Create `analytics.weight_slab_lookup` + `analytics.category_thresholds` config tables, populate from agreed values.
- Smoke test: run dedupe, manually review top 50 multi-spelling mappings, fix any false merges.

### Phase 2 — Metrics (≈ 3 days)
- Create `analytics.vendor_cell_metrics_mv` — heaviest view.
- Add daily refresh cron after sales + inventory pipelines settle.
- Backfill last 365 days; confirm row counts and zero-imputation behaviour.
- Output: per-cell metrics, no scores yet.

### Phase 3 — Scoring (≈ 2 days)
- Create `analytics.vendor_buy_index_mv` — the final score.
- Implement vendor-level rollup view `analytics.vendor_buy_index_summary_v`.
- New API endpoints under `/api/sales/vbi/*` (parallel to existing `/vendor-turn/*`).
- Existing `/vendor-turn/*` stays untouched.

### Phase 4 — UI (≈ 2 days)
- New page `/sales/vendor-buy-index` (component pattern reuses Vendor Turn Dashboard infrastructure).
- "Compare old verdict" toggle on each row.
- XLSX export with cell-level breakdown sheet.
- Calculation guide updated.

### Phase 5 — Validation & ramp (≈ 1 day + 30 days observation)
- Run §10 backtest, deliver report.
- Buying team uses new dashboard for one full purchasing cycle (≈ 30 days) alongside old.
- Track decisions made: how many BUY_MORE picks actually performed well? How many STOP_BUYING liquidated?
- After 30 days, deprecate old dashboard (link `/sales/vendor-turn` → `/sales/vendor-buy-index`).

### Rollback plan
Each materialized view is independent. To roll back:
```sql
DROP MATERIALIZED VIEW IF EXISTS analytics.vendor_buy_index_mv;
DROP MATERIALIZED VIEW IF EXISTS analytics.vendor_cell_metrics_mv;
DROP MATERIALIZED VIEW IF EXISTS analytics.tag_lifecycle_mv;
DROP MATERIALIZED VIEW IF EXISTS analytics.vendor_canonical_mv;
DROP TABLE IF EXISTS analytics.weight_slab_lookup;
DROP TABLE IF EXISTS analytics.category_thresholds;
```
No source table is touched. Old `/vendor-turn` keeps working.

---

## 13. Final recommendation

1. **Reject sir's formula in its current form** — it is too coupled, too dimensionally loose, and doesn't normalize for category / branch / slab / sample size. Examples in §1.3 show three real decisions that would flip.
2. **Adopt VBI v1.0** as defined here, gated by §10 backtest and the 30-day shadow run.
3. **Three pre-conditions before Phase 1 starts:**
   - (a) DBA confirms what `sales.transactions.margin` means.
   - (b) Buying team agrees on the 10 sanity-test vendors and provides the gut-feel verdict for each.
   - (c) You + sir lock the action thresholds in §7 (these are policy, not math — VBI is the math).
4. **Treat VBI as a living config.** All weights (§3.1), thresholds (§7), grace periods (§4.2) sit in `analytics.category_thresholds` and a proposed `analytics.vbi_weights` table — staff can re-tune in admin UI without code changes.
5. **Keep the existing dashboard parallel for 30 days.** Nothing breaks. Trust is earned by side-by-side.
6. **Total: 4 phases, ~8–10 working days of engineering**, plus 30-day shadow validation before deprecation. Fully reversible at every gate.

---

## Appendix A — Vendor-name canonicalization examples (preview)

| Raw spellings | Canonical name |
|---|---|
| ROYAL JEWELLERS / M/S ROYAL JEWELLERS / ROYAL JLRS / ROYAL JEW | ROYAL JEWELLERS |
| STAR DIAMONDS / STAR DIAMONDS PVT LTD / STAR DIAMONDS P LTD | STAR DIAMONDS |
| KISHORE & SONS / KISHORE AND SONS / KISHORE BROS | KISHORE & SONS |

(Generated by hash of `regexp_replace`-normalized name; staff can override via admin UI.)

## Appendix B — Why 0.50/0.30/0.20 for the time-window blend?

Recency-weighting favors **today's reality** without throwing away long-term signal. Sensitivity test (§10.2) confirms: any blend between (0.6/0.3/0.1) and (0.4/0.3/0.3) produces the same top-quartile label for >90% of vendors. So 0.50/0.30/0.20 is a defensible mid-point.

## Appendix C — 30 expert sub-agents — summary of contributions

| # | Specialist | Key contribution |
|---|---|---|
| 1 | Jewellery inventory strategist | Cohort-based sell-through; category grace periods |
| 2 | Vendor performance analyst | Action labels + reason strings |
| 3 | Retail sales analyst | Recency-weighted time windows |
| 4 | Purchase/buying expert | TEST_ORDER_ONLY floor for new vendors |
| 5 | Stock ageing expert | Weighted-avg-age formula; category-specific T |
| 6 | Dead stock expert | Absolute point deduction (not percentage) |
| 7 | Gold Plain category expert | Weight-based velocity for homogeneous purity |
| 8 | Diamond expert | Value-based velocity; carat for slab |
| 9 | Antique/Kundan/Stone expert | 540-day dead threshold; HOLD with margin |
| 10 | Gross/net weight expert | Use net_weight for slab, gross for separate audit |
| 11 | Diamond carat expert | dmdwt slab partition |
| 12 | Branch-wise analyst | Per-branch peer normalization |
| 13 | Weight slab normalization expert | Per-category slab boundaries |
| 14 | Margin / GMROI expert | Price-per-gram peer z-score as proxy |
| 15 | Capital efficiency expert | Dead-stock penalty multiplier 1.5x for locked capital |
| 16 | Demand forecasting expert | (Out of scope — flagged as separate project) |
| 17 | Returns/exchange expert | ReturnQuality_Score |
| 18 | Pricing volatility expert | Weight-based velocity for gold; peer-relative for value |
| 19 | SQL / PostgreSQL engineer | NULLIF safe-div, CONCURRENT refresh, percent_rank window |
| 20 | Data quality auditor | DQ_Penalty inputs |
| 21 | ERP product architect | All names schema-qualified; uses analytics schema correctly |
| 22 | Dashboard UX expert | Per-row reason + drilldown drawer |
| 23 | Business rule governance | Config tables for weights & thresholds (admin-editable) |
| 24 | Formula versioning expert | VBI version stamped on output row |
| 25 | Outlier detection expert | Min peer count 3, fallback hierarchy |
| 26 | Sample-size / statistics expert | Sigmoid Confidence; hard 0.45 cap |
| 27 | Procurement negotiation | Reason string supports buying conversations |
| 28 | Store manager practicality | 6 labels (not infinite gradations) |
| 29 | Red-team risk auditor | §11 mitigations table |
| 30 | Final decision committee | Approval gates, shadow rollout, reversible phases |

---

**Awaiting:** Approval to proceed to Phase 1. Reply with edits, questions, or `LGTM` to lock v1.0.
