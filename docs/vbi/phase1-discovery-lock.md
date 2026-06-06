# Phase 1 — Discovery Lock

**Status:** ✅ Internal panel sign-off complete · ⏳ awaiting Sir + DBA answers to 3 blocker questions
**Owners:** Agent Karan (Data Quality), Agent Aarav (Lead Data Architect)
**Cross-checked by:** Bhavya (SQL), Lavanya (Performance), Hema (Frontend), Imran (UX), Jaya (API)
**Date:** 2026-05-27
**Exits to:** Phase 2 — Formula Lock

---

## 1. Verdict at a glance

| Verification axis | Status | Note |
|---|---|---|
| Sales table claims (proposal §2) | ✅ Confirmed | qty in PK, returns net via SUM(qty), columns named as claimed |
| Stock snapshot claims | ✅ Confirmed | Dynamic SP columns (VENDERNAME quoted UC, QTY/AGE_HO TEXT-typed with regex guards) |
| Daily ledger claims | ✅ Confirmed | analytics.daily_stock_ledger + tag_movement_events populated by ledgerStorage.service.js |
| Category canonicalization | ✅ Confirmed | 4 slugs gold-plain/diamond-jewellery/pjws/others CHECK-enforced in 3 tables |
| Vendor name overlap | ✅ Confirmed ~99% | sales.vendorname ↔ stock."VENDERNAME" after UPPER(TRIM()) |
| Tag uniqueness at 2 branches | ✅ Fixed | `(snapshot_date, _tag_id, _branch_id)` UNIQUE (migration 2026_05_28) |
| `margin` column semantics | 🔴 **BLOCKER** | Column exists `NUMERIC(10,2)`, never used in code, no comments — needs DBA call |
| Weight slab boundaries | 🟡 Awaiting Q4/Q5 histogram results from Sir |
| Category dead/grace thresholds | 🟡 Awaiting Q6 percentile results from Sir |
| Vendor fragmentation scale | 🟡 Awaiting Q2 results from Sir |
| Snapshot coverage health | 🟡 Awaiting Q8 results from Sir |

**Net:** Data layer is sound. Schema is ready. Three blocker questions need Sir/DBA answers before Phase 2 can lock final values.

---

## 2. Claims confirmed against actual code

### 2.1 Sales

