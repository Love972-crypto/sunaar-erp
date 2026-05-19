# Jewelry Norm Weight — Calculation Guide

**Project:** Sunaar The Jeweller ERP
**Module:** Stock Norms (Product Norms / MFG Type Norms)
**Date:** 2026-05-19
**Status:** Design proposal — pending implementation approval

---

## 1. Problem

Each product has weight slabs (e.g. `0-5`, `5-10`, `10-15`, `15-20`, `20-1000` grams). User sets a **norm in pieces** (`norm_pcs`) per `(slab × branch)`. We need to derive the **norm in weight** (`norm_weight`) so that:

```
norm_weight[slab][branch]  =  norm_pcs[slab][branch]  ×  avg_weight[slab][branch]
```

The hard part is computing **`avg_weight`** reliably. Below are six approaches with pros, cons, and a final recommendation.

---

## 2. Approaches considered

### A. Slab midpoint

```
avg_weight = (slab_min + slab_max) / 2
```

| Pros | Cons |
|---|---|
| Trivially simple | Wrong for jewelry — sales cluster on the lower side |
| Deterministic | Top slab `20-1000` gives midpoint = 510 (insane) |

**Verdict:** Use only as last-resort fallback.

---

### B. Stock-based actual average

```
avg_weight = stock_NW[slab][branch] / stock_pcs[slab][branch]
```

| Pros | Cons |
|---|---|
| Reflects what's actually on the shelf | Stock is biased toward **unsold** items — heavy/slow items linger and skew avg upwards |
| No extra schema needed (data already in `actuals`) | Empty branches/slabs have no data |

**Verdict:** Useful but biased high. Good as secondary signal.

---

### C. Sales-based actual average (previous FY)

```
avg_weight = sales_NW[slab][branch] / sales_pcs[slab][branch]
```

| Pros | Cons |
|---|---|
| Demand-driven — reflects what actually sold | Low-volume slabs (1-2 pcs) give unreliable avg |
| Already in `sales3m` / `sales` field (using prev-FY window) | Outliers in top slab break the mean (one 500g item) |
| Returns net out via signed sums | If branch never sold → empty |

**Verdict:** Best primary signal, **but needs guardrails** for top slab + sparse data.

---

### D. Median (robust statistic)

```
avg_weight = median of all weights in slab × branch (from stock OR sales)
```

| Pros | Cons |
|---|---|
| Robust to outliers — one 500g piece doesn't shift it | Requires row-level data (not just sum/count) |
| Better for skewed distributions | Slightly more SQL work (`percentile_cont`) |

**Verdict:** Recommended **only for top open-ended slab** where outliers dominate.

---

### E. Trimmed mean (p5-p95)

```
Discard top 5% and bottom 5% of weights, then take mean.
```

| Pros | Cons |
|---|---|
| Removes outliers without going fully median | Trimming logic adds complexity |
| | Same row-level data requirement as median |

**Verdict:** Overkill for now. Revisit if median proves insufficient.

---

### F. Hybrid (recommended) — multi-source fallback

Try sales first, fall back to stock, then to slab midpoint. Special-case the top open-ended slab.

```
function avgWeight(slab, branch):
    salesPcs = sales_pcs[slab][branch]
    salesNW  = sales_NW [slab][branch]
    stockPcs = stock_pcs[slab][branch]
    stockNW  = stock_NW [slab][branch]

    # Tier 1 — enough sales data to trust the mean
    if salesPcs >= 5:
        return salesNW / salesPcs

    # Tier 2 — enough stock data
    if stockPcs >= 5:
        return stockNW / stockPcs

    # Tier 3 — any sales or stock data, even thin
    if salesPcs > 0:
        return salesNW / salesPcs
    if stockPcs > 0:
        return stockNW / stockPcs

    # Tier 4 — pure geometry fallback
    if isTopSlab(slab):           # max_weight is very large (20-1000)
        # Anchor at slab_min + a buffer, NEVER use raw midpoint
        return slab.min_weight + 25%_of_typical_step
        # e.g. for 20-1000 with previous slab 15-20, step = 5
        # → avg = 20 + 5×0.25 = 21.25g
    else:
        return (slab.min_weight + slab.max_weight) / 2
```

| Pros | Cons |
|---|---|
| Best signal available, always | Tiered logic is slightly opaque to end users |
| Handles sparse data + outliers gracefully | Cell tooltip needed to explain which source was used |
| No new SQL needed (sales + actuals already returned) | |

**Verdict:** ⭐ Recommended. Predictable, demand-aware, robust at the edges.

---

## 3. Edge-case rules baked into the hybrid

| Situation | Behavior |
|---|---|
| Slab × branch with 0 stock and 0 sales | Falls to geometry fallback (slab midpoint or top-slab anchor) |
| Top slab is open-ended (max > 100g) | Anchor at `min + 25% × prev_step` — never use raw midpoint |
| Diamond category | Use `carat` (`dmdwt`) instead of `nw` |
| Returns net out the numerator (negative NW) | Already handled by signed SUMs in the existing SQL |
| Sales has 1-2 pcs only | Drops to tier 3 (still uses sales avg) — UI flags it with a "low-confidence" badge |

