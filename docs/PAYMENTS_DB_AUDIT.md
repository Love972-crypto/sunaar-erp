# PAYMENTS DASHBOARD — DATABASE AUDIT

> **Generated:** 2026-05-23
> **Scope:** Payments Dashboard (`/payments/dashboard`) — backend service, SQL views, frontend display.
> **Audit window for live numbers:** invoice_date BETWEEN 2026-05-01 AND 2026-05-23 (DATE column, both inclusive).

---

## 1. Files involved (Step 1)

### Backend
| Path | Purpose |
|---|---|
| [backend/src/services/paymentsInsights.service.js](../backend/src/services/paymentsInsights.service.js) | Main analytics service. Computes all dashboard cards (totals, byMode, branches, rsos, customers, returns, reconciliation, showroomHealth, billHealth). |
| [backend/src/services/payments.service.js](../backend/src/services/payments.service.js) | Sync orchestration (MSSQL SP → Postgres ingest). |
| [backend/src/services/paymentsStorage.service.js](../backend/src/services/paymentsStorage.service.js) | Schema bootstrap + partition mgmt + bulk insert. Calls `refreshAnalyticsCache` to refresh matviews. |
| [backend/src/services/paymentsHealing.service.js](../backend/src/services/paymentsHealing.service.js) | Auto-heal missing (date, branch) cells. |
| [backend/src/controllers/payments.controller.js](../backend/src/controllers/payments.controller.js) | HTTP layer — parses query params, calls service. |
| [backend/src/routes/payments.routes.js](../backend/src/routes/payments.routes.js) | Route wiring + role gating (super_admin only as of 2026-05-23). |
| [backend/src/cron/paymentsDaily.js](../backend/src/cron/paymentsDaily.js) | Midnight sync + intraday refresh. |
| [backend/src/cron/paymentsHealing.js](../backend/src/cron/paymentsHealing.js) | Heal cron. |
| [backend/db/payments-schema.sql](../backend/db/payments-schema.sql) | `payments.collections` table + partitions + system_flags. |
| [backend/db/payments-views.sql](../backend/db/payments-views.sql) | Views: `v_collections`, matviews: `v_bill_origin`, `v_bill_net`, plus `sales.v_bill_net`, `sales.v_bill_payment_check`. |

### Frontend
| Path | Purpose |
|---|---|
| [web/src/pages/payments/PaymentMethodPage.jsx](../web/src/pages/payments/PaymentMethodPage.jsx) | The actual dashboard page. KPI cards, Payment Integrity, Method Mix, Showroom/RSO/Customer leaderboards, Showroom Health. |
| [web/src/api/payments.js](../web/src/api/payments.js) | `paymentsApi.insights`, `paymentsApi.billHealth`, etc. |
| [web/src/utils/numberFormat.js](../web/src/utils/numberFormat.js) | `compactRs`, `fullRs`, `fullN`, `prettyDate` — shared formatters. |
| [web/src/components/sales/SalesDateField.jsx](../web/src/components/sales/SalesDateField.jsx) | Reused for FROM/TO inputs. |

