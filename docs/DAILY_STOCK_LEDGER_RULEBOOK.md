# Daily Stock Movement Ledger — Rulebook

**Status:** Plan locked, awaiting Phase-0 approval.
**Author:** AI plan synthesised from 68 verification agents (38 discovery + 30 verification).
**Companion docs:** [CONNECTION_AND_CONVERSION.md](CONNECTION_AND_CONVERSION.md), [PAYMENTS_PIPELINE.md](PAYMENTS_PIPELINE.md), [AGENTS.md](../AGENTS.md).

**11 September 2026 corrections:** This document includes historical planning findings; current implementation and activation evidence are in [Stock planning and reports](stock/STOCK_WORKFLOW_AND_REPORTS.md). Physical customer returns are counted only when a returned tag is newly present in closing stock, using its positive snapshot weight/carat. Other returned tags are reported separately for review. Current source metadata exposes `@DateTo` on the all-branch report; its historical semantics remain unverified.

---

## 0. TL;DR

MD wants a per-Date × per-Branch × per-MainCategory ledger showing Opening / New-Arrival / Sales / Customer-Return / Transfer-In / Transfer-Out / Unknown-Out / Closing — for both Pieces and Net-Weight (or Carat for diamond). Plus the transfer math: if a tag moves MMK → CHK, `MMK: -1`, `CHK: +1`, weight follows. Plus same-day churn (arrived 10 AM, sold 4 PM, never in any snapshot) must NOT vanish.

**Hard truth surfaced by 68 verification agents:**

1. **Stock pipeline silently drops multi-branch tags** — `inventory.stock_snapshots` UNIQUE constraint is `(snapshot_date, _tag_id)` only, missing `_branch_id`. If the same tag appears at 2 branches on the same day, the second insertion silently `ON CONFLICT DO NOTHING`. The SP is literally named `SP_StockReportsAllBranchsInHo` — multi-branch is the design intent. This is **active production data loss**.

2. **Sales-side and stock-side resolve `_main_category` differently.** Sales uses a hardcoded `MASTERCAT_MAP` that always falls back to `'others'`. Stock uses `core.categories` table lookup + fuzzy regex that can return NULL. Real divergence: `'KUNDAN SETTING'` → `'others'` (sales) vs `NULL` (stock). Same physical item → different buckets.

3. **MSSQL server timezone is unverified.** App stack hardcodes IST throughout, but `mssql.js` config has zero timezone setting. If MSSQL server is UTC (not IST), every `sale_date` is silently shifted by –5:30h, corrupting every FY-edge row.

4. **Tag-id global uniqueness is only 45% confidence.** No code generates tags (all upstream MSSQL). No collision logging. No history table. Same tag at 2 branches today is permitted by schema. Must verify with MSSQL DBA before relying on tag-level reconciliation.

5. **Stock pipeline has zero parity with sales.** 6 of the 7 parity tables are missing (no `inventory.sync_log`, no `branch_day_sync`, no `branch_heal_queue`, no `system_flags`, no row-count reconciliation). Stock cron is all-or-nothing: one branch failure = all branches retry.

6. **Historical stock backfill is not enabled by the current adapter.** Metadata checked on 11 September exposes `@DateTo` on `SP_StockReportsAllBranchsInHo`; the earlier no-date-parameter claim is outdated. Historical semantics remain unverified, so the adapter continues its established no-argument invocation.

7. **`snapshot_date` semantics are ambiguous.** Per convention proposed by V10: `snapshot_date = D` represents the **opening** of trading day `D` (= close of `D-1`). Therefore FY26 closing stock = `snap('2026-04-01')`, not `snap('2026-03-31')`. This must be documented permanently.

**Plan:** Fix the stock pipeline first (1 week), then build the 8-table ledger pipeline mirroring sales' gold-standard pattern (4 weeks), expose via a NEW route `/stock/daily-ledger` using the **expandable-row pattern** (NOT a data table) modelled exactly on `SalesShowroomCadenceRow` + `SalesCategoryGrid`. Total honest scope: 5 weeks.

---

## 1. The MD's Requirement — Formal Spec

For every triple `(ledger_date, _branch_id, main_category)`:

