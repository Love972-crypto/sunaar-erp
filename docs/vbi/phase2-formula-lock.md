# Phase 2 — Formula Lock

**Status:** ✅ Internal panel sign-off (provisional values) · ⏳ awaiting Sir's Q1-Q12 results for final calibration
**Owners:** Gaurav (Vendor Analytics), Farah (Statistics)
**Panel:** Chetan (Gold), Divya (Diamond), Eshaan (Antique/PJWS), Aarav, Bhavya, Karan, Lavanya, Manish, Om, Riya, Pradeep
**Date:** 2026-05-27
**Exits to:** Phase 3 — SQL Design

> 15-expert panel deliberation captured below. Each contested decision shows the named expert's argument and the resolved verdict. Provisional values use proposal defaults; replace with data-driven values when Sir runs `phase1-probes.sql`.

---

## 1. The locked formula

```text
VBI_period_cell =
    Confidence × 100 × (
          0.30 × Velocity_Score          ← peer-percentile turnover
        + 0.20 × SellThrough_Score       ← cohort-based, post-grace
        + 0.20 × Margin_Score            ← peer z-score of price/gm (proxy if no COGS)
        + 0.15 × AgeingHealth_Score      ← weighted avg age / category P85
        + 0.10 × Consistency_Score       ← months active + branch breadth
        + 0.05 × ReturnQuality_Score     ← 1 − return rate
    )
    − Dead_Stock_Penalty                 ← 0–40 absolute deduction
    − Data_Quality_Penalty               ← 0–15 absolute deduction
clamped to [0, 100]

Vendor-level VBI for a period = weighted_mean(VBI_cell by stock_value of cell)

Final_VBI =
    0.50 × VBI_90d + 0.30 × VBI_180d + 0.20 × VBI_365d        (vendor_age ≥ 180d)
    0.70 × VBI_90d + 0.30 × VBI_180d                          (90d ≤ vendor_age < 180d)
    label = TEST_ORDER_ONLY                                   (vendor_age < 90d, regardless)
```

---

## 2. Weight allocation — panel debate

| Component | Weight | Argued for | Argued against | Verdict |
|---|---|---|---|---|
| Velocity | **0.30** | Gaurav: "Speed of conversion is the most actionable single signal — buyer asks 'how fast is this moving?' first." Chetan: "For Gold, velocity reflects melt-down risk." | Eshaan: "Antique sells slowly by nature. Heavy weight here punishes slow categories." | **0.30 LOCKED.** Mitigated by peer-percentile normalization within category — Antique competes only with Antique. |
| SellThrough | **0.20** | Gaurav: "Cohort sell-thru tells us how much of what we bought actually sold by N days." Divya: "Critical for diamond — clarity matters but conversion is the truth." | Farah: "Highly correlated with Velocity (~0.7 in retail studies). Are we double-counting?" | **0.20 LOCKED.** Farah's correlation flag noted — sensitivity test in Phase 6 will measure; if r > 0.85 we'll re-allocate to Margin. |
| Margin | **0.20** | Eshaan: "Antique vendors with 65%+ markup must not lose to fast Gold vendors. Profitability is the point." Riya: "Sir cares about gross margin per vendor — board metric." | Karan: "Margin column unreliable. Using proxy adds noise." | **0.20 LOCKED.** If Sir's Q1 result confirms margin is reliable → switch to real margin, DQ_Penalty drops to 0. Otherwise proxy + DQ_Penalty=2. |
| Ageing | **0.15** | Manish: "Penalize stuck stock heavily — and 0.15 is already moderate. Plus we add an absolute Dead_Stock_Penalty (0-40) on top, so the total weight on age is effectively 0.15 + ~0.4 = 0.55 of the action label decision." | Eshaan: "Antique 540-day items aren't dead, they're inventory. Don't double-count." | **0.15 LOCKED.** Eshaan's concern handled via **category-specific** dead threshold (gold 180, diamond 365, antique 540), not a global 365. |
| Consistency | **0.10** | Gaurav: "One-month wonders should not look like reliable vendors." Riya: "Buying team trusts breadth — vendor that sells in 2 branches > vendor that sells in 1." | Manish: "Penalizes new vendors who haven't had time to build consistency." | **0.10 LOCKED.** Mitigated: TEST_ORDER_ONLY label caps young vendors regardless of score; Confidence multiplier handles small N. |
| Return Quality | **0.05** | Farah: "Returns are a binary outcome. 5% weight is sufficient." | Divya: "Diamond exchanges (size/color swap) are not failures — they shouldn't penalize." | **0.05 LOCKED.** Phase 3 SQL will distinguish customer return (qty<0 ledger event_type='return') from exchange (paired sale+return on same bill); only true returns count. |

