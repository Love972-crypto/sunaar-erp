# Phase 4 — API Contract

**Status:** ✅ Internal panel sign-off
**Owners:** Jaya (Backend API), Aarav (Data Architect)
**Reviewed by:** Hema (Frontend will consume), Imran (UX expectations), Manish (input validation)
**Date:** 2026-05-27
**Exits to:** Phase 5 — UI/UX Contract

> Mirrors the existing `/api/sales/vendor-turn/*` route shape so the frontend team has familiar patterns. Auth + role scopes match. New service file `vendorBuyIndex.service.js` keeps Vendor Turn 1 (live) untouched.

---

## 1. Endpoint inventory

| Method | Path | Purpose | Auth + Role |
|---|---|---|---|
| GET | `/api/sales/vendor-turn-2`              | Paginated vendor list with VBI + action label | `requireAuth` + `allowRead` |
| GET | `/api/sales/vendor-turn-2/breakdown`    | Cell-level breakdown for one vendor (drilldown) | `requireAuth` + `allowRead` |
| GET | `/api/sales/vendor-turn-2/export.xlsx`  | Multi-sheet XLSX (Overall + 4 categories) | `requireAuth` + `allowRead` |
| GET | `/api/sales/vendor-turn-2/health`       | Pipeline health (last refresh, weights sum, etc.) | `requireAuth` + `allowRead` |
| POST | `/api/sales/vendor-turn-2/refresh`     | Manual MV refresh (admin only, opt-in via flag) | `requireAuth` + `super_admin` |