| Field | Type | Source |
|---|---|---|
| `open_pcs` | INT | = `close_pcs` of `ledger_date − 1` |
| `open_net_weight` | NUMERIC(14,3) | = `close_net_weight` of `ledger_date − 1` |
| `open_carat` | NUMERIC(14,3) | = `close_carat` of `ledger_date − 1` |
| `new_arrival_pcs` / `_weight` / `_carat` | — | Tags in today's snapshot, absent from yesterday's, AND not present at another branch yesterday |
| `customer_return_pcs` / `_weight` / `_carat` | — | Distinct qty=-1 tags newly present in closing stock at the same branch, excluding transfers; weight/carat/category come from the closing snapshot |
| `transfer_in_pcs` / `_weight` / `_carat` | — | Tag at THIS branch today, at OTHER branch yesterday |
| `sale_pcs` / `_weight` / `_carat` | — | qty=1 rows in `sales.transactions` on `ledger_date`, matched to a yesterday-snapshot tag at this branch |
| `transfer_out_pcs` / `_weight` / `_carat` | — | Tag at OTHER branch today, at THIS branch yesterday |
| `unknown_out_pcs` / `_weight` / `_carat` | — | Tag at THIS branch yesterday, gone from ALL branches today, no sale, no return — RTV/lost/damaged/polishing |
| `same_day_churn_pcs` / `_weight` / `_carat` / `_value` | — | qty=1 sale for tag that was NEVER in any snapshot (AGE_HO=0 hint) |
| `orphan_sale_pcs` | — | qty=1 sale for tag with NO snapshot history at all (not even AGE_HO=0) — investigation bucket |
| `close_pcs` / `_weight` / `_carat` | — | = today's snapshot, summed per branch×category |
| `recon_pcs_delta` | INT | `close − (open + arrivals + transfers_in + returns − sales − transfers_out − unknown_out)`; should = 0 |
| `recon_status` | TEXT | `'OK' | 'WARN' (±2) | 'FAIL' (≥5)` |

**Plus an event log** (`analytics.tag_movement_events`) — one row per movement per tag, so the ledger is fully drill-down-able to "which exact tags moved today".

---

## 2. Current State Reality Check (verified)

### Sales pipeline — gold standard (replicate this)
- ✅ Monthly partitions on `sales.transactions`
- ✅ PK includes `qty`: `(sale_date, code, invno, tagid, qty)` — so qty=1/qty=-1 don't collide
- ✅ DELETE-first, INSERT in 500-row batches, single transaction
- ✅ `sales.branch_day_sync` refreshed atomically inside same TX
- ✅ `sales.rso_changes` detected pre-DELETE via temp table → post-INSERT compare
- ✅ `sales.sync_log` written OUTSIDE main TX
- ✅ Healing cron every 5 min, backoff 10m→30m→1h→2h→6h→12h→24h→stuck, MAX_ATTEMPTS=7
- ✅ Detection heuristic: branch had 0 sales while ≥2 peer branches did
- ✅ Backfill: API-triggered (`POST /api/sales/backfill`), checks sync_log to skip done months

### Stock pipeline — 7 gaps (verified)

| Gap | Detail | Severity | Mitigation in plan |
|---|---|---|---|
| G1 | UNIQUE missing `_branch_id` | 🔴 CRITICAL | Phase 1 migration |
| G2 | No `inventory.sync_log` (only `stock_snapshot_runs`, partial) | 🟡 | Phase 1 add |
| G3 | No `inventory.branch_day_sync` | 🟡 | Phase 1 add |
| G4 | No `inventory.branch_heal_queue` | 🟡 | Phase 1 add |
| G5 | No intraday refresh (only 00:00 IST) | 🟢 | Accept (low-frequency MSSQL load) |
| G6 | Stock cron all-or-nothing per day | 🟡 | Phase 1 — heal queue does per-branch retry |
| G7 | No row-count reconciliation | 🟡 | Phase 1 — assert `inserted ≥ normalised * 0.95` |

### Other foundation issues (verified)

| Issue | Severity | Mitigation |
|---|---|---|
| Tag column name mismatch (`tagid` vs `_tag_id`) | 🟡 | Always join with explicit alias |
| No case-normalize on tag (TRIM done, UPPER not) | 🟡 | Apply `UPPER(TRIM(...))` in every join |
| Tag truncation at 120 chars on stock side, unlimited on sales | 🟡 | Add assertion in storage layer |
| Historical stock-date semantics unverified | 🔴 | Preserve the current no-argument adapter; validate the existing `@DateTo` behavior before designing backfill |
| Category divergence (sales vs stock resolver) | 🔴 | Phase 2 — unify resolver in shared `categoryResolver.service.js` |
| MSSQL timezone unverified | 🔴 | Phase 0 — DBA confirms |
| Tag uniqueness only 45% confidence | 🔴 | Phase 0 — DBA confirms |
| `grndate` is customer-return date, not vendor-inward | ℹ️ | Documented; no action |
| No RTV table | 🟡 | Goes to `unknown_out_pcs` for v1 |
| Weight units correctly segregated (verified safe) | ✅ | No action |

---

## 3. Architecture — The 8-Table Ledger

**Schema decision (REQUIRES APPROVAL):** New `analytics` schema (preferred), OR extend `inventory` (acceptable). NEVER `public`.