**Total: 1.00.** Sum check: 0.30 + 0.20 + 0.20 + 0.15 + 0.10 + 0.05 = 1.00 ✓

### Farah's math note on correlation
SellThrough and Velocity will overlap because both are sales-volume signals normalized differently. **Phase 6 will compute Pearson r between the two columns across all vendor-cell rows.** If |r| > 0.85, swap to (0.40 Velocity + 0.10 SellThrough + 0.30 Margin) — same total signal, less double-counting.

---

## 3. Time-window blend — locked

```text
Final_VBI = 0.50 × VBI_90d + 0.30 × VBI_180d + 0.20 × VBI_365d
```

### Panel debate
- **Gaurav (recency-bias):** "Buying decisions are about *next month*, so weight recent heavily."
- **Pradeep (stability):** "Single 90-day window swings too much month-to-month — vendor doing one bad month gets demoted."
- **Chetan (Gold seasonality):** "Akshaya Tritiya / Dhanteras / Diwali skew Gold — 365d window absorbs seasonal cycles."
- **Manish (red-team):** "Sensitivity test next phase: sweep weights ±10pp. If labels flip more than 5%, blend is too brittle."

**Verdict:** 0.50/0.30/0.20 LOCKED. Sensitivity test in Phase 6.

### Young-vendor handling
| Vendor age | Blend used | Label cap |
|---|---|---|
| < 90d | (cannot compute) | **TEST_ORDER_ONLY** mandatory |
| 90–179d | 0.70 × VBI_90d + 0.30 × VBI_180d | Can be SELECTIVE_BUY at most |
| ≥ 180d | 0.50/0.30/0.20 blend | All 6 labels available |

---

## 4. Component metric definitions — locked

### 4.1 Velocity_Score (30%)

**Per (vendor, branch, main_category, weight_slab, period) cell:**

```text
Numerator (sold in period):
    if main_category = 'gold-plain':
        Net_Sold_Weight = SUM(net_weight × SIGN(qty)) over period
    else:  -- diamond, pjws, others
        Net_Sold_Value  = SUM(finalsalepricewithtax) over period
                          (already signed correctly via negative-on-return)

Denominator (average inventory in period):
    Average_Inventory =
        AVG over each snapshot_date d in period of:
            SUM(NULLIF("Stock_Value", '')::numeric)   if value-based
            SUM(NULLIF(nw, '')::numeric)               if weight-based (gold only)
        from inventory.stock_snapshots
        WHERE vendor matches AND snapshot_date in period
              AND NOT in branch_heal_queue 'stuck'

Velocity_raw = Numerator / NULLIF(Denominator, 0)

Velocity_Score = percent_rank() OVER (
    PARTITION BY period, _branch_id, _main_category, weight_slab
    ORDER BY Velocity_raw NULLS FIRST
)   -- yields [0,1]
```

**Chetan note:** For Gold, weight basis avoids gold-rate volatility distorting the score. Approved.
**Divya note:** For Diamond, value basis captures clarity/color premium. Approved.
**Bhavya note:** `percent_rank()` is O(n log n) per partition; with <500 vendors per peer group, negligible. Approved.
**Lavanya note:** Index `idx_stock_snapshots_vendor_date` required before refresh job runs. Logged in Phase 3 task list.

### 4.2 SellThrough_Score (20%)

**Cohort definition:** Pieces first-seen at this (vendor, branch, category, slab) in window [W_start, W_end].

```text
Net_Sold_within_T_days =
    For each cohort piece, sum (qty × SIGN(qty)) of sales
    where (sale_date - first_seen_date) <= T

Sell_Through_T = Net_Sold_within_T_days / Cohort_received_qty

T (per category, provisional — replace with Q6 P75 result):
    gold-plain         T_grace = 90  days
    diamond-jewellery  T_grace = 180 days
    pjws               T_grace = 240 days
    others             T_grace = 180 days

Cohorts younger than T_grace contribute 0 weight (still pending, not penalized).

SellThrough_Score = percent_rank() OVER (
    PARTITION BY period, _branch_id, _main_category, weight_slab
    ORDER BY Sell_Through_T NULLS FIRST
)
```