**Mount order in [sales.routes.js](../../backend/src/routes/sales.routes.js#L34)** — insert immediately after existing `/vendor-turn` routes (lines 35–37). All five new routes go in a contiguous block; comment line `// === Vendor Turn 2 (VBI) ===` separates them.

---

## 2. `GET /api/sales/vendor-turn-2` — list

### Query params

| Param | Type | Default | Validation | Notes |
|---|---|---|---|---|
| `period` | enum | `90d` | one of `90d` / `180d` / `365d` / `lifetime` | drives which VBI column is surfaced |
| `branchId` | int? | null | must exist in core.branches; non-admin restricted to user's branch | omit = all branches user can see |
| `mainCategories` | CSV | empty | values in `{gold-plain,diamond-jewellery,pjws,others}` | empty = all |
| `weightSlabs` | CSV | empty | slab_code values from analytics.weight_slab_lookup | empty = all |
| `actions` | CSV | empty | values in `{BUY_MORE,SELECTIVE_BUY,HOLD,ROTATE_OR_RETURN,STOP_BUYING,TEST_ORDER_ONLY}` | empty = all |
| `confidenceMin` | float? | 0 | 0..1 | filter out low-confidence by slider |
| `minPieces` | int? | 5 | ≥ 0 | filter noise vendors |
| `q` | string? | null | max 80 chars, ILIKE-safe | search vendor canonical name OR aka spelling |
| `sortBy` | enum | `vbi_desc` | see §2.1 | |
| `page` | int | 1 | ≥ 1 | |
| `perPage` | int | 25 | 1..100 (admin), 1..50 (other) | |

### 2.1 Allowed sort values

`vbi_desc`, `vbi_asc`, `velocity_desc`, `velocity_asc`, `margin_desc`, `margin_asc`, `ageing_desc` (i.e. *best* ageing first), `ageing_asc`, `dead_desc` (worst dead first), `dead_asc`, `confidence_desc`, `confidence_asc`, `received_desc`, `received_asc`, `stockvalue_desc`, `stockvalue_asc`, `returns_asc` (lowest return rate first), `relationship_desc`.

Invalid sort → 400 `{ error: "INVALID_SORT", allowed: [...] }`.

### 2.2 Response 200 — shape

```jsonc
{
  "asOf": "2026-05-27T03:30:00.000Z",
  "lastRefresh": "2026-05-27T03:30:14.812Z",
  "period": "90d",
  "summary": {
    "totalVendors":     348,
    "byAction": {
      "BUY_MORE":         42,
      "SELECTIVE_BUY":    88,
      "HOLD":            116,
      "ROTATE_OR_RETURN": 54,
      "STOP_BUYING":      36,
      "TEST_ORDER_ONLY":  12
    },
    "deadStockValueTotal": 28400000,
    "currentStockValueTotal": 412500000
  },
  "rows": [
    {
      "canonicalVendorId":   "8f3c…",
      "canonicalVendorName": "ROYAL JEWELLERS",
      "akaSpellings":        ["ROYAL JEWELLERS", "M/S ROYAL JEWELLERS", "ROYAL JLRS"],
      "spellingCount":       3,
      "vendorAgeDays":       1235,
      "actionLabel":         "SELECTIVE_BUY",
      "reasonText":          "SELECTIVE_BUY for gold-plain 5–10g @ BR1 (VBI 82); weaker in pjws 30–60g @ HO",
      "vbi90d":              68.4,
      "vbi180d":             71.2,
      "vbi365d":             65.8,
      "finalVbi":            68.6,
      "scores": {
        "velocity":      0.71,
        "sellThrough":   0.64,
        "margin":        0.58,
        "ageing":        0.82,
        "consistency":   0.55,
        "returnQuality": 0.91
      },
      "confidence":        0.88,
      "deadStockPenalty":  6.4,
      "dataQualityPenalty": 5,
      "rawMetrics": {
        "soldPcs90d":         142,
        "soldPcs365d":        612,
        "soldValue90d":       8920000,
        "currentStockPcs":    87,
        "currentStockValue":  4250000,
        "deadStockValue":     272000,
        "weightedAvgAgeDays": 128,
        "returnedPcs365d":    18
      },
      "bestCell":  { "category": "gold-plain", "slab": "5–10g",  "branchCode": "BR1", "vbi": 82.1 },
      "worstCell": { "category": "pjws",       "slab": "30–60g", "branchCode": "HO",  "vbi": 41.7 }
    }
    /* … more rows … */
  ],
  "pagination": {
    "page": 1,
    "perPage": 25,
    "totalRows": 348,
    "totalPages": 14
  }
}
```

### 2.3 Errors

| Status | Code | When |
|---|---|---|
| 400 | `INVALID_PERIOD` | period not in enum |
| 400 | `INVALID_SORT` | sortBy not in allowed |
| 400 | `INVALID_CATEGORY` | unknown main_category slug |
| 400 | `INVALID_SLAB` | unknown slab_code |
| 400 | `INVALID_ACTION` | unknown action label |
| 401 | `UNAUTHORIZED` | requireAuth fail |
| 403 | `BRANCH_FORBIDDEN` | non-admin requesting branch they don't own |
| 503 | `VBI_NOT_REFRESHED` | MV is empty (first-time setup) |

---

## 3. `GET /api/sales/vendor-turn-2/breakdown` — drilldown

### Query params

| Param | Type | Required | Notes |
|---|---|---|---|
| `canonicalVendorId` | string | yes | 32-char MD5 hex |
| `period` | enum | no | default `90d` |
| `includeTags` | bool | no | default false; when true, returns up to 200 in-stock tag IDs for ageing drill |

### Response 200

```jsonc
{
  "canonicalVendorId":   "8f3c…",
  "canonicalVendorName": "ROYAL JEWELLERS",
  "actionLabel":         "SELECTIVE_BUY",
  "finalVbi":            68.6,
  "cells": [
    {
      "branchId":     2,
      "branchCode":   "BR1",
      "mainCategory": "gold-plain",
      "weightSlab":   "gp_5_10",
      "weightSlabLabel": "5–10g",
      "vbi":          82.1,
      "scores": { /* same 6 */ },
      "rawMetrics":   { /* same as list, scoped to cell */ },
      "peerCount":    47,
      "verdict":      "best cell"
    }
    /* … cells sorted by vbi desc … */
  ],
  "monthlyTrend": [
    { "month": "2025-12", "soldPcs": 24, "soldValue": 1850000, "stockValue": 4500000 },
    { "month": "2026-01", "soldPcs": 31, "soldValue": 2410000, "stockValue": 4400000 }
    /* … L12 months … */
  ],
  "stockAgeingBuckets": {
    "lt_30d":    12,
    "30_90d":    22,
    "90_180d":   28,
    "180_365d":  18,
    "gt_365d":    7
  },
  "tagSample": [    // only present when includeTags=true
    { "tagId": "TAG-…", "ageDays": 412, "stockValue": 38000, "branchCode": "HO" }
  ]
}
```

### Errors

- 400 `INVALID_VENDOR_ID` (not 32-char hex)
- 404 `VENDOR_NOT_FOUND` (canonical_vendor_id not in `analytics.vendor_canonical_mv`)

---

## 4. `GET /api/sales/vendor-turn-2/export.xlsx`

Same query params as list endpoint (no pagination — caps at 5000 rows for non-admin, 50000 for admin).

**Workbook structure** (mirrors existing Vendor Turn export):

| Sheet | Contents |
|---|---|
| `Overall`           | All rows, all columns |
| `Gold-Plain`        | Filtered `_main_category='gold-plain'` |
| `Diamond-Jewellery` | Filtered `_main_category='diamond-jewellery'` |
| `PJWS`              | Filtered `_main_category='pjws'` |
| `Others`            | Filtered `_main_category='others'` |
| `Cells`             | Cell-level rows (one row per vendor × branch × category × slab) for power users |
| `Notes`             | Calculation formulas + run timestamp |

Response headers:
```
Content-Type:        application/vnd.openxmlformats-officedocument.spreadsheetml.sheet
Content-Disposition: attachment; filename="vendor-turn-2-2026-05-27.xlsx"
```

---

## 5. `GET /api/sales/vendor-turn-2/health`

Surfaces `analytics.vbi_health_v` for monitoring.

### Response 200

```jsonc
{
  "status": "OK",            // OK | WARN | FAIL
  "checks": [
    { "metric": "weights_sum",         "value": "1.000",                "status": "OK" },
    { "metric": "categories_configured","value": "4",                    "status": "OK" },
    { "metric": "last_refresh",        "value": "2026-05-27T03:30:14",  "status": "OK" },
    { "metric": "vendor_count",        "value": "348",                  "status": "INFO" }
  ],
  "warnings": []
}
```

Cache: in-memory 60s — health doesn't need to be per-request fresh.

---

## 6. `POST /api/sales/vendor-turn-2/refresh`

Admin-only manual trigger. Calls `analytics.refresh_vbi_pipeline()`.

### Request body
```jsonc
{ "force": true }   // optional; when true skips "refreshed recently" guard
```

### Response 200
```jsonc
{
  "status": "ok",
  "refreshed": [
    { "mv": "vendor_canonical_mv",  "durationMs":  812 },
    { "mv": "tag_lifecycle_mv",     "durationMs": 3421 },
    { "mv": "vendor_cell_metrics_mv","durationMs": 8912 },
    { "mv": "vendor_buy_index_mv",  "durationMs": 6204 }
  ],
  "totalDurationMs": 19349
}
```

Guard: if last refresh < 5 min ago AND `force=false`, return 429 `RECENTLY_REFRESHED`.

Throttle: max 1 concurrent invocation; second returns 409 `REFRESH_IN_PROGRESS`.

---

## 7. Validation rules (Manish red-team review)

| Concern | Rule |
|---|---|
| SQL injection via `q` | parameterized via `$N`, never string-concat; ILIKE wraps `'%' || $N || '%'` |
| Branch escalation | non-admin `_branch_id` is forced to user's `branchIds` array; query rejects if user requests another |
| Action label spoofing | enum check before query — error returned, no fallthrough |
| Massive perPage | hard cap 100 (admin) / 50 (others) — middleware rejects > value with 400 |
| Stale MV | check `vbi_health_v.last_refresh` > 36h → return 503 with refresh hint |
| Empty MV (first install) | check `(SELECT COUNT(*) FROM analytics.vendor_buy_index_mv) = 0` → 503 `VBI_NOT_REFRESHED` |
| Concurrent refresh on weak hardware | session-level advisory lock `pg_advisory_lock(847291)` — second call returns 409 instead of running parallel REFRESH |

---

## 8. Backend module structure

```text
backend/src/
├── services/
│   ├── salesInsights.service.js      ← UNTOUCHED (Vendor Turn 1 stays alive)
│   └── vendorBuyIndex.service.js     ← NEW: vendorTurn2List, vendorTurn2Breakdown, vendorTurn2ExportXlsx, vendorTurn2Health, vendorTurn2Refresh
├── controllers/
│   └── sales.controller.js            ← add 5 handlers at the end of the file
├── routes/
│   └── sales.routes.js                ← add 5 routes after line 37
└── (no new utils needed — reuse pagination, branchScope, dateRangeBounds)
```

Frontend client `web/src/api/sales.js` adds 5 methods:
- `vendorTurn2(params)`
- `vendorTurn2Breakdown({ canonicalVendorId, period, includeTags })`
- `vendorTurn2ExportXlsx(params)`
- `vendorTurn2Health()`
- `vendorTurn2Refresh({ force })` — admin only

---

## 9. Versioning

Response includes top-level `apiVersion: "vbi-1.0"` so frontend can detect breaking changes:

```jsonc
{ "apiVersion": "vbi-1.0", "asOf": "...", "rows": [...] }
```

Add this to all 4 GET endpoints.

---

## 10. Panel sign-off

- **Jaya:** ✅ "Routes mirror existing Vendor Turn 1 pattern; response shape extends it cleanly. Five endpoints fit on one screen of `sales.routes.js`."
- **Aarav:** ✅ "Service file separation keeps the live dashboard untouched. Mount order avoids `/sales/:cat` catchall."
- **Hema:** ✅ "Response shape gives me everything I need — bestCell/worstCell drives the per-row reason; cells array drives drilldown. No need to round-trip."
- **Imran:** ✅ "Pagination ceilings + min-pieces default of 5 match dashboard density expectations."
- **Manish:** ⚠️ "Phase 6 verifies: q-parameter ILIKE injection, branch escalation, and stale-MV 503 path are tested."
- **Pradeep:** ✅ "EXIT APPROVED for Phase 4. Phase 5 (UI/UX contract) cleared."

---

## 11. Exit checklist

- [x] 5 endpoints fully specified
- [x] Request validation rules listed
- [x] Response JSON shape with every field documented
- [x] Error codes enumerated
- [x] Auth + role scope per endpoint
- [x] Mount order documented (after vendor-turn, before `/sales/:cat`)
- [x] No new shared utilities needed
- [x] apiVersion tag added
- [x] Security review (Manish) included

**🟢 Phase 4 EXIT. Phase 5 cleared.**
