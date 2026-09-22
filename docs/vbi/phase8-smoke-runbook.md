# Phase 8 — Smoke Validation Runbook

**Status:** ⏳ awaiting deployment by Sir
**Owner:** Om (QA), with Pradeep (gate)
**Date:** 2026-05-27
**Predecessor:** Phase 7 (Implementation — complete, files written, NOT deployed)

> Code likha hua hai disk pe. Migration NAHI chali abhi. Yeh runbook tells Sir exactly **how** to deploy + verify, **what to check**, **when to roll back**, aur **30-day shadow protocol**.

---

## 1. Pre-deploy checklist (before any DB change)

- [ ] Sir + DBA call: lock `sales.transactions.margin` meaning (per Phase 1 Q-A blocker). Result decides whether DQ_Penalty stays at +2 or drops to 0.
- [ ] Sir confirms 6 action label thresholds per Phase 2 §5 — LGTM or override.
- [ ] Run `docs/vbi/phase1-probes.sql` Q1–Q12 against the live DB; paste results into a comment on this doc. Confirm:
   - Q1 margin distribution → confirms semantic
   - Q4/Q5 histograms → confirms slab boundaries
   - Q6 percentiles → confirms category thresholds
   - Q8 snapshot coverage → confirms >80% baseline
   - Q12 ledger recon → confirms <10% FAIL
- [ ] Backup DB (Hostinger automated daily snapshot + manual `pg_dump` of `analytics` schema).

---

## 2. Deployment commands (run on Hostinger VPS, in order)

> **STOP — read this before step 0 (added 22-Sep-2026).**
>
> **`git pull` on `main` is now a fatal command on this server.** `origin/main` is
> still at `e3b864e` (7-Sep-2026): it holds 19 of the 38 files `migrate.js` runs,
> its `backend/db/migrations/` holds 6 of 25, and it carries a **16-file**
> `migrate.js` of its own — so a pull would also overwrite the runner, and the
> deployer would not even get the 38-file list to count. `migrate.js` skips a
> missing file **in complete silence at exit code 0**
> (`backend/db/migrate.js:111`), and with `session_version` absent **nobody can
> log in at all** — `backend/src/middleware/auth.middleware.js:53` reads it on
> every request.
>
> The current code is on the branch **`backup/2026-09-21-erp-rebuild`**
> (commit `88a8cc3`). Replace step 0 below with the routed checkout in
> **`docs/implementation/HANDOVER_2026-09.md` §6.5 Step 1**, then follow its Step 2
> and count the entries in `backend/db/migrate.js`: **it must be 38.** If it is
> 16, you have `main` — stop and go back.
>
> This runbook is the May-2026 phase-8 vendor-buy-index procedure. Everything
> below step 0 is still correct for that feature; only how the code reaches the
> server has changed.

```bash
# 0) Get the code. DO NOT `git pull` on main - see the note above.
#    Use HANDOVER_2026-09.md 6.5 Step 1, then verify the 38-file count.
cd /opt/sunaar-erp

# 1) Apply migration (creates 4 MVs, 4 config tables, 1 helper fn, 1 view, 1 health view)
psql "$DATABASE_URL" -f backend/db/migrations/2026_05_27_vendor_buy_index.sql

# 2) First-time MV build (run OUTSIDE transaction; will block ~30-90s)
psql "$DATABASE_URL" -c "SELECT * FROM analytics.refresh_vbi_pipeline();"

# 3) Health check
psql "$DATABASE_URL" -c "SELECT * FROM analytics.vbi_health_v;"
# All rows should show 'OK' (or 'INFO' for vendor_count).

# 4) Manual canon review (Phase 6 F-6 gate — DO THIS BEFORE OPENING THE PAGE)
psql "$DATABASE_URL" -c "
   SELECT canonical_vendor_name, aka_spellings, spelling_count
     FROM analytics.vendor_canonical_mv
    WHERE spelling_count >= 2
    ORDER BY spelling_count DESC LIMIT 50;
"
# If you find a false merge (e.g. two different 'JAIN BROS' merged):
#   INSERT INTO analytics.vendor_canonical_overrides
#       (raw_vendor_name, canonical_vendor_id, canonical_vendor_name, set_by, note)
#   VALUES ('JAIN BROS SURAT', 'd17a3f...new-md5-hash...', 'JAIN BROS (SURAT)', 'admin', 'manually split from Mumbai vendor');
# Then re-run step 2.

# 5) Build the frontend
cd web && npm run build && cd ..

# 6) Restart backend (memory: only sunaar-erp-api, never sunaar-api)
pm2 restart sunaar-erp-api --update-env
```