### Table 1: `analytics.daily_stock_ledger` (master rollup)
```
PK (ledger_date, _branch_id, main_category)
─────────────────────────────────────────────────────────
  ledger_date            DATE
  _branch_id             INT FK → core.branches.id
  main_category          TEXT CHECK (...gold-plain|diamond-jewellery|pjws|others)

  open_pcs               INT
  open_net_weight        NUMERIC(14,3)
  open_carat             NUMERIC(14,3)
  open_value             NUMERIC(16,2)

  new_arrival_pcs        INT
  new_arrival_weight     NUMERIC(14,3)
  new_arrival_carat      NUMERIC(14,3)
  new_arrival_value      NUMERIC(16,2)

  transfer_in_pcs        INT
  transfer_in_weight     NUMERIC(14,3)
  transfer_in_carat      NUMERIC(14,3)

  customer_return_pcs    INT
  customer_return_weight NUMERIC(14,3)
  customer_return_carat  NUMERIC(14,3)

  sale_pcs               INT
  sale_weight            NUMERIC(14,3)
  sale_carat             NUMERIC(14,3)
  sale_value             NUMERIC(16,2)

  transfer_out_pcs       INT
  transfer_out_weight    NUMERIC(14,3)
  transfer_out_carat     NUMERIC(14,3)

  unknown_out_pcs        INT
  unknown_out_weight     NUMERIC(14,3)

  same_day_churn_pcs     INT
  same_day_churn_weight  NUMERIC(14,3)
  same_day_churn_value   NUMERIC(16,2)

  orphan_sale_pcs        INT

  close_pcs              INT
  close_net_weight       NUMERIC(14,3)
  close_carat            NUMERIC(14,3)
  close_value            NUMERIC(16,2)

  recon_pcs_delta        INT
  recon_weight_delta     NUMERIC(14,3)
  recon_status           TEXT CHECK (IN ('OK','WARN','FAIL','SKIP_STALE'))

  computed_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()

INDEXES:
  (ledger_date, _branch_id)
  (_branch_id, ledger_date DESC)
  (ledger_date, main_category)
  (recon_status) WHERE recon_status <> 'OK'
```

### Table 2: `analytics.tag_movement_events` (full audit log)
```
  id                BIGSERIAL PK
  event_date        DATE
  _tag_id           TEXT (normalized UPPER+TRIM)
  event_type        TEXT CHECK (IN ('arrival','sale','return','transfer_in',
                                     'transfer_out','same_day_churn',
                                     'unknown_out','orphan_sale','reclassify',
                                     'in_transit','suspected_rename','data_conflict'))
  from_branch_id    INT NULL
  to_branch_id      INT NULL
  main_category     TEXT
  net_weight        NUMERIC(14,3) NULL
  carat             NUMERIC(14,3) NULL
  value             NUMERIC(16,2) NULL
  source            TEXT  -- 'snapshot_diff' | 'sales_match' | 'inferred'
  confidence        TEXT  -- 'high' | 'medium' | 'low'
  notes             TEXT  NULL
  detected_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()

INDEXES:
  (event_date, event_type)
  (_tag_id, event_date DESC)
  (to_branch_id, event_date) WHERE event_type IN ('arrival','transfer_in')
  (from_branch_id, event_date) WHERE event_type IN ('sale','transfer_out','unknown_out')
  (event_type) WHERE confidence IN ('low','medium')  -- for review queue
```

### Tables 3–8 (mirror sales pipeline parity)
- `analytics.ledger_sync_log` — mirrors `sales.sync_log`
- `analytics.ledger_system_flags` — one-shot migration markers
- `analytics.ledger_branch_day_sync` — per-branch completeness
- `analytics.ledger_branch_heal_queue` — exponential backoff retries
- `analytics.ledger_anomaly_reviews` — admin acks for `unknown_out`, `orphan_sale`, `data_conflict`
- `analytics.ledger_recon_failures` — rows where identity equation failed, full diagnostic

---

## 4. The Math — Exact Algorithm

### Standard Convention (LOCK FOREVER)
> `snapshot_date = D` represents the **opening stock** for trading day `D`, i.e., the **close** of day `D−1`.

Therefore:
- **Trading day D ledger** = `open := snap(D)`, `close := snap(D+1)`, `txns := WHERE sale_date = D`.
- **FY26 closing stock** = `snap('2026-04-01')`. **NOT** `snap('2026-03-31')`.
- **FY27 opening** = `snap('2026-04-01')`. Same row. FY26-close ≡ FY27-open by construction.
- **`fy_year` of a snapshot** = `FY(snapshot_date − 1 day)`.

### Algorithm (step-by-step for ledger_date = D)