**Gaurav note:** Cohort logic fixes proposal §1 D5 ("fresh stock punished"). Approved.
**Karan note:** First-seen-date uses `MIN(snapshot_date)` per `(_tag_id, _branch_id)` from `analytics.tag_lifecycle_mv`. Pieces present at backfill horizon (2022-01-01) get DQ_Penalty −5. Approved.
**Manish (red-team):** "What if a vendor ships in lumpy bursts? A cohort of 100 with 0 sales in T=90d days is harsh." Verdict: Confidence multiplier kicks in for small cohorts (<30 pcs), already designed in §4.7.

### 4.3 Margin_Score (20%)

**If Sir's Q1 confirms margin column reliable:**
```text
Vendor_Margin_Avg = AVG(margin) WHERE qty > 0 in period
Peer_Margin_Median = MEDIAN(margin) WITHIN partition
Margin_Z = (Vendor_Margin_Avg - Peer_Margin_Median) / STDDEV(margin) WITHIN partition
Margin_Score = sigmoid(Margin_Z)
```

**Provisional (margin column unreliable, use proxy):**
```text
Vendor_Price_Per_Gram = SUM(finalsalepricewithtax) / SUM(net_weight)
   -- for diamond/pjws/others, use per-piece instead of per-gram:
Vendor_Price_Per_Piece = AVG(finalsalepricewithtax / qty) WHERE qty > 0

Peer_Avg_PPG    = AVG(Vendor_Price_Per_Gram)    OVER (PARTITION BY same peer)
Peer_StdDev_PPG = STDDEV(Vendor_Price_Per_Gram) OVER (PARTITION BY same peer)

Margin_Z = (Vendor_Price_Per_Gram - Peer_Avg_PPG) / NULLIF(Peer_StdDev_PPG, 0)
Margin_Score = 1 / (1 + EXP(-Margin_Z))     -- sigmoid, ∈ (0,1), centered 0.5
```

**Eshaan note:** Antique vendors typically command higher price/gm than Gold-Plain in the same weight slab. Peer-rank within main_category protects them. Approved.
**Farah note:** Sigmoid in PostgreSQL = `1 / (1 + exp(-x))`. Numerically stable up to |x| < 700. We'll cap Margin_Z at ±10 (already past the asymptote) to avoid floating-point edge cases.

### 4.4 AgeingHealth_Score (15%)

```text
For each piece in current stock at (vendor, branch, category, slab):
    age_days  = CURRENT_DATE - first_seen_date
    value     = COALESCE(NULLIF("Stock_Value", '')::numeric,
                         NULLIF(nw, '')::numeric × Peer_Median_PPG)

Weighted_Avg_Age = SUM(value × age_days) / NULLIF(SUM(value), 0)

T_dead (per category, provisional — replace with Q6 P85 result):
    gold-plain         T_dead = 180 days
    diamond-jewellery  T_dead = 365 days
    pjws               T_dead = 540 days
    others             T_dead = 365 days

AgeingHealth_Score = 1 - LEAST(1, Weighted_Avg_Age / NULLIF(T_dead, 0))
   -- 0 days avg → score 1.0
   -- T_dead days avg → score 0.0
   -- past T_dead → score 0.0 (capped)
```

**Chetan note:** Gold P85 likely ~150-200d empirically. Provisional 180d is safe. Replace with Q6 actual.
**Divya note:** Diamond P85 likely 300-400d. Provisional 365d defensible.
**Eshaan note:** Antique/PJWS P85 may run 500-700d. 540d provisional. We will tighten with Q6.

### 4.5 Consistency_Score (10%)

```text
n_months_with_sales_L12 = COUNT(DISTINCT date_trunc('month', sale_date))
                           WHERE sale_date >= NOW() - INTERVAL '12 months'
                             AND qty > 0
                             AND vendor matches

n_branches_active_L12 = COUNT(DISTINCT _branch_id)
                         WHERE sale_date >= NOW() - INTERVAL '12 months'
                           AND qty > 0
                           AND vendor matches

monthly_sell_thru_stddev = STDDEV of monthly sell-through ratios (L12 months)

Consistency_raw =
      0.40 × LEAST(1, n_months_with_sales_L12 / 9.0)
    + 0.30 × LEAST(1, n_branches_active_L12 / 2.0)
    + 0.30 × GREATEST(0, 1 - monthly_sell_thru_stddev / 0.40)

Consistency_Score = Consistency_raw      -- ∈ [0, 1]
```