**Total downtime:** none. Migration is additive (only CREATE statements, no ALTER on existing tables, no data deletion).

---

## 3. Smoke tests (run after deploy)

### 3.1 Backend smoke
```bash
# Get a fresh JWT (admin)
TOKEN=$(curl -s -X POST https://erp.anvatrix.cloud/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@anvatrix.org","password":"<pwd>"}' | jq -r .token)

# List endpoint
curl -s "https://erp.anvatrix.cloud/api/sales/vendor-turn-2?perPage=3" \
  -H "Authorization: Bearer $TOKEN" | jq '.summary, (.rows | length)'

# Health endpoint
curl -s "https://erp.anvatrix.cloud/api/sales/vendor-turn-2/health" \
  -H "Authorization: Bearer $TOKEN" | jq '.status, .checks'

# Drilldown for the top vendor
VID=$(curl -s "https://erp.anvatrix.cloud/api/sales/vendor-turn-2?perPage=1" \
  -H "Authorization: Bearer $TOKEN" | jq -r '.rows[0].canonicalVendorId')
curl -s "https://erp.anvatrix.cloud/api/sales/vendor-turn-2/breakdown?canonicalVendorId=$VID" \
  -H "Authorization: Bearer $TOKEN" | jq '.cells | length, .monthlyTrend | length'
```

Expected: list returns ≥ 1 row, health returns `OK`, drilldown returns ≥ 1 cell + ≤ 12 months.

### 3.2 Frontend smoke
Open https://erp.anvatrix.cloud/sales/vendor-turn-2 in browser:
- [ ] Sidebar shows "Vendor Turn 2" under Sales (with IconBox icon)
- [ ] Page loads without console errors
- [ ] KPI strip shows 6 action-label tiles with counts
- [ ] Category chips, action chips, search, sort, min-pcs, conf-slider, refresh, export all visible
- [ ] At least one vendor row renders with name, badge, VBI, scores
- [ ] Clicking expand chevron opens drilldown with cells table + monthly trend
- [ ] XLSX export downloads with 5 sheets (Overall + 4 categories)

### 3.3 Permission smoke
- [ ] super_admin sees page ✓
- [ ] admin sees page ✓
- [ ] branch_manager / manager / user see page (branch-scoped drilldown)
- [ ] vendor / inventory role → 403 Forbidden

---

## 4. Backtest validation (Om)

Run these queries against the live DB after first refresh:

### 4.1 Old vs New label diff
```sql
WITH vt1 AS (
    -- replicate the old verdict for comparison
    SELECT
        UPPER(TRIM(t.vendorname)) AS vendor,
        SUM(t.qty)::int AS sold,
        0 AS in_stock,  -- placeholder; need to join inventory.stock_snapshots
        CASE
            WHEN 1=1 THEN 'green'   -- TODO: paste old verdict logic
        END AS old_verdict
      FROM sales.transactions t
     WHERE t.vendorname IS NOT NULL
     GROUP BY 1
),
vt2 AS (
    SELECT vc.canonical_vendor_name AS vendor,
           v.action_label
      FROM analytics.vendor_buy_index_vendor_v v
      JOIN analytics.vendor_canonical_mv vc USING (canonical_vendor_id)
)
SELECT vt1.vendor, vt1.old_verdict, vt2.action_label
  FROM vt1 LEFT JOIN vt2 ON UPPER(TRIM(vt1.vendor)) = UPPER(TRIM(vt2.vendor))
 WHERE vt1.old_verdict IS DISTINCT FROM (
        CASE vt2.action_label
            WHEN 'BUY_MORE' THEN 'green'
            WHEN 'SELECTIVE_BUY' THEN 'green'
            WHEN 'HOLD' THEN 'amber'
            ELSE 'red'
        END);
```

### 4.2 BUY_MORE list (Phase 6 F-19 test)
```sql
SELECT canonical_vendor_name, vbi_90d, confidence_avg, dead_penalty_max, return_quality_avg
  FROM analytics.vendor_buy_index_vendor_v
 WHERE action_label = 'BUY_MORE'
 ORDER BY vbi_90d DESC;
```
**Expected:** ≥ 5% of total vendor count. If < 5%, relax Dead threshold per Phase 6 F-19 by UPDATE on `analytics.vbi_action_thresholds`.