```sql
─────────────────────────────────────────────────────────
STEP 1 — Today's tag set (snapshot of opening for D+1)
─────────────────────────────────────────────────────────
TODAY_TAGS = SELECT _tag_id, _branch_id, _main_category, NetWt, Carat
             FROM inventory.stock_snapshots
             WHERE snapshot_date = $D + 1

─────────────────────────────────────────────────────────
STEP 2 — Yesterday's tag set (opening for D)
─────────────────────────────────────────────────────────
YESTERDAY_TAGS = SELECT _tag_id, _branch_id, _main_category, NetWt, Carat
                 FROM inventory.stock_snapshots
                 WHERE snapshot_date = $D

─────────────────────────────────────────────────────────
STEP 3 — Today's sales (matched on tag)
─────────────────────────────────────────────────────────
TODAY_SALES = SELECT UPPER(TRIM(tagid)) AS _tag_id,
                     _branch_id, _main_category,
                     qty, nw, dmdwt, finalsalepricewithtax, age_in_ho
              FROM sales.transactions
              WHERE sale_date = $D

S = TODAY_SALES WHERE qty = 1
R = TODAY_SALES WHERE qty = -1

─────────────────────────────────────────────────────────
STEP 4 — Set operations
─────────────────────────────────────────────────────────
Let Y(tag,branch) = (tag,branch) pairs in YESTERDAY_TAGS
Let T(tag,branch) = (tag,branch) pairs in TODAY_TAGS

GONE_FROM_BRANCH = Y \ T   -- present yesterday, absent today (same branch)
NEW_AT_BRANCH    = T \ Y   -- present today, absent yesterday (same branch)

For each (tag,branch) in GONE_FROM_BRANCH:
  -- Priority order matters
  IF tag ∈ S AND S(tag).branch = branch:
      → event_type = 'sale'
  ELSIF ∃ branch' ≠ branch with (tag, branch') ∈ T:
      → event_type = 'transfer_out' (paired with 'transfer_in' at branch')
  ELSIF ∃ snap(D+8) with (tag, *):
      → event_type = 'in_transit'  -- still appears within grace window
  ELSE:
      → event_type = 'unknown_out'

For each (tag,branch) in NEW_AT_BRANCH:
  IF ∃ branch' ≠ branch with (tag, branch') ∈ Y:
      → already handled by transfer_out at branch'
  ELSIF tag ∈ R AND R(tag).branch = branch:
      → event_type = 'return'
  ELSIF ∃ snap(D−90) with (tag, *) AND tag had 'unknown_out' event in last 90d:
      → event_type = 'reclassify' (suspected repair cycle return)
  ELSE:
      → event_type = 'arrival'

For each tag in S where tag ∉ Y AND tag ∉ T:
  IF S.age_in_ho = 0:
      → event_type = 'same_day_churn'
  ELSE:
      → event_type = 'orphan_sale'  -- INVESTIGATE
```

### Step 5 — Roll up into `daily_stock_ledger`
```sql
INSERT INTO analytics.daily_stock_ledger (
  ledger_date, _branch_id, main_category,
  open_pcs, open_net_weight, open_carat, open_value,
  new_arrival_pcs, ..., close_pcs, ..., recon_pcs_delta, recon_status
)
SELECT ...
FROM derived CTEs joining YESTERDAY_TAGS, TODAY_TAGS, TODAY_SALES, tag_movement_events
GROUP BY _branch_id, main_category
ON CONFLICT (ledger_date, _branch_id, main_category) DO UPDATE SET
  ...all columns updated...,
  computed_at = NOW();
```

### Step 6 — Reconciliation check + extra guards

**Identity equation (per row):**
```
close_pcs = open_pcs
          + new_arrival_pcs + transfer_in_pcs + customer_return_pcs + same_day_churn_pcs
          - sale_pcs - transfer_out_pcs - unknown_out_pcs - same_day_churn_pcs
```

(same_day_churn cancels — included only for explicit tracking)

**Plus 5 extra recon checks (from V6 audit):**

1. **Tag-lineage continuity** — every `unknown_out` scanned next 90d for matching weight/purity reappearance → reclassify as `repair_cycle`.
2. **Phantom sales detector** — `sales WHERE tag NOT IN (any snap ±3d)` must equal `same_day_churn_pcs`, never NULL bucket.
3. **Snapshot freshness gate** — if `sync_log[D, branch] ≠ success` → `recon_status = 'SKIP_STALE'`, never WARN/FAIL.
4. **Weight conservation per tag** — same tag, consecutive snaps, weight delta > 0.2g without sale/return → flag `weight_drift` event.
5. **Cross-branch transfer parity** — `Σ(transfer_out) across all branches` must equal `Σ(transfer_in)` for date D (±1 day grace).