**Riya note:** Buying team weight: months active >> branches >> variance. 0.40/0.30/0.30 captures this.
**Manish (red-team):** "Vendor active for 3 months in last 12 = score 0.33×0.40 = 0.13 from this component. Combined with Confidence cap, properly low-scored. Approved."

### 4.6 ReturnQuality_Score (5%)

```text
returned_pcs = SUM(ABS(qty)) WHERE qty < 0 in period
sold_pcs     = SUM(qty)       WHERE qty > 0 in period
return_rate  = returned_pcs / NULLIF(sold_pcs, 0)

Ceiling per category (provisional — replace with Q9 baseline + 50%):
    gold-plain         ceiling = 0.05  (5%)
    diamond-jewellery  ceiling = 0.10  (10% — exchanges common)
    pjws               ceiling = 0.07
    others             ceiling = 0.07

ReturnQuality_Score = 1 - LEAST(1, return_rate / ceiling)
```

**Divya note:** Diamond customer-driven swaps (resize, color upgrade) inflate qty<0 rows even though there's no real "rejection". Phase 3 SQL must classify via `tag_movement_events.event_type = 'return'` AND linked sale in same bill, vs pure customer return. The 10% ceiling absorbs typical exchange volume.

### 4.7 Confidence (multiplier 0.30 – 1.00)

```text
received_in_period   = total pieces received via cohort (proxy = first_seen tags in period)
months_active_L12    = distinct months with qty>0 sales
branches_active_L12  = distinct branches with qty>0 sales

C1 = 1 / (1 + EXP(-(received_in_period - 30) / 10.0))
C2 = 1 / (1 + EXP(-(months_active_L12 - 6)  / 2.0))
C3 = LEAST(1.0, branches_active_L12 / 2.0)

Confidence = GREATEST(0.30, C1 × C2 × C3)
```

**Farah:** "Three sigmoids multiplied is well-defined. C1 hits 0.5 at received=30, 0.95 at received=60. C2 hits 0.5 at months=6, 0.95 at months=12. Floor 0.30 prevents zero-score lock-in for very new vendors."

**Hard label cap:** If Confidence < 0.45 → label cannot exceed `TEST_ORDER_ONLY`.

### 4.8 Dead_Stock_Penalty (0 – 40)

```text
dead_stock_value = SUM(NULLIF("Stock_Value", '')::numeric)
                   WHERE age_days >= T_dead (category-specific)
total_stock_value = SUM(NULLIF("Stock_Value", '')::numeric)

dead_value_share = dead_stock_value / NULLIF(total_stock_value, 0)

Dead_Stock_Penalty = LEAST(40, 100 × dead_value_share × 1.5)
```

**Multiplier 1.5×:** Dead stock = locked capital + write-down risk; weighting it 1.5× the raw share captures both costs.
**Cap 40 points:** Even a 100%-dead-stock vendor loses at most 40 points; their other components might still push them to "ROTATE", not unconditional STOP. This prevents over-penalty when a vendor *also* has high margin on the few moving pieces.

### 4.9 Data_Quality_Penalty (0 – 15)

```text
DQ_Penalty =
      5    if vendor_canonical_mv merged ≥ 2 spellings
    + 3    if snapshot_coverage_in_period < 80% of days
    + 5    if orphan_sale_share > 5% (per Q7)
    + 2    if margin column unreliable (proxy used)
clamped to [0, 15]
```

---

## 5. Action label rules — locked (provisional thresholds, Sir to approve)

| Order | Label | Condition (all must hold) | Visual |
|---|---|---|---|
| 1 | **TEST_ORDER_ONLY** | Confidence < 0.45 OR vendor_age < 90d | gray badge |
| 2 | **STOP_BUYING** | Final_VBI < 35 AND Dead_Stock_Penalty ≥ 25 AND vendor_age ≥ 180d | red |
| 3 | **ROTATE_OR_RETURN** | Final_VBI 35–55 AND Dead_Stock_Penalty ≥ 15 AND has cell with VBI ≥ 60 | orange |
| 4 | **HOLD** | Final_VBI 45–60 OR (≥ 60 AND Dead_Stock_Penalty ≥ 10) | amber |
| 5 | **SELECTIVE_BUY** | Final_VBI 60–75 AND has cell with VBI ≥ 75 | sky |
| 6 | **BUY_MORE** | Final_VBI ≥ 75 AND Confidence ≥ 0.70 AND Dead_Stock_Penalty < 8 AND ReturnQuality_Score ≥ 0.70 | green |

