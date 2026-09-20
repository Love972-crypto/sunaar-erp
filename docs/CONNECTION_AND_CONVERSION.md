# CONNECTION & CONVERSION — Customer Analytics Rulebook

> **Audience:** Any AI agent or engineer building customer-level analytics on
> Sunaar ERP (CRM ↔ Sales ↔ Payments). Read this before writing a single
> query or component that mixes the three pipelines.
>
> **Last updated:** 2026-05-22. Amended 2026-09-19: the bill-to-customer
> link rule (W2-04) and the "Customer IDs registered" label (owner decision
> OQ-03), both in section 1.

---

## 1. The three tables and what they actually represent

| Pipeline       | Table / View                 | Grain                                 | What it means in the business |
|----------------|------------------------------|---------------------------------------|--------------------------------|
| **CRM**        | `crm.customers`              | One row per **customer ID registered** (legacy wording: "walk-in customer ID"; see the OQ-03 note below) | Customer ne showroom me apni ID banwa li — chahe khareeda ho ya nahi. |
| **Sales**      | `sales.transactions`         | One row per **bill line / tag**       | Item-level. `qty = -1` ⇒ return (mal wapas). NO customer_id here. |
| **Payments**   | `payments.collections`       | One row per **payment doc on a bill** | Bill-level. Has `customer_id`, `invoice_no`, `invoice_amt`, and a full breakdown of *how* the bill was paid (CC / CN / CASH / APP / ADV / BOK / CC / GEP / GRN / IBT / SEP / SLS / UPI / NEFT / CHEQUE / CREDIT / COA). |

**Critical fact:** `sales.transactions` has **no `customer_id`**. The only
way to connect a customer to a bill (and therefore to sales lines) is via
**`payments.collections`**.

```
crm.customers ── unique_customer_id ──> payments.collections
                                              │
                                              │ (unique_bill_id)
                                              ▼
                                        sales.transactions
```

**Bill-to-customer link (W2-04).** A bill converts or credits a CRM
customer **only** through `payments.v_bill_net.linked_unique_customer_id`.
That column is set only when exactly one distinct non-blank customer key
appears on the bill's payment documents. A bill with no key, or with
several different keys, links to nobody: it converts no customer and adds
nothing to any customer's purchases (`backend/db/payments-views.sql`, the
`payments.v_bill_net` view). The older `unique_customer_id` column on that
view is `MAX()` over the documents; it stays for payment and report readers
and must never be used to credit a customer.

**Label (owner decision OQ-03).** `crm.customers` records customer IDs
registered, not showroom visits. Until reception-register visits are
imported, every figure that counts customer-ID creation is labelled
**"Customer IDs registered"**, not "walk-ins". A real "Walk-ins" figure
comes only from imported register visits and is never mixed with this
count. Where this rulebook still says "walked-in" or "walk-in date"
(sections 4, 6, 8 and 10), it means that customer-ID count and the
customer's `created_date`.

---

## 2. The two stable identity keys (never invent your own)

These are **already computed** in the views — never reinvent them.

### `unique_customer_id`
```
unique_customer_id = _branch_id::text || '/' || customer_id
```
- Built from numeric `_branch_id` (NOT `branch_code`) so it survives
  showroom rename.
- Example: `25/2215` ⇒ branch_id 25, customer 2215.
- Present in: `crm.v_customers`, `payments.v_collections`,
  `payments.v_bill_net`.

### `unique_bill_id`
```
unique_bill_id = fy_year || '/' || _branch_id::text || '/' || invoice_no
```
- `fy_year` comes from `payments.v_bill_origin` which is keyed on
  `(fy_year, _branch_id, invoice_no)` **as of v3 (2026-05-23)**.
  Pre-v3 the matview was keyed only on `(_branch_id, invoice_no)`
  which wrongly merged bills across FYs (SP resets invoice numbers
  every April 1st). See [project_vbillorigin_fy_fix](memory/project_vbillorigin_fy_fix.md).
- **Edge case:** a sale on 31-Mar-2026 (FY 2025) and a return on
  19-May-2026 (FY 2026) now get **two different** `unique_bill_id`s
  (cross-FY split). Data analysis showed this is statistically
  negligible (1 same-customer multi-FY pair in 19,118 pairs).
- Present in: `sales.v_transactions`, `sales.v_bill_net`,
  `payments.v_collections`, `payments.v_bill_net`,
  `sales.v_bill_payment_check`.