---

## 5. Pipeline Design

### 5.1 Cron schedule (fits existing timing)
```
00:00 IST  → stockDaily.js fires             (existing — capturing snap for D+1)
00:00 IST  → salesDaily.js fires             (existing)
00:05 IST  → paymentsDaily.js                (existing)
00:15 IST  → crmDaily.js                     (existing)
00:35 IST  → ledgerDaily.js  ← NEW           (35 min grace for upstream retries)
*/30 * * * * → ledgerHealing.js  ← NEW       (after 01:00 IST)
```

### 5.2 Pre-flight checks (ledger refuses to run if data not ready)
1. `inventory.stock_snapshots` has row WHERE `snapshot_date = today` → else WAIT or FAIL
2. `sales.sync_log` shows `status='success'` for today's month → else WAIT
3. Both `snap(D)` and `snap(D+1)` must exist → else `recon_status='SKIP_STALE'`
4. Active branch count in snap matches `core.branches WHERE is_active` → else WARN

### 5.3 Healing logic (mirror sales)
- Detect: any `(ledger_date, _branch_id, main_category)` missing → queue
- Backoff: `30m → 1h → 2h → 4h → 8h → 24h → stuck`
- Max attempts: 7

### 5.4 Reconciliation against MSSQL
After ledger write:
1. Count distinct tags in today's snapshot — must match SP row count
2. `SUM(sale_value) per branch` — must match `sales.branch_day_sync.value_total`
3. If ANY mismatch > 1% → `recon_status='FAIL'` + alert admin via Sync Health page

---

## 6. UI/UX Strategy — Expandable Rows (NO data table)

**Per user requirement (locked):** No `AppDataTable`. Use the **exact SalesDashboard pattern** — expandable branch rows with category breakdown grid + TOTAL footer inside expansion.

### 6.1 Route + Sidebar
- **Route:** `/stock/daily-ledger` — registered in `web/src/App.jsx`
- **Sidebar:** Add to `web/src/components/Sidebar.jsx` (both `NAV` line 42 AND `INVENTORY_NAV` line 196 variant):
  ```jsx
  { type: 'item', to: '/stock/daily-ledger', label: 'Daily Ledger', icon: IconLayers },
  ```
- Active highlight via existing `NavLink` `is-active` pattern (Sidebar.jsx:458–460)

### 6.2 Page layout
```
┌────────────────────────────────────────────────────────────┐
│ PageContainer + PageHeader                                  │
│ Title: "Daily Stock Ledger"                                 │
│ Subtitle: ledger_date + recon status pill                   │
└────────────────────────────────────────────────────────────┘
┌────────────────────────────────────────────────────────────┐
│ [DateDisplayField] [Branch filter chip] [Main-cat chip]    │
│                                  [Export ⬇] [Refresh ⟳]    │
└────────────────────────────────────────────────────────────┘
┌────────────────────────────────────────────────────────────┐
│ KPI STRIP (stock-overview-kpi-grid)                         │
│ ┌──────────┬──────────┬──────────┬──────────┬──────────┐  │
│ │ Open Pcs │ Arrivals │ Sales    │ Net Trf  │ Close Pcs│  │
│ │ Open Wt  │ Returns  │ Unknown  │ Recon    │ Close Wt │  │
│ └──────────┴──────────┴──────────┴──────────┴──────────┘  │
└────────────────────────────────────────────────────────────┘
┌────────────────────────────────────────────────────────────┐
│ EXPANDABLE BRANCH ROWS (sales-daily-row pattern)            │
│                                                              │
│ ▶ HO    Head Office      Open 1240 / 12.4Kg  Close 1198 ✓  │
│ ▼ BR1   MMK              Open  882 / 8.4Kg   Close  920 ✓  │
│   ┌──────────────────────────────────────────────────────┐ │
│   │ CategoryBreakdownGrid (sales-cat-grid pattern)        │ │
│   │ ┌────────────┬────────────┬────────────┬────────────┐ │ │
│   │ │ Gold Plain │ Diamond    │ PJWS       │ Others     │ │ │
│   │ │  Open 412  │  Open 121  │  Open 240  │  Open 109  │ │ │
│   │ │ +Arr 18    │ +Arr  4    │ +Arr  7    │ +Arr  2    │ │ │
│   │ │ +Trf 12    │ +Trf  0    │ +Trf  3    │ +Trf  0    │ │ │
│   │ │ -Sal  8    │ -Sal  2    │ -Sal  3    │ -Sal  1    │ │ │
│   │ │ -Trf  4    │ -Trf  1    │ -Trf  0    │ -Trf  0    │ │ │
│   │ │ -Unk  0    │ -Unk  0    │ -Unk  1    │ -Unk  0    │ │ │
│   │ │  Cls 430   │  Cls 122   │  Cls 246   │  Cls 110   │ │ │
│   │ ├────────────┴────────────┴────────────┴────────────┤ │ │
│   │ │ TOTAL  Open 882  +25 -16 = Close 908   ✓ recon   │ │ │
│   │ └──────────────────────────────────────────────────┘ │ │
│   └──────────────────────────────────────────────────────┘ │
│ ▶ BR2   CHK              Open  524 / 5.2Kg   Close  530 ⚠  │
│                                                              │
│ ──────────────────────────────────────────────────────────  │
│ TOTAL ALL BRANCHES   Open 2646  Close 2648   ✓             │
└────────────────────────────────────────────────────────────┘
┌────────────────────────────────────────────────────────────┐
│ ANOMALIES (expandable card, collapsed by default)           │
│ ▶ ⚠ Today's anomalies: 12 unknown · 8 same-day · 0 orphan  │
└────────────────────────────────────────────────────────────┘
```