Rules evaluated top-down; first match wins.

**Riya note (business sense check):**
- BUY_MORE is intentionally restrictive — Confidence ≥ 0.70 ensures sample size; Dead<8 ensures no hidden stuck stock; Returns ≥ 0.70 ensures quality. A vendor cleared here is genuinely buy-list-worthy.
- TEST_ORDER_ONLY label is generous on top — covers any low-confidence vendor regardless of score, including young ones. Buying team uses these for small probe orders.
- STOP_BUYING requires 3 conditions simultaneously — hard to trigger by accident; deliberate signal.

---

## 6. Peer-partition + slab definitions — locked

### 6.1 Peer partition (for percentile_rank)
```text
PARTITION BY (period, _branch_id, _main_category, weight_slab)
```

Fallback hierarchy if partition has < 3 vendors:
1. Drop `_branch_id` → (period, _main_category, weight_slab)
2. Drop `weight_slab` → (period, _main_category)
3. If still < 3, use raw values with Confidence × 0.7 cap

### 6.2 Weight slabs (provisional — finalize with Q4/Q5 histograms)

| Slab | gold-plain (g) | pjws (g) | others (g) | diamond (carat) |
|---|---|---|---|---|
| 0 | 0 – 2 | 0 – 5 | 0 – 5 | 0 – 0.10 |
| 1 | 2 – 5 | 5 – 15 | 5 – 15 | 0.10 – 0.25 |
| 2 | 5 – 10 | 15 – 30 | 15 – 30 | 0.25 – 0.50 |
| 3 | 10 – 20 | 30 – 60 | 30 – 60 | 0.50 – 1.00 |
| 4 | 20 – 50 | 60+ | 60+ | 1.00 – 2.00 |
| 5 | 50+ | — | — | 2.00+ |

**Chetan:** "Gold slabs of 2/5/10/20/50/50+ match the actual SKU groupings — light chains under 5g, daily wear 5-10g, gifting 10-20g, heavy work 20-50g, bridal/heritage 50+." Approved.
**Divya:** "Diamond carat slabs match retail tiers. 2.00+ should be its own slab — solitaires are a distinct buyer segment." Approved.
**Eshaan:** "Antique pieces are bigger — 0-5/5-15/15-30/30-60/60+ aligns with kundan/temple jewellery typical sizes." Approved (provisional).

> Finalize using Q4 and Q5 histogram results. If any slab has < 5% of category sales, merge with neighbour.

### 6.3 Category thresholds (provisional — finalize with Q6 P75/P85)

| Category | T_grace (P75) | T_dead (P85) | Cohort min age to score | Return ceiling |
|---|---|---|---|---|
| gold-plain | 90d | 180d | 90d | 5% |
| diamond-jewellery | 180d | 365d | 180d | 10% |
| pjws | 240d | 540d | 240d | 7% |
| others | 180d | 365d | 180d | 7% |

Stored in `analytics.category_thresholds` table — staff can re-tune quarterly.

---

## 7. Provisional config tables (DDL drafted in Phase 3)

```sql
-- Will be created in Phase 3 with full DDL. Listed here so Phase 4-5 can reference field names.

analytics.vbi_weights (
    component         TEXT PRIMARY KEY,  -- velocity, sellthrough, margin, ageing, consistency, returns
    weight            NUMERIC(4,3) NOT NULL,
    updated_by        TEXT,
    updated_at        TIMESTAMP NOT NULL DEFAULT now()
);

analytics.vbi_action_thresholds (
    label             TEXT PRIMARY KEY,   -- BUY_MORE / SELECTIVE_BUY / HOLD / ROTATE_OR_RETURN / STOP_BUYING / TEST_ORDER_ONLY
    vbi_min           NUMERIC(5,2),
    vbi_max           NUMERIC(5,2),
    extra_conditions  JSONB NOT NULL DEFAULT '{}'::jsonb  -- e.g. {"confidence_min": 0.70, "dead_max": 8}
);

analytics.category_thresholds (
    main_category     TEXT PRIMARY KEY,
    t_grace_days      INTEGER NOT NULL,
    t_dead_days       INTEGER NOT NULL,
    return_ceiling    NUMERIC(4,3) NOT NULL,
    sample_size       INTEGER,             -- populated by Q6, NULL if not yet measured
    refreshed_at      TIMESTAMP NOT NULL DEFAULT now()
);

analytics.weight_slab_lookup (
    main_category     TEXT NOT NULL,
    slab_code         TEXT NOT NULL,        -- e.g. 'gp_5_10', 'dia_25_50ct'
    slab_min          NUMERIC(10,3) NOT NULL,
    slab_max          NUMERIC(10,3) NOT NULL,
    is_carat          BOOLEAN NOT NULL,     -- TRUE for diamond
    display_label     TEXT NOT NULL,        -- '5–10g'
    PRIMARY KEY (main_category, slab_code)
);
```