### Database tables / views consumed
- **`payments.collections`** (partitioned) — raw voucher rows. Columns: `invoice_date DATE`, `code`, `invoice_no`, `doc_id`, `customer_id`, `cut_name`, `rso_name`, `invoice_amt`, 16 payment-mode columns (`app, cash, cc, cheque, cn, credit, neft, upi, adv, bok, coa, gep, grn, ibt, sep, sls`), `_branch_id`, `raw_row`.
- **`payments.v_collections`** (view) — projects `branch_code`/`branch_name` via current `branches`; adds `unique_bill_id`, `unique_customer_id`, `fy_year`, parsed `rso_emp_code`.
- **`payments.v_bill_origin`** (matview, v3 FY-keyed) — per-bill first date + FY anchor.
- **`payments.v_bill_net`** (matview) — per-bill net values (currently has sign-bug — workaround applied; see §3).
- **`sales.transactions`** (partitioned, line-level) — sale lines incl. qty<0 returns. Used directly for line-level computation.
- **`sales.v_bill_net`** (matview) — per-bill sales net (sign-bug affected — only consumed where line-level isn't an option).
- **`sales.v_bill_payment_check`** (view) — bill-level match against payments. **NO LONGER consumed** in dashboard rollup since the line-level rewrite (2026-05-23).

---

## 2. Current formulas as found in code

### 2.1 Headline KPI — "Total Collection"
**Frontend** [PaymentMethodPage.jsx:776-778](../web/src/pages/payments/PaymentMethodPage.jsx#L776-L778):
```js
const headlineValue = view === 'dashboard'
    ? (returns?.net_value ?? totals.value)
    : totals.value;
```
- For `view='dashboard'` → uses `returns.net_value` (sales-side NET).
- For per-mode views (gep/sls/...) → uses `totals.value` (payment-side sum of that mode).

**Backend `returns.net_value`** [paymentsInsights.service.js:321-357](../backend/src/services/paymentsInsights.service.js#L321-L357):
```
WITH lines AS (
    SELECT GREATEST(qty,0) * GREATEST(finalsalepricewithtax,0)        AS gross_line,
           CASE WHEN qty<0 THEN ABS(finalsalepricewithtax) ELSE 0 END  AS return_line
      FROM sales.transactions
     WHERE sale_date BETWEEN $from AND $to
)
SELECT SUM(gross_line) - SUM(return_line) AS net_value
```

### 2.2 "Gross Collection" (Payment Integrity card)
Same source as net — sales-side line-level: `SUM(GREATEST(qty,0) * GREATEST(price,0))`.

### 2.3 "GRN Returns" (Payment Integrity card)
Same source — sales-side line-level: `SUM(ABS(price) WHERE qty<0)`.

### 2.4 "Net Collection" (Payment Integrity card)
= `gross_value − return_value` from the same line-level CTE.

### 2.5 "Average Bill"
**[paymentsInsights.service.js:173-175](../backend/src/services/paymentsInsights.service.js#L173-L175)**:
```sql
CASE WHEN COUNT(DISTINCT unique_bill_id) > 0
     THEN COALESCE(SUM(invoice_amt), 0) / COUNT(DISTINCT unique_bill_id)
     ELSE 0 END::float AS avg_bill
```
**Currently GROSS-based** — uses `SUM(invoice_amt)` (payment-side gross), NOT `net_value`. This is **inconsistent** with the headline "Total Collection" which uses Net.

### 2.6 "Customers Touched"
`COUNT(DISTINCT unique_customer_id) FILTER (WHERE customer_id IS NOT NULL AND TRIM(customer_id)<>'')` from `payments.v_collections`. ✓ correct (no double-counting per design).

### 2.7 "Payment Methods" count
**Frontend** [PaymentMethodPage.jsx:879](../web/src/pages/payments/PaymentMethodPage.jsx#L879):
```js
valueRaw={fullN(activeModes.length)}
```
where `activeModes = normaliseMix(byMode).filter(m => Math.abs(m.value) > 0)`. ✓ counts only methods with non-zero collection.

### 2.8 "Payment Method Mix"
**Backend** [paymentsInsights.service.js:180-185](../backend/src/services/paymentsInsights.service.js#L180-L185):
```sql
SELECT COALESCE(SUM(app),0) AS app, ..., COALESCE(SUM(grn),0) AS grn, ...
  FROM payments.v_collections
 WHERE invoice_date BETWEEN $from AND $to
```
- Pay-side sum per mode column.
- Total = sum of all 16 modes = `SUM(invoice_amt)` (verified: ₹31.46 Cr = ₹31.46 Cr in live data — they reconcile to the rupee).
- **Basis: GROSS (payment-side)**, not net. Includes GRN mode (customer paid using GRN credit) — this is a **different concept** from the sales-side return value, even though they share the name "GRN".

### 2.9 "Sales vs Payments" diff
**[paymentsInsights.service.js:383-428](../backend/src/services/paymentsInsights.service.js#L383-L428)**:
```sql
sales_net  = SUM(positive_qty × positive_price) - SUM(|price| WHERE qty<0)  -- ₹30.36 Cr
pay_net    = SUM(invoice_amt)                                                -- ₹31.46 Cr
diff_net   = sales_net - pay_net                                             -- -₹1.10 Cr
```
**This is NOT wrongly copying GRN** — but mathematically it ALWAYS equals `−return_value` because:
- Payments side has no concept of refund (no negative invoice_amt rows in live data — verified 0 negatives in May 1-23).
- Sales side records returns as `qty<0` lines that reduce net.
- Therefore: `pay_net ≡ sales_gross`, so `diff_net ≡ sales_net − sales_gross = −return_value`.

So **"Sales vs Payments" and "GRN Returns" are mathematically the same number, just different labels**. The UI showing two cards that look identical is misleading even though both are individually correct.

### 2.10 "Showroom Wise"
Per-branch SUM(invoice_amt) — pay-side GROSS basis (NOT net). Reconciles to dashboard total via `SUM(invoice_amt)` = ₹31.46 Cr.

### 2.11 "Bill Coverage" (Payment Integrity)
`bills_total` = `COUNT(DISTINCT unique_bill)` from sales-side line filter (= 2,046 bills). Note: payments-side has 2,029. Slight mismatch because some sales-side bills haven't been paid yet OR cross-FY return artifacts add bills.

### 2.12 Showroom Health (separate from Showroom Wise)
Line-level computation (rewritten 2026-05-23). Sum reconciles with Reconciliation diff. See [docs/CONNECTION_AND_CONVERSION.md §7a](CONNECTION_AND_CONVERSION.md) for sign-bug context.

---

## 3. Duplicate calculation locations
| What | Where computed | Issue |
|---|---|---|
| `headlineValue` | Frontend `PaymentMethodPage.jsx:776-778` | Picks between `returns.net_value` and `totals.value` in JS. Should be one backend field. |
| `methodTotalAbs` | Frontend `PaymentMethodPage.jsx:101-102` recomputes mode-mix total | Backend already returns per-mode array. Frontend recomputes total to do %. Acceptable since simple sum, but a single backend `method_total` would be cleaner. |
| `methodShare` percentages | Frontend, JS | Backend should ship `pct` per mode so all consumers agree. ✓ Backend already does this on line 576 — frontend should consume `m.pct` instead of recomputing. |
| `compactRs` "−₹X" rendering | Multiple places in PaymentMethodPage.jsx | Some places use `compactRs(returns.return_value)`, others `compactRs(Math.abs(returns.return_value))`. Sign handling inconsistent. |

---

## 4. Suspicious / wrong calculations found
| # | Symptom | Root cause | Fix |
|---|---|---|---|
| **S1** | Average Bill (₹1.55 L) uses GROSS while Total Collection uses NET — inconsistent basis | `avg_bill = SUM(invoice_amt) / bills` in `totalsSql:173-175` while headline uses `returns.net_value` | Pick ONE basis (recommend NET) and use everywhere. Compute `avg_bill_net = net_value / bills` in returns block, expose it. |
| **S2** | "Sales vs Payments" diff card always equals "−GRN Returns" — looks like duplicate concern | Payments has no refund row in DB. `diff_net = sales_net − pay_total = −return_value` by math identity. | Either (a) remove the "Sales vs Payments" row from Payment Integrity panel because it's a derived restatement, OR (b) relabel it to "Pay-side excess (no refund vouchers)" + add caption explaining why it equals GRN. |
| **S3** | Payment Method Mix's GRN = ₹1.17 Cr vs Integrity GRN Returns = ₹1.10 Cr — looks like mismatch | They are **different concepts**: pay-side GRN-as-payment-mode (customer used GRN credit) vs sales-side return value (items returned). | Rename pay-side mode for clarity. Suggest: keep "GRN" code but display as **"GRN Credit (paid-via)"** in Method Mix, while keeping "GRN Returns" label in Integrity card. Add tooltip explaining the difference. |
| **S4** | Method rows with very small share show "0.0%" | Frontend `pct.toFixed(1)` — anything under 0.05% rounds to 0.0. | When `pct > 0 && pct < 0.1`, display `<0.1%` instead of `0.0%`. (Step 4 rule from spec.) |
| **S5** | Showroom row meta repeats customer count: `"627 customers - 706 bills - 627 customers"` | `renderSubtitle` for branches outputs `${row.code} - ${row.customers} customers`, then meta template appends `- ${row.bills} bills - ${row.customers} customers` again. | Fix in `PaymentLeaderboardSection` — drop the duplicated customer fragment from one side. |
| **S6** | Frontend has business logic in `headlineValue` switch | Backend should compute and ship one canonical `headlineValue` per view. | Backend response should include a top-level `headline: { value, basis: 'net'|'gross', label }` so frontend just displays. |
| **S7** | `compactRs` / `fullRs` inconsistent sign rendering for returns (`−₹X` sometimes shown via `Math.abs`, sometimes via signed) | No central formatter for "loss/return" values. | Add helper `compactRsLoss(n)` that always renders absolute value prefixed by `−`. Use everywhere returns are shown. |
| **S8** | Branch / RSO / Customer leaderboards use GROSS basis but Headline uses NET — they don't sum to the headline | Different basis | Add `net_value` per row to backend response (using same line-level approach as `returns`), or document that leaderboards are GROSS basis. |

---

## 5. Missing data / edge cases identified

| Edge case | Current behavior | Status |
|---|---|---|
| `customer_id IS NULL or empty` | Filtered out of `customers` count; not surfaced as "Walk-in" anywhere | Need explicit "Walk-in / Unknown Customer" bucket per spec Step 4.6 |
| `rso_name IS NULL or empty` | Filtered out of `rsos` count | Need explicit "Unassigned RSO" bucket per spec Step 4.5 |
| `branch_code` NULL/missing | `COALESCE(b.code, p.code, '—')` shows `—` — no explicit fallback bucket | OK but should be labeled "Unknown showroom" |
| Negative `invoice_amt` row (refund voucher) | **Zero rows in live data** for May 1-23 — verified via SQL | Documented; pay-side refunds NOT recorded |
| Zero-amount bills (`invoice_amt = 0`) | Counted in `bills` but contribute nothing | OK |
| Bill with sale activity but no payment | `bills_total` from sales-side line-level (`returns.bills_total`) may diverge from pay-side bill count (`totals.bills`) | Documented (sales 2,046 vs pay 2,029) — minor difference is expected |
| Cross-FY return bills | After v3 v_bill_origin fix, sale row and return row belong to different `unique_bill_id`s | Side effect: return-only bills appear as "missing payment" in Showroom Health. Filtered out in summary (only `gross > 0` counted as MISSING). |
| Cancelled bills | No explicit "cancelled" flag in payments.collections schema | If SP excludes them, they're already absent. Cannot verify without business rule. |
| Deleted bills | Hard-deleted from MSSQL SP source — not visible here. Sync re-pulls month → deletes & re-inserts | OK |
| Partial payment | A bill with multiple payment vouchers shows up as multiple rows under same `invoice_no`. SUM aggregates them correctly | OK |
| Advance payment (ADV mode) | Counted in `adv` column, included in mode mix | OK |

---

## 6. Hostinger live snapshot (May 1 → May 23, 2026)

Read-only queries already run against `Sunaar The Jeweller ERP` DB. Numbers documented for reference only — not modified.

### Payments side (`payments.v_collections`)
```
rows / unique_bills:   2,029 / 2,029
branches:              5 (CHK, MMK, DLK, PRA, DRG)
customers:             1,793  (distinct unique_customer_id)
rsos:                  111
sum(invoice_amt):      ₹31,45,58,417  (= ₹31.46 Cr)
sum(positive only):    ₹31,45,58,417   (NO negative invoice_amt rows exist in DB)
sum(negative only):    ₹0
```

### Per-mode SUM (₹) — all 16 method columns
```
cash    66,329,152  (21.09%)
cc      84,294,011  (26.80%)
upi      9,834,760  ( 3.13%)
neft       100,000  ( 0.03%)
adv     25,216,476  ( 8.02%)
coa     37,989,998  (12.08%)
gep     53,262,698  (16.93%)
grn     11,722,410  ( 3.73%)  ← payment-side "GRN credit" mode
sls     17,090,864  ( 5.43%)
ibt         73,400  ( 0.02%)
sep      8,644,648  ( 2.75%)
app, cheque, cn, credit, bok: all 0
─────────────────────────────────
TOTAL  314,558,417  (=invoice_amt SUM exactly)
```

### Sales side (`sales.transactions`, line-level)
```
lines:                  2,814
unique bills:           2,046
gross (qty>0 × price):  ₹31,45,57,363  (= ₹31.46 Cr)
returns (|price| qty<0): ₹1,09,92,358   (= ₹1.10 Cr)
net = gross - returns:  ₹30,35,65,005   (= ₹30.36 Cr)
```

### Cross-check reconciliation
| Metric | Source | Value |
|---|---|---:|
| Pay-side total (`SUM invoice_amt`) | `payments.v_collections` | **₹31.46 Cr** |
| Pay-side total (sum of 16 modes) | `payments.v_collections` | **₹31.46 Cr** ✓ matches |
| Sales-side gross | `sales.transactions` | **₹31.46 Cr** ✓ matches pay total |
| Sales-side returns | `sales.transactions` qty<0 | **₹1.10 Cr** |
| Sales-side NET | `gross − returns` | **₹30.36 Cr** |
| Sales vs Payments diff | `sales_net − pay_total` | **−₹1.10 Cr** (= −returns, by identity) |
| Pay-side GRN-mode SUM | `grn` column | **₹1.17 Cr** (DIFFERENT from sales return) |

---

## 7. Date filter audit

### Schema reality
`payments.collections.invoice_date` is **`DATE NOT NULL`** (not TIMESTAMP). [payments-schema.sql:33](../backend/db/payments-schema.sql#L33).

`sales.transactions.sale_date` is also DATE.

### Current code
- `buildWhere`: `WHERE invoice_date >= $1 AND invoice_date <= $2` — **both inclusive**.
- Returns / reconciliation / showroom-health: `BETWEEN $1::date AND $2::date` — both inclusive.

### Verdict
For DATE columns, `<= 'YYYY-MM-DD'` is **equivalent to `< 'YYYY-MM-DD' + 1 day`** because dates have no time component. The spec rule "TO + 1 day exclusive" applies to TIMESTAMP columns. Here it's irrelevant.

### Action
- No code change required for date filters in payments dashboard.
- Document the intent clearly in PAYMENTS_CALCULATION_SPEC.md.
- If `synced_at` (TIMESTAMPTZ) is ever used for filtering, then `< $to + INTERVAL '1 day'` rule applies — currently not used in any dashboard query.

---

## 8. Summary of issues to fix (priority order)

| # | Issue | Severity | Fix scope |
|---|---|---|---|
| 1 | S5 — Showroom row meta duplicate "X customers - Y bills - X customers" | UI bug visible | Trivial — drop duplicate fragment |
| 2 | S4 — "0.0%" for sub-0.1% methods | Misleading | Add `<0.1%` formatter |
| 3 | S3 — Two "GRN" labels confuse user | Information clarity | Rename pay-side to "GRN Credit (paid-via)" + tooltip |
| 4 | S1 — Average Bill basis mismatch (gross vs net headline) | Calc correctness | Expose `avg_bill_net` from returns block; use it on Net-headline view |
| 5 | S6 — Headline switch in frontend | Architecture | Backend should ship canonical `headline` object |
| 6 | S2 — "Sales vs Payments" duplicate of "GRN Returns" by math | Information clarity | Either remove or relabel with caption |
| 7 | S7 — Inconsistent sign rendering on returns | UI polish | Add `compactRsLoss` formatter |
| 8 | S8 — Leaderboard rows are GROSS basis vs NET headline | Reconciliation | Add `net_value` per row OR add a clear "(gross basis)" label |

---

## 9. Database write changes considered
**None required.** All issues are presentation / calculation in the service layer + UI. No schema changes, no data corrections to the DB itself.

## 10. Next steps
1. Write [PAYMENTS_CALCULATION_SPEC.md](PAYMENTS_CALCULATION_SPEC.md) — final locked formula per metric.
2. Implement Step 5 currency formatter + Step 6 backend contract (one canonical response shape).
3. Apply Step 7 specific fixes (duplicate label, sub-0.1% formatter, GRN rename).
4. Step 8 UI polish — only AFTER calc is locked.
5. Step 9 edge-case test script.
6. Step 10 [PAYMENTS_FINAL_REPORT.md](PAYMENTS_FINAL_REPORT.md).