### Raw IDs (what to SHOW in the UI)
- `invoice_no` (e.g. `"1304"`) — the bill number a CEO recognises.
- `customer_id` (e.g. `"2215"`) — the showroom-local customer number.
- `branch_code` (current code, via JOIN) — for display only.

**Rule:** Internal keys (`unique_*`) for JOIN / dedup / aggregation.
RAW IDs (`invoice_no`, `customer_id`, `branch_code`) for display.
**Never mix.** See [project_rename_stable_keys.md] memory.

---

## 3. CONNECTION — how the three pipelines link

### 3.1 Customer → Bills (the canonical join)

```sql
SELECT c.unique_customer_id,
       c.customer_name,
       b.unique_bill_id,
       b.invoice_no,
       b.bill_first_date,
       b.net_corrected     AS bill_net_value,
       b.sale_has_return
  FROM crm.v_customers       c
  LEFT JOIN payments.v_bill_net b
         ON b.linked_unique_customer_id = c.unique_customer_id;
```

- Join on `linked_unique_customer_id`, never on the view's `MAX()`
  `unique_customer_id` (see "Bill-to-customer link" in section 1).
- `LEFT JOIN`, not INNER — a customer with zero bills is a
  **non-conversion** and must stay in the result set.
- `payments.v_bill_net` is already **net of returns** (the matview
  joins sales returns by `unique_bill_id` and corrects `total_paid`).

### 3.2 Bill → Sales lines (when you need item-level detail)

```sql
SELECT s.unique_bill_id,
       s.tagid,
       s.mastercat,
       s.qty,                                 -- -1 = return line
       s.finalsalepricewithtax * s.qty AS net_line_value
  FROM sales.v_transactions s
 WHERE s.unique_bill_id = $1;
```

### 3.3 Pipeline parity — bills missing in payments (data hygiene)

```sql
SELECT * FROM sales.v_bill_payment_check
 WHERE match_status = 'MISSING';
```
Use this to flag sales bills that have no matching payment row — the
CEO needs to know data gaps before trusting any conversion number.

---

## 4. CONVERSION — definitions (lock these once, never redefine)

> **Updated 2026-05-22** to include **kitty-scheme members** in
> `Converted`. Kitty is a recurring savings scheme — customers pay
> monthly into a kitty and eventually redeem it for jewellery.
> They're committed, paying-in customers even before they buy actual
> stock, so treating them as non-conversion was under-counting active
> relationships.

| Term                    | Definition (SQL terms)                                                                                                                                |
|-------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Customer ID registered** (legacy "Walked-in") | `crm.customers` row exists with `created_date` in the window. It counts customer IDs, not showroom visits (OQ-03); label it "Customer IDs registered". |
| **Bill-buyer**          | At least one `payments.v_bill_net` row whose `linked_unique_customer_id` equals the customer's `unique_customer_id`, irrespective of bill date. Bills with no customer key or several keys link to nobody. |
| **Kitty member**        | `crm.customers.kitty = TRUE` for the same `unique_customer_id`.                                                                                        |
| **Converted (in window)** | Customer ID registered **AND** ( bill-buyer **OR** kitty member ). The bill itself may pre- or post-date the registration.                           |
| **Bill-only**           | Bill-buyer but not a kitty member.                                                                                                                     |
| **Kitty-only**          | Kitty member with no bill yet — committed-but-unredeemed segment. CEO uses this as a follow-up opportunity (nudge them to redeem the scheme).          |
| **Bill + Kitty**        | Has both — high-value relationship; their kitty redemptions show up as bills.                                                                          |
| **Non-conversion**      | Customer ID registered, **no linked bill ever**, **and** `kitty = FALSE`. Cold leads — the "Non-Conversion" page lists exactly this segment.                               |
| **Repeat buyer**        | `unique_customer_id` with ≥ 2 distinct `unique_bill_id` (any window).                                                                                  |
| **One-time buyer**      | `unique_customer_id` with exactly 1 distinct `unique_bill_id`.                                                                                         |
| **Returner**            | Any `unique_customer_id` whose linked bills have `has_return = TRUE` on **at least one** bill.                                                         |
| **Full-bill returner**  | `unique_customer_id` whose at least one bill has `sales_return_value ≥ gross_invoice_amt` (net = 0).                                                   |
| **Partial returner**    | `unique_customer_id` with at least one bill where `has_return = TRUE` AND `sales_return_value < gross_invoice_amt`.                                    |