### 4.3 STOP_BUYING capital release estimate
```sql
SELECT
    COUNT(*) AS stop_vendors,
    SUM(current_stock_value) AS total_stock_locked,
    SUM(dead_stock_value)    AS dead_capital,
    SUM(dead_stock_value) * 0.7 AS expected_recoverable_via_clearance  -- 70% recovery assumption
  FROM analytics.vendor_buy_index_vendor_v
 WHERE action_label IN ('STOP_BUYING', 'ROTATE_OR_RETURN');
```

### 4.4 Velocity ↔ SellThrough correlation (Phase 6 F-5)
```sql
SELECT CORR(velocity_score, sellthrough_score) AS pearson_r
  FROM analytics.vendor_buy_index_mv
 WHERE velocity_score IS NOT NULL AND sellthrough_score IS NOT NULL;
```
**Expected:** |r| < 0.85. If > 0.85, update `analytics.vbi_weights` to (velocity 0.40, sellthrough 0.10, margin 0.30).

### 4.5 Manual 10-vendor sanity check
Sir + buying team pick 10 vendors (5 favourites + 5 known-bad). Compare to VBI label:

| Vendor | Buying team verdict | VBI label | Match? | Notes |
|---|---|---|---|---|
| (vendor 1) | favourite | ? | ? | |
| ... | ... | ? | ? | |
| (vendor 10) | stop-list | ? | ? | |

**Pass criterion:** ≥ 7/10 match. If < 7, debug the mismatches before opening to wider audience.

---

## 5. 30-day shadow protocol

1. Vendor Turn 1 (`/sales/vendor-turn`) stays live. **Do not deprecate.**
2. Vendor Turn 2 (`/sales/vendor-turn-2`) is open to all CORE_STAFF_ROLES from day 1.
3. Each Friday for 4 weeks, buying team reviews:
   - Newly-flipped vendors (any label change vs last week)
   - Top 5 BUY_MORE candidates — agree or disagree?
   - Top 5 STOP_BUYING candidates — agree or disagree?
4. Week 4 decision gate (with Sir):
   - **Promote:** if buying team trusts VBI labels ≥ 70% of the time → redirect `/sales/vendor-turn` → `/sales/vendor-turn-2` in App.jsx
   - **Iterate:** if < 70%, identify systemic mismatches, tune via config tables (no code redeploy needed), shadow another 2 weeks
   - **Hold:** stay parallel for another month

---

## 6. Daily cron (set up Day 1)

Add to crontab on Hostinger VPS:
```cron
# Vendor Buy Index — refresh at 03:30 IST after sales+stock+ledger settle
30 22 * * * cd /opt/sunaar-erp && psql "$DATABASE_URL" -c "SELECT * FROM analytics.refresh_vbi_pipeline();" >> /var/log/sunaar/vbi-refresh.log 2>&1
# Note: 22:00 UTC = 03:30 IST
```

If preferred, hook into pm2 cron module via Node:
```js
// In backend/src/cron/vbiRefresh.js (new file)
import cron from 'node-cron';
import { vendorTurn2Refresh } from '../services/vendorBuyIndex.service.js';
cron.schedule('30 3 * * *', async () => {
    try { await vendorTurn2Refresh({ force: true }); }
    catch (e) { console.error('VBI cron failed:', e.message); }
}, { timezone: 'Asia/Kolkata' });
```

Per memory `feedback_pool_management.md`: cron is opt-in via env flag `CRON_VBI_REFRESH=1`. Do NOT run on boot.

---

## 7. Rollback plan (if something goes wrong)

```sql
-- 1. Remove sidebar entry, frontend route, controller methods, service file via git revert
git revert <commit-hash>; git push

-- 2. Drop all analytics.vbi_* objects:
BEGIN;
  DROP VIEW              IF EXISTS analytics.vbi_health_v;
  DROP VIEW              IF EXISTS analytics.vendor_buy_index_vendor_v;
  DROP MATERIALIZED VIEW IF EXISTS analytics.vendor_buy_index_mv;
  DROP MATERIALIZED VIEW IF EXISTS analytics.vendor_cell_metrics_mv;
  DROP MATERIALIZED VIEW IF EXISTS analytics.vendor_breadth_mv;
  DROP MATERIALIZED VIEW IF EXISTS analytics.tag_lifecycle_mv;
  DROP MATERIALIZED VIEW IF EXISTS analytics.vendor_canonical_mv;
  DROP FUNCTION          IF EXISTS analytics.refresh_vbi_pipeline();
  DROP FUNCTION          IF EXISTS analytics.fn_canonical_vendor_id(TEXT);
  DROP TABLE             IF EXISTS analytics.vendor_canonical_overrides;
  DROP TABLE             IF EXISTS analytics.weight_slab_lookup;
  DROP TABLE             IF EXISTS analytics.category_thresholds;
  DROP TABLE             IF EXISTS analytics.vbi_weights;
COMMIT;
```