---

## 4. Worked example — CHK BABY BANGLE slabs

Assume actuals + sales from the screenshot:

| Slab | Stock pcs | Stock NW | FY sales pcs | FY sales NW | Norm pcs | Tier used | Avg weight | **Norm weight** |
|---|---|---|---|---|---|---|---|---|
| 0-5   | 17 | 65.17g  | 23 | 90.46g | 10 | T1 sales | 90.46/23 = **3.93g** | 10 × 3.93 = **39.3g** |
| 5-10  | 6  | 37.96g  | 31 | 202.48g | 10 | T1 sales | 202.48/31 = **6.53g** | 10 × 6.53 = **65.3g** |
| 10-15 | 2  | 24.50g  | 4  | 50.10g | 5  | T2 stock (sales < 5 pcs) | 24.50/2 = **12.25g** | 5 × 12.25 = **61.25g** |
| 15-20 | 0  | 0       | 1  | 18.00g | 3  | T3 thin sales | 18.00/1 = **18.0g** | 3 × 18.0 = **54.0g** |
| 20-1000 | 0 | 0     | 0  | 0       | 2  | T4 top-slab anchor | 20 + 5×0.25 = **21.25g** | 2 × 21.25 = **42.5g** |

Notice: the top slab is anchored at `21.25g`, not `(20+1000)/2 = 510g`. That single rule saves the user from ridiculous norm weights.

---

## 5. Implementation plan (when approved)

### Backend (`norm.service.js`)

1. **No new SQL needed** — both `actualMetrics` (stock NW) and `sales` (FY sales NW) per slab × branch are already returned.
2. Add a small computed field `meta.slabConfig`:
   ```json
   {
     "topSlabId": 47,
     "topSlabAnchor": 21.25
   }
   ```
   Backend identifies the topmost slab and pre-computes its anchor based on the previous slab's step size.

### Frontend (`StockNorms.jsx`)

1. Add a helper:
   ```js
   const avgWeight = (slabId, branchId) => {
       const sales = grid.sales[slabId]?.[branchId];
       const stock = grid.actualMetrics[slabId]?.[branchId];
       const slab  = grid.slabs.find(s => s.id === slabId);
       const isTop = slabId === grid.meta?.topSlabId;
       // tiered fallback (see hybrid algorithm above)
       ...
   };
   const normWeight = (slabId, branchId) =>
       normPcs(slabId, branchId) * avgWeight(slabId, branchId);
   ```

2. Show below the norm input in each cell:
   ```
   [Norm pcs input: 10]
   ≈ 39.3g           ← computed norm weight, italic, small, gray
   17 pcs            ← actual
   +7                ← diff
   SALE FY 25-26 ... ← existing sales row
   ```

3. **Tooltip** on the `≈ 39.3g` line:
   ```
   Norm weight = 10 pcs × 3.93g avg
   Avg from: FY 25-26 sales (23 pcs / 90.46g)
   ```
   Tooltip lets the user see which tier was used, which builds trust.

4. **Optional override** — small pencil icon next to `≈` lets the user override avg manually (saved per slab × branch in a new `stock_norm_avg_override` table).

---

## 6. Why this beats the simpler approaches

| Approach | Risk |
|---|---|
| Sales avg only | Top slab outliers break it |
| Stock avg only | Carries the "slow-movers heavy" bias |
| Midpoint only | Top slab becomes nonsensical (510g) |
| Manual entry per cell | Doesn't scale — 5 slabs × 5 branches × 30 products = 750 entries |
| **Hybrid + anchored top slab** | ✓ Demand-aware, ✓ Stable, ✓ No nonsensical defaults, ✓ User can override |

---

## 7. Open questions for the user

1. **Top slab anchor formula** — `slab.min + 25% × prev_step` is a reasonable default, but you may prefer a fixed cap (e.g. `min + 5g`) or category-specific anchors (Diamond may want different).
2. **Tier-1 threshold** — `5 pcs` is my suggested cutoff for "trust the sales avg". You may want `3` or `10`.
3. **Manual override** — yes/no? If yes, add the new table.
4. **Display style** — inline (`≈ 39.3g` below norm input) vs separate column vs tooltip-only.
5. **Diamond carat** — confirmed: same formula, swap `nw` → `dmdwt`.

---

## 8. TL;DR

> Compute `avg_weight` per slab × branch using a 4-tier fallback (Sales-good → Stock-good → Sales-thin → Stock-thin → Geometry).
> Then **`norm_weight = norm_pcs × avg_weight`**.
> The single most important rule: **never use raw midpoint for the open-ended top slab** — anchor it at `min + small_buffer` instead.

---

*To save this as PDF: open this file in VS Code (or any Markdown preview), press `Ctrl+P` → Save as PDF. Or paste into any online MD→PDF converter.*