The `billing` boolean on `crm.customers` is **NOT** a conversion
signal — it just means a billing/KYC account exists. Many billing=TRUE
customers have never bought. Don't use it.

**Conversion rate** in a window:
```
conversion_rate = converted_count / customer_ids_registered_count
```
Reported as a percentage. Be explicit about the window in every chart
title (e.g. "FY 2025-26 conversion of Customer IDs registered: 73.6%").
Never call this a walk-in conversion rate until reception-register visits
are imported (OQ-03).

**Numbers as of 2026-05-22 (May 2026 only, kitty-included rule).** They
were computed with the older `MAX()` customer key, before W2-04, and have
not been re-run with `linked_unique_customer_id`:
- Customer IDs registered: 1,475
- Converted: 982 (**66.6 %**)
  - Bill-only: 523
  - Kitty-only: 403  ← committed-but-unredeemed; CEO follow-up segment
  - Bill + Kitty: 56
- Non-conversion (cold leads): 493
- Net purchase: ₹8.19 Cr · Returns ₹16.3 L (1.9%)

---

## 5. RETURNS — definitions

Returns live in `sales.transactions` as rows with `qty < 0` (almost
always `-1`). Treat them at three grains:

1. **Line-level** (rarely needed in dashboards):
   ```sql
   WHERE s.qty < 0
   ```

2. **Bill-level** (use this for "did this bill have a return?"):
   - `payments.v_bill_net.sale_has_return`        — at least one return line
   - `payments.v_bill_net.sale_fully_returned`    — bill netted to zero
   - `payments.v_bill_net.is_partial_return`      — some lines returned
   - `payments.v_bill_net.sale_return_value`      — ₹ value of return lines
   - `payments.v_bill_net.net_corrected`          — paid minus return value

3. **Customer-level** (for CEO ranking):
   ```sql
   SELECT b.linked_unique_customer_id AS unique_customer_id,
          COUNT(*) FILTER (WHERE b.sale_has_return)    AS bills_with_return,
          SUM(b.sale_return_value)                     AS lifetime_return_value,
          SUM(b.net_corrected)                         AS lifetime_net_purchase
     FROM payments.v_bill_net b
    WHERE b.linked_unique_customer_id IS NOT NULL
    GROUP BY 1;
   ```

**Sale + return rule:** A sale on `2026-03-31` and its return on
`2026-05-19` share the **same** `unique_bill_id` (FY anchored to
earliest date). They auto-net in `*_bill_net` views. **Never** try to
match sale↔return by date proximity or amount — use `unique_bill_id`.

---

## 6. Standard windowing

Always pin a window. Two flavours:

- **By registration date** (legacy "walk-in date") — "of customer IDs
  registered during X, how many bought?" ⇒ filter
  `crm.customers.created_date` to window;
  aggregate buyer status across all-time bills.
- **By purchase date** — "of bills closed in X, how many came from new
  vs returning customers?" ⇒ filter `payments.v_bill_net.bill_first_date`
  to window; the customer's `crm.customers.created_date` decides
  new/returning.

Default windows for the UI dropdown:
- This FY (Apr-1 → today)
- Last FY (Apr-1 → Mar-31, prior year)
- Last 30 days
- Custom range

FY rule: `month >= 4 ? year : year - 1`.

---

## 7. UI / dashboard rules (extends [docs/design-system/])

- **Show RAW IDs in tables.** `invoice_no`, `customer_id`,
  `branch_code` — never the slash-joined `unique_*` keys.
- **Show `unique_bill_id` only in audit/diff/drilldown contexts** where
  the user explicitly wants the rename-immune key. Mark it visually
  (mono font, muted colour).
- **Returns are always shown as negative numbers** in red, never
  hidden. Net values are shown with `gross / return / net` as a
  three-line stack so the CEO can see the underlying math.
- **Conversion %** always shown alongside the **absolute count** —
  percentages without denominators are useless.

---

## 7a. ⚠ KNOWN BUG — `payments.v_bill_net` sign issue (workaround below)

Discovered **2026-05-22** while building this dashboard.

**The bug:** Sales return lines in `sales.transactions` carry **both**
`qty < 0` and `finalsalepricewithtax < 0`. The view's CTE was written
assuming only `qty` was signed:

