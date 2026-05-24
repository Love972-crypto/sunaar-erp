# PAYMENTS DASHBOARD — CALCULATION SPEC (LOCKED)

> **Version:** v1 (2026-05-23)
> **Status:** Locked. Any change here must be discussed and re-versioned.
> **Companion docs:** [PAYMENTS_DB_AUDIT.md](PAYMENTS_DB_AUDIT.md), [CONNECTION_AND_CONVERSION.md](CONNECTION_AND_CONVERSION.md).

This document is the **single source of truth** for every number on the Payments Dashboard. Frontend MUST NOT recompute these. Backend MUST emit them already finalised.

---

## 1. Date window contract

| Frontend sends | Backend interprets | SQL |
|---|---|---|
| `from` = "YYYY-MM-DD" | `from` inclusive | `invoice_date >= $from::date` |
| `to`   = "YYYY-MM-DD" | `to` inclusive (whole day) | `invoice_date <= $to::date` |

**Rationale:** `invoice_date` and `sale_date` are `DATE` columns (no time component). Both-ends inclusive is mathematically equivalent to "from 00:00 inclusive, to 23:59:59 inclusive" or to "from 00:00 inclusive, to+1 day exclusive" — they all match the same rows.

`from > to` is rejected at the controller — returns 400.

**One window, applied uniformly to all queries:**
- totals
- per-mode breakdown
- branches / RSOs / customers
- daily / monthly trend
- returns block (uses `sale_date` on sales.transactions)
- reconciliation (uses both `sale_date` and `invoice_date` independently per side)
- showroom health (uses both, same way)
- billHealth (drill-down)
- transactions export

---

## 2. Source of truth per metric

### 2.1 Headline — "Total Collection" (the big number)

**Formula (locked):**
```
total_collection = sum_positive_sale_lines − sum_returned_sale_lines

where:
  sum_positive_sale_lines  = SUM(GREATEST(qty,0) * GREATEST(finalsalepricewithtax,0))
  sum_returned_sale_lines  = SUM(ABS(finalsalepricewithtax)) WHERE qty < 0

From: sales.transactions WHERE sale_date BETWEEN $from AND $to
```

**Basis: NET (sales-side).**

**Why sales-side, not payment-side?** Because:
- Payments side has no concept of refund — `negative invoice_amt` rows don't exist in this DB (verified 0 such rows).
- Sales side records returns as `qty<0` lines.
- Customers care about "net amount kept" — that's gross minus returns.
- Reconciliation: `sales_gross ≡ pay_total` (verified to the rupee in live data); `net = gross − returns`.

**Backend response field:** `headline.value`
**Display:** `compactRs(headline.value)` with full-rupee tooltip.

---

### 2.2 "Gross Collection"

**Formula:**
```
gross = SUM(GREATEST(qty,0) * GREATEST(finalsalepricewithtax,0))
FROM sales.transactions WHERE sale_date BETWEEN $from AND $to
```
**Backend field:** `returns.gross_value`

---

### 2.3 "GRN Returns"

**Formula:**
```
grn_returns = SUM(ABS(finalsalepricewithtax)) WHERE qty < 0
FROM sales.transactions WHERE sale_date BETWEEN $from AND $to
```
**Always non-negative (positive magnitude).** Display as `−₹X.XX Cr` (sign added by formatter for context).

**Backend field:** `returns.return_value`

**⚠ Naming clarification:**
- **"GRN Returns" card** = sales-side items returned (this metric).
- **"GRN" in Payment Method Mix** = `grn` column in `payments.collections` = customer paid USING GRN credit (different concept).
- These are NEVER equal. The Payment Method Mix entry will be displayed as **"GRN Credit (paid-via)"** to disambiguate.

---

### 2.4 "Net Collection"

**Formula:** `net = gross − grn_returns`
**Backend field:** `returns.net_value`
**Must equal `headline.value`** (same source).

---

### 2.5 "Bills" / "Bill Coverage"

**Formula:** `COUNT(DISTINCT (_branch_id || '/' || invno))` from sales-side lines in window.
**Backend field:** `returns.bills_total`

**Pay-side bill count** (`totals.bills`) may differ slightly (sales-side counts bills with any line in window, pay-side counts bills with any voucher in window). Both shown but headline reconciliation uses sales-side.