**Source tables untouched** — Vendor Turn 1 keeps working at all times.

---

## 8. Acceptance criteria for Phase 8 sign-off

- [ ] Migration applied without error
- [ ] All `analytics.vbi_health_v` checks return 'OK' or 'INFO'
- [ ] Top-50 canon mappings reviewed; false merges overridden
- [ ] Page loads at /sales/vendor-turn-2 with ≥ 1 vendor row
- [ ] Drilldown works (cells table + monthly trend visible)
- [ ] XLSX export downloads with 5 sheets
- [ ] 10-vendor sanity check ≥ 7/10 match
- [ ] BUY_MORE list ≥ 5% of vendor count (OR thresholds adjusted)
- [ ] Velocity ↔ SellThrough corr |r| < 0.85 (OR weights adjusted)
- [ ] Daily refresh cron scheduled

**Sign-off:** Sir, Om, Pradeep.

---

## 9. Known v1.0 / v1.1 limitations status

### Closed in Phase 9 (v1.0 cleanup) ✅
1. ~~`consistency_score` placeholder 0.5~~ → **CLOSED**. Real monthly-CV term computed in `analytics.vendor_breadth_mv.monthly_consistency_term` (coefficient of variation over L12 monthly piece counts).
2. ~~Phase 6 P-9 `snapshot_coverage_pct`~~ → **CLOSED**. Surfaced in `vendor_buy_index_vendor_v` and API response; UI shows coverage badge in metrics row, amber if <80%.
3. ~~Phase 6 P-11 TEST_ORDER_ONLY noise~~ → **CLOSED**. Sub-group collapsed below main list; expand to view.
4. ~~Phase 6 F-23 sparkline readability~~ → **CLOSED**. Replaced with trend arrow (↑/↓/→).

### Closed in Phase 10 (v1.1 backlog) ✅
5. ~~`vbi-1.1-multi-window`~~ → **CLOSED**. `vendor_buy_index_mv` now computes `vbi_cell_90d`, `vbi_cell_180d`, `vbi_cell_365d` separately (different velocity per window, separate peer-percentile-rank). `vendor_buy_index_vendor_v` exposes `vbi_90d / vbi_180d / vbi_365d / final_vbi`, where `final_vbi = 0.50 × 90d + 0.30 × 180d + 0.20 × 365d` (or 0.70 / 0.30 / 0 for vendors 90-180d old). Action label rules now use `final_vbi`, not just `vbi_90d`. Trend arrow shows 90d vs final blend direction.
6. ~~`vbi-1.1-exchange-split`~~ → **CLOSED**. `vendor_cell_metrics_mv` adds `true_returned_pcs_365d` and `exchange_pcs_365d` columns via window-function bill-pairing in `sales_resolved` CTE (qty<0 row counts as exchange when same-bill has a qty>0 row of a different tagid). `ReturnQuality_Score` uses `true_returned_pcs_365d` (exchanges excluded). UI shows "Returns: N +X ex." in metrics row.

### No remaining v1.0 limitations
All design-document gaps are now closed in code. Phase 8 smoke testing remains the only step left before promotion.

### Deferred to v1.2+ (genuinely future scope)
- **Returns vs vendor RTV split** — we treat all `qty<0` as customer-side; vendor-returned-to-supplier flow not tracked. Would need GRN/RTV pipeline first.
- **Forecasting** — VBI is descriptive, not predictive. ARIMA / Prophet on monthly cells is a separate project.
- **Per-RSO performance overlay** — current scope is vendor-centric; cross-tabulating with RSO needs a different MV.

---

**Status when complete:** v1.0 LIVE for 30-day shadow run. Old `/sales/vendor-turn` stays parallel until Week 4 promote decision.