```sql
sum(qty * price)                              AS sale_net_value   -- broken
sum(LEAST(qty, 0) * price) AS sale_return_value                   -- broken
(sum(qty * price) = 0)     AS sale_fully_returned                 -- broken
```

With both columns signed, `qty * price` for a return is **positive**,
not negative — so:
- `sales_net_value` = gross + |return|  (should be gross - |return|)
- `sales_return_value` = `|return|` magnitude (this one accidentally
  becomes correct — `LEAST(-1, 0) * -price = +1 * price = +price`)
- `is_fully_returned` is always FALSE (because sum never reaches 0)
- `net_corrected` = `total_paid + sales_return_value` adds when it
  should subtract

**Concrete example** (bill `2026/29/212`):
```
gross_invoice_amt   = 1,356,784   ← payment-side positive sum (good)
sales_return_value  = 1,356,784   ← positive magnitude (good)
sales_net_value     = 2,713,568   ← WRONG, should be 0
net_corrected       = 2,713,568   ← WRONG, should be 0
is_fully_returned   = false       ← WRONG, this is a full return
```

**Trustworthy columns:**
| Column | Trust? | Notes |
|--------|--------|-------|
| `unique_bill_id`, `unique_customer_id` | ✅ | Identity keys, correct. |
| `gross_invoice_amt` | ✅ | Sum of positive payment-side `invoice_amt`. |
| `sales_return_value` | ✅ | Coincidentally correct — positive magnitude. |
| `sales_gross_value` | ✅ | Per-bill positive sales (qty>0 sum is well-defined). |
| `has_return` | ✅ | Boolean OR over `qty < 0` — correct regardless of price sign. |
| `is_partial_return` | ⚠ | Built on broken `sale_net_value`; check manually instead. |
| `is_fully_returned` | ❌ | Always FALSE; compute manually. |
| `sales_net_value` | ❌ | Double-counts returns. |
| `net_corrected` | ❌ | Adds returns instead of subtracting. |

**Workaround (used in `crmInsights.service.js`):**
```sql
-- net per bill (use this instead of net_corrected)
(gross_invoice_amt - sales_return_value) AS net_amount

-- full-return detection (use this instead of is_fully_returned)
(has_return AND sales_return_value >= gross_invoice_amt) AS sale_fully_returned

-- partial return
(has_return AND sales_return_value <  gross_invoice_amt) AS is_partial_return

-- return value for display (already positive in the view)
sales_return_value
```

**Permanent fix (TODO, separate ticket):** Rewrite the `sales_returns`
CTE in `backend/db/payments-views.sql` to use `ABS(price)` instead of
relying on signed price, OR investigate why upstream price has sign
encoded and normalise at ingest. Touches `payments.v_bill_net` and
`sales.v_bill_net` — coordinate with payments dashboard before
shipping the fix.

---

## 8. Anti-patterns (don't do these)

1. ❌ Joining `crm.customers` to `sales.transactions` directly.
   The sales table has no `customer_id`. Go through
   `payments.v_bill_net`.

2. ❌ Building `unique_customer_id` as `branch_code || '/' || customer_id`.
   `branch_code` can change. Use `_branch_id` (numeric).

3. ❌ Treating `crm.v_customers.created_date` as "first purchase date".
   It is the **customer-ID registration date** (legacy "walk-in date";
   not a showroom visit, OQ-03) — could be before, after, or same day as
   the first bill.

4. ❌ Summing `payments.collections.invoice_amt` to get sales revenue.
   That gives **gross** value. For net (after returns), use
   `payments.v_bill_net.net_corrected` or
   `sales.v_bill_net.net_value`.

5. ❌ Counting `qty = -1` rows to count returns.
   Some returns may have `qty < -1`. Use `qty < 0`.

6. ❌ Using `last_synced_at` as the window dimension.
   That's pipeline metadata, not business activity date.

7. ❌ Crediting a customer through `payments.v_bill_net.unique_customer_id`.
   It is `MAX()` over the bill's payment documents, so a bill carrying two
   customer keys lands on whichever sorts last. Use
   `linked_unique_customer_id` (section 1).

8. ❌ Calling a count of `crm.customers` rows "walk-ins". It counts
   customer IDs registered (OQ-03).

---

## 9. Pipeline parity reminder