---

### 2.6 "Average Bill"

**Formula (locked — NET basis):**
```
average_bill = returns.net_value / returns.bills_total    (if bills > 0 else 0)
```
**Backend field:** `returns.avg_bill_net`

This **replaces** the previous `totals.avg_bill = SUM(invoice_amt)/COUNT(bills)` which was gross-basis. The headline shows NET, the average must use NET too.

---

### 2.7 "Customers Touched"

**Formula:** `COUNT(DISTINCT unique_customer_id) FILTER (WHERE customer_id IS NOT NULL AND TRIM(customer_id)<>'')` from `payments.v_collections`.
**Backend field:** `totals.customers`

**Walk-in / Unknown bucket:** Customers with empty `customer_id` are aggregated into a separate single bucket labelled **"Walk-in / Unknown Customer"** in the Customer leaderboard. Excluded from the headline customer count.

---

### 2.8 "Payment Methods" count

**Formula:** `COUNT(modes WHERE SUM(mode) > 0)` over the 16 mode columns.
**Backend field:** `methodSummary.activeMethodCount`

**Active method = one with non-zero collection in the window.** Methods with zero (e.g. cheque, app, bok if unused) are excluded.

---

### 2.9 "Payment Method Mix"

**Formula:** per-mode `SUM(mode_column)` from `payments.v_collections` in window.

**Backend field:** `methodMix` = array of `{ mode, label, value, pct }`.

```
pct = mode_value / SUM(all 16 modes) × 100
```

- **Basis: GROSS (payment-side).** The Payment Method Mix shows ALL collected money, NOT net of returns. Because payment-side has no negative invoice_amt rows, gross-of-modes = `SUM(invoice_amt)` = `sales_gross` exactly.
- This is intentionally **different** from the Net headline. The Payment Method Mix answers "how was the money collected" — the answer is not affected by which items were returned later.
- A caption on the panel explicitly states **"Gross basis — includes amounts later refunded as GRN"**.

**Sub-0.1% display rule:**
```
if pct > 0 && pct < 0.1: show "<0.1%"
else                   : show `${pct.toFixed(1)}%`
```
Never display "0.0%" for a non-zero method.

---

### 2.10 "Showroom Wise Payments"

**Formula:** `SUM(invoice_amt)` per `branch_code` from `payments.v_collections` in window.
**Backend field:** `branches[]` with `code, name, value, bills, customers, method_mix`.

**Basis: GROSS (payment-side).** Total of `branches[].value` reconciles **exactly** to `methodSummary.sum_all_modes` = `totals.value` (pay-side total).

Does NOT reconcile to `headline.value` (which is NET). This is documented in the panel caption: **"Showroom-wise GROSS collections — net-of-returns view is in the Payment Integrity block."**

---

### 2.11 "RSO Wise Payments"

Same as Showroom Wise but grouped by `rso_name`. RSO with empty name aggregates into **"Unassigned RSO"** bucket. Total reconciles to pay-side gross.

---

### 2.12 "Customer Wise Payments"

Same pattern. Customers with empty `customer_id` aggregate into **"Walk-in / Unknown Customer"** bucket. Total reconciles to pay-side gross.

---

### 2.13 "Sales vs Payments" diff

**Formula:**
```
sales_net  = (gross sale lines) − (return sale lines)      ← from sales.transactions
pay_total  = SUM(invoice_amt)                              ← from payments.collections
diff_net   = sales_net − pay_total
```

**Mathematical identity:** `diff_net ≡ −grn_returns` in current DB (because pay-side has no refund rows). This will be **stated in the card caption** so the user understands it's not a separate concern.

Card title: **"Sales vs Payments (mathematically = −GRN Returns)"** + tooltip explaining: *"Payments don't record refund vouchers, so this diff always equals minus the return value. Both numbers are correct — they describe the same event from two sides."*

---

### 2.14 "Showroom Health" panel (per-branch sales↔payments match per bill)