### 6.3 Component reuse map (NO new shared components)

| New component | File | Pattern source |
|---|---|---|
| `DailyLedgerDashboard.jsx` | `web/src/pages/stock/DailyLedgerDashboard.jsx` | `StockDashboard.jsx` + `SalesDashboard.jsx` |
| `LedgerKpiStrip` | inline in page | `StockMetricCard` × N (tone-coded) |
| `LedgerBranchRow` | inline (or `ledger/LedgerBranchRow.jsx`) | `SalesShowroomCadenceRow` (verbatim pattern) |
| `LedgerCategoryGrid` | inline | `SalesCategoryGrid` with TOTAL footer (verbatim pattern) |
| `LedgerAnomaliesCard` | inline | StockDashboard expandable card |

### 6.4 Reused primitives
- `PageContainer`, `PageHeader`
- `DateDisplayField` (date picker — used at `stock/StockDashboard.jsx:718`)
- `AnimatedRupee` (`web/src/components/shared/AnimatedRupee.jsx`)
- Number helpers from `web/src/utils/numberFormat.js`: `compactRs`, `fullRs`, `fmtN`, `formatPct`, `prettyDate`
- `MobileDataCard` fallback below 768px (per RESPONSIVE_RULES.md)
- Framer Motion `AnimatePresence` for expand/collapse (0.25s, STAGGER_EASE)
- Expansion state pattern (per U7 retry):
  ```js
  const [openBranches, setOpenBranches] = useState({});
  const toggleBranch = (key) => setOpenBranches(s => ({ ...s, [key]: !s[key] }));
  ```

### 6.5 Tokens / governance
- Oswald only (no other font)
- Tokens only (no inline px/hex)
- All 4 states (loading/empty/error/loaded) handled via `AsyncContentRegion`
- Test breakpoints: 360 → 390 → 430 → 768 → 1024 → 1280 → 1440
- Currency: `compactRs` in cells, `fullRs` in tooltip
- Labels uppercase + `--ls-label` letter-spacing
- Number abbreviation: `1.23L`, `12.4Cr` standard
- Recon pill colors: OK = `var(--success)`, WARN = `var(--gold-deep)`, FAIL = `var(--danger)`, SKIP_STALE = `var(--text-muted)`

### 6.6 Export — multi-sheet XLSX (mirror VendorTurn pattern)
Endpoint: `GET /api/stock/daily-ledger/export.xlsx?date=YYYY-MM-DD`

Sheets:
1. **Overall** — branch × category totals + TOTAL row
2. **Gold-Plain only**
3. **Diamond-Jewellery only**
4. **PJWS only**
5. **Others only**
6. **Movement Events** — tag-level event log for the day
7. **Anomalies** — `unknown_out` + `same_day_churn` + `orphan_sale` + `data_conflict`

Use SheetJS (`xlsx` v0.18.5) — same library as `salesInsights.service.js:1720-1839`.

---

## 7. File-by-file Edit Map

### Backend — new files (8)
```
backend/db/analytics-schema.sql              (NEW — 8 tables + indexes + comments)
backend/db/migrations/2026_05_28_stock_uk.sql (NEW — UNIQUE constraint fix)
backend/db/migrations/2026_05_28_inventory_parity.sql (NEW — sync_log, etc.)
backend/src/services/categoryResolver.service.js (NEW — unified resolver)
backend/src/services/ledgerStorage.service.js (NEW — diff algorithm + upserts)
backend/src/services/ledgerHealing.service.js (NEW — heal queue logic)
backend/src/cron/ledgerDaily.js              (NEW — 00:35 IST cron)
backend/src/cron/ledgerHealing.js            (NEW — every 30 min)
backend/src/controllers/ledger.controller.js (NEW — API endpoints)
backend/src/routes/ledger.routes.js          (NEW — route definitions)
backend/scripts/backfill-ledger.mjs          (NEW — opt-in historical backfill)
```