Every data-fed pipeline in this repo follows the 7-table pattern:
`master + sync_log + system_flags + branch_day_sync + branch_heal_queue
+ rso_changes + rso_change_reviews`. Customer analytics is **a
read-only consumer** of these — it must not create new write paths.
See [project_pipeline_parity.md] memory.

---

## 10. Quick recipes

### Customer IDs registered vs converted (window-bound, kitty included)

Legacy name: "Walked-in vs converted". Label the first count "Customer IDs
registered" (OQ-03).
```sql
WITH window_customers AS (
    SELECT unique_customer_id, kitty
      FROM crm.v_customers
     WHERE created_date BETWEEN $1 AND $2
),
bill_buyers AS (
    -- Linked bills only: a bill with no customer key or several keys converts nobody.
    SELECT DISTINCT linked_unique_customer_id AS unique_customer_id
      FROM payments.v_bill_net
     WHERE linked_unique_customer_id IS NOT NULL
)
SELECT
    COUNT(*)                                                            AS customer_ids_registered,
    COUNT(*) FILTER (WHERE kitty = TRUE
                      OR EXISTS (SELECT 1 FROM bill_buyers b
                                  WHERE b.unique_customer_id = wc.unique_customer_id))
                                                                        AS converted,
    COUNT(*) FILTER (WHERE NOT (kitty = TRUE
                      OR EXISTS (SELECT 1 FROM bill_buyers b
                                  WHERE b.unique_customer_id = wc.unique_customer_id)))
                                                                        AS non_conversion
  FROM window_customers wc;
```

### Top returners (lifetime)
```sql
SELECT b.linked_unique_customer_id AS unique_customer_id,
       b.customer_id,
       b.customer_name,
       b.branch_code,
       COUNT(*) FILTER (WHERE b.sale_has_return)  AS return_bills,
       SUM(-b.sale_return_value)                  AS total_return_value_inr,
       SUM(b.net_corrected)                       AS lifetime_net_purchase
  FROM payments.v_bill_net b
 WHERE b.linked_unique_customer_id IS NOT NULL
 GROUP BY 1,2,3,4
HAVING COUNT(*) FILTER (WHERE b.sale_has_return) > 0
 ORDER BY total_return_value_inr DESC NULLS LAST
 LIMIT 50;
```

### Non-conversions (customer ID registered, no linked bill ever, not in kitty scheme)

Legacy name: "walked-in, no bill ever". The age column counts days since
the customer ID was registered, not since a showroom visit (OQ-03).
```sql
SELECT c.unique_customer_id,
       c.customer_id,
       c.customer_name,
       c.mobile,
       c.branch_code,
       c.rso_name,
       c.created_date,
       (CURRENT_DATE - c.created_date) AS days_since_registration
  FROM crm.v_customers c
 WHERE COALESCE(c.kitty, FALSE) = FALSE
   AND NOT EXISTS (
     SELECT 1 FROM payments.v_bill_net b
      WHERE b.linked_unique_customer_id = c.unique_customer_id
   )
 ORDER BY c.created_date DESC;
```

### Kitty-only opportunity list (committed but not yet redeemed)
```sql
SELECT c.unique_customer_id, c.customer_id, c.customer_name,
       c.mobile, c.branch_code, c.rso_name, c.created_date
  FROM crm.v_customers c
 WHERE c.kitty = TRUE
   AND NOT EXISTS (
     SELECT 1 FROM payments.v_bill_net b
      WHERE b.linked_unique_customer_id = c.unique_customer_id
   )
 ORDER BY c.created_date DESC;
```

---

## 11. Where the data lives (operational)

- DB: PostgreSQL on Hostinger — `Sunaar The Jeweller ERP` database.
- Schemas: `crm`, `sales`, `payments` (each has its own pipeline plumbing).
- Source of truth: in-house JewelDB (MSSQL on `sunaar-kho`) →
  pulled by cron → upserted into Postgres → exposed via the views
  documented above.
- Deploy / reload-after-view-change: see
  [reference_vps_paths](C:/Users/samir/.claude/projects/d--Apps-Sunaar-The-Jeweller-ERP/memory/reference_vps_paths.md).

---

*This is the single source of truth for connecting CRM ↔ Sales ↔
Payments. If a query, component, or memo contradicts something here,
this file wins — and the conflicting code should be fixed.*