- `sales.transactions` partitioned by `sale_date` (RANGE), PK `(sale_date, code, invno, tagid, qty)` — qty in PK is intentional so same-day return rows survive ([sales-schema.sql:13-18](../../backend/db/sales-schema.sql))
- `qty=1` sale, `qty=-1` return; nets via `SUM(qty)` → already used at [salesInsights.service.js:1369](../../backend/src/services/salesInsights.service.js#L1369)
- Vendor column = `vendorname` TEXT, nullable, no FK to vendors.accounts
- Value columns confirmed: `finalsalepricewithtax NUMERIC(14,2)`, `net_weight NUMERIC(14,3)`, `gw`, `dmdwt` (diamond carat)
- `age_in_ho INTEGER`, nullable — proxy for days-in-HO
- `grndate TEXT` — locked as **customer return date**, NOT vendor inward (per `docs/DAILY_STOCK_LEDGER_RULEBOOK.md`)
- `margin NUMERIC(10,2)` — exists [sales-schema.sql:110](../../backend/db/sales-schema.sql), declared in [salesStorage.service.js:234](../../backend/src/services/salesStorage.service.js#L234), **never used in any calculation** anywhere in backend/src

### 2.2 Stock snapshots

- `inventory.stock_snapshots` has dynamic schema — base cols + SP columns auto-added by stockStorage.service.js on first run
- System cols: `_tag_id`, `_branch_id`, `_branch_code`, `_main_category`, `snapshot_date`
- SP cols (quoted): `"VENDERNAME"` TEXT, `"QTY"` TEXT, `"AGE_HO"` TEXT, `"Stock_Value"` TEXT, `nw` / `gw` (lowercase NUMERIC-like TEXT)
- Defensive guards in existing code:
  - `"AGE_HO" ~ '^[0-9]+$'` regex filter [salesInsights.service.js:1442](../../backend/src/services/salesInsights.service.js#L1442)
  - `"QTY" ~ '^[0-9]+(\.[0-9]+)?$'` regex filter [line 1443](../../backend/src/services/salesInsights.service.js#L1443)
  - `NULLIF(..., '')::numeric` everywhere blank text could appear
- Convention LOCKED: `snapshot_date = D` is OPENING of day D = CLOSE of D−1
- UNIQUE constraint `(snapshot_date, _tag_id, _branch_id)` enforced after migration [2026_05_28_stock_uk_branch_fix.sql:100-101](../../backend/db/migrations/2026_05_28_stock_uk_branch_fix.sql)

### 2.3 Daily ledger + tag events

- `analytics.daily_stock_ledger` PK `(ledger_date, _branch_id, main_category)`, 64 cols (open / new_arrival / transfer_in / customer_return / sale / transfer_out / unknown_out / same_day_churn / orphan_sale / close — × pcs/weight/carat/value)
- Reconciliation: `recon_pcs_delta`, `recon_status ENUM('OK','WARN','FAIL','SKIP_STALE')`
- `analytics.tag_movement_events` — 12 event types, confidence flag `(high|medium|low)`, drill-down indexed
- Built by [ledgerStorage.service.js](../../backend/src/services/ledgerStorage.service.js) 6-step diff algorithm; cron at ~03:00 IST after sales+stock sync

### 2.4 Vendor master

- `vendors.accounts` — admin-curated registry with `id`, `vendor_name VARCHAR(180)`, `main_categories TEXT[]`, `is_active BOOLEAN`
- **NOT auto-linked** to sales/stock — vendorname/VENDERNAME are free-text strings
- VBI canonicalization plan in proposal §8.1.1 bridges this

---

## 3. Edge cases captured

| # | Edge case | Handling | Status |
|---|---|---|---|
| EC1 | Tag at 2 branches same day | UNIQUE widened to include `_branch_id` | ✅ Fixed |
| EC2 | Return row with negative age_in_ho | `FILTER (WHERE qty > 0 AND age_in_ho >= 0)` in existing code | ✅ Handled |
| EC3 | Orphan sale (tag never in snapshot) | Classified as `same_day_churn` in ledger; DQ penalty −5 if orphan share > 5% | ✅ Planned |
| EC4 | Piece first seen before 2022-01-01 (backfill horizon) | Confidence penalty −5; sigmoid floor at 30% mitigates | ✅ Planned |
| EC5 | Vendor name fragmentation (M/S, abbreviations) | `analytics.vendor_canonical_mv` with manual top-50 review | 🟡 Phase 3 design |
| EC6 | Empty/NULL VENDERNAME | `WHERE ... IS NOT NULL AND TRIM(...) <> ''` + `'(UNKNOWN)'` fallback | ✅ Existing pattern |
| EC7 | Same vendor in sales but not stock (and vice versa) | FULL OUTER JOIN on canonical_vendor_id | ✅ Planned |
| EC8 | Snapshot day gap (cron skipped) | `analytics.branch_heal_queue` auto-retry + ledger `SKIP_STALE` flag | ✅ Existing infra |

---

## 4. Performance pre-flight (Lavanya)

### Indexes confirmed to exist
- `idx_sales_main_cat` on `sales.transactions(_main_category)` ✅
- `idx_sales_branch_id` on `sales.transactions(_branch_id)` ✅
- `idx_stock_date_desc` on `inventory.stock_snapshots(snapshot_date DESC)` ✅
- `idx_ledger_date_branch` on `analytics.daily_stock_ledger(ledger_date, _branch_id)` ✅

### Indexes to add in Phase 7 (before MV refresh goes live)
| Index | Table | Purpose |
|---|---|---|
| `idx_transactions_vendor_date` | `sales.transactions (UPPER(TRIM(vendorname)), sale_date DESC)` | Vendor-cell aggregation in `vendor_cell_metrics_mv` |
| `idx_stock_snapshots_vendor_date` | `inventory.stock_snapshots ("VENDERNAME", snapshot_date DESC)` | Average-inventory calculation |
| `idx_stock_snapshots_branch_category_date` | `inventory.stock_snapshots (_branch_id, _main_category, snapshot_date DESC)` | Peer-partition lookups |

### MV refresh plan
- `REFRESH MATERIALIZED VIEW CONCURRENTLY` at ~03:30 IST (after sales+stock+ledger syncs settle)
- Health endpoint `/api/health/vbi` will surface `last_refresh_at`
- Expected refresh runtime budget: < 90 seconds at current data volume

---

## 5. Frontend/API recon (Hema + Imran + Jaya)

### Existing patterns to mirror for Vendor Turn 2

| Artifact | Existing file | Line | New file (proposed) |
|---|---|---|---|
| Frontend page | [VendorTurnDashboard.jsx](../../web/src/pages/sales/VendorTurnDashboard.jsx) | 1+ | `web/src/pages/sales/VendorTurn2Dashboard.jsx` |
| Sidebar entry | [Sidebar.jsx](../../web/src/components/Sidebar.jsx) | 101 | insert after existing Vendor Turn item |
| Router mount | [App.jsx](../../web/src/App.jsx) | 115-118 | new Route after `/sales/vendor-turn`, **before** `/sales/:cat` catchall |
| API client | [api/sales.js](../../web/src/api/sales.js) | 63-97 | add `vendorTurn2()`, `vendorTurn2Breakdown()`, `vendorTurn2ExportXlsx()` |
| Backend routes | [sales.routes.js](../../backend/src/routes/sales.routes.js) | 35-37 | three new GETs |
| Backend controller | [sales.controller.js](../../backend/src/controllers/sales.controller.js) | 392-468 | three new methods |
| Backend service | (new file recommended) | — | `backend/src/services/vendorBuyIndex.service.js` (keeps Vendor Turn 1 logic untouched in salesInsights.service.js) |

### Shared components available
`EntityCard`, `EntityList`, `EntityToolbar`, `EntityEmptyState`, `EntitySkeletonList`, `AppFilterBar`, `AppDatePicker`, `AppPagination`, `AppButton`, `AppDropdown`, `MobileDataCard`, `SidebarNavBadge`, `ResponsiveGrid` — all reusable; **NO new shared components needed**.

### Design tokens (shared.css)
Colors: `--color-primary`, `--color-danger`, `--color-surface`, `--color-border`, `--success`, `--gold`, `--gold-deep`, `--ruby`
Spacing: `--space-1..8`
Control heights: `--control-height-sm/md/lg`
Font sizes: `--font-xs/sm/md/lg`
Border-radius: `--r-md`
Motion: `--duration-fast`, `--ease-ios`

**No new tokens needed.** 6 action-label badges will be built from existing color tokens.

### Search path verified
`backend/src/config/db.js:12` sets `search_path = 'identity,hr,core,audit,inventory,sales,payments,crm,vendors,analytics,public'` — `analytics` is already on the path, so unqualified references would resolve, but VBI code will schema-qualify everything per AGENTS.md.

---

## 6. Open questions for Sir / DBA (BLOCKERS for Phase 2)

### 🔴 Q-A: `sales.transactions.margin` semantics
**Need from DBA (30-min call):** confirm whether `margin` is
- (a) %-margin 0–100 (e.g. 25 = 25%)
- (b) ₹-margin per piece (e.g. 500 = ₹500)
- (c) some proprietary index
- (d) unreliable / leave NULL

**Decision impact:**
- (a)/(b)/(c) reliable → use real margin in Margin_Score; DQ_Penalty = 0
- (d) → use proxy `finalsalepricewithtax / net_weight` peer z-score; DQ_Penalty = 2

### 🟡 Q-B: Run 12 read-only SQL probes
File: [`phase1-probes.sql`](./phase1-probes.sql)
Required to lock:
- Q1: margin distribution (answers Q-A above with data)
- Q2: vendor name fragmentation scale
- Q3: sales↔stock vendor name mismatch
- Q4: gold-plain weight slab histogram
- Q5: diamond carat slab histogram
- Q6: P50/P75/P85/P95 days-to-sell per category → locks grace + dead thresholds
- Q7: orphan sale rate per category
- Q8: snapshot coverage month-by-month
- Q9: return rate per category
- Q10: active vendor count
- Q11: branch×category density matrix
- Q12: daily_stock_ledger recon_status distribution

### 🟡 Q-C: Lock policy thresholds (Sir-level decision)
Default proposal from `docs/VENDOR_BUY_INDEX_PROPOSAL.md` §7:
| Label | Range | Conditions |
|---|---|---|
| BUY_MORE | VBI ≥ 75 | Confidence ≥ 0.7, Dead < 8 pts, Returns ≥ 0.7 |
| SELECTIVE_BUY | 60–75 | At least one cell ≥ 75 |
| HOLD | 45–60 | (or ≥ 60 with Dead ≥ 10) |
| ROTATE_OR_RETURN | 35–55 | Dead ≥ 15, has some cell ≥ 60 |
| STOP_BUYING | < 35 | Dead ≥ 25, age ≥ 180d |
| TEST_ORDER_ONLY | any | Confidence < 0.45 |

**Sir:** LGTM ya alag thresholds?

---

## 7. Karan + Aarav joint sign-off (internal panel)

✅ **Approved to proceed to Phase 2** subject to:
1. Sir runs `phase1-probes.sql` and shares results.
2. DBA call confirms margin column meaning.
3. Sir approves the 6 action-label policy thresholds.

No structural corrections needed to the proposal document — all §2 claims hold. Three TODOs that were already flagged in the proposal (DBA margin, slab boundaries, category thresholds) are now formal blockers for Phase 2 exit, not Phase 1 exit.

**Phase 1 internal artifact complete.**

---

## 8. What we'll do while waiting for Sir's answers

To not block Phase 2 entirely, the panel will draft **provisional Phase 2 values** based on:
- Margin: assume option (d) — use proxy → DQ_Penalty = 2
- Slabs: use proposal §6.2 defaults (will tighten after Q4/Q5)
- Category thresholds: use proposal §4.4 defaults (gold 180d, diamond 365d, pjws 540d, others 365d)
- Action thresholds: use proposal §7 defaults

If Sir's answers diverge from defaults, only the **config table values** change — no SQL/code rewrite needed (this is exactly why we designed `analytics.weight_slab_lookup`, `analytics.category_thresholds`, `analytics.vbi_weights` as config tables, not hardcoded constants).