### Backend — files to modify (5)
```
backend/db/schema.sql                        (add UNIQUE constraint to inventory.stock_snapshots)
backend/src/services/stockStorage.service.js (add sync_log writes + row-count assertion)
backend/src/services/salesStorage.service.js (use unified categoryResolver)
backend/server.js                            (register ledgerDaily + ledgerHealing crons)
backend/src/routes/index.js                  (mount /api/stock/daily-ledger)
```

### Frontend — new files (1, but multi-component)
```
web/src/pages/stock/DailyLedgerDashboard.jsx (NEW — full page with components inline)
web/src/api/stockLedger.js                   (NEW — API client)
web/src/styles/daily-ledger.css              (NEW — scoped CSS reusing tokens)
```

### Frontend — files to modify (3)
```
web/src/App.jsx                              (add route /stock/daily-ledger)
web/src/components/Sidebar.jsx               (add NAV line 42 + INVENTORY_NAV line 196)
web/src/api/stock.js                         (re-export ledger client if convenient)
```

---

## 8. Implementation Agent Swarm Architecture

Per user mandate: 5–20 agents, coordinating, iterating until consensus.

### Swarm composition (18 agents in 6 phases)

**Phase A — Schema Foundation (1 agent, blocking)**
- `A0` Schema Migrator — creates `analytics` schema + 8 tables + indexes + comments. Generates migration SQL only; user runs manually on staging first.

**Phase B — Stock Pipeline Fix (3 agents, parallel after A0)**
- `B1` Constraint Migrator — drops + recreates `inventory.stock_snapshots` UNIQUE to include `_branch_id`. Generates safe migration (with conflict resolution: dedup existing dupes by `MAX(id)` first).
- `B2` Inventory Parity — adds `inventory.sync_log`, `branch_day_sync`, `system_flags`, `branch_heal_queue` mirroring sales.
- `B3` Stock Storage Upgrade — modifies `stockStorage.service.js` to write sync_log + branch_day_sync atomically + assert row count.

**Phase C — Ledger Pipeline (3 agents, parallel after B*)**
- `C1` Storage Algorithm — builds `ledgerStorage.service.js` with the diff algorithm (Steps 1-6 from §4).
- `C2` Cron Driver — builds `ledgerDaily.js` at 00:35 IST with pre-flight checks.
- `C3` Healing Service — builds `ledgerHealing.service.js` with exponential backoff.

**Phase D — API (2 agents, parallel after C*)**
- `D1` Endpoint Builder — `GET /api/stock/daily-ledger?date=...` returning structured ledger + anomalies.
- `D2` Export Endpoint — `GET /api/stock/daily-ledger/export.xlsx` (multi-sheet).

**Phase E — Frontend (4 agents, parallel after D*)**
- `E1` Page Shell — `DailyLedgerDashboard.jsx` with route + PageContainer + filters + 4-state region.
- `E2` KPI Strip + Filter Bar — reuse StockMetricCard pattern.
- `E3` Expandable Components — `LedgerBranchRow` + `LedgerCategoryGrid` mirroring SalesShowroomCadenceRow + SalesCategoryGrid exactly.
- `E4` Sidebar + Anomalies Card — Sidebar.jsx edits + LedgerAnomaliesCard inline.

**Phase F — Validation Loop (5 agents, concurrent — iterate until OK)**
- `F1` Code Reviewer — reviews ALL diffs from A-E. Posts findings as inline comments. Must approve before merge.
- `F2` Calculation Auditor — runs synthetic data through algorithm, proves identity equation holds across 100 simulated days. Reports any FAIL/WARN rates.
- `F3` UI/UX Auditor — tests page at 360, 390, 430, 768, 1024, 1280, 1440. Validates against design-system docs. Reports issues.
- `F4` Integration Tester — simulates full day cycle: insert stub snapshots → run cron → verify ledger rows.
- `F5` Loop Coordinator — reads F1-F4 reports. If any returns issues → re-dispatches the relevant Phase agent with feedback. If all 4 return OK → declares consensus.

**Coordination rule:** Phases A→B→C→D→E run sequentially (each depends on prior schema). Phase F runs continuously, providing feedback that triggers Phase A-E rework. **Loop until F1+F2+F3+F4 all OK.**

### Why 18, not 20?
Per AGENTS.md: "Don't add abstractions beyond what the task requires." 18 covers every concern (schema, fix, pipeline, API, UI, review, calc audit, UI audit, integration test, coordination) without redundancy.

---

## 9. Implementation Phases