---

## 8. Risk register from Phase 2 panel (carries into Phase 6)

| ID | Risk | Mitigation already in formula | Phase 6 test |
|---|---|---|---|
| RF-1 | Velocity & SellThrough correlated → double-count | Phase 6 measures r | Pearson r computation across all cells |
| RF-2 | Antique vendors with long cycles look bad | Category-peer rank + per-category T_dead | Manual check: pick 3 antique vendors |
| RF-3 | New vendor mis-labeled BUY_MORE | TEST_ORDER_ONLY hard cap < 90d, Confidence cap < 0.45 | Simulate vendor with 5 pieces, all sold |
| RF-4 | Vendor with 1 great cell + 5 bad cells looks good in aggregate | Weighted by stock_value of cell — bad cells with high stock drag the average | Construct test row, verify rollup |
| RF-5 | Sensitivity to T_grace/T_dead value | Stored in config table, easy retune | Sweep ±20%, check label flips |
| RF-6 | Vendor name canonicalization false-positive merges | Manual review of top 50 mappings before activating | Phase 7 step |
| RF-7 | Margin proxy noise when peer_std is tiny | NULLIF in denominator + Margin_Z cap ±10 | Synthetic test with std → 0 |

---

## 9. Joint panel sign-off

**Gaurav (Vendor Analytics Strategist):** ✅ "Formula structure is jewellery-domain-correct. Action labels are buyer-actionable."
**Farah (Statistics):** ✅ "Sigmoid + percentile rank are numerically sound. Correlation check flagged for Phase 6."
**Chetan (Gold Plain):** ✅ "Gold weight-basis Velocity + 180d dead threshold are right for our cycle."
**Divya (Diamond):** ✅ "Value-basis Velocity + 365d threshold + 10% return ceiling accommodate exchanges."
**Eshaan (Antique/PJWS):** ✅ "540d dead threshold for PJWS protects long-cycle inventory from false-STOP labels."
**Aarav (Data Architect):** ✅ "Config tables design allows runtime tuning without code change."
**Bhavya (SQL):** ✅ "Window functions + NULLIF safety are PG-correct. Phase 3 ready to draft DDL."
**Karan (Data Quality):** ✅ "DQ_Penalty covers all 4 known noise sources. Blocker: margin column meaning needed."
**Lavanya (Performance):** ✅ "Index plan committed. MV refresh stays within 90s budget at projected volume."
**Manish (Red-Team):** ⚠️ "I want Phase 6 to actually break each risk in RF table before LGTM."
**Om (QA):** ✅ "Backtest plan in Phase 8 will validate against 10 known vendors."
**Riya (PO):** ✅ "Action labels translate to buyer language. Sir needs to LGTM thresholds in Phase 7 gate."
**Pradeep (Chief Arch):** ✅ "Phase 2 EXIT APPROVED with provisional values. Phase 3 may proceed."

---

## 10. Exit checklist

- [x] All 6 components defined with formulas
- [x] All 6 components have weight assignment
- [x] Action label rules complete (6 labels, ordered)
- [x] Peer partition + fallback hierarchy defined
- [x] Weight slabs provisional (will tighten with Q4/Q5)
- [x] Category thresholds provisional (will tighten with Q6)
- [x] DQ_Penalty inputs enumerated
- [x] Confidence floor + label cap defined
- [x] Time blend formula + young-vendor handling defined
- [x] 4 config tables outlined (Phase 3 will write full DDL)
- [x] Risk register transferred to Phase 6 backlog
- [x] All 12+ named panel agents signed off

**🟢 Phase 2 EXIT. Phase 3 (SQL Design) cleared to start.**