Line-level computation per `(branch, invno)`:
- `sale_net = positive_lines − return_lines` per bill (sales side)
- `pay_net = SUM(invoice_amt)` per bill (payment side)
- `diff = sale_net − pay_net` per bill
- Match if `|diff| < 1`, DIFF if `≥ 1`, MISSING if `pay_net IS NULL AND sale_gross > 0`.

Per-branch rollup:
- `bills_diff_grn` = bills with `sale_has_return`
- `value_diff_grn` = `−SUM(sale_return WHERE sale_has_return)`
- `value_diff_other` = `(SUM(sale_net) − SUM(pay_net)) − value_diff_grn`
- Total `value_diff` = `SUM(sale_net) − SUM(pay_net)` per branch (RECONCILES with the global Sales vs Payments diff).

---

## 3. Canonical backend response shape

`GET /api/payments/insights?view=dashboard&from=YYYY-MM-DD&to=YYYY-MM-DD&branchCode=XXX`

```jsonc
{
  "view": "dashboard",
  "range": { "from": "2026-05-01", "to": "2026-05-23" },
  "branchCode": null,

  // ─── HEADLINE — frontend MUST just display, no logic ───────────────
  "headline": {
    "label": "Total Collection",     // localized in backend per view
    "value": 303565005,              // ₹30.36 Cr — NET basis on dashboard view
    "basis": "net",                  // "net" | "gross" — UI shows tooltip
    "compareNet":   303565005,
    "compareGross": 314557363
  },

  // ─── Payment Integrity card ────────────────────────────────────────
  "returns": {
    "bills_total":           2046,
    "bills_with_return":      151,
    "bills_fully_returned":    64,
    "bills_partial_return":    87,
    "gross_value":      314557363,   // ₹31.46 Cr
    "return_value":      10992358,   // ₹1.10 Cr  (positive magnitude; UI prefixes "−")
    "net_value":        303565005,   // ₹30.36 Cr = gross − return
    "avg_bill_net":         148380   // ₹1.48 L — NET basis (locked per §2.6)
  },

  // ─── KPI strip ─────────────────────────────────────────────────────
  "totals": {
    "value":      314558417,         // pay-side total (for the per-mode KPI strip)
    "bills":           2029,         // pay-side bill count
    "customers":       1793,
    "branches":           5,
    "rsos":             111,
    "rows":            2029,
    "avg_bill_gross":  155007         // pay-side gross / bills — kept for reference, NOT shown as headline
  },

  // ─── Payment Method Mix (gross basis) ──────────────────────────────
  "methodSummary": {
    "total":          314558417,
    "activeMethodCount":     11,
    "basis":            "gross"
  },
  "methodMix": [
    { "mode": "cc",   "label": "CC",                "value": 84294011, "pct": 26.798 },
    { "mode": "cash", "label": "CASH",              "value": 66329152, "pct": 21.086 },
    { "mode": "gep",  "label": "GEP",               "value": 53262698, "pct": 16.933 },
    { "mode": "coa",  "label": "COA",               "value": 37989998, "pct": 12.077 },
    { "mode": "adv",  "label": "Advance",           "value": 25216476, "pct":  8.016 },
    { "mode": "sls",  "label": "SLS",               "value": 17090864, "pct":  5.433 },
    { "mode": "grn",  "label": "GRN Credit",        "value": 11722410, "pct":  3.727 },
    { "mode": "upi",  "label": "UPI",               "value":  9834760, "pct":  3.127 },
    { "mode": "sep",  "label": "SEP",               "value":  8644648, "pct":  2.748 },
    { "mode": "neft", "label": "NEFT",              "value":   100000, "pct":  0.032 },
    { "mode": "ibt",  "label": "IBT",               "value":    73400, "pct":  0.023 }
  ],

  // ─── Leaderboards (gross basis per spec §2.10-2.12) ────────────────
  "branches":  [/* { code, name, value, bills, customers, method_mix } */],
  "rsos":      [/* { name, value, bills, customers, method_mix } */],
  "customers": [/* { id, customer_id, name, branch_code, value, bills, last_date, method_mix } */],

  // ─── Sales vs Payments + Showroom Health (line-level) ──────────────
  "reconciliation": {
    "sales_bills": 2046, "pay_bills": 2029,
    "sales_net":  303565005, "sales_gross": 314557363, "sales_return": 10992358,
    "pay_net":    314558417, "pay_gross":   314558417, "pay_return":   0,
    "diff_net":   -10993412, "diff_gross":     -1054,
    "caption":    "diff_net mathematically equals minus the GRN Returns value (payments have no refund rows)."
  },
  "showroomHealth": [
    {
      "code": "CHK", "name": "Sector 22",
      "bills_total": 720, "bills_match": 684,
      "bills_diff": 17, "bills_diff_grn": 17, "bills_diff_other": 0,
      "bills_missing": 0, "bills_only_pay": 0,
      "sale_net_value": 112800000, "pay_net_value": 114920000,
      "value_diff": -2120000,
      "value_diff_grn": -2120000,
      "value_diff_other": 0
    }
    /* … 5 branches total */
  ],

  // ─── Trends (unchanged) ────────────────────────────────────────────
  "dailyTrend":   [/* { date, value, bills } */],
  "monthlyTrend": [/* { month, value, bills } */]
}
```