| Phase | Scope | Duration | Blocker |
|---|---|---|---|
| **0** | User approves 4 hard blockers (see §10) | — | YOU |
| **1** | Stock pipeline fix (G1-G7) + categoryResolver unification | Week 1 | Phase 0 |
| **2** | Analytics schema + 8 tables + indexes | Week 2 day 1-2 | Phase 1 |
| **3** | ledgerStorage + ledgerDaily + ledgerHealing | Week 2-3 | Phase 2 |
| **4** | API endpoints + XLSX export | Week 3 | Phase 3 |
| **5** | Frontend page + sidebar + components | Week 4 | Phase 4 |
| **6** | Validation loop, manual MD review × 7 days | Week 5 | Phase 5 |
| **7** | Sign-off + docs lock | Week 5 day 7 | Phase 6 |

---

## 10. Open Decisions — 4 Hard Blockers (YOUR INPUT REQUIRED)

### Q1 — Schema home: `analytics` or `inventory`?
**Recommendation:** `analytics` (new). Per AGENTS.md governance: confirming with you before any `CREATE SCHEMA`. Other future cross-pipeline rollups (vendor turn, sales cohort, customer LTV) will live here too. Or stick to `inventory` if you prefer.

### Q2 — Tag-id global uniqueness: verified with MSSQL DBA?
**Need from DBA:**
1. Is `tagid` globally unique across all branches forever, OR scoped per-branch / per-year?
2. Are tags ever recycled (e.g., after a sale, a new piece gets the same tag)?
3. Format / generation rule (sequential? UUID? branch-prefix?)

**If "globally unique forever" — entire plan works. If "scoped or recycled" — need surrogate keys + plan changes.**

### Q3 — MSSQL server timezone confirmed?
**Run on MSSQL server:**
```sql
SELECT
  SYSDATETIMEOFFSET() AS server_now_with_offset,
  CONVERT(VARCHAR, GETDATE(), 121) AS server_local,
  GETUTCDATE() AS utc_now;
```
If `server_now` ≠ IST → every `sale_date` is silently shifted. Plan needs TZ normalization in ETL.

### Q4 — Phasing approach: full plan or Phase 1 only first?
**Option A:** Approve all 7 phases now, agents work end-to-end (5-week scope).
**Option B (recommended):** Approve **Phase 1 only** (stock pipeline fix). Real production data loss is happening today (G1). Fix that first, ship it, validate. Then revisit ledger build with confidence.

---

## 11. Validation Checklist (per AGENTS.md, §7)

Before any agent calls "done":
- [ ] No new table in `public` schema
- [ ] All shared components used (no page-level forks)
- [ ] All values from tokens (no inline px/hex/rem)
- [ ] Tested at 360, 768, 1024, 1440
- [ ] Loading / empty / error states render inside same container
- [ ] Touch targets ≥ 44px on mobile
- [ ] No horizontal scroll on mobile
- [ ] Long titles truncate or line-clamp
- [ ] Numbers abbreviate, full value in tooltip
- [ ] Oswald everywhere
- [ ] No new npm packages
- [ ] Identity equation holds on synthetic data (recon WARN/FAIL < 1%)
- [ ] Backfill is opt-in (no auto-run on boot)
- [ ] sync_log written outside main TX (audit failures don't rollback data)
- [ ] Stock UNIQUE constraint includes `_branch_id`
- [ ] CategoryResolver unified between sales + stock
- [ ] Cron runs at 00:35 IST after grace window
- [ ] Healing queue processes max 5 per cycle
- [ ] Export endpoint produces 7-sheet XLSX
- [ ] Sidebar entry added to BOTH NAV and INVENTORY_NAV

---

## 12. Glossary

| Term | Definition |
|---|---|
| **ledger_date** | The trading day the row describes. Opening = snap(D), Closing = snap(D+1). |
| **same-day churn** | Tag arrived and sold same day, never in any snapshot. AGE_HO=0 confirms. |
| **orphan sale** | Sale exists for tag with NO snapshot history (not even AGE_HO=0). Investigation bucket. |
| **transfer** | Same tag at different branch today vs yesterday. Inferred from snapshot diff. |
| **unknown_out** | Tag disappeared but no sale, no transfer detected. Includes RTV/lost/repair until tracked separately. |
| **recon_status** | OK = identity equation holds. WARN = ±2 pcs. FAIL = ≥5 pcs. SKIP_STALE = upstream data missing. |
| **canonical slug** | One of `gold-plain | diamond-jewellery | pjws | others`. |
| **gold standard** | The sales pipeline (`sales.transactions` + `sales.sync_log` + healing). |

---

**End of Rulebook.** Awaiting Phase-0 approval (§10) before any code agents are dispatched.