---

## 4. Reconciliation invariants (must hold)

These are unit-test-able assertions. Any failure = bug.

| # | Invariant | Tolerance |
|---|---|---:|
| R1 | `headline.value == returns.net_value` | exact |
| R2 | `returns.net_value == returns.gross_value − returns.return_value` | ±₹1 |
| R3 | `returns.avg_bill_net == returns.net_value / returns.bills_total` (when bills>0) | ±₹1 |
| R4 | `SUM(methodMix[].value) == methodSummary.total` | exact |
| R5 | `methodSummary.total == totals.value` (= pay-side `SUM(invoice_amt)`) | exact |
| R6 | `SUM(branches[].value) == methodSummary.total` | exact |
| R7 | `SUM(rsos[].value)      == methodSummary.total` | exact (when "Unassigned RSO" bucket included) |
| R8 | `SUM(customers[].value) == methodSummary.total` | exact (when "Walk-in" bucket included) |
| R9 | `reconciliation.diff_net == reconciliation.sales_net − reconciliation.pay_net` | exact |
| R10 | `SUM(showroomHealth[].value_diff) == reconciliation.diff_net` | ±₹1 |
| R11 | `reconciliation.diff_net == −returns.return_value` (in this DB, where pay-side has no negative invoice_amt) | ±₹1 |
| R12 | Per method: `pct == value / methodSummary.total × 100`, displayed as `<0.1%` when `0 < pct < 0.1` | exact |

---

## 5. Display rules

### Currency
- `<₹1,000`        → `₹XXX`
- `₹1,000 – 99,999`  → `₹X,XXX` or `₹XX.XX K`
- `₹1L – 99.99L`   → `₹XX.XX L`
- `₹1Cr+`          → `₹XX.XX Cr`
- Always **2 decimal places** for L / Cr. Trailing zeros KEPT for alignment (`₹8.40 Cr` not `₹8.4 Cr`).
- Returns / losses → prefix `−` always (use `compactRsLoss(n)` helper).
- Right-aligned in all amount columns.

### Percentage
- `0`              → `—`
- `0 < pct < 0.1`  → `<0.1%`
- `pct >= 0.1`     → `pct.toFixed(1) + '%'` (one decimal) OR `pct.toFixed(2)` in the breakdown tooltip.

### Date
- Compact: `DD-MMM-YYYY` (e.g. `23-May-2026`).
- Range header: `From: 01-May-2026 → To: 23-May-2026 (23 days)`.

### Empty / missing
- Customer name missing → display **"Walk-in / Unknown"** (not "—").
- RSO missing → **"Unassigned RSO"**.
- Branch missing → **"Unknown showroom"**.
- Amount = 0 → display `—` if it's part of a list of methods, `₹0` if it's a headline KPI.

---

## 6. Out of scope
- Hard schema changes (no ALTER TABLE).
- Touching upstream MSSQL SP.
- Changing matview keys (already done in v3 — see CONNECTION_AND_CONVERSION.md §7a).
- Sales / Stock / CRM modules (unrelated; do not modify).

---

## 7. Versioning
- v1 (2026-05-23): Initial lock. Headline=NET, Method Mix=GROSS, all reconciliation invariants documented.
- Future versions: append below. Do not rewrite history.
